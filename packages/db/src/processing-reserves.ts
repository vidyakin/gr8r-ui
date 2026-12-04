/* Резерв сырья под заказ переработчику (задача 1387): заказ поставщику с видом операции «Переработка»
   резервирует своё сырьё на складе заказа — с конкретными партиями (FEFO) и серийными номерами.
   Передача в переработку (tolling.ts, createProcessorTransfer) подставляет зарезервированное количество,
   партии и номера, а проведение передачи снимает резерв; отмена проведения возвращает его, пока заказ открыт.
   Сам резерв — строка stock_reservations с владельцем-строкой заказа (document_line_id), поэтому свободный
   остаток (остаток минус резервы) сразу учитывает и его; партии и номера — в stock_reservation_batches и
   stock_reservation_serials. Правила — docs/architecture/stock.md «Резерв сырья под заказ переработчику». */
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { dec, fmt, type Dec } from '@erp/shared';
import type { Db } from './client';
import { DOCUMENT_HOOKS } from './document-hooks';
import { DomainError } from './errors';
// хуки перемещения (check/post) регистрирует internal-ops: здесь они дополняются снятием и возвратом резерва
import './internal-ops';
import { documentLineSerials, documentLines, documents, products, serialNumbers, stockBalances, stockBatches, stockReservationBatches, stockReservationSerials, stockReservations } from './schema';
import { lockFreeStock } from './stock';

const key = (warehouseId: string, productId: string) => `${warehouseId}:${productId}`;

/** Заказ переработчику: заказ поставщику с видом операции «Переработка» */
async function processingOrder(db: Db, orderId: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, orderId)).limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Supplier order not found');
  if (doc.type !== 'supplier_order' || doc.operation !== 'processing') throw new DomainError(422, 'invalid_type', 'The supplier order has no processing kind of operation');
  return doc;
}

/** Строки-товары заказа: услуги и работы склад не двигают и не резервируются */
async function orderGoodsLines(db: Db, orderId: string) {
  const rows = await db
    .select({
      id: documentLines.id,
      productId: documentLines.productId,
      name: documentLines.name,
      unitCode: documentLines.unitCode,
      qty: documentLines.qty,
      kind: products.kind,
      trackBatches: products.trackBatches,
      trackSerials: products.trackSerials,
    })
    .from(documentLines)
    .innerJoin(products, eq(products.id, documentLines.productId))
    .where(eq(documentLines.documentId, orderId))
    .orderBy(asc(documentLines.sortOrder));
  return rows.filter(r => r.kind === 'goods');
}

/** Уже передано по строке заказа: проведённые перемещения на склад переработчика ссылаются на неё */
async function transferredByLine(db: Db, lineIds: string[]): Promise<Map<string, Dec>> {
  if (!lineIds.length) return new Map();
  const rows = await db
    .select({ origin: documentLines.originLineId, qty: sql<string>`sum(${documentLines.qty})` })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(and(inArray(documentLines.originLineId, lineIds), eq(documents.type, 'stock_transfer'), eq(documents.status, 'posted')))
    .groupBy(documentLines.originLineId);
  return new Map(rows.map(r => [r.origin!, dec(r.qty)]));
}

/** Резервы заказа по строкам: строка заказа → количество в резерве */
async function reservedByLine(db: Db, orderId: string): Promise<Map<string, Dec>> {
  const rows = await db
    .select({ line: stockReservations.documentLineId, qty: sql<string>`sum(${stockReservations.qty})` })
    .from(stockReservations)
    .where(and(eq(stockReservations.documentId, orderId), isNotNull(stockReservations.documentLineId)))
    .groupBy(stockReservations.documentLineId);
  return new Map(rows.map(r => [r.line!, dec(r.qty)]));
}

