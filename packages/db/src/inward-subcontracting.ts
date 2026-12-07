/* Давальческое сырьё: полный цикл (задача 1386).

   Заказ давальца — самостоятельная запись (не документ): давалец, договор, склад и строки сырья/выпуска.
   Сырьё учитывается на забалансе `customer_stock_balances` по ключу (склад, товар, давалец, без заказа),
   а детализация — партии, серийные номера, строка заказа и вид движения — в журнале `inward_stock_moves`.
   Виды движения делятся на физические (receipt +, consume/return −) и резервные (reserve +, release_reserve −):
   свободный остаток партии/номера = физический остаток − резерв. Остаток блокируется строкой
   `customer_stock_balances` (FOR UPDATE) в порядке ключей, поэтому параллельные операции не уводят его в минус
   и не резервируют одно и то же дважды.

   Правила — docs/architecture/production-processing.md, раздел «Заказ давальца (задача 1386)». */
import { and, asc, desc, eq, ilike, inArray, like, notInArray, or, sql } from 'drizzle-orm';
import { dec, fmt, type Dec } from '@erp/shared';
import type { Db } from './client';
import { applyCustomerStockDeltas } from './customer-stock';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  companies,
  contracts,
  customerStockBalances,
  inwardStockBatches,
  inwardStockMoves,
  inwardStockSerials,
  inwardSubcontractLines,
  inwardSubcontractOrders,
  products,
  warehouses,
  type InwardLineKind,
  type InwardMoveKind,
  type InwardOrderStatus,
} from './schema';

export interface InwardOrderCtx {
  workspaceId: string;
  memberId: string | null;
}

export interface InwardOrderLineInput {
  id?: string;
  kind: InwardLineKind;
  productId: string;
  qty: string;
  comment?: string;
  sortOrder?: number;
}

export interface InwardOrderInput {
  id?: string;
  number?: string;
  date?: string;
  companyId: string;
  contractId?: string | null;
  warehouseId: string;
  plannedFrom?: string | null;
  plannedTo?: string | null;
  comment?: string;
  lines: InwardOrderLineInput[];
}

const today = () => new Date().toISOString().slice(0, 10);
const PHYSICAL: InwardMoveKind[] = ['receipt', 'consume', 'return_unused', 'return_defect'];
const UNIT = 1_000_000n;

/* ---------------- проверки и заказ ---------------- */

async function companyOf(db: Db, workspaceId: string, id: string) {
  const [row] = await db.select({ id: companies.id, name: companies.name }).from(companies).where(and(eq(companies.workspaceId, workspaceId), eq(companies.id, id))).limit(1);
  if (!row) throw new DomainError(422, 'invalid_reference', 'The customer does not exist');
  return row;
}

async function warehouseOf(db: Db, workspaceId: string, id: string) {
  const [row] = await db.select({ id: warehouses.id, name: warehouses.name }).from(warehouses).where(and(eq(warehouses.workspaceId, workspaceId), eq(warehouses.id, id))).limit(1);
  if (!row) throw new DomainError(422, 'warehouse_required', 'Select a warehouse');
  return row;
}

async function assertContract(db: Db, workspaceId: string, id: string) {
  const [row] = await db.select({ id: contracts.id, companyId: contracts.companyId }).from(contracts).where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, id))).limit(1);
  if (!row) throw new DomainError(422, 'invalid_reference', 'The contract does not exist');
  return row;
}

async function orderOf(db: Db, workspaceId: string, id: string) {
  const [row] = await db.select().from(inwardSubcontractOrders).where(and(eq(inwardSubcontractOrders.workspaceId, workspaceId), eq(inwardSubcontractOrders.id, id))).limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'Subcontract order not found');
  return row;
}

/** Номер заказа по порядку: «ДС-2026-00001» */
async function nextNumber(db: Db, workspaceId: string, date: string): Promise<string> {
  const year = date.slice(0, 4);
  const [row] = await db
    .select({ max: sql<string | null>`max(${inwardSubcontractOrders.number})` })
    .from(inwardSubcontractOrders)
    .where(and(eq(inwardSubcontractOrders.workspaceId, workspaceId), like(inwardSubcontractOrders.number, `ДС-${year}-%`)));
  const last = row?.max ? Number(row.max.slice(-5)) : 0;
  return `ДС-${year}-${String((Number.isFinite(last) ? last : 0) + 1).padStart(5, '0')}`;
}

const STATUS_TRANSITIONS: Record<InwardOrderStatus, InwardOrderStatus[]> = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

function assertStatus(order: { status: InwardOrderStatus }, allowed: InwardOrderStatus[]) {
  if (!allowed.includes(order.status)) throw new DomainError(422, 'invalid_status', `The order status “${order.status}” does not allow this operation`);
}

/* ---------------- CRUD ---------------- */

/** Строки заказа с реквизитами товара */
async function orderLines(db: Db, workspaceId: string, orderId: string) {
  return db
    .select({
      id: inwardSubcontractLines.id,
      kind: inwardSubcontractLines.kind,
      productId: inwardSubcontractLines.productId,
      qty: inwardSubcontractLines.qty,
      comment: inwardSubcontractLines.comment,
      sortOrder: inwardSubcontractLines.sortOrder,
      name: products.name,
      sku: products.sku,
      unitCode: products.unitCode,
      kindOfProduct: products.kind,
      trackBatches: products.trackBatches,
      trackSerials: products.trackSerials,
    })
    .from(inwardSubcontractLines)
    .innerJoin(products, and(eq(products.workspaceId, inwardSubcontractLines.workspaceId), eq(products.id, inwardSubcontractLines.productId)))
    .where(and(eq(inwardSubcontractLines.workspaceId, workspaceId), eq(inwardSubcontractLines.orderId, orderId)))
    .orderBy(asc(inwardSubcontractLines.kind), asc(inwardSubcontractLines.sortOrder), asc(inwardSubcontractLines.createdAt));
}

type OrderLine = Awaited<ReturnType<typeof orderLines>>[number];

/** Журнал заказов давальца */
export async function listInwardOrders(
  db: Db,
  workspaceId: string,
  params: { status?: string; companyId?: string; from?: string; to?: string; q?: string; limit: number; offset: number },
) {
  const conds = [
    eq(inwardSubcontractOrders.workspaceId, workspaceId),
    sql`${inwardSubcontractOrders.archivedAt} is null`,
    params.status ? eq(inwardSubcontractOrders.status, params.status as InwardOrderStatus) : undefined,
    params.companyId ? eq(inwardSubcontractOrders.companyId, params.companyId) : undefined,
    params.from ? sql`${inwardSubcontractOrders.date} >= ${params.from}` : undefined,
    params.to ? sql`${inwardSubcontractOrders.date} <= ${params.to}` : undefined,
    params.q
      ? or(ilike(inwardSubcontractOrders.number, `%${params.q}%`), ilike(inwardSubcontractOrders.comment, `%${params.q}%`), ilike(companies.name, `%${params.q}%`), ilike(warehouses.name, `%${params.q}%`))
      : undefined,
  ];
  const rows = await db
    .select({
      id: inwardSubcontractOrders.id,
      number: inwardSubcontractOrders.number,
      date: inwardSubcontractOrders.date,
      status: inwardSubcontractOrders.status,
      companyId: inwardSubcontractOrders.companyId,
      companyName: companies.name,
      contractId: inwardSubcontractOrders.contractId,
      contractNumber: contracts.number,
      warehouseId: inwardSubcontractOrders.warehouseId,
      warehouseName: warehouses.name,
      plannedFrom: inwardSubcontractOrders.plannedFrom,
      plannedTo: inwardSubcontractOrders.plannedTo,
      comment: inwardSubcontractOrders.comment,
      createdAt: inwardSubcontractOrders.createdAt,
    })
    .from(inwardSubcontractOrders)
    .innerJoin(companies, and(eq(companies.workspaceId, inwardSubcontractOrders.workspaceId), eq(companies.id, inwardSubcontractOrders.companyId)))
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, inwardSubcontractOrders.workspaceId), eq(warehouses.id, inwardSubcontractOrders.warehouseId)))
    .leftJoin(contracts, and(eq(contracts.workspaceId, inwardSubcontractOrders.workspaceId), eq(contracts.id, inwardSubcontractOrders.contractId)))
    .where(and(...conds))
    .orderBy(desc(inwardSubcontractOrders.date), desc(inwardSubcontractOrders.createdAt))
    .limit(params.limit)
    .offset(params.offset);
  const ids = rows.map(r => r.id);
  const lines = ids.length
    ? await db
        .select({ orderId: inwardSubcontractLines.orderId, kind: inwardSubcontractLines.kind, qty: inwardSubcontractLines.qty })
        .from(inwardSubcontractLines)
        .where(and(eq(inwardSubcontractLines.workspaceId, workspaceId), inArray(inwardSubcontractLines.orderId, ids)))
    : [];
  const [count] = await db
    .select({ n: sql<number>`count(*)` })
    .from(inwardSubcontractOrders)
    .innerJoin(companies, and(eq(companies.workspaceId, inwardSubcontractOrders.workspaceId), eq(companies.id, inwardSubcontractOrders.companyId)))
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, inwardSubcontractOrders.workspaceId), eq(warehouses.id, inwardSubcontractOrders.warehouseId)))
    .where(and(...conds));
  return {
    items: rows.map(r => {
      const own = lines.filter(l => l.orderId === r.id);
      const materials = own.filter(l => l.kind === 'material');
      return {
        ...r,
        lineCount: own.length,
        materialCount: materials.length,
        productCount: own.length - materials.length,
        plannedQty: fmt(materials.reduce((s, l) => s + dec(l.qty), 0n), 3),
      };
    }),
    total: Number(count?.n ?? 0),
  };
}

