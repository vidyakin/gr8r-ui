/* Подбор кодов маркировки в реализации и выгрузка УПД XML (задача 1382, docs/plans/2026-11-07-marking.md, п. 12).
   Коды подбираются в черновике реализации — как серийные номера на строке: сканированием списка или «подобрать»
   из реестра (статус `introduced`, свободны от другой отгрузки). Проведение требует полного набора по количеству
   строки, отмена проведения привязку освобождает — код снова можно отгрузить другим документом.
   Статус кода при отгрузке НЕ меняется: переход к покупателю виден ночной синхронизацией (`transferred`), а УПД
   уходит файлом через оператора клиента. Для объёмно-сортового учёта (косметика) коды не нужны: в УПД пишутся
   GTIN и количество, поэтому подбор для таких строк запрещён.
   Все функции работают на переданной транзакции арендатора: изоляцию дают политики RLS. */
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  DOCUMENT_LABELS_RU, MARKING_GROUPS, UpdXmlError, buildUpdXml, computeTotals, dec, encodeCp1251, parseMarkingCode, unitQtyOf,
  updFileId, updFileName,
  type DocumentType, type MarkingCodeStatus, type MarkingGroup, type UpdFio, type UpdLine, type UpdParty, type UpdVolumeForm,
} from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import type { DocCtx, DocumentLineRow, DocumentRow } from './documents';
import { documents, documentLines, companies, markingCodes, markingEvents, markingSettings, organizations, products, units } from './schema';

/** Статус, в котором код можно передать покупателю: продукция введена в оборот и ещё наша */
const SHIPPABLE_STATUS: MarkingCodeStatus = 'introduced';

export interface ShipmentMarkingCode {
  id: string;
  shortCode: string;
  status: MarkingCodeStatus;
}

export interface ShipmentMarkingLine {
  lineId: string;
  /** Номер строки в документе (1…) */
  n: number;
  productId: string;
  name: string;
  sku: string;
  /** Количество в базовых единицах — столько кодов нужно поэкземплярной строке */
  qty: string;
  unitQty: string;
  markingEnabled: boolean;
  markingGroup: MarkingGroup | null;
  /** Вид учёта группы: instance — коды экземпляров, volume — GTIN и количество */
  mode: 'instance' | 'volume' | null;
  gtin: string | null;
  /** Сколько кодов нужно (null — коды не требуются: объёмно-сортовой учёт или товар не маркируется) */
  needed: number | null;
  attached: number;
  /** Сколько кодов этого товара свободно в реестре (для кнопки «подобрать») */
  available: number;
  codes: ShipmentMarkingCode[];
}

export interface ShipmentMarkingView {
  docId: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'cancelled';
  /** Черновик: коды можно менять */
  editable: boolean;
  /** Есть ли в документе маркируемые строки вообще (иначе блок в форме не нужен) */
  marked: boolean;
  /** Все поэкземплярные строки набраны полностью и документ можно проводить */
  ready: boolean;
  lines: ShipmentMarkingLine[];
}

/** Строки реализации, которые будут отгружены: база для подбора кодов и для УПД */
async function shipmentDoc(db: Db, docId: string) {
  const [doc] = await db.select({
    id: documents.id,
    type: documents.type,
    status: documents.status,
    number: documents.number,
    date: documents.date,
    organizationId: documents.organizationId,
    counterpartyId: documents.counterpartyId,
    basedOnId: documents.basedOnId,
  }).from(documents).where(eq(documents.id, docId));
  if (!doc) throw new DomainError(404, 'not_found', 'document not found');
  if (doc.type !== 'realization') throw new DomainError(422, 'marking_shipment_document', 'Marking codes are attached only to a shipment (realization)');
  return doc;
}

/** Целое количество базовых единиц: у маркируемого товара дробное количество запрещено (как у серийного) */
function wholeQty(qty: string, name: string): number {
  const value = dec(qty);
  if (value % 1_000_000n !== 0n) {
    throw new DomainError(422, 'marking_qty_not_integer', `"${name}": the quantity of a marked product must be a whole number`);
  }
  return Number(value / 1_000_000n);
}

