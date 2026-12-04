/* Распределение затрат по отчёту переработчика (задача 1185; «Распределение затрат» 1С УНФ).

   Отчёт переработчика — выпуск (`production` с видом операции `processing`): продукция приходит на наш склад
   по фактической себестоимости, а услуги переработчика и сопутствующие расходы часто становятся известны позже
   (счёт переработчика, доставка, упаковка). Документ «Распределение затрат» относит такую сумму на себестоимость
   продукции этого отчёта.

   Модель повторяет дополнительные расходы (задача 1385): документ не пишет движений склада, а добавляет свою часть
   к цене прихода по строкам выпуска. Доли читает `recomputeStockCosts` (`packages/db/src/stock.ts`) из проведённых
   документов, поэтому дорожает и остаток, и уже списанное и отгружённое; отмена проведения возвращает прежние
   суммы — пересчёт идёт по тем же правилам.

   Способы распределения общие с доп. расходами (`LANDED_COST_METHODS`): по количеству, по стоимости строки
   выпуска, по весу и вручную. Считает та же чистая функция `allocateLandedCost`: копейки распределяются методом
   наибольших остатков, сумма долей строго равна сумме затрат. */
import { and, asc, desc, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { allocateLandedCost, dec, fmt, landedCostLineWeight, manualLandedCostError, toKop, type LandedCostMethod } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { DOCUMENT_HOOKS } from './document-hooks';
import { recomputeStockCosts } from './stock';
import { createDocument, deleteDocument, updateDocument, type DocCtx } from './documents';
import { costAllocationLines, costAllocations, costItems, documentLines, documents, organizations, products, stockMoves } from './schema';

/** Строка распределения в запросе: строка выпуска отчёта и (для ручного способа) её доля */
export interface CostAllocationLineInput {
  id?: string;
  baseDocumentLineId: string;
  amount?: string | null;
}

export interface CostAllocationInput {
  id?: string;
  organizationId?: string | null;
  date?: string;
  /** Отчёт переработчика — проведённый выпуск с видом операции «Переработка» */
  processorReportId?: string;
  costItemId?: string | null;
  method?: LandedCostMethod;
  /** Общая сумма затрат; при способе «вручную» её даёт сумма строк */
  amount?: string | null;
  comment?: string;
  lines?: CostAllocationLineInput[];
}

/** Строка выпуска отчёта: количество, стоимость прихода и вес — базы распределения */
interface ReleaseLine {
  lineId: string;
  productId: string;
  qty: string;
  baseAmount: string;
  weight: string;
}

/* ---------------- отчёт-основание ---------------- */

/** Отчёт переработчика: проведённый выпуск с видом операции «Переработка» */
async function assertReport(db: Db, workspaceId: string, reportId: string) {
  const [doc] = await db
    .select({ id: documents.id, type: documents.type, operation: documents.operation, status: documents.status, number: documents.number, date: documents.date })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, reportId)))
    .limit(1);
  if (!doc) throw new DomainError(422, 'invalid_reference', 'The processor report does not exist');
  if (doc.type !== 'production' || doc.operation !== 'processing') throw new DomainError(422, 'invalid_base_type', 'Costs are allocated by a processor report only');
  if (doc.status !== 'posted') throw new DomainError(422, 'base_not_posted', 'Post the processor report first: its releases receive the costs');
  return doc;
}

/** Строки выпуска отчёта: количество и стоимость прихода из движений склада (как у доп. расходов),
    вес — количество × вес единицы товара. Строки без прихода (услуги, материалы) в распределение не попадают. */
async function loadReleaseLines(db: Db, workspaceId: string, reportId: string): Promise<Map<string, ReleaseLine>> {
  const out = new Map<string, ReleaseLine>();
  const lines = await db
    .select({ id: documentLines.id, productId: documentLines.productId })
    .from(documentLines)
    .where(and(eq(documentLines.workspaceId, workspaceId), eq(documentLines.documentId, reportId)))
    .orderBy(asc(documentLines.sortOrder));
  if (!lines.length) return out;
  const moved = await db
    .select({ lineId: stockMoves.documentLineId, qty: sql<string>`sum(${stockMoves.qty})`, amount: sql<string>`sum(${stockMoves.qty} * ${stockMoves.cost})` })
    .from(stockMoves)
    .where(and(eq(stockMoves.workspaceId, workspaceId), eq(stockMoves.documentId, reportId), sql`${stockMoves.qty} > 0`))
    .groupBy(stockMoves.documentLineId);
  const movedBy = new Map(moved.filter(m => m.lineId).map(m => [m.lineId!, { qty: dec(m.qty), amount: dec(m.amount) }]));
  const weights = new Map(
    (await db.select({ id: products.id, weightKg: products.weightKg }).from(products).where(and(eq(products.workspaceId, workspaceId), inArray(products.id, [...new Set(lines.map(l => l.productId))])))).map(p => [p.id, p.weightKg]),
  );
  for (const l of lines) {
    const mv = movedBy.get(l.id);
    if (!mv || mv.qty <= 0n) continue;
    const qty = fmt(mv.qty, 3);
    out.set(l.id, { lineId: l.id, productId: l.productId, qty, baseAmount: fmt(mv.amount, 2), weight: landedCostLineWeight(qty, weights.get(l.productId) ?? null) });
  }
  return out;
}