/** Детализация резервов заказа: партии и серийные номера */
async function reservationLots(db: Db, orderId: string) {
  const rows = await db
    .select({ id: stockReservations.id, line: stockReservations.documentLineId })
    .from(stockReservations)
    .where(and(eq(stockReservations.documentId, orderId), isNotNull(stockReservations.documentLineId)));
  const ids = rows.map(r => r.id);
  const batches = ids.length
    ? await db
        .select({ reservationId: stockReservationBatches.reservationId, batchId: stockReservationBatches.batchId, number: stockBatches.number, expiresAt: stockBatches.expiresAt, qty: stockReservationBatches.qty })
        .from(stockReservationBatches)
        .innerJoin(stockBatches, eq(stockBatches.id, stockReservationBatches.batchId))
        .where(inArray(stockReservationBatches.reservationId, ids))
        .orderBy(sql`${stockBatches.expiresAt} asc nulls last`, asc(stockBatches.number))
    : [];
  const serials = ids.length
    ? await db
        .select({ reservationId: stockReservationSerials.reservationId, serialId: stockReservationSerials.serialId, serial: serialNumbers.serial })
        .from(stockReservationSerials)
        .innerJoin(serialNumbers, eq(serialNumbers.id, stockReservationSerials.serialId))
        .where(inArray(stockReservationSerials.reservationId, ids))
        .orderBy(asc(stockReservationSerials.createdAt))
    : [];
  const reservationOfLine = new Map(rows.map(r => [r.id, r.line!]));
  return {
    batches: batches.map(b => ({ ...b, line: reservationOfLine.get(b.reservationId)! })),
    serials: serials.map(s => ({ ...s, line: reservationOfLine.get(s.reservationId)! })),
  };
}

/** Строка резерва для экрана заказа: сколько заказано, передано, в резерве и свободно */
export interface ProcessingReserveRow {
  lineId: string;
  productId: string;
  productName: string;
  unitCode: string;
  /** Заказано по строке */
  qty: string;
  /** Уже передано переработчику проведёнными перемещениями */
  transferred: string;
  /** В резерве */
  reserved: string;
  /** Свободно на складе заказа (остаток минус все резервы) */
  free: string;
  status: 'full' | 'partial' | 'none';
  trackBatches: boolean;
  trackSerials: boolean;
  batches: { batchId: string; number: string; qty: string; expiresAt: string | null }[];
  serials: { serialId: string; serial: string }[];
}

/** Строки резерва сырья заказа переработчику — для экрана заказа и ответа API */
export async function processingReserveRows(db: Db, orderId: string): Promise<ProcessingReserveRow[]> {
  const order = await processingOrder(db, orderId);
  const lines = await orderGoodsLines(db, orderId);
  if (!lines.length) return [];
  const [reserved, transferred, lots] = await Promise.all([reservedByLine(db, orderId), transferredByLine(db, lines.map(l => l.id)), reservationLots(db, orderId)]);
  const productIds = [...new Set(lines.map(l => l.productId))];
  const balances = await db
    .select({ warehouseId: stockBalances.warehouseId, productId: stockBalances.productId, qty: stockBalances.qty })
    .from(stockBalances)
    .where(inArray(stockBalances.productId, productIds));
  const allRes = await db
    .select({ warehouseId: stockReservations.warehouseId, productId: stockReservations.productId, qty: sql<string>`sum(${stockReservations.qty})` })
    .from(stockReservations)
    .where(inArray(stockReservations.productId, productIds))
    .groupBy(stockReservations.warehouseId, stockReservations.productId);
  const onHand = new Map<string, Dec>();
  for (const b of balances) onHand.set(key(b.warehouseId, b.productId), (onHand.get(key(b.warehouseId, b.productId)) ?? 0n) + dec(b.qty));
  const reservedAt = new Map<string, Dec>();
  for (const r of allRes) reservedAt.set(key(r.warehouseId, r.productId), dec(r.qty));
  return lines.map(l => {
    const have = reserved.get(l.id) ?? 0n;
    const need = dec(l.qty);
    const warehouseId = order.warehouseId;
    const free = warehouseId ? (onHand.get(key(warehouseId, l.productId)) ?? 0n) - (reservedAt.get(key(warehouseId, l.productId)) ?? 0n) : 0n;
    return {
      lineId: l.id,
      productId: l.productId,
      productName: l.name,
      unitCode: l.unitCode,
      qty: fmt(need, 3),
      transferred: fmt(transferred.get(l.id) ?? 0n, 3),
      reserved: fmt(have, 3),
      free: fmt(free > 0n ? free : 0n, 3),
      status: have >= need ? 'full' : have > 0n ? 'partial' : 'none',
      trackBatches: l.trackBatches === true,
      trackSerials: l.trackSerials === true,
      batches: lots.batches.filter(b => b.line === l.id).map(b => ({ batchId: b.batchId, number: b.number, qty: fmt(dec(b.qty), 3), expiresAt: b.expiresAt })),
      serials: lots.serials.filter(s => s.line === l.id).map(s => ({ serialId: s.serialId, serial: s.serial })),
    };
  });
}