/** Строки документа с признаками маркировки товара (RLS: чужие строки не видны) */
async function linesForShipment(db: Db, docId: string) {
  return db.select({
    id: documentLines.id,
    productId: documentLines.productId,
    name: documentLines.name,
    qty: documentLines.qty,
    unitFactor: documentLines.unitFactor,
    unitCode: documentLines.unitCode,
    price: documentLines.price,
    net: documentLines.net,
    vatAmount: documentLines.vatAmount,
    total: documentLines.total,
    vatRate: documentLines.vatRate,
    sortOrder: documentLines.sortOrder,
    createdAt: documentLines.createdAt,
    kind: products.kind,
    sku: products.sku,
    markingEnabled: products.markingEnabled,
    markingGroup: products.markingGroup,
    gtin: products.gtin,
  }).from(documentLines)
    .innerJoin(products, eq(products.id, documentLines.productId))
    .where(eq(documentLines.documentId, docId))
    .orderBy(asc(documentLines.sortOrder), asc(documentLines.createdAt), asc(documentLines.id));
}

/** Режим учёта маркируемого товара: у объёмно-сортовой группы коды экземпляров не подбираются */
function modeOf(line: { markingEnabled: boolean; markingGroup: MarkingGroup | null }): 'instance' | 'volume' | null {
  if (!line.markingEnabled || !line.markingGroup) return null;
  return MARKING_GROUPS[line.markingGroup]?.mode ?? null;
}

/** Состояние подбора кодов документа: строки, привязанные коды и сколько свободных кодов на складе реестра */
export async function shipmentMarkingView(db: Db, workspaceId: string, docId: string): Promise<ShipmentMarkingView> {
  const doc = await shipmentDoc(db, docId);
  const lines = await linesForShipment(db, docId);
  const attached = await db.select().from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, workspaceId), eq(markingCodes.shipmentDocId, docId)))
    .orderBy(asc(markingCodes.shortCode));
  const byLine = new Map<string, ShipmentMarkingCode[]>();
  for (const code of attached) {
    if (!code.shipmentLineId) continue;
    byLine.set(code.shipmentLineId, [...(byLine.get(code.shipmentLineId) ?? []), { id: code.id, shortCode: code.shortCode, status: code.status }]);
  }
  // Свободные коды по товарам строк: одним запросом, чтобы форма не делала запрос на строку
  const instanceProducts = [...new Set(lines.filter(l => modeOf(l) === 'instance').map(l => l.productId))];
  const availableRows = instanceProducts.length
    ? await db.select({ productId: markingCodes.productId, n: count() }).from(markingCodes)
      .where(and(
        eq(markingCodes.workspaceId, workspaceId),
        eq(markingCodes.organizationId, doc.organizationId),
        eq(markingCodes.status, SHIPPABLE_STATUS),
        isNull(markingCodes.shipmentDocId),
        inArray(markingCodes.productId, instanceProducts),
      ))
      .groupBy(markingCodes.productId)
    : [];
  const availableByProduct = new Map(availableRows.map(row => [row.productId, row.n]));

  const viewLines: ShipmentMarkingLine[] = lines.map((line, index) => {
    const mode = modeOf(line);
    const codes = byLine.get(line.id) ?? [];
    const needed = mode === 'instance' ? wholeQty(line.qty, line.name) : null;
    return {
      lineId: line.id,
      n: index + 1,
      productId: line.productId,
      name: line.name,
      sku: line.sku,
      qty: line.qty,
      unitQty: unitQtyOf(line.qty, line.unitFactor),
      markingEnabled: line.markingEnabled,
      markingGroup: line.markingGroup,
      mode,
      gtin: line.gtin,
      needed,
      attached: codes.length,
      available: mode === 'instance' ? (availableByProduct.get(line.productId) ?? 0) : 0,
      codes,
    };
  });
  return {
    docId: doc.id,
    number: doc.number,
    date: doc.date,
    status: doc.status,
    editable: doc.status === 'draft',
    marked: viewLines.some(line => line.markingEnabled),
    ready: viewLines.every(line => line.needed === null || line.attached === line.needed),
    lines: viewLines,
  };
}

/** Короткий код из того, что ввели сканером или руками: полный GS1-код разбирается, остальное берётся как есть */
function shortCodeOf(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  return parseMarkingCode(text)?.shortCode ?? text.replace(/^\]d2/, '').trim();
}

export interface AttachShipmentCodesInput {
  lineId: string;
  /** Сканированные или введённые коды: заменяют набор строки */
  codes?: readonly string[];
  /** Подобрать нужное количество из свободных кодов реестра (добавляет к уже привязанным) */
  pick?: boolean;
}