/** Заказ давальца: шапка, строки с остатками и журнал движений */
export async function inwardOrderDetail(db: Db, workspaceId: string, id: string) {
  const order = await orderOf(db, workspaceId, id);
  const [company, warehouse, contract, lines, movementRows] = await Promise.all([
    companyOf(db, workspaceId, order.companyId),
    warehouseOf(db, workspaceId, order.warehouseId),
    order.contractId ? db.select({ number: contracts.number }).from(contracts).where(and(eq(contracts.workspaceId, workspaceId), eq(contracts.id, order.contractId))).limit(1) : Promise.resolve([]),
    orderLines(db, workspaceId, id),
    movementRowsOf(db, workspaceId, id),
  ]);
  const [sets, lots] = await Promise.all([sumsByLine(db, workspaceId, id), lotsByLine(db, workspaceId, id)]);
  return {
    ...order,
    companyName: company.name,
    warehouseName: warehouse.name,
    contractNumber: contract[0]?.number ?? null,
    lines: lines.map(l => withSums(l, sets.get(l.id), lots)),
    movements: movementRows,
  };
}

/** Заказ без журнала — для ответов на действия */
export async function inwardOrderState(db: Db, workspaceId: string, id: string) {
  const order = await orderOf(db, workspaceId, id);
  const [lines, sets, lots, movements] = await Promise.all([orderLines(db, workspaceId, id), sumsByLine(db, workspaceId, id), lotsByLine(db, workspaceId, id), movementRowsOf(db, workspaceId, id)]);
  return { ...order, lines: lines.map(l => withSums(l, sets.get(l.id), lots)), movements };
}

/** Создание заказа давальца: черновик со строками сырья и выпуска */
export async function createInwardOrder(db: Db, ctx: InwardOrderCtx, input: InwardOrderInput): Promise<string> {
  if (!input.companyId) throw new DomainError(422, 'counterparty_required', 'Select the customer who owns the materials');
  if (!input.lines?.length) throw new DomainError(422, 'no_lines', 'Add at least one material line');
  await companyOf(db, ctx.workspaceId, input.companyId);
  await warehouseOf(db, ctx.workspaceId, input.warehouseId);
  if (input.contractId) {
    const c = await assertContract(db, ctx.workspaceId, input.contractId);
    if (c.companyId !== input.companyId) throw new DomainError(422, 'invalid_reference', 'The contract belongs to another customer');
  }
  if (!input.lines.some(l => l.kind === 'material')) throw new DomainError(422, 'no_lines', 'Add at least one material line');
  const date = input.date ?? today();
  const number = input.number?.trim() || (await nextNumber(db, ctx.workspaceId, date));
  const [order] = await db
    .insert(inwardSubcontractOrders)
    .values({
      workspaceId: ctx.workspaceId,
      number,
      date,
      companyId: input.companyId,
      contractId: input.contractId ?? null,
      warehouseId: input.warehouseId,
      plannedFrom: input.plannedFrom ?? null,
      plannedTo: input.plannedTo ?? null,
      comment: input.comment?.trim() ?? '',
    })
    .returning({ id: inwardSubcontractOrders.id });
  await writeLines(db, ctx.workspaceId, order!.id, input.lines);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.created', entity: 'inward_subcontract_order', recordId: order!.id, actorId: ctx.memberId, payload: { number } });
  return order!.id;
}

/** Перезапись строк заказа: черновик правится целиком, у подтверждённого — только количество сырья (без движений) */
async function writeLines(db: Db, workspaceId: string, orderId: string, lines: InwardOrderLineInput[]) {
  const ids = lines.map(l => l.id).filter((x): x is string => !!x);
  if (lines.some(l => !l.productId) || lines.some(l => dec(l.qty) <= 0n)) throw new DomainError(422, 'invalid_quantity', 'Every line needs a product and a positive quantity');
  const props = await db
    .select({ id: products.id, kind: products.kind, name: products.name })
    .from(products)
    .where(and(eq(products.workspaceId, workspaceId), inArray(products.id, [...new Set(lines.map(l => l.productId))])));
  const byId = new Map(props.map(p => [p.id, p]));
  for (const l of lines) {
    const p = byId.get(l.productId);
    if (!p) throw new DomainError(422, 'invalid_reference', 'The product does not exist');
    if (p.kind !== 'goods') throw new DomainError(422, 'service_line_only', `“${p.name}” is not a stock item`);
  }
  await db.delete(inwardSubcontractLines).where(and(eq(inwardSubcontractLines.workspaceId, workspaceId), eq(inwardSubcontractLines.orderId, orderId), ids.length ? notInArray(inwardSubcontractLines.id, ids) : undefined));
  for (const [n, l] of lines.entries()) {
    if (l.id) {
      await db
        .update(inwardSubcontractLines)
        .set({ kind: l.kind, productId: l.productId, qty: fmt(dec(l.qty), 3), comment: l.comment?.trim() ?? '', sortOrder: l.sortOrder ?? n, updatedAt: new Date() })
        .where(and(eq(inwardSubcontractLines.workspaceId, workspaceId), eq(inwardSubcontractLines.orderId, orderId), eq(inwardSubcontractLines.id, l.id)));
    } else {
      await db.insert(inwardSubcontractLines).values({ workspaceId, orderId, kind: l.kind, productId: l.productId, qty: fmt(dec(l.qty), 3), comment: l.comment?.trim() ?? '', sortOrder: l.sortOrder ?? n });
    }
  }
}

