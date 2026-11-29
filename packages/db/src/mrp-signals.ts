/* Сервис сигналов MRP (Action / Exception Messages, задача #1485):
   пересчёт сигналов по итогам многоуровневого MRP-прогона, список, применение (перенос даты / отмена / дозаказ) и скрытие. */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { computeMrpSignals, type MrpSignalKind, type MrpSignalSeverity, type MrpSignalStatus, type Role } from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent, recordEvents } from './events';
import { calculateNeeds, createNeedsDrafts } from './replenishment';
import { documents, mrpSignals, products, warehouses } from './schema';
import { uuidv7 } from './uuid';

export interface MrpSignalItem {
  id: string;
  runId: string;
  kind: MrpSignalKind;
  severity: MrpSignalSeverity;
  productId: string;
  productName: string;
  productSku: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  documentId: string | null;
  documentType: string | null;
  documentNumber: string | null;
  documentDate: string | null;
  suggestedDate: string | null;
  qty: string;
  status: MrpSignalStatus;
  payload: Record<string, unknown>;
  resolvedAt: string | null;
  createdAt: string;
}

export interface ListMrpSignalsQuery {
  status?: 'open' | 'applied' | 'dismissed' | 'all';
  kind?: MrpSignalKind;
  severity?: MrpSignalSeverity;
  productId?: string;
  warehouseId?: string;
  limit?: number;
}