/** Привязка кодов к строке реализации: замена набора строки или подбор из реестра. Коды остаются в статусе `introduced` */
export async function attachShipmentCodes(db: Db, ctx: DocCtx, docId: string, input: AttachShipmentCodesInput) {
  const doc = await shipmentDoc(db, docId);
  // Блокировка документа сериализует подбор: два сканирования подряд не возьмут один код дважды
  await db.select({ id: documents.id }).from(documents).where(eq(documents.id, docId)).for('update');
  const [docHead] = await db.select({ status: documents.status, organizationId: documents.organizationId }).from(documents).where(eq(documents.id, docId));
  if (docHead?.status !== 'draft') throw new DomainError(409, 'not_draft', 'Marking codes of a posted document cannot be changed: unpost it first');

  const [line] = await linesForShipment(db, docId).then(rows => rows.filter(row => row.id === input.lineId));
  if (!line) throw new DomainError(422, 'invalid_reference', 'The line does not belong to this document');
  const mode = modeOf(line);
  if (!mode) throw new DomainError(422, 'marking_product_not_marked', 'The product of this line is not subject to marking');
  if (mode === 'volume') {
    throw new DomainError(422, 'marking_volume_no_codes', 'Volume-tracked products are shipped with GTIN and quantity: no codes are attached');
  }
  const needed = wholeQty(line.qty, line.name);

  const own = await db.select().from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.shipmentDocId, docId), eq(markingCodes.shipmentLineId, line.id)))
    .for('update');
  const ownIds = new Set(own.map(code => code.id));

  // Что привязываем: явный список кодов или подбор свободных остатков по количеству строки
  let target: typeof own;
  if (input.codes !== undefined) {
    const wanted = input.codes.map(shortCodeOf).filter((code): code is string => !!code);
    const unique = [...new Set(wanted)];
    if (unique.length !== wanted.length) throw new DomainError(422, 'marking_code_duplicate', 'The same marking code is listed twice');
    if (unique.length > needed) {
      throw new DomainError(422, 'marking_codes_excess', `"${line.name}": ${needed} code(s) required, ${unique.length} entered`, { productId: line.productId, needed, entered: unique.length });
    }
    target = unique.length
      ? await db.select().from(markingCodes)
        .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.shortCode, unique)))
        .orderBy(asc(markingCodes.shortCode))
        .for('update')
      : [];
    const found = new Set(target.map(code => code.shortCode));
    const missing = unique.filter(code => !found.has(code));
    if (missing.length) throw new DomainError(422, 'marking_code_not_found', `Marking codes not found: ${missing.join(', ')}`, { codes: missing });
    // Порядок кодов в УПД — как ввели: сортировка запроса его теряет
    const byCode = new Map(target.map(code => [code.shortCode, code]));
    target = unique.map(code => byCode.get(code)!);
  } else if (input.pick) {
    const free = needed - own.length;
    if (free <= 0) return shipmentMarkingView(db, ctx.workspaceId, docId);
    const picked = await db.select().from(markingCodes)
      .where(and(
        eq(markingCodes.workspaceId, ctx.workspaceId),
        eq(markingCodes.organizationId, docHead.organizationId),
        eq(markingCodes.productId, line.productId),
        eq(markingCodes.status, SHIPPABLE_STATUS),
        isNull(markingCodes.shipmentDocId),
      ))
      .orderBy(asc(markingCodes.shortCode))
      .limit(free)
      .for('update');
    if (picked.length < free) {
      throw new DomainError(422, 'marking_codes_not_enough', `"${line.name}": ${needed} code(s) required, ${own.length + picked.length} available in circulation`, { productId: line.productId, needed, available: own.length + picked.length });
    }
    target = [...own, ...picked];
  } else {
    throw new DomainError(422, 'marking_codes_empty', 'Scan the codes or use the automatic selection');
  }

  for (const code of target) {
    // уже привязанные к этой строке коды не перепроверяем: набор не менялся
    if (ownIds.has(code.id)) continue;
    if (code.organizationId !== docHead.organizationId) {
      throw new DomainError(422, 'marking_code_wrong_organization', `The code ${code.shortCode} belongs to another organization of the workspace`);
    }
    if (code.productId !== line.productId) {
      throw new DomainError(422, 'marking_code_wrong_product', `The code ${code.shortCode} belongs to another product`);
    }
    if (code.status !== SHIPPABLE_STATUS) {
      throw new DomainError(422, 'marking_code_not_in_circulation', `The code ${code.shortCode} is ${code.status}: only codes in circulation can be shipped`, { code: code.shortCode, status: code.status });
    }
    if (code.shipmentDocId && (code.shipmentDocId !== docId || code.shipmentLineId !== line.id)) {
      throw new DomainError(422, 'marking_code_already_shipped', `The code ${code.shortCode} is already attached to another shipment line`, { code: code.shortCode });
    }
  }

  // Освобождаем коды, которых больше нет в наборе строки, затем привязываем новые
  const keep = new Set(target.map(code => code.id));
  const released = own.filter(code => !keep.has(code.id));
  await unbindCodes(db, ctx, docId, released.map(code => code.id), { lineId: line.id });
  const fresh = target.filter(code => !ownIds.has(code.id) && !(code.shipmentDocId === docId && code.shipmentLineId === line.id));
  if (fresh.length) {
    const freshIds = fresh.map(code => code.id);
    for (let i = 0; i < freshIds.length; i += 5000) {
      await db.update(markingCodes).set({ shipmentDocId: docId, shipmentLineId: line.id, updatedAt: new Date() })
        .where(inArray(markingCodes.id, freshIds.slice(i, i + 5000)));
    }
    const eventRows = fresh.map(code => ({
      workspaceId: ctx.workspaceId,
      codeId: code.id,
      eventType: 'shipment_attached',
      fromStatus: code.status,
      toStatus: code.status,
      documentId: docId,
      actorId: ctx.memberId,
      payload: { lineId: line.id, documentNumber: doc.number },
    }));
    for (let i = 0; i < eventRows.length; i += 500) {
      await db.insert(markingEvents).values(eventRows.slice(i, i + 500));
    }
  }
  if (fresh.length || released.length) {
    await recordEvent(db, {
      workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'document.marking_updated', entity: 'document', recordId: docId,
      payload: { lineId: line.id, attached: target.length, released: released.length },
    });
  }
  return shipmentMarkingView(db, ctx.workspaceId, docId);
}