/* ---------------- строки распределения ---------------- */

/** Распределяет сумму по строкам выпуска и перезаписывает строки документа.
    Снимки (количество, стоимость строки, вес) пересчитываются при каждом сохранении и проведении: если отчёт
    ещё правили черновиком, доли считаются по актуальным данным. Возвращает итог документа. */
async function writeAllocation(db: Db, ctx: DocCtx, documentId: string, reportId: string, method: LandedCostMethod, amount: string | null | undefined, inputs: CostAllocationLineInput[]): Promise<string> {
  if (!inputs.length) throw new DomainError(422, 'no_lines', 'Add at least one release line of the processor report');
  const seen = new Set<string>();
  for (const l of inputs) {
    if (seen.has(l.baseDocumentLineId)) throw new DomainError(422, 'duplicate_base_line', 'The same release line is listed twice: sum its shares in one line');
    seen.add(l.baseDocumentLineId);
  }
  await assertReport(db, ctx.workspaceId, reportId);
  const sums = await loadReleaseLines(db, ctx.workspaceId, reportId);
  const rows = inputs.map(l => {
    const s = sums.get(l.baseDocumentLineId);
    if (!s) throw new DomainError(422, 'no_stock_moves', 'The release line has no products received on the warehouse: costs cannot be applied to it');
    return { ...s, manualAmount: l.amount ?? null };
  });
  if (method === 'manual') {
    const err = manualLandedCostError(rows.map(r => ({ baseAmount: r.baseAmount, qty: r.qty, weight: r.weight, amount: r.manualAmount })));
    if (err === 'zero') throw new DomainError(422, 'invalid_amount', 'Every manual share is zero: enter the amount of at least one line');
    if (err === 'negative') throw new DomainError(422, 'invalid_amount', 'A share cannot be negative');
  }
  const allocation = allocateLandedCost({
    method,
    amount: method === 'manual' ? null : amount,
    lines: rows.map(r => ({ id: r.lineId, baseAmount: r.baseAmount, qty: r.qty, weight: r.weight, amount: r.manualAmount })),
  });
  // уникальный индекс (документ, строка выпуска) не даёт обновлять доли по одной — перезаписываем набор
  const keep = new Map(inputs.map(l => [l.baseDocumentLineId, l.id]));
  await db.delete(costAllocationLines).where(and(eq(costAllocationLines.workspaceId, ctx.workspaceId), eq(costAllocationLines.documentId, documentId)));
  const shares = new Map(allocation.rows.map(r => [r.lineId, r]));
  await db.insert(costAllocationLines).values(
    rows.map((r, i) => {
      const share = shares.get(r.lineId)!;
      const id = keep.get(r.lineId);
      return {
        ...(id ? { id } : {}),
        workspaceId: ctx.workspaceId,
        documentId,
        sortOrder: i,
        baseDocumentLineId: r.lineId,
        productId: r.productId,
        qty: r.qty,
        baseAmount: r.baseAmount,
        weight: r.weight,
        amount: share.amount,
      };
    }),
  );
  await writeTotals(db, documentId, allocation.total);
  return allocation.total;
}

/** Итог документа — сумма долей (НДС у распределения затрат не выделяется: сумма распределяется целиком) */
async function writeTotals(db: Db, documentId: string, total: string): Promise<void> {
  await db.update(documents).set({ amountNet: total, vatTotal: '0.00', total, updatedAt: new Date() }).where(eq(documents.id, documentId));
}

/* ---------------- шапка ---------------- */

