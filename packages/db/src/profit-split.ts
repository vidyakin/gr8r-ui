/* Распределение прибыли заказов между менеджерами, пулом мастеров и компанией (с привязкой к видам номенклатуры).
   Приоритет правил: ручное переопределение на документе (`documents.profit_split_override`) → правило вида
   номенклатуры → правило по умолчанию воркспейса. */
import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { dec, fmt, percentAmount, resolveProfitSplitPcts, splitExecutorPool, PROFIT_SPLIT_OVERRIDE_TYPES, type PoolSplitMode, type ProfitSplitOverride, type Role } from '@erp/shared';
import { canSeeCost } from './cost';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  documentLines,
  documents,
  members,
  productKinds,
  productionOperations,
  products,
  profitShareAllocations,
  profitSplitRules,
  stockMoves,
  tasks,
  workOrderAssignments,
} from './schema';

export type ProfitSplitRuleRow = typeof profitSplitRules.$inferSelect;

export interface ProfitSplitRuleView extends ProfitSplitRuleRow {
  productKindName: string | null;
  companyPct: string;
}

export interface DocumentProfitSplit {
  documentId: string;
  documentNumber: string | null;
  documentType: string;
  revenue: string;
  cost: string;
  grossProfit: string;
  manager: { memberId: string; memberName: string; amount: string } | null;
  executors: { memberId: string; memberName: string; amount: string }[];
  executorsTotal: string;
  companyShare: string;
  /** Ручное переопределение долей, действующее на документ (своё или из заказа-основания); null — распределение по правилам */
  override: ProfitSplitOverride | null;
  /** Проценты взяты из документа-основания (заказа покупателя): на самом документе переопределения нет */
  overrideFromBasedOn: boolean;
  lines: {
    lineId: string;
    productName: string;
    productKindName: string | null;
    ruleName: string | null;
    revenue: string;
    cost: string;
    profit: string;
    managerPct: string;
    executorsPct: string;
    managerAmount: string;
    executorsPool: string;
    companyAmount: string;
  }[];
}

/* ---------------- CRUD правил распределения прибыли ---------------- */

export async function listProfitSplitRules(db: Db, workspaceId: string): Promise<ProfitSplitRuleView[]> {
  const rows = await db
    .select({ r: profitSplitRules, kindName: productKinds.name })
    .from(profitSplitRules)
    .leftJoin(productKinds, eq(productKinds.id, profitSplitRules.productKindId))
    .where(eq(profitSplitRules.workspaceId, workspaceId))
    .orderBy(asc(profitSplitRules.productKindId), desc(profitSplitRules.validFrom));

  return rows.map(({ r, kindName }) => ({
    ...r,
    productKindName: kindName ?? null,
    companyPct: Math.max(0, 100 - Number(r.managerPct) - Number(r.executorsPct)).toFixed(2),
  }));
}

export async function createProfitSplitRule(
  db: Db,
  workspaceId: string,
  input: {
    id?: string;
    productKindId?: string | null;
    name: string;
    managerPct: string;
    executorsPct: string;
    poolSplitMode: PoolSplitMode;
    validFrom: string;
    active?: boolean;
  },
): Promise<ProfitSplitRuleRow> {
  if (Number(input.managerPct) + Number(input.executorsPct) > 100) {
    throw new DomainError(422, 'invalid_pct_sum', 'Sum of manager and executors percent cannot exceed 100');
  }
  const [row] = await db
    .insert(profitSplitRules)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId,
      productKindId: input.productKindId ?? null,
      name: input.name.trim(),
      managerPct: input.managerPct,
      executorsPct: input.executorsPct,
      poolSplitMode: input.poolSplitMode,
      validFrom: input.validFrom,
      active: input.active ?? true,
    })
    .returning();
  return row!;
}

export async function updateProfitSplitRule(
  db: Db,
  id: string,
  input: Partial<{
    productKindId: string | null;
    name: string;
    managerPct: string;
    executorsPct: string;
    poolSplitMode: PoolSplitMode;
    validFrom: string;
    active: boolean;
  }>,
): Promise<ProfitSplitRuleRow> {
  const [prev] = await db.select().from(profitSplitRules).where(eq(profitSplitRules.id, id)).limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Profit split rule not found');
  const nextManager = input.managerPct ?? prev.managerPct;
  const nextExecutors = input.executorsPct ?? prev.executorsPct;
  if (Number(nextManager) + Number(nextExecutors) > 100) {
    throw new DomainError(422, 'invalid_pct_sum', 'Sum of manager and executors percent cannot exceed 100');
  }
  const [row] = await db
    .update(profitSplitRules)
    .set({
      ...(input.productKindId !== undefined ? { productKindId: input.productKindId } : {}),
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      managerPct: nextManager,
      executorsPct: nextExecutors,
      ...(input.poolSplitMode !== undefined ? { poolSplitMode: input.poolSplitMode } : {}),
      ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      updatedAt: new Date(),
    })
    .where(eq(profitSplitRules.id, id))
    .returning();
  return row!;
}