/** Снятие привязки: код снова свободен, в журнале — событие shipment_detached */
async function unbindCodes(db: Db, ctx: DocCtx, docId: string, codeIds: string[], extra: { lineId?: string } = {}) {
  if (!codeIds.length) return;
  const rows: { id: string; status: (typeof markingCodes.$inferSelect)['status'] }[] = [];
  for (let i = 0; i < codeIds.length; i += 5000) {
    rows.push(
      ...(await db.select({ id: markingCodes.id, status: markingCodes.status }).from(markingCodes)
        .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, codeIds.slice(i, i + 5000))))),
    );
  }
  if (!rows.length) return;
  const rowIds = rows.map(row => row.id);
  for (let i = 0; i < rowIds.length; i += 5000) {
    await db.update(markingCodes).set({ shipmentDocId: null, shipmentLineId: null, updatedAt: new Date() })
      .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, rowIds.slice(i, i + 5000))));
  }
  const eventRows = rows.map(row => ({
    workspaceId: ctx.workspaceId,
    codeId: row.id,
    eventType: 'shipment_detached',
    fromStatus: row.status,
    toStatus: row.status,
    documentId: docId,
    actorId: ctx.memberId,
    payload: { lineId: extra.lineId ?? null },
  }));
  for (let i = 0; i < eventRows.length; i += 500) {
    await db.insert(markingEvents).values(eventRows.slice(i, i + 500));
  }
}

/** Отмена проведения реализации: привязки документа освобождаются, коды возвращаются в свободный остаток реестра */
export async function releaseShipmentCodes(db: Db, ctx: DocCtx, docId: string): Promise<number> {
  const rows = await db.select({ id: markingCodes.id }).from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.shipmentDocId, docId)));
  if (!rows.length) return 0;
  await unbindCodes(db, ctx, docId, rows.map(row => row.id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'document.marking_updated', entity: 'document', recordId: docId, payload: { released: rows.length } });
  return rows.length;
}