/** Шапка предметной части: отчёт-основание, способ распределения и статья затрат */
async function saveHead(db: Db, ctx: DocCtx, documentId: string, reportId: string, input: CostAllocationInput, method: LandedCostMethod): Promise<void> {
  const [head] = await db.select().from(costAllocations).where(and(eq(costAllocations.workspaceId, ctx.workspaceId), eq(costAllocations.documentId, documentId))).limit(1);
  const values = {
    processorReportId: reportId,
    method,
    costItemId: input.costItemId !== undefined ? input.costItemId ?? null : (head?.costItemId ?? null),
  };
  if (values.costItemId) {
    const [i] = await db.select({ id: costItems.id, kind: costItems.kind, archivedAt: costItems.archivedAt }).from(costItems).where(and(eq(costItems.workspaceId, ctx.workspaceId), eq(costItems.id, values.costItemId))).limit(1);
    if (!i || i.archivedAt) throw new DomainError(422, 'invalid_reference', 'The cost item does not exist or is archived');
    if (i.kind !== 'expense') throw new DomainError(422, 'cost_item_kind_mismatch', 'Cost allocation needs an expense cost item');
  }
  await db
    .insert(costAllocations)
    .values({ workspaceId: ctx.workspaceId, documentId, ...values, updatedAt: new Date() })
    .onConflictDoUpdate({ target: [costAllocations.workspaceId, costAllocations.documentId], set: { ...values, updatedAt: new Date() } });
}

/** Текущие строки документа в формате входа (для пересчёта при смене способа или суммы) */
async function readLineInputs(db: Db, workspaceId: string, documentId: string): Promise<CostAllocationLineInput[]> {
  const rows = await db.select().from(costAllocationLines).where(and(eq(costAllocationLines.workspaceId, workspaceId), eq(costAllocationLines.documentId, documentId))).orderBy(asc(costAllocationLines.sortOrder));
  return rows.map(r => ({ id: r.id, baseDocumentLineId: r.baseDocumentLineId, amount: r.amount }));
}

/** Отчёт-основание документа: из шапки, иначе из основания документа */
async function reportOf(db: Db, workspaceId: string, documentId: string): Promise<string> {
  const [head] = await db.select({ reportId: costAllocations.processorReportId }).from(costAllocations).where(and(eq(costAllocations.workspaceId, workspaceId), eq(costAllocations.documentId, documentId))).limit(1);
  if (head) return head.reportId;
  const [doc] = await db.select({ basedOnId: documents.basedOnId }).from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId))).limit(1);
  return doc?.basedOnId ?? '';
}

/* ---------------- CRUD ---------------- */

/** Черновик «Распределения затрат» по отчёту переработчика. Строки по умолчанию — все строки выпуска отчёта:
    пользователю остаётся ввести сумму затрат и выбрать способ. */
export async function createCostAllocation(db: Db, ctx: DocCtx, input: CostAllocationInput): Promise<string> {
  const reportId = input.processorReportId;
  if (!reportId) throw new DomainError(422, 'invalid_base_type', 'Select a processor report: its releases receive the costs');
  const report = await assertReport(db, ctx.workspaceId, reportId);
  const id = await createDocument(db, ctx, {
    ...(input.id ? { id: input.id } : {}),
    type: 'cost_allocation',
    organizationId: input.organizationId ?? null,
    ...(input.date ? { date: input.date } : {}),
    comment: input.comment ?? '',
  });
  await db.update(documents).set({ basedOnId: reportId }).where(eq(documents.id, id));
  const method = input.method ?? 'by_qty';
  await saveHead(db, ctx, id, reportId, input, method);
  const lines = input.lines?.length ? input.lines : [...(await loadReleaseLines(db, ctx.workspaceId, reportId)).values()].map(s => ({ baseDocumentLineId: s.lineId }));
  if (!lines.length) throw new DomainError(422, 'no_lines', `“${report.number ?? report.date}” has no released products: there is nothing to allocate the costs to`);
  await writeAllocation(db, ctx, id, reportId, method, input.amount ?? '0', lines);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.created', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: 'cost_allocation' } });
  return id;
}