/** Правка заказа: шапка — черновик и подтверждённый, строки — только черновик, если по строкам уже есть движения */
export async function updateInwardOrder(db: Db, ctx: InwardOrderCtx, id: string, input: Partial<InwardOrderInput>): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, id);
  assertStatus(order, ['draft', 'confirmed']);
  if (input.companyId) await companyOf(db, ctx.workspaceId, input.companyId);
  if (input.warehouseId) await warehouseOf(db, ctx.workspaceId, input.warehouseId);
  if (input.contractId) await assertContract(db, ctx.workspaceId, input.contractId);
  if (input.lines) {
    if (order.status !== 'draft') {
      const [moved] = await db
        .select({ n: sql<number>`count(*)` })
        .from(inwardStockMoves)
        .where(and(eq(inwardStockMoves.workspaceId, ctx.workspaceId), eq(inwardStockMoves.orderId, id)));
      if (Number(moved?.n ?? 0) > 0) throw new DomainError(422, 'invalid_status', 'The order already has stock movements: lines cannot be changed');
      if (!input.lines.some(l => l.kind === 'material')) throw new DomainError(422, 'no_lines', 'Add at least one material line');
    }
    await writeLines(db, ctx.workspaceId, id, input.lines);
  }
  await db
    .update(inwardSubcontractOrders)
    .set({
      ...(input.companyId ? { companyId: input.companyId } : {}),
      ...(input.warehouseId ? { warehouseId: input.warehouseId } : {}),
      ...(input.contractId !== undefined ? { contractId: input.contractId ?? null } : {}),
      ...(input.date ? { date: input.date } : {}),
      ...(input.number !== undefined && input.number.trim() ? { number: input.number.trim() } : {}),
      ...(input.plannedFrom !== undefined ? { plannedFrom: input.plannedFrom ?? null } : {}),
      ...(input.plannedTo !== undefined ? { plannedTo: input.plannedTo ?? null } : {}),
      ...(input.comment !== undefined ? { comment: input.comment.trim() } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(inwardSubcontractOrders.workspaceId, ctx.workspaceId), eq(inwardSubcontractOrders.id, id)));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.updated', entity: 'inward_subcontract_order', recordId: id, actorId: ctx.memberId, payload: {} });
}

/** Удаление заказа: только без движений и резервов */
export async function deleteInwardOrder(db: Db, ctx: InwardOrderCtx, id: string): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, id);
  const [moved] = await db
    .select({ n: sql<number>`count(*)` })
    .from(inwardStockMoves)
    .where(and(eq(inwardStockMoves.workspaceId, ctx.workspaceId), eq(inwardStockMoves.orderId, id)));
  if (Number(moved?.n ?? 0) > 0 || order.status === 'completed') throw new DomainError(422, 'inward_order_has_moves', 'The order has stock movements or is completed: it cannot be deleted');
  await db.delete(inwardSubcontractOrders).where(and(eq(inwardSubcontractOrders.workspaceId, ctx.workspaceId), eq(inwardSubcontractOrders.id, id)));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.deleted', entity: 'inward_subcontract_order', recordId: id, actorId: ctx.memberId, payload: {} });
}

/** Смена статуса заказа: подтверждение, начало работы, завершение, отмена */
export async function setInwardOrderStatus(db: Db, ctx: InwardOrderCtx, id: string, status: InwardOrderStatus): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, id);
  if (!STATUS_TRANSITIONS[order.status].includes(status)) throw new DomainError(422, 'invalid_status', `Cannot move the order from “${order.status}” to “${status}”`);
  const sums = await totalsOf(db, ctx.workspaceId, id);
  if (status === 'completed' && sums.reserved > 0n) throw new DomainError(422, 'inward_reserve_outstanding', 'Release the reserved materials before completing the order');
  if (status === 'cancelled') await releaseAllReserves(db, ctx, order, today(), 'order cancelled');
  await db.update(inwardSubcontractOrders).set({ status, updatedAt: new Date() }).where(and(eq(inwardSubcontractOrders.workspaceId, ctx.workspaceId), eq(inwardSubcontractOrders.id, id)));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.status', entity: 'inward_subcontract_order', recordId: id, actorId: ctx.memberId, payload: { status } });
}

/* ---------------- остатки и партии ---------------- */

interface Sums {
  received: Dec;
  consumed: Dec;
  returnedUnused: Dec;
  returnedDefect: Dec;
  reserved: Dec;
}

const zero = (): Sums => ({ received: 0n, consumed: 0n, returnedUnused: 0n, returnedDefect: 0n, reserved: 0n });

const onHandOf = (s: Sums) => s.received - s.consumed - s.returnedUnused - s.returnedDefect;

/** Итоги по строкам заказа: приход, списание, возвраты и резерв */
async function sumsByLine(db: Db, workspaceId: string, orderId: string): Promise<Map<string, Sums>> {
  const rows = await db
    .select({
      lineId: inwardStockMoves.lineId,
      received: sql<string>`coalesce(sum(case when ${inwardStockMoves.moveKind} = 'receipt' then ${inwardStockMoves.qty} else 0 end), 0)`,
      consumed: sql<string>`coalesce(-sum(case when ${inwardStockMoves.moveKind} = 'consume' then ${inwardStockMoves.qty} else 0 end), 0)`,
      returnedUnused: sql<string>`coalesce(-sum(case when ${inwardStockMoves.moveKind} = 'return_unused' then ${inwardStockMoves.qty} else 0 end), 0)`,
      returnedDefect: sql<string>`coalesce(-sum(case when ${inwardStockMoves.moveKind} = 'return_defect' then ${inwardStockMoves.qty} else 0 end), 0)`,
      reserved: sql<string>`coalesce(sum(case when ${inwardStockMoves.moveKind} in ('reserve','release_reserve') then ${inwardStockMoves.qty} else 0 end), 0)`,
    })
    .from(inwardStockMoves)
    .where(and(eq(inwardStockMoves.workspaceId, workspaceId), eq(inwardStockMoves.orderId, orderId)))
    .groupBy(inwardStockMoves.lineId);
  return new Map(
    rows
      .filter(r => !!r.lineId)
      .map(r => [
        r.lineId!,
        {
          received: dec(r.received),
          consumed: dec(r.consumed),
          returnedUnused: dec(r.returnedUnused),
          returnedDefect: dec(r.returnedDefect),
          reserved: dec(r.reserved),
        },
      ]),
  );
}

/** Итоги по заказу целиком */
async function totalsOf(db: Db, workspaceId: string, orderId: string): Promise<Sums> {
  const [row] = await db
    .select({
      received: sql<string>`coalesce(sum(case when ${inwardStockMoves.moveKind} = 'receipt' then ${inwardStockMoves.qty} else 0 end), 0)`,
      consumed: sql<string>`coalesce(-sum(case when ${inwardStockMoves.moveKind} = 'consume' then ${inwardStockMoves.qty} else 0 end), 0)`,
      returnedUnused: sql<string>`coalesce(-sum(case when ${inwardStockMoves.moveKind} = 'return_unused' then ${inwardStockMoves.qty} else 0 end), 0)`,
      returnedDefect: sql<string>`coalesce(-sum(case when ${inwardStockMoves.moveKind} = 'return_defect' then ${inwardStockMoves.qty} else 0 end), 0)`,
      reserved: sql<string>`coalesce(sum(case when ${inwardStockMoves.moveKind} in ('reserve','release_reserve') then ${inwardStockMoves.qty} else 0 end), 0)`,
    })
    .from(inwardStockMoves)
    .where(and(eq(inwardStockMoves.workspaceId, workspaceId), eq(inwardStockMoves.orderId, orderId)));
  return {
    received: dec(row?.received ?? '0'),
    consumed: dec(row?.consumed ?? '0'),
    returnedUnused: dec(row?.returnedUnused ?? '0'),
    returnedDefect: dec(row?.returnedDefect ?? '0'),
    reserved: dec(row?.reserved ?? '0'),
  };
}

interface LotState {
  batchId: string | null;
  serialId: string | null;
  onHand: Dec;
  reserved: Dec;
}