/** Товары документа, у которых включена группа маркировки в настройках организации: остальные коды не требуют */
async function markedProductIds(db: Db, workspaceId: string, organizationId: string, productIds: string[]): Promise<Set<string>> {
  if (!productIds.length) return new Set();
  const rows = await db.select({ id: products.id }).from(products)
    .innerJoin(markingSettings, and(
      eq(markingSettings.workspaceId, products.workspaceId),
      eq(markingSettings.organizationId, organizationId),
      sql`${products.markingGroup} = any(${markingSettings.enabledGroups})`,
    ))
    .where(and(eq(products.workspaceId, workspaceId), eq(products.markingEnabled, true), inArray(products.id, productIds)));
  return new Set(rows.map(row => row.id));
}

/** Проверка перед проведением: у каждой поэкземплярной строки набрано ровно столько кодов, сколько единиц.
    Маркировка, выключенная в настройках организации, проведения не блокирует. */
export async function assertShipmentMarkingReady(db: Db, ctx: DocCtx, doc: Pick<DocumentRow, 'id' | 'organizationId'>, lines: readonly DocumentLineRow[]): Promise<void> {
  const productIds = [...new Set(lines.map(line => line.productId))];
  const marked = await markedProductIds(db, ctx.workspaceId, doc.organizationId, productIds);
  if (!marked.size) return;
  const markedRows = await db.select({ id: products.id, markingGroup: products.markingGroup }).from(products).where(inArray(products.id, [...marked]));
  const groupOf = new Map(markedRows.map(row => [row.id, row.markingGroup as MarkingGroup | null]));
  const attached = await db.select({ lineId: markingCodes.shipmentLineId, id: markingCodes.id }).from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.shipmentDocId, doc.id)));
  const counts = new Map<string, number>();
  for (const code of attached) if (code.lineId) counts.set(code.lineId, (counts.get(code.lineId) ?? 0) + 1);
  for (const line of lines) {
    if (!marked.has(line.productId)) continue;
    const mode = MARKING_GROUPS[groupOf.get(line.productId)!]?.mode;
    if (mode !== 'instance') continue;
    const needed = wholeQty(line.qty, line.name);
    const entered = counts.get(line.id) ?? 0;
    if (entered !== needed) {
      throw new DomainError(422, 'marking_shipment_codes_required', `"${line.name}": select ${needed} marking code(s), ${entered} attached`, { productId: line.productId, needed, attached: entered });
    }
  }
}

/** ФИО из строки «Иванов Иван Иванович»: в формате УПД это три отдельных атрибута */
export function splitFio(name: string): UpdFio | null {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  const [last = '', first = '', ...rest] = parts;
  return { last, first, ...(rest.length ? { middle: rest.join(' ') } : {}) };
}

export interface UpdXmlFile {
  filename: string;
  /** Байты windows-1251: объявленная в XML кодировка обязана совпасть с содержимым */
  bytes: Uint8Array<ArrayBuffer>;
  contentType: string;
}