export async function deleteProfitSplitRule(db: Db, id: string): Promise<void> {
  const [prev] = await db.select({ id: profitSplitRules.id }).from(profitSplitRules).where(eq(profitSplitRules.id, id)).limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Profit split rule not found');
  await db.delete(profitSplitRules).where(eq(profitSplitRules.id, id));
}

/* ---------------- ручное переопределение на документе ---------------- */

/** Задать или снять ручное переопределение долей прибыли на документе. Меняет owner и admin —
    и у проведённого документа тоже: переопределение не меняет суммы документа, только доли прибыли. */
export async function setDocumentProfitSplitOverride(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null; role?: Role },
  documentId: string,
  override: ProfitSplitOverride | null,
): Promise<void> {
  if (!canSeeCost(ctx.role)) throw new DomainError(403, 'forbidden', 'Only the owner or an admin can change the profit split override');
  const [doc] = await db
    .select({ id: documents.id, type: documents.type, status: documents.status })
    .from(documents)
    .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, documentId)))
    .limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Document not found');
  if (!(PROFIT_SPLIT_OVERRIDE_TYPES as readonly string[]).includes(doc.type)) {
    throw new DomainError(422, 'invalid_document_type', 'Profit distribution can be overridden on a shipment, a customer order or a work order only');
  }
  if (doc.status === 'cancelled') throw new DomainError(409, 'document_cancelled', 'A cancelled document cannot be changed: restore it first');
  if (override && override.managerPct + override.executorsPct > 100) {
    throw new DomainError(422, 'invalid_pct_sum', 'Sum of manager and executors percent cannot exceed 100');
  }
  await db
    .update(documents)
    .set({
      profitSplitOverride: override
        ? { managerPct: override.managerPct, executorsPct: override.executorsPct, poolSplitMode: override.poolSplitMode }
        : null,
      updatedAt: new Date(),
    })
    .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, documentId)));
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'document.updated',
    entity: 'document',
    recordId: documentId,
    actorId: ctx.memberId,
    payload: { changes: ['profitSplitOverride'], profitSplitOverride: override },
  });
}

/* ---------------- расчёт распределения прибыли по документу и за период ---------------- */

function resolveRule(rules: ProfitSplitRuleRow[], productKindId: string | null, docDate: string): ProfitSplitRuleRow | null {
  const active = rules.filter(r => r.active && r.validFrom <= docDate);
  if (productKindId) {
    const byKind = active.filter(r => r.productKindId === productKindId).sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0];
    if (byKind) return byKind;
  }
  return active.filter(r => r.productKindId === null).sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0] ?? null;
}

/** Исполнители (мастера) заказа: из work_order_assignments и из production_operations связанных заказов на производство */
async function loadDocumentExecutors(
  db: Db,
  workspaceId: string,
  docId: string,
  basedOnId: string | null,
): Promise<{ memberId: string; weight: number }[]> {
  const weights = new Map<string, number>();
  const add = (memberId: string | null | undefined, w: number) => {
    if (!memberId) return;
    weights.set(memberId, (weights.get(memberId) ?? 0) + Math.max(0.001, w));
  };

  // 1. Заказ-наряд: назначения (work_order_assignments → tasks.assignee_id)
  const woRows = await db
    .select({ assigneeId: tasks.assigneeId, hours: workOrderAssignments.plannedHours })
    .from(workOrderAssignments)
    .innerJoin(tasks, eq(tasks.id, workOrderAssignments.taskId))
    .where(and(eq(workOrderAssignments.workspaceId, workspaceId), eq(workOrderAssignments.documentId, docId)));
  for (const r of woRows) add(r.assigneeId, Number(r.hours ?? 1) || 1);

  // 2. Производство: заказы на производство, созданные по тому же заказу покупателя (basedOnId) или по самому документу
  const parentIds = [docId, ...(basedOnId ? [basedOnId] : [])];
  const prodDocs = await db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.type, 'production_order'), inArray(documents.basedOnId, parentIds)));
  if (prodDocs.length) {
    const opRows = await db
      .select({ memberId: productionOperations.memberId, hours: productionOperations.plannedHours })
      .from(productionOperations)
      .where(and(eq(productionOperations.workspaceId, workspaceId), inArray(productionOperations.documentId, prodDocs.map(d => d.id))));
    for (const r of opRows) add(r.memberId, Number(r.hours ?? 1) || 1);
  }

  return [...weights.entries()].map(([memberId, weight]) => ({ memberId, weight }));
}