async function lotsMeta(db: Db, workspaceId: string, orderId: string) {
  const batches = await db
    .select({ id: inwardStockBatches.id, number: inwardStockBatches.number, expiresAt: inwardStockBatches.expiresAt })
    .from(inwardStockBatches)
    .where(and(eq(inwardStockBatches.workspaceId, workspaceId), eq(inwardStockBatches.orderId, orderId)))
    .orderBy(sql`${inwardStockBatches.expiresAt} asc nulls last`, asc(inwardStockBatches.number));
  const serials = await db
    .select({ id: inwardStockSerials.id, serial: inwardStockSerials.serial, batchId: inwardStockSerials.batchId })
    .from(inwardStockSerials)
    .where(and(eq(inwardStockSerials.workspaceId, workspaceId), eq(inwardStockSerials.orderId, orderId)))
    .orderBy(asc(inwardStockSerials.serial));
  return { batches: new Map(batches.map(b => [b.id, b])), serials: new Map(serials.map(s => [s.id, s])) };
}

/** FEFO: партия с ближайшим сроком годности, без срока — в конце; номера — по тексту */
function sortLots(lots: LotState[], meta: Awaited<ReturnType<typeof lotsMeta>>): LotState[] {
  const rank = (l: LotState) => {
    const b = l.batchId ? meta.batches.get(l.batchId) : undefined;
    return b?.expiresAt ? `${b.expiresAt}|${b.number}` : `9999-12-31|${b?.number ?? ''}`;
  };
  const serialRank = (l: LotState) => (l.serialId ? (meta.serials.get(l.serialId)?.serial ?? '') : '');
  return [...lots].sort((a, b) => rank(a).localeCompare(rank(b)) || serialRank(a).localeCompare(serialRank(b)) || (a.batchId ?? '').localeCompare(b.batchId ?? '') || (a.serialId ?? '').localeCompare(b.serialId ?? ''));
}

/** Детализация по строкам: партии и серийные номера с остатком, резервом и свободным количеством */
async function lotsByLine(db: Db, workspaceId: string, orderId: string): Promise<{ lots: Map<string, LotState[]>; meta: Awaited<ReturnType<typeof lotsMeta>> }> {
  const rows = await db
    .select({
      lineId: inwardStockMoves.lineId,
      batchId: inwardStockMoves.batchId,
      serialId: inwardStockMoves.serialId,
      onHand: sql<string>`coalesce(sum(case when ${inwardStockMoves.moveKind} in ('receipt','consume','return_unused','return_defect') then ${inwardStockMoves.qty} else 0 end), 0)`,
      reserved: sql<string>`coalesce(sum(case when ${inwardStockMoves.moveKind} in ('reserve','release_reserve') then ${inwardStockMoves.qty} else 0 end), 0)`,
    })
    .from(inwardStockMoves)
    .where(and(eq(inwardStockMoves.workspaceId, workspaceId), eq(inwardStockMoves.orderId, orderId)))
    .groupBy(inwardStockMoves.lineId, inwardStockMoves.batchId, inwardStockMoves.serialId);
  const meta = await lotsMeta(db, workspaceId, orderId);
  const lots = new Map<string, LotState[]>();
  for (const r of rows) {
    if (!r.lineId) continue;
    const lot = { batchId: r.batchId, serialId: r.serialId, onHand: dec(r.onHand), reserved: dec(r.reserved) };
    if (lot.onHand === 0n && lot.reserved === 0n) continue;
    lots.set(r.lineId, [...(lots.get(r.lineId) ?? []), lot]);
  }
  for (const [lineId, list] of lots) lots.set(lineId, sortLots(list, meta));
  return { lots, meta };
}

/** Строка заказа с посчитанными остатками и детализацией партий/номеров */
function withSums(l: OrderLine, sums: Sums | undefined, data: { lots: Map<string, LotState[]>; meta: Awaited<ReturnType<typeof lotsMeta>> }) {
  const s = sums ?? zero();
  const onHand = onHandOf(s);
  const list = data.lots.get(l.id) ?? [];
  const batches = new Map<string, { batchId: string; number: string; expiresAt: string | null; onHand: Dec; reserved: Dec }>();
  const serials: { serialId: string; serial: string; batchNumber: string | null; onHand: Dec; reserved: Dec }[] = [];
  for (const lot of list) {
    if (lot.batchId) {
      const b = data.meta.batches.get(lot.batchId);
      const cur = batches.get(lot.batchId) ?? { batchId: lot.batchId, number: b?.number ?? '', expiresAt: b?.expiresAt ?? null, onHand: 0n, reserved: 0n };
      cur.onHand += lot.onHand;
      cur.reserved += lot.reserved;
      batches.set(lot.batchId, cur);
    }
    if (lot.serialId) {
      const sr = data.meta.serials.get(lot.serialId);
      serials.push({ serialId: lot.serialId, serial: sr?.serial ?? '', batchNumber: sr?.batchId ? (data.meta.batches.get(sr.batchId)?.number ?? null) : null, onHand: lot.onHand, reserved: lot.reserved });
    }
  }
  return {
    ...l,
    qty: fmt(dec(l.qty), 3),
    received: fmt(s.received, 3),
    consumed: fmt(s.consumed, 3),
    returnedUnused: fmt(s.returnedUnused, 3),
    returnedDefect: fmt(s.returnedDefect, 3),
    reserved: fmt(s.reserved, 3),
    onHand: fmt(onHand, 3),
    available: fmt(onHand - s.reserved > 0n ? onHand - s.reserved : 0n, 3),
    trackBatches: l.trackBatches === true,
    trackSerials: l.trackSerials === true,
    batches: [...batches.values()]
      .sort((a, b) => `${a.expiresAt ?? '9999-12-31'}|${a.number}`.localeCompare(`${b.expiresAt ?? '9999-12-31'}|${b.number}`))
      .map(b => ({ ...b, onHand: fmt(b.onHand, 3), reserved: fmt(b.reserved, 3), available: fmt(b.onHand - b.reserved > 0n ? b.onHand - b.reserved : 0n, 3) })),
    serials: serials.map(s => ({ ...s, onHand: fmt(s.onHand, 3), reserved: fmt(s.reserved, 3), available: fmt(s.onHand - s.reserved > 0n ? s.onHand - s.reserved : 0n, 3) })),
  };
}

/** Журнал движений заказа (без служебных полей) */
async function movementRowsOf(db: Db, workspaceId: string, orderId: string) {
  const meta = await lotsMeta(db, workspaceId, orderId);
  const rows = await db
    .select()
    .from(inwardStockMoves)
    .where(and(eq(inwardStockMoves.workspaceId, workspaceId), eq(inwardStockMoves.orderId, orderId)))
    .orderBy(asc(inwardStockMoves.seq));
  return rows.map(r => ({
    ...r,
    qty: fmt(dec(r.qty), 3),
    batchNumber: r.batchId ? (meta.batches.get(r.batchId)?.number ?? null) : null,
    serial: r.serialId ? (meta.serials.get(r.serialId)?.serial ?? null) : null,
  }));
}

/* ---------------- движения ---------------- */

interface MoveInput {
  line: OrderLine;
  warehouseId: string;
  ownerCompanyId: string;
  batchId: string | null;
  serialId: string | null;
  kind: InwardMoveKind;
  qty: Dec;
  reason?: string;
}

async function insertMoves(db: Db, workspaceId: string, orderId: string, movedAt: string, rows: MoveInput[]): Promise<void> {
  if (!rows.length) return;
  await db.insert(inwardStockMoves).values(
    rows.map(r => ({
      workspaceId,
      orderId,
      lineId: r.line.id,
      warehouseId: r.warehouseId,
      productId: r.line.productId,
      ownerCompanyId: r.ownerCompanyId,
      batchId: r.batchId,
      serialId: r.serialId,
      moveKind: r.kind,
      qty: fmt(r.qty, 3),
      reason: r.reason ?? '',
      movedAt,
    })),
  );
}

/** Физические движения меняют остаток на забалансе; резервные — только свободный остаток */
async function applyBalance(db: Db, workspaceId: string, moves: MoveInput[]): Promise<void> {
  const physical = moves.filter(m => PHYSICAL.includes(m.kind));
  if (!physical.length) return;
  await applyCustomerStockDeltas(
    db,
    workspaceId,
    physical.map(m => ({ warehouseId: m.warehouseId, productId: m.line.productId, ownerCompanyId: m.ownerCompanyId, processingOrderId: null, qty: m.qty })),
  );
}