/* ---------------- партии и серийные номера ---------------- */

interface BatchPortion {
  batchId: string;
  qty: Dec;
}

/** Свободные партии склада в порядке FEFO: остаток движений минус уже зарезервированное в других резервах */
async function freeBatches(db: Db, warehouseId: string, productId: string): Promise<{ batchId: string; number: string; expiresAt: string | null; free: Dec }[]> {
  const rows = await db
    .select({
      batchId: stockBatches.id,
      number: stockBatches.number,
      expiresAt: stockBatches.expiresAt,
      qty: sql<string>`(select coalesce(sum(m.qty), 0) from stock_moves m where m.batch_id = stock_batches.id)`,
      reserved: sql<string>`(select coalesce(sum(rb.qty), 0) from stock_reservation_batches rb where rb.batch_id = stock_batches.id)`,
    })
    .from(stockBatches)
    .where(and(eq(stockBatches.warehouseId, warehouseId), eq(stockBatches.productId, productId), eq(stockBatches.status, 'ok')))
    .orderBy(sql`${stockBatches.expiresAt} asc nulls last`, asc(stockBatches.createdAt), asc(stockBatches.id));
  return rows.map(r => ({ batchId: r.batchId, number: r.number, expiresAt: r.expiresAt, free: dec(r.qty) - dec(r.reserved) }));
}

/** Раскладка количества по свободным партиям (FEFO): не больше, чем свободно в каждой партии */
async function takeBatches(db: Db, warehouseId: string, productId: string, qty: Dec): Promise<BatchPortion[]> {
  const out: BatchPortion[] = [];
  let left = qty;
  for (const b of await freeBatches(db, warehouseId, productId)) {
    if (left <= 0n) break;
    if (b.free <= 0n) continue;
    const take = b.free < left ? b.free : left;
    left -= take;
    out.push({ batchId: b.batchId, qty: take });
  }
  return out;
}

/** Свободные серийные номера склада: на остатке и не удерживаются другим резервом */
async function freeSerials(db: Db, warehouseId: string, productId: string, limit: number): Promise<{ id: string; serial: string }[]> {
  if (limit <= 0) return [];
  return db
    .select({ id: serialNumbers.id, serial: serialNumbers.serial })
    .from(serialNumbers)
    .where(
      and(
        eq(serialNumbers.warehouseId, warehouseId),
        eq(serialNumbers.productId, productId),
        eq(serialNumbers.status, 'in_stock'),
        sql`not exists (select 1 from stock_reservation_serials s where s.serial_id = ${serialNumbers.id})`,
      ),
    )
    .orderBy(asc(serialNumbers.createdAt), asc(serialNumbers.serial))
    .limit(limit);
}

/* ---------------- изменение резерва ---------------- */

interface ReserveTarget {
  lineId: string;
  productId: string;
  qty: string;
  trackBatches: boolean;
  trackSerials: boolean;
}

/** Добавляет резерв по строке заказа: количество, партии и серийные номера. Возвращает фактически зарезервированное.
    portions — явные партии (возврат резерва при отмене проведения); без них партии берутся по FEFO */