export async function listMrpSignals(db: Db, query: ListMrpSignalsQuery = {}): Promise<MrpSignalItem[]> {
  const conds = [];
  if (query.status && query.status !== 'all') conds.push(eq(mrpSignals.status, query.status));
  if (query.kind) conds.push(eq(mrpSignals.kind, query.kind));
  if (query.severity) conds.push(eq(mrpSignals.severity, query.severity));
  if (query.productId) conds.push(eq(mrpSignals.productId, query.productId));
  if (query.warehouseId) conds.push(eq(mrpSignals.warehouseId, query.warehouseId));

  const rows = await db
    .select()
    .from(mrpSignals)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(mrpSignals.createdAt))
    .limit(query.limit ?? 200);

  if (!rows.length) return [];

  const prodIds = [...new Set(rows.map(r => r.productId))];
  const whIds = [...new Set(rows.map(r => r.warehouseId).filter((x): x is string => Boolean(x)))];
  const docIds = [...new Set(rows.map(r => r.documentId).filter((x): x is string => Boolean(x)))];

  const prodRows = await db.select({ id: products.id, name: products.name, sku: products.sku }).from(products).where(inArray(products.id, prodIds));
  const whRows = whIds.length ? await db.select({ id: warehouses.id, name: warehouses.name }).from(warehouses).where(inArray(warehouses.id, whIds)) : [];
  const docRows = docIds.length
    ? await db.select({ id: documents.id, type: documents.type, number: documents.number, date: documents.date }).from(documents).where(inArray(documents.id, docIds))
    : [];

  const prodMap = new Map(prodRows.map(p => [p.id, p]));
  const whMap = new Map(whRows.map(w => [w.id, w]));
  const docMap = new Map(docRows.map(d => [d.id, d]));

  return rows.map(r => {
    const p = prodMap.get(r.productId);
    const w = r.warehouseId ? whMap.get(r.warehouseId) : undefined;
    const d = r.documentId ? docMap.get(r.documentId) : undefined;
    return {
      id: r.id,
      runId: r.runId,
      kind: r.kind,
      severity: r.severity,
      productId: r.productId,
      productName: p?.name ?? r.productId,
      productSku: p?.sku ?? null,
      warehouseId: r.warehouseId,
      warehouseName: w?.name ?? null,
      documentId: r.documentId,
      documentType: d?.type ?? null,
      documentNumber: d?.number ?? null,
      documentDate: d?.date ?? null,
      suggestedDate: r.suggestedDate,
      qty: r.qty,
      status: r.status,
      payload: r.payload,
      resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

export interface RunMrpSignalsInput {
  step?: 'week' | 'month';
  periods?: number;
  warehouseId?: string;
  byWarehouse?: boolean;
  includeObjects?: boolean;
  deExpediteThresholdDays?: number;
}

export async function runMrpSignals(
  db: Db,
  ctx: { workspaceId: string; actorId?: string | null; role?: Role },
  input: RunMrpSignalsInput = {},
): Promise<{ runId: string; createdCount: number; criticalCount: number; signals: MrpSignalItem[] }> {
  const today = new Date().toISOString().slice(0, 10);
  const calc = await calculateNeeds(db, ctx.role, {
    replenishment: 'all',
    method: 'orders',
    step: input.step ?? 'week',
    periods: input.periods ?? 8,
    from: today,
    byWarehouse: input.byWarehouse ?? true,
    warehouseId: input.warehouseId,
    source: 'all',
    includeObjects: input.includeObjects ?? true,
    multilevel: true,
    workspaceId: ctx.workspaceId,
  });

  const computed = computeMrpSignals({
    today,
    rows: calc.rows,
    deExpediteThresholdDays: input.deExpediteThresholdDays ?? 7,
  });

  const runId = uuidv7();
  // Заменяем открытые сигналы свежим прогоном, сохраняя историю applied/dismissed
  await db.delete(mrpSignals).where(and(eq(mrpSignals.workspaceId, ctx.workspaceId), eq(mrpSignals.status, 'open')));

  const inserted = computed.length
    ? await db
        .insert(mrpSignals)
        .values(
          computed.map(s => ({
            id: uuidv7(),
            workspaceId: ctx.workspaceId,
            runId,
            kind: s.kind,
            severity: s.severity,
            productId: s.productId,
            warehouseId: s.warehouseId,
            documentId: s.documentId,
            suggestedDate: s.suggestedDate,
            qty: s.qty,
            status: 'open' as const,
            payload: s.payload,
          })),
        )
        .returning()
    : [];

  const critical = inserted.filter(s => s.severity === 'critical' || s.kind === 'shortage' || s.kind === 'late_order' || s.kind === 'expedite');
  if (critical.length) {
    await recordEvents(
      db,
      critical.map(s => ({
        workspaceId: ctx.workspaceId,
        type: 'mrp.signal_created',
        entity: 'mrp_signal',
        recordId: s.id,
        actorId: ctx.actorId ?? null,
        payload: {
          runId,
          kind: s.kind,
          severity: s.severity,
          productId: s.productId,
          warehouseId: s.warehouseId,
          documentId: s.documentId,
          suggestedDate: s.suggestedDate,
          qty: s.qty,
        },
      })),
      { notify: false },
    );
  }
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'mrp.run_completed',
    entity: 'mrp_signal',
    recordId: runId,
    actorId: ctx.actorId ?? null,
    payload: { runId, createdCount: inserted.length, criticalCount: critical.length },
  });

  const signals = await listMrpSignals(db, { status: 'open', limit: 500 });
  return { runId, createdCount: inserted.length, criticalCount: critical.length, signals };
}

export async function applyMrpSignal(
  db: Db,
  ctx: DocCtx,
  signalId: string,
  body?: { suggestedDate?: string; qty?: string },
): Promise<{ id: string; status: 'applied'; action: string; documentId: string | null; createdOrderIds: string[] }> {
  const [sig] = await db
    .select()
    .from(mrpSignals)
    .where(and(eq(mrpSignals.workspaceId, ctx.workspaceId), eq(mrpSignals.id, signalId)))
    .limit(1);
  if (!sig) throw new DomainError(404, 'not_found', 'Сигнал MRP не найден');
  if (sig.status !== 'open') throw new DomainError(409, 'mrp_signal_already_resolved', 'Сигнал MRP уже обработан');

  let action = 'applied';
  let targetDocId = sig.documentId;
  const createdOrderIds: string[] = [];
  const targetDate = body?.suggestedDate ?? sig.suggestedDate;
  const targetQty = body?.qty ?? sig.qty;

  if (sig.kind === 'expedite' || sig.kind === 'de_expedite') {
    if (!sig.documentId) throw new DomainError(422, 'mrp_signal_no_document', 'У сигнала нет связанного заказа для переноса даты');
    if (!targetDate) throw new DomainError(422, 'mrp_signal_no_date', 'Не указана предлагаемая дата переноса');
    await db
      .update(documents)
      .set({ dueDate: targetDate, updatedAt: new Date() })
      .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, sig.documentId)));
    action = 'rescheduled';
  } else if (sig.kind === 'cancel') {
    if (sig.documentId) {
      const [doc] = await db
        .select({ id: documents.id, status: documents.status })
        .from(documents)
        .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, sig.documentId)))
        .limit(1);
      if (doc && doc.status === 'draft') {
        await db
          .update(documents)
          .set({ status: 'cancelled', updatedAt: new Date() })
          .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, doc.id)));
        action = 'cancelled_draft';
      } else {
        action = 'cancel_acknowledged';
      }
    }
  } else if (sig.kind === 'shortage' || sig.kind === 'late_order') {
    const rawRep = sig.payload.replenishment;
    const replenishment: 'purchase' | 'production' | 'transfer' =
      rawRep === 'production' || rawRep === 'transfer' ? rawRep : 'purchase';
    const drafts = await createNeedsDrafts(db, ctx, {
      replenishment,
      comment: `Создано по сигналу MRP (${sig.kind})`,
      lines: [
        {
          productId: sig.productId,
          warehouseId: sig.warehouseId,
          qty: targetQty,
          date: targetDate,
          customerOrderId: sig.documentId,
          replenishment,
        },
      ],
    });
    for (const o of drafts.orders) createdOrderIds.push(o.id);
    if (createdOrderIds.length) targetDocId = createdOrderIds[0]!;
    action = createdOrderIds.length ? 'created_order' : 'applied_without_order';
  }

  const nextPayload = {
    ...sig.payload,
    appliedAction: action,
    appliedDate: targetDate,
    createdOrderIds,
  };
  await db
    .update(mrpSignals)
    .set({ status: 'applied', resolvedAt: new Date(), updatedAt: new Date(), payload: nextPayload })
    .where(and(eq(mrpSignals.workspaceId, ctx.workspaceId), eq(mrpSignals.id, sig.id)));

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'mrp.signal_updated',
    entity: 'mrp_signal',
    recordId: sig.id,
    actorId: ctx.memberId ?? null,
    payload: { status: 'applied', action, createdOrderIds },
  });

  return { id: sig.id, status: 'applied', action, documentId: targetDocId, createdOrderIds };
}

export async function dismissMrpSignal(db: Db, ctx: { workspaceId: string; memberId?: string | null }, signalId: string) {
  const [sig] = await db
    .select({ id: mrpSignals.id, status: mrpSignals.status })
    .from(mrpSignals)
    .where(and(eq(mrpSignals.workspaceId, ctx.workspaceId), eq(mrpSignals.id, signalId)))
    .limit(1);
  if (!sig) throw new DomainError(404, 'not_found', 'Сигнал MRP не найден');
  if (sig.status !== 'open') throw new DomainError(409, 'mrp_signal_already_resolved', 'Сигнал MRP уже обработан');

  await db
    .update(mrpSignals)
    .set({ status: 'dismissed', resolvedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(mrpSignals.workspaceId, ctx.workspaceId), eq(mrpSignals.id, sig.id)));

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'mrp.signal_updated',
    entity: 'mrp_signal',
    recordId: sig.id,
    actorId: ctx.memberId ?? null,
    payload: { status: 'dismissed' },
  });

  return { id: sig.id, status: 'dismissed' as const };
}