/** Блокировка остатков заказа перед чтением партий: резервные движения количество не меняют,
    поэтому без явной блокировки два параллельных резерва могли бы взять одну и ту же партию дважды. */
async function lockOrderBalances(db: Db, workspaceId: string, order: { warehouseId: string; companyId: string }, lines: OrderLine[]): Promise<void> {
  await applyCustomerStockDeltas(
    db,
    workspaceId,
    lines.map(l => ({ warehouseId: order.warehouseId, productId: l.productId, ownerCompanyId: order.companyId, processingOrderId: null, qty: 0n })),
  );
}

/** Запись движений и остатка одной пачкой: сначала журнал, потом количество (одна транзакция запроса) */
async function writeMoves(db: Db, workspaceId: string, orderId: string, movedAt: string, moves: MoveInput[]): Promise<void> {
  await insertMoves(db, workspaceId, orderId, movedAt, moves);
  await applyBalance(db, workspaceId, moves);
}

interface Portion {
  batchId: string | null;
  serialId: string | null;
  qty: Dec;
  /** Сколько из этого количества было зарезервировано: снимается release_reserve */
  release: Dec;
}

export interface InwardReceiptLine {
  lineId: string;
  qty: string;
  batchNumber?: string | null;
  producedAt?: string | null;
  expiresAt?: string | null;
  serials?: string[];
}

/** Приёмка давальческого сырья: партия, срок годности и серийные номера */
export async function receiveInwardMaterials(db: Db, ctx: InwardOrderCtx, orderId: string, input: { date?: string; comment?: string; lines: InwardReceiptLine[] }): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, orderId);
  assertStatus(order, ['confirmed', 'in_progress']);
  if (!input.lines?.length) throw new DomainError(422, 'no_lines', 'Add at least one receipt line');
  const lines = new Map((await orderLines(db, ctx.workspaceId, orderId)).filter(l => l.kind === 'material').map(l => [l.id, l]));
  await lockOrderBalances(db, ctx.workspaceId, order, [...lines.values()]);
  const moves: MoveInput[] = [];
  for (const row of input.lines) {
    const line = lines.get(row.lineId);
    if (!line) throw new DomainError(422, 'invalid_reference', 'The receipt line does not belong to this order');
    const qty = dec(row.qty);
    if (qty <= 0n) throw new DomainError(422, 'invalid_quantity', 'The quantity must be greater than zero');
    const batchNumber = row.batchNumber?.trim() ?? '';
    if (line.trackBatches && !batchNumber) throw new DomainError(422, 'inward_batch_required', `Enter the batch number for “${line.name}”`);
    // партия создаётся один раз и пополняется следующими приёмками
    let batchId: string | null = null;
    if (line.trackBatches) {
      const [batch] = await db
        .insert(inwardStockBatches)
        .values({ workspaceId: ctx.workspaceId, orderId, lineId: line.id, warehouseId: order.warehouseId, productId: line.productId, ownerCompanyId: order.companyId, number: batchNumber, producedAt: row.producedAt ?? null, expiresAt: row.expiresAt ?? null })
        .onConflictDoUpdate({ target: [inwardStockBatches.workspaceId, inwardStockBatches.orderId, inwardStockBatches.productId, inwardStockBatches.number], set: { lineId: line.id, expiresAt: row.expiresAt ?? null, producedAt: row.producedAt ?? null, updatedAt: new Date() } })
        .returning({ id: inwardStockBatches.id });
      batchId = batch!.id;
    }
    if (line.trackSerials) {
      if (qty % UNIT !== 0n) throw new DomainError(422, 'invalid_quantity', `“${line.name}” is tracked by serial numbers: the quantity must be a whole number`);
      const serials = (row.serials ?? []).map(s => s.trim()).filter(Boolean);
      const units = Number(qty / UNIT);
      if (serials.length !== units) throw new DomainError(422, 'inward_serials_required', `Enter ${units} serial number(s) for “${line.name}”`);
      if (new Set(serials.map(s => s.toLowerCase())).size !== serials.length) throw new DomainError(422, 'inward_serial_duplicate', 'The same serial number is listed twice');
      const lowerSerials = serials.map(s => s.toLowerCase());
      const existing: { serial: string }[] = [];
      for (let i = 0; i < lowerSerials.length; i += 5000) {
        existing.push(
          ...(await db
            .select({ serial: inwardStockSerials.serial })
            .from(inwardStockSerials)
            .where(and(eq(inwardStockSerials.workspaceId, ctx.workspaceId), eq(inwardStockSerials.productId, line.productId), inArray(sql`lower(${inwardStockSerials.serial})`, lowerSerials.slice(i, i + 5000))))),
        );
      }
      if (existing.length) throw new DomainError(422, 'inward_serial_duplicate', `The serial number(s) ${existing.map(e => e.serial).join(', ')} already exist for this product`);
      const serialRows = serials.map(serial => ({ workspaceId: ctx.workspaceId, orderId, lineId: line.id, batchId, warehouseId: order.warehouseId, productId: line.productId, ownerCompanyId: order.companyId, serial }));
      const created: { id: string }[] = [];
      for (let i = 0; i < serialRows.length; i += 500) {
        created.push(...(await db.insert(inwardStockSerials).values(serialRows.slice(i, i + 500)).returning({ id: inwardStockSerials.id })));
      }
      for (const sr of created) moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId, serialId: sr.id, kind: 'receipt', qty: UNIT });
    } else {
      moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId, serialId: null, kind: 'receipt', qty });
    }
  }
  await writeMoves(db, ctx.workspaceId, orderId, input.date ?? today(), moves);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.receipt', entity: 'inward_subcontract_order', recordId: orderId, actorId: ctx.memberId, payload: { lines: input.lines.length } });
}

export interface InwardReservePortion {
  lineId: string;
  qty?: string;
  batchId?: string | null;
  serialId?: string | null;
}

/** Резерв давальческого сырья под заказ: вручную по партии/номеру или автоматически по FEFO */
export async function reserveInwardMaterials(
  db: Db,
  ctx: InwardOrderCtx,
  orderId: string,
  input: { date?: string; portions?: InwardReservePortion[] } = {},
): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, orderId);
  assertStatus(order, ['confirmed', 'in_progress']);
  const lines = (await orderLines(db, ctx.workspaceId, orderId)).filter(l => l.kind === 'material');
  if (!lines.length) throw new DomainError(422, 'nothing_to_reserve', 'The order has no material lines');
  await lockOrderBalances(db, ctx.workspaceId, order, lines);
  const sums = await sumsByLine(db, ctx.workspaceId, orderId);
  const data = await lotsByLine(db, ctx.workspaceId, orderId);
  const meta = data.meta;
  const moves: MoveInput[] = [];
  // явные порции: manual-режим; без них — весь остаток к резерву по каждой строке, FEFO
  const explicit = input.portions?.length ? input.portions : null;
  const perLine = new Map<string, InwardReservePortion[]>();
  for (const p of explicit ?? []) perLine.set(p.lineId, [...(perLine.get(p.lineId) ?? []), p]);
  for (const line of lines) {
    const s = sums.get(line.id) ?? zero();
    // без явных порций резервируется весь свободный остаток строки (полученное минус уже зарезервированное)
    const free = onHandOf(s) - s.reserved;
    const wanted = explicit ? (perLine.get(line.id) ?? []).reduce((n, p) => n + (p.qty ? dec(p.qty) : 0n), 0n) : free > 0n ? free : 0n;
    if (wanted <= 0n) continue;
    const portions = explicit ? perLine.get(line.id) ?? [] : null;
    const plan = await planFree(line, wanted, data.lots.get(line.id) ?? [], meta, portions);
    for (const p of plan) moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: p.batchId, serialId: p.serialId, kind: 'reserve', qty: p.qty });
  }
  if (!moves.length) throw new DomainError(422, 'nothing_to_reserve', 'There is no free customer stock to reserve');
  await writeMoves(db, ctx.workspaceId, orderId, input.date ?? today(), moves);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.reserve', entity: 'inward_subcontract_order', recordId: orderId, actorId: ctx.memberId, payload: { moves: moves.length } });
}