async function addReservation(db: Db, workspaceId: string, orderId: string, line: ReserveTarget, warehouseId: string, want: Dec, portions?: BatchPortion[]): Promise<Dec> {
  // партии: резерв строки с партионным учётом держится конкретными партиями — больше свободных партий не взять
  const parts = line.trackBatches ? (portions ?? (await takeBatches(db, warehouseId, line.productId, want))) : [];
  const qty = parts.length ? parts.reduce((s, p) => s + p.qty, 0n) : line.trackBatches ? 0n : want;
  if (qty <= 0n) return 0n;
  const [row] = await db
    .insert(stockReservations)
    .values({ workspaceId, documentId: orderId, documentLineId: line.lineId, warehouseId, productId: line.productId, qty: fmt(qty, 3) })
    .onConflictDoUpdate({ target: stockReservations.documentLineId, set: { qty: sql`${stockReservations.qty} + ${fmt(qty, 3)}::numeric`, updatedAt: new Date() } })
    .returning({ id: stockReservations.id });
  for (const p of parts) {
    await db
      .insert(stockReservationBatches)
      .values({ workspaceId, reservationId: row!.id, batchId: p.batchId, qty: fmt(p.qty, 3) })
      .onConflictDoUpdate({ target: [stockReservationBatches.workspaceId, stockReservationBatches.reservationId, stockReservationBatches.batchId], set: { qty: sql`${stockReservationBatches.qty} + ${fmt(p.qty, 3)}::numeric`, updatedAt: new Date() } });
  }
  // серийные номера: целые единицы (количество с номерами всегда целое при проведении)
  if (line.trackSerials) {
    const units = Number(qty / 1_000_000n);
    const serials = await freeSerials(db, warehouseId, line.productId, units);
    if (serials.length) await db.insert(stockReservationSerials).values(serials.map(s => ({ workspaceId, reservationId: row!.id, serialId: s.id }))).onConflictDoNothing();
  }
  return qty;
}

/** Зарезервировать свободное сырьё заказа переработчику: по каждой строке — остаток к передаче в пределах свободного остатка */
export async function reserveProcessingMaterials(db: Db, workspaceId: string, orderId: string): Promise<void> {
  const order = await processingOrder(db, orderId);
  if (order.status === 'cancelled') throw new DomainError(422, 'invalid_status', 'A cancelled order cannot reserve materials');
  if (!order.warehouseId) throw new DomainError(422, 'warehouse_required', 'Select the warehouse of the order before reserving materials');
  const warehouseId = order.warehouseId;
  const lines = await orderGoodsLines(db, orderId);
  if (!lines.length) throw new DomainError(422, 'nothing_to_reserve', 'The order has no goods to reserve');
  const [reserved, transferred, free] = await Promise.all([
    reservedByLine(db, orderId),
    transferredByLine(db, lines.map(l => l.id)),
    lockFreeStock(db, workspaceId, lines.map(l => ({ warehouseId, productId: l.productId }))),
  ]);
  const left = new Map<string, Dec>();
  for (const l of lines) left.set(key(warehouseId, l.productId), free.get(key(warehouseId, l.productId))?.free ?? 0n);
  let any = false;
  for (const l of lines) {
    const rest = dec(l.qty) - (transferred.get(l.id) ?? 0n) - (reserved.get(l.id) ?? 0n);
    const k = key(warehouseId, l.productId);
    const avail = left.get(k) ?? 0n;
    if (rest <= 0n || avail <= 0n) continue;
    const placed = await addReservation(db, workspaceId, orderId, { lineId: l.id, productId: l.productId, qty: l.qty, trackBatches: l.trackBatches === true, trackSerials: l.trackSerials === true }, warehouseId, rest < avail ? rest : avail);
    if (placed > 0n) {
      any = true;
      left.set(k, avail - placed);
    }
  }
  if (!any) {
    // резервировать нечего: свободного остатка нет или всё уже в резерве и передано
    const rows = await reservedByLine(db, orderId);
    const done = lines.every(l => (rows.get(l.id) ?? 0n) + (transferred.get(l.id) ?? 0n) >= dec(l.qty));
    if (!done) throw new DomainError(422, 'nothing_to_reserve', 'There is no free stock on the order warehouse to reserve');
  }
}