/** Правка черновика: отсутствующее поле не трогаем (undefined), пустое — очищаем (null) */
export async function updateCostAllocation(db: Db, ctx: DocCtx, id: string, input: CostAllocationInput): Promise<void> {
  const [doc] = await db.select({ id: documents.id, status: documents.status }).from(documents).where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, id))).limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Cost allocation document not found');
  if (doc.status !== 'draft') throw new DomainError(409, 'not_draft', 'Unpost the document before changing it');
  const patch: { organizationId?: string | null; date?: string; comment?: string } = {};
  if (input.organizationId !== undefined) patch.organizationId = input.organizationId;
  if (input.date !== undefined) patch.date = input.date;
  if (input.comment !== undefined) patch.comment = input.comment;
  if (Object.keys(patch).length) await updateDocument(db, ctx, id, patch);
  const [head] = await db.select().from(costAllocations).where(and(eq(costAllocations.workspaceId, ctx.workspaceId), eq(costAllocations.documentId, id))).limit(1);
  const method = (input.method ?? (head?.method as LandedCostMethod) ?? 'by_qty') as LandedCostMethod;
  // смена отчёта-основания: прежние строки выпуска к новому отчёту не относятся — распределение перезаполняется
  const reportId = input.processorReportId ?? head?.processorReportId ?? (await reportOf(db, ctx.workspaceId, id));
  if (!reportId) throw new DomainError(422, 'invalid_base_type', 'Select a processor report: its releases receive the costs');
  await saveHead(db, ctx, id, reportId, input, method);
  if (input.processorReportId !== undefined && input.processorReportId !== head?.processorReportId) {
    await db.update(documents).set({ basedOnId: reportId, updatedAt: new Date() }).where(eq(documents.id, id));
    const lines = [...(await loadReleaseLines(db, ctx.workspaceId, reportId)).values()].map(s => ({ baseDocumentLineId: s.lineId }));
    if (!lines.length) throw new DomainError(422, 'no_lines', 'The processor report has no released products: there is nothing to allocate the costs to');
    await writeAllocation(db, ctx, id, reportId, method, input.amount ?? '0', lines);
  } else if (input.lines || input.method !== undefined || input.amount !== undefined) {
    // распределение пересчитывается целиком: строки, способ и сумма зависят друг от друга
    const lines = input.lines ?? (await readLineInputs(db, ctx.workspaceId, id));
    const amount = input.amount !== undefined ? input.amount : ((await db.select({ total: documents.total }).from(documents).where(eq(documents.id, id)).limit(1))[0]?.total ?? '0.00');
    await writeAllocation(db, ctx, id, reportId, method, amount, lines);
  }
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.updated', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: 'cost_allocation' } });
}

/** Удаление черновика — общим кодом документов (строки и шапка уходят каскадом) */
export async function deleteCostAllocation(db: Db, ctx: DocCtx, id: string): Promise<void> {
  await deleteDocument(db, ctx, id);
}

/** Карточка «Распределения затрат»: шапка, отчёт-основание и доли по строкам выпуска */
export async function costAllocationDetail(db: Db, id: string) {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc || doc.type !== 'cost_allocation') throw new DomainError(404, 'not_found', 'Cost allocation document not found');
  const [head] = await db.select().from(costAllocations).where(eq(costAllocations.documentId, id)).limit(1);
  const reportId = head?.processorReportId ?? doc.basedOnId ?? '';
  const [report] = reportId ? await db.select({ id: documents.id, number: documents.number, date: documents.date }).from(documents).where(eq(documents.id, reportId)).limit(1) : [];
  const [org] = doc.organizationId ? await db.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.id, doc.organizationId)).limit(1) : [];
  const [costItem] = head?.costItemId ? await db.select({ id: costItems.id, name: costItems.name }).from(costItems).where(eq(costItems.id, head.costItemId)).limit(1) : [];
  const lines = await db.select().from(costAllocationLines).where(eq(costAllocationLines.documentId, id)).orderBy(asc(costAllocationLines.sortOrder));
  const goods = new Map(
    (await db.select({ id: products.id, name: products.name, sku: products.sku, unitCode: products.unitCode }).from(products).where(inArray(products.id, [...new Set(lines.map(l => l.productId))]))).map(p => [p.id, p]),
  );
  return {
    id: doc.id,
    number: doc.number,
    date: doc.date,
    status: doc.status,
    comment: doc.comment,
    organizationId: doc.organizationId,
    organizationName: org?.name ?? null,
    method: (head?.method as LandedCostMethod) ?? 'by_qty',
    costItemId: head?.costItemId ?? null,
    costItemName: costItem?.name ?? null,
    processorReportId: report?.id ?? null,
    processorReportNumber: report?.number ?? null,
    processorReportDate: report?.date ?? null,
    total: fmt(dec(doc.total), 2),
    lines: lines.map(l => {
      const p = goods.get(l.productId);
      return {
        id: l.id,
        baseDocumentLineId: l.baseDocumentLineId,
        productId: l.productId,
        productName: p?.name ?? '',
        sku: p?.sku ?? '',
        unitCode: p?.unitCode ?? '796',
        qty: l.qty,
        baseAmount: l.baseAmount,
        weight: l.weight,
        amount: l.amount,
      };
    }),
  };
}