/** План резерва из свободных остатков (партии FEFO, номера по порядку) */
async function planFree(
  line: OrderLine,
  want: Dec,
  lots: LotState[],
  meta: Awaited<ReturnType<typeof lotsMeta>>,
  portions: InwardReservePortion[] | null,
): Promise<Portion[]> {
  const out: Portion[] = [];
  let left = want;
  if (portions) {
    for (const p of portions) {
      if (left <= 0n) break;
      const requested = p.qty ? dec(p.qty) : 0n;
      if (requested <= 0n) continue;
      const matches = lots.filter(l => (p.serialId ? l.serialId === p.serialId : true) && (p.batchId ? l.batchId === p.batchId : p.serialId ? true : !l.serialId));
      const free = matches.reduce((n, l) => n + (l.onHand - l.reserved > 0n ? l.onHand - l.reserved : 0n), 0n);
      if (free < requested) throw new DomainError(422, 'inward_insufficient_free', `Not enough free stock of “${line.name}” in the selected batch or serial number`);
      let rest = requested;
      for (const lot of sortLots(matches, meta)) {
        if (rest <= 0n) break;
        const avail = lot.onHand - lot.reserved;
        if (avail <= 0n) continue;
        const take = avail < rest ? avail : rest;
        rest -= take;
        left -= take;
        out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release: 0n });
      }
    }
    if (left > 0n) throw new DomainError(422, 'inward_insufficient_free', `Requested quantity of “${line.name}” exceeds the free stock`);
    return out;
  }
  for (const lot of lots) {
    if (left <= 0n) break;
    const avail = lot.onHand - lot.reserved;
    if (avail <= 0n) continue;
    // товар без партионного и серийного учёта — резерв без партии, можно взять любое количество
    if (!line.trackBatches && !line.trackSerials && lot.serialId) continue;
    const take = line.trackSerials && avail > UNIT ? UNIT : avail < left ? avail : left;
    left -= take;
    out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release: 0n });
  }
  if (left > 0n) {
    // остаток без детализации (старое поступление): резервируется как количество без партии
    const generic = lots.filter(l => !l.batchId && !l.serialId).reduce((n, l) => n + (l.onHand - l.reserved > 0n ? l.onHand - l.reserved : 0n), 0n);
    if (generic < left) throw new DomainError(422, 'inward_insufficient_free', `Not enough free customer stock of “${line.name}”`);
    out.push({ batchId: null, serialId: null, qty: left, release: 0n });
  }
  return out;
}

/** План расхода: сначала зарезервированное этой строки (резерв снимается), затем свободный остаток FEFO */
async function planTake(
  line: OrderLine,
  want: Dec,
  lots: LotState[],
  meta: Awaited<ReturnType<typeof lotsMeta>>,
  portions: { batchId?: string | null; serialId?: string | null; qty?: string }[] | null,
): Promise<Portion[]> {
  const out: Portion[] = [];
  let left = want;
  if (portions?.length) {
    for (const p of portions) {
      if (left <= 0n) break;
      const requested = p.qty ? dec(p.qty) : 0n;
      if (requested <= 0n) continue;
      const matches = lots.filter(l => (p.serialId ? l.serialId === p.serialId : true) && (p.batchId ? l.batchId === p.batchId : p.serialId ? true : !l.serialId));
      let rest = requested;
      for (const lot of sortLots(matches, meta)) {
        if (rest <= 0n) break;
        if (lot.onHand <= 0n) continue;
        const take = lot.onHand < rest ? lot.onHand : rest;
        const release = lot.reserved > 0n ? (take < lot.reserved ? take : lot.reserved) : 0n;
        rest -= take;
        left -= take;
        out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release });
      }
      if (rest > 0n) throw new DomainError(422, 'inward_insufficient_stock', `Not enough stock of “${line.name}” in the selected batch or serial number`);
    }
    if (left > 0n) throw new DomainError(422, 'inward_insufficient_stock', `Not enough stock of “${line.name}” in the selected batch or serial number`);
    return out;
  }
  // зарезервированное — первым: оно уже выделено под этот заказ
  for (const lot of lots) {
    if (left <= 0n) break;
    if (lot.reserved <= 0n || lot.onHand <= 0n) continue;
    const take = lot.reserved < left ? lot.reserved : left;
    left -= take;
    out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release: take });
  }
  for (const lot of lots) {
    if (left <= 0n) break;
    const free = lot.onHand - (lot.reserved > 0n ? lot.reserved : 0n);
    if (free <= 0n) continue;
    const take = line.trackSerials && free > UNIT ? UNIT : free < left ? free : left;
    left -= take;
    out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release: 0n });
  }
  if (left > 0n) throw new DomainError(422, 'inward_insufficient_stock', `Not enough customer stock of “${line.name}”`);
  return out;
}

/** Снятие резерва: всё или по строкам/партиям */
export async function releaseInwardReserve(
  db: Db,
  ctx: InwardOrderCtx,
  orderId: string,
  input: { date?: string; lineIds?: string[]; portions?: { lineId: string; batchId?: string | null; serialId?: string | null; qty?: string }[]; all?: boolean } = {},
): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, orderId);
  assertStatus(order, ['confirmed', 'in_progress']);
  const lines = (await orderLines(db, ctx.workspaceId, orderId)).filter(l => l.kind === 'material');
  await lockOrderBalances(db, ctx.workspaceId, order, lines);
  const data = await lotsByLine(db, ctx.workspaceId, orderId);
  const sums = await sumsByLine(db, ctx.workspaceId, orderId);
  const moves: MoveInput[] = [];
  const explicit = input.portions?.length ? input.portions : null;
  for (const line of lines) {
    if (input.lineIds && !input.lineIds.includes(line.id)) continue;
    const s = sums.get(line.id) ?? zero();
    if (s.reserved <= 0n) continue;
    const portions = explicit ? explicit.filter(p => p.lineId === line.id) : null;
    const plan = await planRelease(line, s.reserved, data.lots.get(line.id) ?? [], data.meta, portions);
    for (const p of plan) moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: p.batchId, serialId: p.serialId, kind: 'release_reserve', qty: -p.qty, reason: 'reserve released' });
  }
  if (!moves.length) throw new DomainError(422, 'inward_nothing_reserved', 'The order has no reserved materials');
  await writeMoves(db, ctx.workspaceId, orderId, input.date ?? today(), moves);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.release_reserve', entity: 'inward_subcontract_order', recordId: orderId, actorId: ctx.memberId, payload: { moves: moves.length } });
}

async function planRelease(
  line: OrderLine,
  want: Dec,
  lots: LotState[],
  meta: Awaited<ReturnType<typeof lotsMeta>>,
  portions: { batchId?: string | null; serialId?: string | null; qty?: string }[] | null,
): Promise<Portion[]> {
  const out: Portion[] = [];
  let left = want;
  if (portions?.length) {
    for (const p of portions) {
      if (left <= 0n) break;
      const requested = p.qty ? dec(p.qty) : 0n;
      if (requested <= 0n) continue;
      const matches = lots.filter(l => (p.serialId ? l.serialId === p.serialId : true) && (p.batchId ? l.batchId === p.batchId : p.serialId ? true : !l.serialId));
      let rest = requested;
      for (const lot of sortLots(matches, meta)) {
        if (rest <= 0n) break;
        if (lot.reserved <= 0n) continue;
        const take = lot.reserved < rest ? lot.reserved : rest;
        rest -= take;
        left -= take;
        out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release: 0n });
      }
      if (rest > 0n) throw new DomainError(422, 'inward_nothing_reserved', `Not enough reserved quantity of “${line.name}”`);
    }
    if (left > 0n) throw new DomainError(422, 'inward_nothing_reserved', `Not enough reserved quantity of “${line.name}”`);
    return out;
  }
  for (const lot of lots) {
    if (left <= 0n) break;
    if (lot.reserved <= 0n) continue;
    const take = lot.reserved < left ? lot.reserved : left;
    left -= take;
    out.push({ batchId: lot.batchId, serialId: lot.serialId, qty: take, release: 0n });
  }
  if (left > 0n) throw new DomainError(422, 'inward_nothing_reserved', `Not enough reserved quantity of “${line.name}”`);
  return out;
}