/** Снять резерв заказа целиком (кнопка «Снять резерв», отмена заказа) */
export async function releaseProcessingMaterials(db: Db, orderId: string): Promise<void> {
  const [doc] = await db.select({ type: documents.type, operation: documents.operation }).from(documents).where(eq(documents.id, orderId)).limit(1);
  if (!doc || doc.type !== 'supplier_order' || doc.operation !== 'processing') return;
  await db.delete(stockReservations).where(and(eq(stockReservations.documentId, orderId), isNotNull(stockReservations.documentLineId)));
}

/* ---------------- передача в переработку ---------------- */

/** Строка передачи в переработку, собранная из резерва: количество, партия и серийные номера */
export interface ProcessingTransferLine {
  /** Строка заказа-основания */
  orderLineId: string;
  productId: string;
  name: string;
  unitCode: string;
  qty: string;
  batchNumber: string | null;
  batchExpiresAt: string | null;
  serials: string[];
}

/** Строки передачи в переработку по заказу: зарезервированные количества с партиями и номерами.
    Резерва нет вовсе — переносится остаток к передаче по строкам заказа (как раньше, партия спишется FEFO при проведении) */
export async function processingTransferLines(db: Db, orderId: string): Promise<ProcessingTransferLine[]> {
  await processingOrder(db, orderId);
  const lines = await orderGoodsLines(db, orderId);
  if (!lines.length) return [];
  const [reserved, transferred, lots] = await Promise.all([reservedByLine(db, orderId), transferredByLine(db, lines.map(l => l.id)), reservationLots(db, orderId)]);
  const hasReserves = [...reserved.values()].some(q => q > 0n);
  const restOf = (lineId: string, qty: string) => dec(qty) - (transferred.get(lineId) ?? 0n);
  const out: ProcessingTransferLine[] = [];
  for (const l of lines) {
    const rest = restOf(l.id, l.qty);
    const have = reserved.get(l.id) ?? 0n;
    // без резерва — весь остаток строки; с резервом — только зарезервированное
    if (!hasReserves) {
      if (rest <= 0n) continue;
      out.push({ orderLineId: l.id, productId: l.productId, name: l.name, unitCode: l.unitCode, qty: fmt(rest, 3), batchNumber: null, batchExpiresAt: null, serials: [] });
      continue;
    }
    if (have <= 0n) continue;
    const batches = lots.batches.filter(b => b.line === l.id);
    let left = have;
    for (const b of batches) {
      const qty = dec(b.qty);
      if (qty <= 0n || left <= 0n) continue;
      const take = qty < left ? qty : left;
      left -= take;
      out.push({ orderLineId: l.id, productId: l.productId, name: l.name, unitCode: l.unitCode, qty: fmt(take, 3), batchNumber: b.number, batchExpiresAt: b.expiresAt, serials: [] });
    }
    // зарезервировано больше, чем разложено по партиям (товар без партионного учёта) — строка без партии
    if (left > 0n) out.push({ orderLineId: l.id, productId: l.productId, name: l.name, unitCode: l.unitCode, qty: fmt(left, 3), batchNumber: null, batchExpiresAt: null, serials: [] });
  }
  // серийные номера резерва — по строкам передачи, по одному на единицу количества
  for (const l of lines) {
    const serials = lots.serials.filter(s => s.line === l.id).map(s => s.serial);
    if (!serials.length) continue;
    let cursor = 0;
    for (const line of out.filter(o => o.orderLineId === l.id)) {
      const units = Math.max(0, Number(dec(line.qty) / 1_000_000n));
      line.serials = serials.slice(cursor, cursor + units);
      cursor += line.serials.length;
    }
  }
  return out;
}

/** Снятие резерва при проведении передачи в переработку: уменьшает резерв на переданное количество,
    сначала беря партию строки передачи. Остаток резерва остаётся на складе заказа */