/** Журнал «Распределений затрат» */
export async function listCostAllocations(db: Db, workspaceId: string, params: { from?: string; to?: string; q?: string; limit: number; offset: number }) {
  const conds = [
    eq(documents.workspaceId, workspaceId),
    eq(documents.type, 'cost_allocation'),
    params.from ? gte(documents.date, params.from) : undefined,
    params.to ? lte(documents.date, params.to) : undefined,
    params.q ? sql`(${documents.number} ilike ${'%' + params.q + '%'} or ${documents.comment} ilike ${'%' + params.q + '%'})` : undefined,
  ];
  const rows = await db
    .select({
      id: documents.id,
      number: documents.number,
      date: documents.date,
      status: documents.status,
      total: documents.total,
      comment: documents.comment,
      method: costAllocations.method,
      costItemName: costItems.name,
      processorReportId: costAllocations.processorReportId,
    })
    .from(documents)
    .leftJoin(costAllocations, and(eq(costAllocations.workspaceId, workspaceId), eq(costAllocations.documentId, documents.id)))
    .leftJoin(costItems, and(eq(costItems.workspaceId, workspaceId), eq(costItems.id, costAllocations.costItemId)))
    .where(and(...conds))
    .orderBy(desc(documents.date), desc(documents.createdAt))
    .limit(params.limit)
    .offset(params.offset);
  const ids = rows.map(r => r.id);
  const lineRows = ids.length ? await db.select({ documentId: costAllocationLines.documentId }).from(costAllocationLines).where(and(eq(costAllocationLines.workspaceId, workspaceId), inArray(costAllocationLines.documentId, ids))) : [];
  const reportIds = [...new Set(rows.map(r => r.processorReportId).filter((x): x is string => !!x))];
  const reports = new Map(
    (reportIds.length ? await db.select({ id: documents.id, number: documents.number, date: documents.date }).from(documents).where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, reportIds))) : []).map(r => [r.id, r]),
  );
  const [count] = await db.select({ n: sql<number>`count(*)::int` }).from(documents).where(and(...conds));
  const [sum] = await db.select({ total: sql<string>`coalesce(sum(${documents.total}), 0)::text` }).from(documents).where(and(...conds));
  return {
    items: rows.map(r => ({
      ...r,
      total: fmt(dec(r.total), 2),
      processorReportNumber: r.processorReportId ? (reports.get(r.processorReportId)?.number ?? null) : null,
      processorReportDate: r.processorReportId ? (reports.get(r.processorReportId)?.date ?? null) : null,
      lineCount: lineRows.filter(l => l.documentId === r.id).length,
    })),
    total: Number(count?.n ?? 0),
    amount: fmt(dec(sum?.total ?? '0'), 2),
  };
}

/* ---------------- основания для формы ---------------- */

/** Проведённые отчёты переработчика за период — из чего выбирают основание (со ссылкой на уже распределённые затраты) */
export async function costAllocationBases(db: Db, workspaceId: string, params: { from?: string; to?: string; q?: string; limit: number }) {
  const conds = [
    eq(documents.workspaceId, workspaceId),
    eq(documents.type, 'production'),
    eq(documents.operation, 'processing'),
    eq(documents.status, 'posted'),
    params.from ? gte(documents.date, params.from) : undefined,
    params.to ? lte(documents.date, params.to) : undefined,
    params.q ? sql`(${documents.number} ilike ${'%' + params.q + '%'})` : undefined,
  ];
  const rows = await db
    .select({ id: documents.id, number: documents.number, date: documents.date, total: documents.total })
    .from(documents)
    .where(and(...conds))
    .orderBy(desc(documents.date), desc(documents.createdAt))
    .limit(params.limit);
  const ids = rows.map(r => r.id);
  if (!ids.length) return { items: [] };
  // уже распределённые на отчёт суммы (проведёнными документами): видно, что основание не «чистое»
  const applied = await db
    .select({ reportId: costAllocations.processorReportId, amount: sql<string>`sum(${documents.total})` })
    .from(costAllocations)
    .innerJoin(documents, eq(documents.id, costAllocations.documentId))
    .where(and(eq(costAllocations.workspaceId, workspaceId), inArray(costAllocations.processorReportId, ids), eq(documents.status, 'posted')))
    .groupBy(costAllocations.processorReportId);
  const appliedBy = new Map(applied.map(a => [a.reportId, a.amount]));
  return { items: rows.map(r => ({ ...r, allocatedAmount: appliedBy.get(r.id) ?? null })) };
}