export async function computeDocumentProfitSplit(db: Db, workspaceId: string, documentId: string): Promise<DocumentProfitSplit> {
  const [doc] = await db.select().from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId))).limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Document not found');

  // Переопределение документа — приоритет 1; у реализации без своего переопределения берётся из заказа покупателя
  const ownOverride = doc.profitSplitOverride ?? null;
  const inherited = !ownOverride && doc.basedOnId && (doc.type === 'realization' || doc.type === 'work_order')
    ? (await db.select({ override: documents.profitSplitOverride }).from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, doc.basedOnId))).limit(1))[0]?.override ?? null
    : null;
  const override = ownOverride ?? inherited ?? null;
  const overrideFromBasedOn = !ownOverride && override !== null;

  const [lines, moves, rules, executorsRaw] = await Promise.all([
    db
      .select({
        id: documentLines.id,
        productId: documentLines.productId,
        amountNet: documentLines.net,
        productName: products.name,
        productKindId: products.productKindId,
        productKindName: productKinds.name,
      })
      .from(documentLines)
      .leftJoin(products, eq(products.id, documentLines.productId))
      .leftJoin(productKinds, eq(productKinds.id, products.productKindId))
      .where(and(eq(documentLines.workspaceId, workspaceId), eq(documentLines.documentId, documentId)))
      .orderBy(asc(documentLines.sortOrder)),
    db
      .select({ productId: stockMoves.productId, cost: sql<string>`coalesce(sum(-${stockMoves.qty} * ${stockMoves.cost}), 0)::text` })
      .from(stockMoves)
      .where(and(eq(stockMoves.workspaceId, workspaceId), eq(stockMoves.documentId, documentId)))
      .groupBy(stockMoves.productId),
    db.select().from(profitSplitRules).where(and(eq(profitSplitRules.workspaceId, workspaceId), eq(profitSplitRules.active, true))),
    loadDocumentExecutors(db, workspaceId, documentId, doc.basedOnId),
  ]);

  const costByProduct = new Map(moves.map(m => [m.productId, dec(m.cost)]));
  const sign = doc.type === 'customer_return' ? -1n : 1n;

  let totalRev = 0n;
  let totalCost = 0n;
  let totalManager = 0n;
  let totalExecutors = 0n;
  const executorTotals = new Map<string, bigint>();
  const lineOut: DocumentProfitSplit['lines'] = [];

  for (const l of lines) {
    const rev = sign * dec(l.amountNet);
    const c = l.productId ? (costByProduct.get(l.productId) ?? 0n) : 0n;
    if (l.productId) costByProduct.delete(l.productId); // не дублировать себестоимость при одинаковом товаре
    const profit = rev - c;
    const rule = resolveRule(rules, l.productKindId ?? null, doc.date);
    const pcts = resolveProfitSplitPcts(override, rule, { manager: !!doc.responsibleId, executors: executorsRaw.length > 0 });

    const mgrPct = pcts.managerPct;
    const exePct = pcts.executorsPct;
    const mgrAmt = profit > 0n ? dec(percentAmount(fmt(profit, 2), mgrPct)) : 0n;
    const exePool = profit > 0n ? dec(percentAmount(fmt(profit, 2), exePct)) : 0n;

    if (exePool > 0n) {
      for (const s of splitExecutorPool(fmt(exePool, 2), executorsRaw, pcts.poolSplitMode)) {
        executorTotals.set(s.memberId, (executorTotals.get(s.memberId) ?? 0n) + dec(s.amount));
      }
    }

    const compAmt = profit - mgrAmt - exePool;
    totalRev += rev;
    totalCost += c;
    totalManager += mgrAmt;
    totalExecutors += exePool;

    lineOut.push({
      lineId: l.id,
      productName: l.productName ?? '—',
      productKindName: l.productKindName ?? null,
      ruleName: pcts.source === 'rule' ? (rule?.name ?? null) : null,
      revenue: fmt(rev, 2),
      cost: fmt(c, 2),
      profit: fmt(profit, 2),
      managerPct: mgrPct,
      executorsPct: exePct,
      managerAmount: fmt(mgrAmt, 2),
      executorsPool: fmt(exePool, 2),
      companyAmount: fmt(compAmt, 2),
    });
  }

  const allMemberIds = [...new Set([...(doc.responsibleId ? [doc.responsibleId] : []), ...executorTotals.keys()])];
  const memRows = allMemberIds.length ? await db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, allMemberIds)) : [];
  const memMap = new Map(memRows.map(m => [m.id, m.name]));

  const grossProfit = totalRev - totalCost;
  const companyShare = grossProfit - totalManager - totalExecutors;

  return {
    documentId: doc.id,
    documentNumber: doc.number,
    documentType: doc.type,
    override,
    overrideFromBasedOn,
    revenue: fmt(totalRev, 2),
    cost: fmt(totalCost, 2),
    grossProfit: fmt(grossProfit, 2),
    manager: doc.responsibleId && totalManager > 0n ? { memberId: doc.responsibleId, memberName: memMap.get(doc.responsibleId) ?? '', amount: fmt(totalManager, 2) } : null,
    executors: [...executorTotals.entries()].map(([memberId, amt]) => ({ memberId, memberName: memMap.get(memberId) ?? '', amount: fmt(amt, 2) })),
    executorsTotal: fmt(totalExecutors, 2),
    companyShare: fmt(companyShare, 2),
    lines: lineOut,
  };
}