async function releaseAllReserves(db: Db, ctx: InwardOrderCtx, order: { id: string; warehouseId: string; companyId: string }, date: string, reason: string): Promise<void> {
  const sums = await sumsByLine(db, ctx.workspaceId, order.id);
  if (![...sums.values()].some(s => s.reserved > 0n)) return;
  const lines = new Map((await orderLines(db, ctx.workspaceId, order.id)).map(l => [l.id, l]));
  const data = await lotsByLine(db, ctx.workspaceId, order.id);
  const moves: MoveInput[] = [];
  for (const [lineId, s] of sums) {
    const line = lines.get(lineId);
    if (!line || s.reserved <= 0n) continue;
    for (const lot of data.lots.get(lineId) ?? []) {
      if (lot.reserved <= 0n) continue;
      moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: lot.batchId, serialId: lot.serialId, kind: 'release_reserve', qty: -lot.reserved, reason });
    }
  }
  await writeMoves(db, ctx.workspaceId, order.id, date, moves);
}

export interface InwardStockDocumentLine {
  lineId: string;
  qty: string;
  batchId?: string | null;
  serialId?: string | null;
}

/** Списание давальческого сырья в производство: сначала резерв заказа, затем свободный остаток FEFO */
export async function consumeInwardMaterials(db: Db, ctx: InwardOrderCtx, orderId: string, input: { date?: string; comment?: string; lines: InwardStockDocumentLine[] }): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, orderId);
  assertStatus(order, ['in_progress']);
  if (!input.lines?.length) throw new DomainError(422, 'no_lines', 'Add at least one line to write off');
  const lines = new Map((await orderLines(db, ctx.workspaceId, orderId)).filter(l => l.kind === 'material').map(l => [l.id, l]));
  await lockOrderBalances(db, ctx.workspaceId, order, [...lines.values()]);
  const sums = await sumsByLine(db, ctx.workspaceId, orderId);
  const data = await lotsByLine(db, ctx.workspaceId, orderId);
  const moves: MoveInput[] = [];
  for (const row of input.lines) {
    const line = lines.get(row.lineId);
    if (!line) throw new DomainError(422, 'invalid_reference', 'The line does not belong to this order');
    const qty = dec(row.qty);
    if (qty <= 0n) throw new DomainError(422, 'invalid_quantity', 'The quantity must be greater than zero');
    const s = sums.get(line.id) ?? zero();
    if (onHandOf(s) - qty < 0n) throw new DomainError(422, 'inward_insufficient_stock', `Not enough received materials of “${line.name}”: on hand ${fmt(onHandOf(s), 3)}`);
    const plan = await planTake(line, qty, data.lots.get(line.id) ?? [], data.meta, row.batchId || row.serialId ? [row] : null);
    for (const p of plan) {
      if (p.release > 0n) moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: p.batchId, serialId: p.serialId, kind: 'release_reserve', qty: -p.release, reason: 'consumed' });
      moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: p.batchId, serialId: p.serialId, kind: 'consume', qty: -p.qty, reason: input.comment ?? '' });
    }
  }
  await writeMoves(db, ctx.workspaceId, orderId, input.date ?? today(), moves);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.consume', entity: 'inward_subcontract_order', recordId: orderId, actorId: ctx.memberId, payload: { lines: input.lines.length } });
}

/** Возврат давальцу: неиспользованное сырьё (`unused`) или брак (`defect`) */
export async function returnInwardMaterials(
  db: Db,
  ctx: InwardOrderCtx,
  orderId: string,
  input: { date?: string; reason: 'unused' | 'defect'; comment?: string; lines: InwardStockDocumentLine[] },
): Promise<void> {
  const order = await orderOf(db, ctx.workspaceId, orderId);
  assertStatus(order, ['in_progress']);
  if (!input.lines?.length) throw new DomainError(422, 'no_lines', 'Add at least one line to return');
  const lines = new Map((await orderLines(db, ctx.workspaceId, orderId)).filter(l => l.kind === 'material').map(l => [l.id, l]));
  await lockOrderBalances(db, ctx.workspaceId, order, [...lines.values()]);
  const sums = await sumsByLine(db, ctx.workspaceId, orderId);
  const data = await lotsByLine(db, ctx.workspaceId, orderId);
  const kind: InwardMoveKind = input.reason === 'defect' ? 'return_defect' : 'return_unused';
  const moves: MoveInput[] = [];
  const posted = new Map<string, Dec>();
  for (const row of input.lines) {
    const line = lines.get(row.lineId);
    if (!line) throw new DomainError(422, 'invalid_reference', 'The line does not belong to this order');
    const qty = dec(row.qty);
    if (qty <= 0n) throw new DomainError(422, 'invalid_quantity', 'The quantity must be greater than zero');
    const s = sums.get(line.id) ?? zero();
    const already = posted.get(line.id) ?? 0n;
    if (onHandOf(s) - already - qty < 0n) throw new DomainError(422, 'inward_insufficient_stock', `Cannot return more than the customer has on hand: “${line.name}” has ${fmt(onHandOf(s) - already, 3)}`);
    const plan = await planTake(line, qty, data.lots.get(line.id) ?? [], data.meta, row.batchId || row.serialId ? [row] : null);
    posted.set(line.id, already + qty);
    for (const p of plan) {
      if (p.release > 0n) moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: p.batchId, serialId: p.serialId, kind: 'release_reserve', qty: -p.release, reason: 'returned' });
      moves.push({ line, warehouseId: order.warehouseId, ownerCompanyId: order.companyId, batchId: p.batchId, serialId: p.serialId, kind, qty: -p.qty, reason: input.comment?.trim() || input.reason });
    }
  }
  await writeMoves(db, ctx.workspaceId, orderId, input.date ?? today(), moves);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'inward_order.return', entity: 'inward_subcontract_order', recordId: orderId, actorId: ctx.memberId, payload: { reason: input.reason, lines: input.lines.length } });
}

/* ---------------- отчёты ---------------- */