/** Строки выпуска отчёта-основания: продукция, количество прихода, стоимость и вес */
export async function costAllocationBaseLines(db: Db, workspaceId: string, documentId: string) {
  const report = await assertReport(db, workspaceId, documentId);
  const sums = await loadReleaseLines(db, workspaceId, documentId);
  const goods = new Map(
    (await db.select({ id: products.id, name: products.name, sku: products.sku, unitCode: products.unitCode, weightKg: products.weightKg }).from(products).where(and(eq(products.workspaceId, workspaceId), inArray(products.id, [...new Set([...sums.values()].map(s => s.productId))])))).map(p => [p.id, p]),
  );
  return {
    document: { id: report.id, number: report.number, date: report.date },
    lines: [...sums.values()].map(s => {
      const p = goods.get(s.productId);
      return { ...s, productName: p?.name ?? '', sku: p?.sku ?? '', unitCode: p?.unitCode ?? '796', weightKg: p?.weightKg ?? null };
    }),
  };
}

/* ---------------- проведение и отмена ---------------- */

DOCUMENT_HOOKS.cost_allocation = {
  /** Проверки до проведения: строки есть, отчёт проведён, продукция по строкам прихода поступила, сумма положительна */
  check: async (db, ctx, doc) => {
    const rows = await db.select({ lineId: costAllocationLines.baseDocumentLineId }).from(costAllocationLines).where(and(eq(costAllocationLines.workspaceId, ctx.workspaceId), eq(costAllocationLines.documentId, doc.id)));
    if (!rows.length) throw new DomainError(422, 'no_lines', 'Add at least one release line of the processor report before posting');
    const reportId = await reportOf(db, ctx.workspaceId, doc.id);
    if (!reportId) throw new DomainError(422, 'invalid_base_type', 'Costs are allocated by a processor report only');
    await assertReport(db, ctx.workspaceId, reportId);
    const sums = await loadReleaseLines(db, ctx.workspaceId, reportId);
    for (const r of rows) if (!sums.has(r.lineId)) throw new DomainError(422, 'no_stock_moves', 'The release line has no products received on the warehouse: costs cannot be applied to it');
    if (toKop(doc.total) <= 0n) throw new DomainError(422, 'invalid_amount', 'Enter the amount of the costs to allocate');
    // статья затрат могла быть заархивирована после сохранения черновика
    const [head] = await db.select().from(costAllocations).where(and(eq(costAllocations.workspaceId, ctx.workspaceId), eq(costAllocations.documentId, doc.id))).limit(1);
    if (head?.costItemId) {
      const [i] = await db.select({ id: costItems.id, kind: costItems.kind, archivedAt: costItems.archivedAt }).from(costItems).where(and(eq(costItems.workspaceId, ctx.workspaceId), eq(costItems.id, head.costItemId))).limit(1);
      if (!i || i.archivedAt) throw new DomainError(422, 'invalid_reference', 'The cost item does not exist or is archived');
      if (i.kind !== 'expense') throw new DomainError(422, 'cost_item_kind_mismatch', 'Cost allocation needs an expense cost item');
    }
  },
  /** Проведение: распределение пересчитывается по актуальным данным отчёта (его могли поправить после сохранения) */
  post: async (db, ctx, doc) => {
    const [head] = await db.select().from(costAllocations).where(and(eq(costAllocations.workspaceId, ctx.workspaceId), eq(costAllocations.documentId, doc.id))).limit(1);
    const reportId = head?.processorReportId ?? (await reportOf(db, ctx.workspaceId, doc.id));
    const inputs = await readLineInputs(db, ctx.workspaceId, doc.id);
    await writeAllocation(db, ctx, doc.id, reportId, ((head?.method as LandedCostMethod) ?? 'by_qty'), doc.total, inputs);
  },
  /** После проведения — пересчёт цепочки себестоимости: приход продукции отчёта дорожает на доли затрат */
  afterPost: async (db, ctx) => {
    await recomputeStockCosts(db, ctx.workspaceId);
  },
  /** Отмена проведения: документ перестаёт быть проведённым, пересчёт возвращает прежнюю себестоимость */
  afterUnpost: async (db, ctx) => {
    await recomputeStockCosts(db, ctx.workspaceId);
  },
};