export async function reduceProcessingReserve(db: Db, transfer: { id: string; basedOnId: string | null }): Promise<void> {
  const doc = transfer;
  if (!doc.basedOnId) return;
  const [order] = await db.select({ type: documents.type, operation: documents.operation }).from(documents).where(eq(documents.id, doc.basedOnId)).limit(1);
  if (!order || order.type !== 'supplier_order' || order.operation !== 'processing') return;
  const lines = (await db.select().from(documentLines).where(eq(documentLines.documentId, doc.id))).filter(l => l.originLineId);
  if (!lines.length) return;
  const serials = await db.select({ lineId: documentLineSerials.documentLineId, serial: documentLineSerials.serial }).from(documentLineSerials).where(eq(documentLineSerials.documentId, doc.id));
  for (const l of lines) await takeFromReserve(db, l.originLineId!, dec(l.qty), l.batchNumber, serials.filter(s => s.lineId === l.id).map(s => s.serial));
}

/** Уменьшение резерва строки заказа: количество, партии (сначала указанная) и номера переводятся из резерва */
async function takeFromReserve(db: Db, orderLineId: string, qty: Dec, batchNumber: string | null, serials: string[]): Promise<void> {
  const [row] = await db.select().from(stockReservations).where(eq(stockReservations.documentLineId, orderLineId)).limit(1);
  if (!row) return;
  const lots = await db
    .select({ id: stockReservationBatches.id, batchId: stockReservationBatches.batchId, number: stockBatches.number, qty: stockReservationBatches.qty })
    .from(stockReservationBatches)
    .innerJoin(stockBatches, eq(stockBatches.id, stockReservationBatches.batchId))
    .where(eq(stockReservationBatches.reservationId, row.id))
    .orderBy(sql`${stockBatches.expiresAt} asc nulls last`, asc(stockBatches.number));
  // сначала партия самой строки передачи, затем остальные по FEFO
  const ordered = [...lots.filter(b => batchNumber && b.number === batchNumber), ...lots.filter(b => !batchNumber || b.number !== batchNumber)];
  let left = qty;
  for (const b of ordered) {
    if (left <= 0n) break;
    const have = dec(b.qty);
    const take = have < left ? have : left;
    left -= take;
    if (take >= have) await db.delete(stockReservationBatches).where(eq(stockReservationBatches.id, b.id));
    else await db.update(stockReservationBatches).set({ qty: fmt(have - take, 3), updatedAt: new Date() }).where(eq(stockReservationBatches.id, b.id));
  }
  if (serials.length) {
    const serialIds = (await db.select({ id: serialNumbers.id }).from(serialNumbers).where(inArray(serialNumbers.serial, serials))).map(s => s.id);
    if (serialIds.length) await db.delete(stockReservationSerials).where(and(eq(stockReservationSerials.reservationId, row.id), inArray(stockReservationSerials.serialId, serialIds)));
  }
  const have = dec(row.qty);
  const keep = have > qty ? have - qty : 0n;
  if (keep <= 0n) await db.delete(stockReservations).where(eq(stockReservations.id, row.id));
  else await db.update(stockReservations).set({ qty: fmt(keep, 3), updatedAt: new Date() }).where(eq(stockReservations.id, row.id));
}

/** Возврат резерва при отмене проведения передачи: материал вернулся на склад заказа, поэтому резерв
    восстанавливается — пока заказ не отменён и по строке ещё есть что резервировать */