/** УПД XML реализации: реквизиты сторон, строки, НДС и сведения о маркировке (коды или GTIN с количеством) */
export async function exportShipmentUpdXml(db: Db, ctx: DocCtx, docId: string, opts: { volumeForm?: UpdVolumeForm } = {}): Promise<UpdXmlFile> {
  const doc = await shipmentDoc(db, docId);
  const [head] = await db.select().from(documents).where(eq(documents.id, docId));
  if (!head) throw new DomainError(404, 'not_found', 'document not found');
  if (head.status !== 'posted' || !head.number) throw new DomainError(422, 'marking_upd_not_posted', 'Post the shipment first: the UPD requires a document number');
  if (!head.counterpartyId) throw new DomainError(422, 'counterparty_required', 'Select a customer before exporting the UPD');

  const [org] = await db.select().from(organizations).where(eq(organizations.id, doc.organizationId));
  if (!org) throw new DomainError(404, 'not_found', 'organization not found');
  const [company] = await db.select().from(companies).where(eq(companies.id, head.counterpartyId));
  if (!company) throw new DomainError(404, 'not_found', 'counterparty not found');
  const seller = partyOf(org);
  const buyer: UpdParty = {
    kind: company.kind,
    name: company.name,
    inn: company.inn,
    kpp: company.kpp || undefined,
    address: company.legalAddress || company.city || undefined,
    country: company.country,
    ...(company.kind !== 'legal' ? { fio: splitFio(company.name) ?? undefined } : {}),
  };

  const lines = await linesForShipment(db, docId);
  if (!lines.length) throw new DomainError(422, 'no_lines', 'The document has no lines to ship');
  const symbols = await db.select({ code: units.code, symbol: units.symbol }).from(units);
  const symbolOf = new Map(symbols.map(unit => [unit.code, unit.symbol]));
  const attached = await db.select({ lineId: markingCodes.shipmentLineId, shortCode: markingCodes.shortCode }).from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.shipmentDocId, docId)))
    .orderBy(asc(markingCodes.shortCode));
  const codesByLine = new Map<string, string[]>();
  for (const code of attached) if (code.lineId) codesByLine.set(code.lineId, [...(codesByLine.get(code.lineId) ?? []), code.shortCode]);

  // Суммы строк хранятся в копейках документа; итоги считаем той же функцией, что и форма
  const totals = computeTotals(lines.map(line => ({ net: line.net, vatAmount: line.vatAmount, total: line.total, vatRate: line.vatRate })));

  const updLines: UpdLine[] = lines.map((line, index) => {
    const mode = modeOf(line);
    const codes = codesByLine.get(line.id) ?? [];
    let marking: UpdLine['marking'];
    if (mode === 'volume' && line.gtin) {
      marking = { mode: 'volume', gtin: line.gtin, markedQty: wholeQty(line.qty, line.name) };
    } else if (mode === 'instance') {
      if (!line.gtin) throw new DomainError(422, 'marking_gtin_required', `"${line.name}": set the product GTIN to export the UPD`);
      if (!codes.length) throw new DomainError(422, 'marking_shipment_codes_required', `"${line.name}": no marking codes attached`, { productId: line.productId, needed: wholeQty(line.qty, line.name), attached: 0 });
      marking = { mode: 'instance', gtin: line.gtin, codes };
    }
    const unitFactor = Number(line.unitFactor) || 1;
    return {
      n: index + 1,
      name: line.name,
      unitCode: line.unitCode,
      unitSymbol: symbolOf.get(line.unitCode) ?? line.unitCode,
      qty: unitFactor === 1 ? line.qty : String(Number(line.qty) / unitFactor),
      price: line.price,
      net: line.net,
      vatAmount: line.vatAmount,
      vatRate: line.vatRate,
      total: line.total,
      code: line.sku || undefined,
      isService: line.kind !== 'goods',
      ...(marking ? { marking } : {}),
    };
  });

  const signerFio = splitFio(org.directorName);
  if (!signerFio) throw new DomainError(422, 'upd_signer_required', 'Enter the signatory first and last name in the organization settings');
  const [basedOn] = head.basedOnId
    ? await db.select({ type: documents.type, number: documents.number, date: documents.date }).from(documents).where(eq(documents.id, head.basedOnId))
    : [];
  const allServices = updLines.every(line => line.isService);
  const input = {
    number: head.number,
    date: head.date,
    // НДС в документе есть — это УПД со счётом-фактурой; без НДС (УСН/без НДС) достаточно передаточного документа
    kind: (totals.vat === '0.00' ? 'ДОП' : 'СЧФДОП') as 'СЧФДОП' | 'ДОП',
    seller,
    buyer,
    lines: updLines,
    totals: { net: totals.net, vat: totals.vat, total: totals.total },
    operation: allServices ? 'Услуги оказаны в полном объеме' : 'Товары переданы',
    basis: basedOn ? { name: DOCUMENT_LABELS_RU[basedOn.type as DocumentType], number: basedOn.number ?? 'Без номера', date: basedOn.date } : null,
    signer: { position: org.directorTitle || undefined, fio: signerFio },
    volumeForm: opts.volumeForm ?? 'count',
  } as const;
  const fileId = updFileId(input);
  const xml = buildUpdXml({ ...input, fileId });
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = encodeCp1251(xml);
  } catch (error) {
    if (!(error instanceof UpdXmlError)) throw error;
    throw new DomainError(422, error.code, error.message);
  }
  return { filename: updFileName(fileId), bytes, contentType: 'application/xml; charset=windows-1251' };
}

/** Сторона-продавец: организация или ИП; ФИО подписанта — из карточки организации */
function partyOf(org: typeof organizations.$inferSelect): UpdParty {
  return {
    kind: org.kind,
    name: org.fullName?.trim() || org.name,
    inn: org.inn,
    kpp: org.kpp || undefined,
    address: org.legalAddress || undefined,
    country: org.country,
    phone: org.phone || undefined,
    email: org.email || undefined,
    ...(org.kind !== 'legal' ? { fio: splitFio(org.directorName || org.name) ?? undefined } : {}),
  };
}