/** Сверка остатков и движений по давальцам и заказам: приход, списание, возвраты, резерв и остаток по строкам */
export async function inwardSubcontractReport(
  db: Db,
  workspaceId: string,
  params: { companyId?: string; orderId?: string; status?: string; from?: string; to?: string; q?: string; nonZero?: boolean; limit: number; offset: number },
) {
  const conds = [
    eq(inwardSubcontractOrders.workspaceId, workspaceId),
    sql`${inwardSubcontractOrders.archivedAt} is null`,
    params.companyId ? eq(inwardSubcontractOrders.companyId, params.companyId) : undefined,
    params.orderId ? eq(inwardSubcontractOrders.id, params.orderId) : undefined,
    params.status ? eq(inwardSubcontractOrders.status, params.status as InwardOrderStatus) : undefined,
    params.from ? sql`${inwardSubcontractOrders.date} >= ${params.from}` : undefined,
    params.to ? sql`${inwardSubcontractOrders.date} <= ${params.to}` : undefined,
    params.q ? or(ilike(inwardSubcontractOrders.number, `%${params.q}%`), ilike(companies.name, `%${params.q}%`), ilike(products.name, `%${params.q}%`), ilike(products.sku, `%${params.q}%`)) : undefined,
  ];
  const rows = await db
    .select({
      orderId: inwardSubcontractOrders.id,
      orderNumber: inwardSubcontractOrders.number,
      orderDate: inwardSubcontractOrders.date,
      status: inwardSubcontractOrders.status,
      companyId: inwardSubcontractOrders.companyId,
      companyName: companies.name,
      warehouseName: warehouses.name,
      lineId: inwardSubcontractLines.id,
      lineKind: inwardSubcontractLines.kind,
      productId: inwardSubcontractLines.productId,
      productName: products.name,
      sku: products.sku,
      unitCode: products.unitCode,
      planned: inwardSubcontractLines.qty,
      received: sql<string>`coalesce((select sum(m.qty) from inward_stock_moves m where m.line_id = ${inwardSubcontractLines.id} and m.move_kind = 'receipt'), 0)`,
      consumed: sql<string>`coalesce((select -sum(m.qty) from inward_stock_moves m where m.line_id = ${inwardSubcontractLines.id} and m.move_kind = 'consume'), 0)`,
      returnedUnused: sql<string>`coalesce((select -sum(m.qty) from inward_stock_moves m where m.line_id = ${inwardSubcontractLines.id} and m.move_kind = 'return_unused'), 0)`,
      returnedDefect: sql<string>`coalesce((select -sum(m.qty) from inward_stock_moves m where m.line_id = ${inwardSubcontractLines.id} and m.move_kind = 'return_defect'), 0)`,
      reserved: sql<string>`coalesce((select sum(m.qty) from inward_stock_moves m where m.line_id = ${inwardSubcontractLines.id} and m.move_kind in ('reserve','release_reserve')), 0)`,
    })
    .from(inwardSubcontractOrders)
    .innerJoin(companies, and(eq(companies.workspaceId, inwardSubcontractOrders.workspaceId), eq(companies.id, inwardSubcontractOrders.companyId)))
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, inwardSubcontractOrders.workspaceId), eq(warehouses.id, inwardSubcontractOrders.warehouseId)))
    .innerJoin(inwardSubcontractLines, and(eq(inwardSubcontractLines.workspaceId, inwardSubcontractOrders.workspaceId), eq(inwardSubcontractLines.orderId, inwardSubcontractOrders.id)))
    .innerJoin(products, and(eq(products.workspaceId, inwardSubcontractLines.workspaceId), eq(products.id, inwardSubcontractLines.productId)))
    .where(and(...conds))
    .orderBy(asc(companies.name), desc(inwardSubcontractOrders.date), asc(inwardSubcontractLines.kind), asc(inwardSubcontractLines.sortOrder))
    .limit(params.limit)
    .offset(params.offset);
  const items = rows.map(r => {
    const received = dec(r.received);
    const consumed = dec(r.consumed);
    const returnedUnused = dec(r.returnedUnused);
    const returnedDefect = dec(r.returnedDefect);
    const reserved = dec(r.reserved);
    const balance = received - consumed - returnedUnused - returnedDefect;
    return {
      ...r,
      planned: fmt(dec(r.planned), 3),
      received: fmt(received, 3),
      consumed: fmt(consumed, 3),
      returnedUnused: fmt(returnedUnused, 3),
      returnedDefect: fmt(returnedDefect, 3),
      reserved: fmt(reserved, 3),
      balance: fmt(balance, 3),
      available: fmt(balance - reserved > 0n ? balance - reserved : 0n, 3),
    };
  });
  const filtered = params.nonZero === false ? items : items.filter(i => i.lineKind === 'material' ? Number(i.received) !== 0 || Number(i.reserved) !== 0 : Number(i.planned) !== 0);
  const [count] = await db
    .select({ n: sql<number>`count(*)` })
    .from(inwardSubcontractOrders)
    .innerJoin(companies, and(eq(companies.workspaceId, inwardSubcontractOrders.workspaceId), eq(companies.id, inwardSubcontractOrders.companyId)))
    .innerJoin(inwardSubcontractLines, and(eq(inwardSubcontractLines.workspaceId, inwardSubcontractOrders.workspaceId), eq(inwardSubcontractLines.orderId, inwardSubcontractOrders.id)))
    .innerJoin(products, and(eq(products.workspaceId, inwardSubcontractLines.workspaceId), eq(products.id, inwardSubcontractLines.productId)))
    .where(and(...conds));
  return { items: filtered, total: Number(count?.n ?? 0) };
}

/** Журнал движений давальческого сырья с фильтрами: заказ, строка, вид, давалец, период */
export async function inwardStockMovementRows(
  db: Db,
  workspaceId: string,
  params: { orderId?: string; companyId?: string; kind?: string; from?: string; to?: string; limit: number; offset: number },
) {
  const conds = [
    eq(inwardStockMoves.workspaceId, workspaceId),
    params.orderId ? eq(inwardStockMoves.orderId, params.orderId) : undefined,
    params.companyId ? eq(inwardStockMoves.ownerCompanyId, params.companyId) : undefined,
    params.kind ? eq(inwardStockMoves.moveKind, params.kind as InwardMoveKind) : undefined,
    params.from ? sql`${inwardStockMoves.movedAt} >= ${params.from}` : undefined,
    params.to ? sql`${inwardStockMoves.movedAt} <= ${params.to}` : undefined,
  ];
  const rows = await db
    .select({
      id: inwardStockMoves.id,
      seq: inwardStockMoves.seq,
      orderId: inwardStockMoves.orderId,
      orderNumber: inwardSubcontractOrders.number,
      lineId: inwardStockMoves.lineId,
      companyId: inwardStockMoves.ownerCompanyId,
      companyName: companies.name,
      productId: inwardStockMoves.productId,
      productName: products.name,
      unitCode: products.unitCode,
      batchNumber: inwardStockBatches.number,
      serial: inwardStockSerials.serial,
      moveKind: inwardStockMoves.moveKind,
      qty: inwardStockMoves.qty,
      reason: inwardStockMoves.reason,
      movedAt: inwardStockMoves.movedAt,
    })
    .from(inwardStockMoves)
    .innerJoin(inwardSubcontractOrders, and(eq(inwardSubcontractOrders.workspaceId, inwardStockMoves.workspaceId), eq(inwardSubcontractOrders.id, inwardStockMoves.orderId)))
    .innerJoin(companies, and(eq(companies.workspaceId, inwardStockMoves.workspaceId), eq(companies.id, inwardStockMoves.ownerCompanyId)))
    .innerJoin(products, and(eq(products.workspaceId, inwardStockMoves.workspaceId), eq(products.id, inwardStockMoves.productId)))
    .leftJoin(inwardStockBatches, and(eq(inwardStockBatches.workspaceId, inwardStockMoves.workspaceId), eq(inwardStockBatches.id, inwardStockMoves.batchId)))
    .leftJoin(inwardStockSerials, and(eq(inwardStockSerials.workspaceId, inwardStockMoves.workspaceId), eq(inwardStockSerials.id, inwardStockMoves.serialId)))
    .where(and(...conds))
    .orderBy(desc(inwardStockMoves.seq))
    .limit(params.limit)
    .offset(params.offset);
  return { items: rows.map(r => ({ ...r, qty: fmt(dec(r.qty), 3) })), total: rows.length };
}

/** Остаток давальческого сырья по давальцу и товару (для проверки и подсказок в форме) */
export async function inwardCustomerBalance(db: Db, workspaceId: string, companyId: string, productIds: string[]) {
  if (!productIds.length) return new Map<string, Dec>();
  const rows = await db
    .select({ productId: customerStockBalances.productId, qty: sql<string>`sum(${customerStockBalances.qty})` })
    .from(customerStockBalances)
    .where(and(eq(customerStockBalances.workspaceId, workspaceId), eq(customerStockBalances.ownerCompanyId, companyId), inArray(customerStockBalances.productId, productIds)))
    .groupBy(customerStockBalances.productId);
  return new Map(rows.map(r => [r.productId, dec(r.qty)]));
}

export type { InwardLineKind, InwardMoveKind, InwardOrderStatus };