export async function restoreProcessingReserve(db: Db, workspaceId: string, transfer: { id: string; basedOnId: string | null }): Promise<void> {
  const doc = transfer;
  if (!doc.basedOnId) return;
  const [order] = await db.select().from(documents).where(eq(documents.id, doc.basedOnId)).limit(1);
  if (!order || order.type !== 'supplier_order' || order.operation !== 'processing' || order.status !== 'posted' || !order.warehouseId) return;
  const warehouseId = order.warehouseId;
  const lines = (await db.select().from(documentLines).where(eq(documentLines.documentId, doc.id))).filter(l => l.originLineId);
  if (!lines.length) return;
  const orderLines = new Map((await db.select().from(documentLines).where(eq(documentLines.documentId, order.id))).map(l => [l.id, l]));
  const orderLineIds = [...orderLines.keys()];
  const [reserved, transferred, props, serials] = await Promise.all([
    reservedByLine(db, order.id),
    transferredByLine(db, orderLineIds),
    db
      .select({ id: products.id, kind: products.kind, trackBatches: products.trackBatches, trackSerials: products.trackSerials })
      .from(products)
      .where(inArray(products.id, [...new Set([...orderLines.values()].map(l => l.productId))])),
    db.select({ lineId: documentLineSerials.documentLineId, serial: documentLineSerials.serial }).from(documentLineSerials).where(eq(documentLineSerials.documentId, doc.id)),
  ]);
  const productOf = new Map(props.map(p => [p.id, p]));
  const serialsOfLine = new Map<string, string[]>();
  for (const s of serials) if (s.lineId) serialsOfLine.set(s.lineId, [...(serialsOfLine.get(s.lineId) ?? []), s.serial]);
  // свободный остаток склада заказа: резерв возвращается только в его пределах
  const free = await lockFreeStock(db, workspaceId, [...orderLines.values()].map(l => ({ warehouseId, productId: l.productId })));
  for (const line of lines) {
    const orderLine = orderLines.get(line.originLineId!);
    const p = orderLine ? productOf.get(orderLine.productId) : undefined;
    if (!orderLine || !p || p.kind !== 'goods') continue;
    const rest = dec(orderLine.qty) - (transferred.get(orderLine.id) ?? 0n) - (reserved.get(orderLine.id) ?? 0n);
    const avail = free.get(key(warehouseId, orderLine.productId))?.free ?? 0n;
    if (rest <= 0n || avail <= 0n) continue;
    const want = dec(line.qty) < rest ? dec(line.qty) : rest;
    // партия строки передачи: номер ищется на складе заказа; партия снова удерживается именно она
    const batch = p.trackBatches && line.batchNumber
      ? (await db.select({ id: stockBatches.id }).from(stockBatches).where(and(eq(stockBatches.warehouseId, warehouseId), eq(stockBatches.productId, orderLine.productId), eq(stockBatches.number, line.batchNumber))).limit(1))[0]
      : undefined;
    const portions = p.trackBatches ? (batch ? [{ batchId: batch.id, qty: want }] : []) : undefined;
    await addReservation(
      db,
      workspaceId,
      order.id,
      // номера возвращаются отдельно — те, что уехали с передачей, а не первые свободные
      { lineId: orderLine.id, productId: orderLine.productId, qty: orderLine.qty, trackBatches: p.trackBatches === true, trackSerials: false },
      warehouseId,
      want < avail ? want : avail,
      portions,
    );
    // номера, уехавшие с передачей, снова удерживаются резервом именно эти
    const texts = serialsOfLine.get(line.id) ?? [];
    if (p.trackSerials && texts.length) {
      const [row] = await db.select({ id: stockReservations.id }).from(stockReservations).where(eq(stockReservations.documentLineId, orderLine.id)).limit(1);
      const ids = row ? (await db.select({ id: serialNumbers.id }).from(serialNumbers).where(inArray(serialNumbers.serial, texts))).map(s => s.id) : [];
      if (row && ids.length) await db.insert(stockReservationSerials).values(ids.map(serialId => ({ workspaceId, reservationId: row.id, serialId }))).onConflictDoNothing();
    }
  }
}

/* ---------------- хуки перемещения ---------------- */

const previousTransferHook = DOCUMENT_HOOKS.stock_transfer;

DOCUMENT_HOOKS.stock_transfer = {
  ...previousTransferHook,
  afterPost: async (db, ctx, doc, lines) => {
    await previousTransferHook?.afterPost?.(db, ctx, doc, lines);
    await reduceProcessingReserve(db, doc);
  },
  afterUnpost: async (db, ctx, doc, lines) => {
    await previousTransferHook?.afterUnpost?.(db, ctx, doc, lines);
    await restoreProcessingReserve(db, ctx.workspaceId, doc);
  },
};