export interface PeriodProfitAllocation {
  sourceDocumentId: string;
  documentNumber: string;
  memberId: string;
  roleKind: 'manager' | 'executor';
  baseProfit: string;
  pct: string;
  amount: string;
}

/** Расчёт долей прибыли по всем проведённым реализациям и заказ-нарядам периода для автозаполнения «Начисления зарплаты» */
export async function computePeriodProfitShares(
  db: Db,
  workspaceId: string,
  from: string,
  to: string,
  excludePayrollDocumentId?: string,
): Promise<PeriodProfitAllocation[]> {
  // Распределять есть чем, если есть правила или ручные переопределения на документах
  const [hasRules] = await db
    .select({ id: profitSplitRules.id })
    .from(profitSplitRules)
    .where(and(eq(profitSplitRules.workspaceId, workspaceId), eq(profitSplitRules.active, true)))
    .limit(1);
  if (!hasRules) {
    const [hasOverride] = await db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), sql`${documents.profitSplitOverride} is not null`))
      .limit(1);
    if (!hasOverride) return [];
  }

  const docs = await db
    .select({ id: documents.id, number: documents.number })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.status, 'posted'),
        or(eq(documents.type, 'realization'), eq(documents.type, 'work_order')),
        gte(documents.date, from),
        lte(documents.date, to),
      ),
    );
  if (!docs.length) return [];

  // Исключаем документы, по которым доля прибыли уже начислена в другом документе зарплаты
  const docIds = docs.map(d => d.id);
  const skipDocs = new Set<string>();
  for (let i = 0; i < docIds.length; i += 5000) {
    const allocConds = [eq(profitShareAllocations.workspaceId, workspaceId), inArray(profitShareAllocations.sourceDocumentId, docIds.slice(i, i + 5000))];
    if (excludePayrollDocumentId) allocConds.push(ne(profitShareAllocations.payrollDocumentId, excludePayrollDocumentId));
    const alreadyAllocated = await db.select({ sourceDocumentId: profitShareAllocations.sourceDocumentId }).from(profitShareAllocations).where(and(...allocConds));
    for (const a of alreadyAllocated) skipDocs.add(a.sourceDocumentId);
  }

  const out: PeriodProfitAllocation[] = [];
  for (const d of docs) {
    if (skipDocs.has(d.id)) continue;
    const split = await computeDocumentProfitSplit(db, workspaceId, d.id);
    if (dec(split.grossProfit) <= 0n) continue;
    const num = d.number ?? d.id.slice(0, 8);
    if (split.manager && dec(split.manager.amount) > 0n) {
      out.push({
        sourceDocumentId: d.id,
        documentNumber: num,
        memberId: split.manager.memberId,
        roleKind: 'manager',
        baseProfit: split.grossProfit,
        pct: '0',
        amount: split.manager.amount,
      });
    }
    for (const ex of split.executors) {
      if (dec(ex.amount) > 0n) {
        out.push({
          sourceDocumentId: d.id,
          documentNumber: num,
          memberId: ex.memberId,
          roleKind: 'executor',
          baseProfit: split.grossProfit,
          pct: '0',
          amount: ex.amount,
        });
      }
    }
  }
  return out;
}
