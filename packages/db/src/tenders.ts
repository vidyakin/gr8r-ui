/* Сервис раздела «Тендеры»: список, карточка, создание, обновление, архивирование и расчёт себестоимости/маржи. */
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import type { Role, TenderCreate, TenderListQuery, TenderPlatformCreate, TenderPlatformUpdate, TenderUpdate } from '@erp/shared';
import type { Db } from './client';
import { canSeeCost } from './cost';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { listObjectEstimates } from './estimates';
import { companies, members, objects, tenderPlatforms, tenderRounds, tenders } from './schema';

export type TenderPlatformRow = typeof tenderPlatforms.$inferSelect;

export type TenderRow = typeof tenders.$inferSelect;
export type TenderRoundRow = typeof tenderRounds.$inferSelect;

export interface TenderCtx {
  workspaceId: string;
  memberId: string | null;
  role?: Role;
}

export interface TenderRoundView extends Omit<TenderRoundRow, 'costEstimate'> {
  costEstimate: string | null;
  marginAmount: string | null;
  marginPct: string | null;
}

export interface TenderEstimateSummary {
  estimateId: string;
  revenue: string;
  cost: string | null;
  margin: string | null;
  marginPct: string | null;
}

export interface TenderView extends TenderRow {
  customerName: string | null;
  managerName: string | null;
  platformName: string | null;
  platformUrl: string | null;
  objectNumber: string | null;
  objectIsDraft: boolean | null;
  roundCount: number;
  canSeeCost: boolean;
}

export interface TenderDetail extends TenderView {
  rounds: TenderRoundView[];
  estimate: TenderEstimateSummary | null;
}

async function generateTenderNumber(db: Db, workspaceId: string): Promise<string> {
  const year = new Date().getFullYear();
  const [{ n }] = await db.select({ n: count() }).from(tenders).where(eq(tenders.workspaceId, workspaceId));
  return `TND-${year}-${String(n + 1).padStart(3, '0')}`;
}

export function roundWithMargin(r: TenderRoundRow, showCost: boolean): TenderRoundView {
  if (!showCost || !r.costEstimate) {
    return { ...r, costEstimate: showCost ? r.costEstimate : null, marginAmount: null, marginPct: null };
  }
  const price = Number(r.proposedPrice);
  const cost = Number(r.costEstimate);
  const margin = price - cost;
  const pct = price > 0 ? (margin / price) * 100 : 0;
  return { ...r, marginAmount: margin.toFixed(2), marginPct: pct.toFixed(1) };
}

async function decorateTenders(db: Db, rows: TenderRow[], showCost: boolean): Promise<TenderView[]> {
  if (!rows.length) return [];
  const custIds = [...new Set(rows.map(r => r.customerId).filter((x): x is string => Boolean(x)))];
  const mgrIds = [...new Set(rows.map(r => r.managerId).filter((x): x is string => Boolean(x)))];
  const objIds = [...new Set(rows.map(r => r.objectId).filter((x): x is string => Boolean(x)))];
  const platIds = [...new Set(rows.map(r => r.platformId).filter((x): x is string => Boolean(x)))];
  const ids = rows.map(r => r.id);
  const [custRows, mgrRows, objRows, platRows, roundRows] = await Promise.all([
    custIds.length ? db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, custIds)) : [],
    mgrIds.length ? db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, mgrIds)) : [],
    objIds.length ? db.select({ id: objects.id, number: objects.number, isTenderDraft: objects.isTenderDraft }).from(objects).where(inArray(objects.id, objIds)) : [],
    platIds.length ? db.select({ id: tenderPlatforms.id, name: tenderPlatforms.name, url: tenderPlatforms.url }).from(tenderPlatforms).where(inArray(tenderPlatforms.id, platIds)) : [],
    db.select({ tenderId: tenderRounds.tenderId, n: count() }).from(tenderRounds).where(inArray(tenderRounds.tenderId, ids)).groupBy(tenderRounds.tenderId),
  ]);
  const custMap = new Map(custRows.map(c => [c.id, c.name]));
  const mgrMap = new Map(mgrRows.map(m => [m.id, m.name]));
  const objMap = new Map(objRows.map(o => [o.id, o]));
  const platMap = new Map(platRows.map(p => [p.id, p]));
  const roundMap = new Map(roundRows.map(r => [r.tenderId, r.n]));
  return rows.map(r => {
    const obj = r.objectId ? objMap.get(r.objectId) : undefined;
    const plat = r.platformId ? platMap.get(r.platformId) : undefined;
    return {
      ...r,
      customerName: r.customerId ? (custMap.get(r.customerId) ?? null) : null,
      managerName: r.managerId ? (mgrMap.get(r.managerId) ?? null) : null,
      platformName: plat?.name ?? (r.platform || null),
      platformUrl: plat?.url || null,
      objectNumber: obj?.number ?? null,
      objectIsDraft: obj?.isTenderDraft ?? null,
      roundCount: roundMap.get(r.id) ?? 0,
      canSeeCost: showCost,
    };
  });
}

export async function listTenders(db: Db, workspaceId: string, p: TenderListQuery, role?: Role): Promise<{ items: TenderView[]; total: number }> {
  const conds: (SQL | undefined)[] = [eq(tenders.workspaceId, workspaceId)];
  if (p.archived === 'only') conds.push(isNotNull(tenders.archivedAt));
  else if (p.archived !== 'include') conds.push(isNull(tenders.archivedAt));
  if (p.stage) conds.push(eq(tenders.stage, p.stage));
  if (p.tenderType) conds.push(eq(tenders.tenderType, p.tenderType));
  if (p.managerId) conds.push(eq(tenders.managerId, p.managerId));
  if (p.q) conds.push(or(ilike(tenders.number, `%${p.q}%`), ilike(tenders.title, `%${p.q}%`), ilike(tenders.platform, `%${p.q}%`), ilike(tenders.externalNumber, `%${p.q}%`)));
  const where = and(...conds);
  const rows = await db.select().from(tenders).where(where).orderBy(desc(tenders.createdAt), asc(tenders.id)).limit(p.limit).offset(p.offset);
  const [{ n }] = await db.select({ n: count() }).from(tenders).where(where);
  return { items: await decorateTenders(db, rows, canSeeCost(role)), total: n };
}

export async function getTender(db: Db, id: string, role?: Role): Promise<TenderDetail> {
  const showCost = canSeeCost(role);
  const [row] = await db.select().from(tenders).where(eq(tenders.id, id)).limit(1);
  if (!row) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  const [view] = await decorateTenders(db, [row], showCost);
  const rounds = await db.select().from(tenderRounds).where(eq(tenderRounds.tenderId, id)).orderBy(asc(tenderRounds.roundNumber), asc(tenderRounds.createdAt));
  let estimate: TenderEstimateSummary | null = null;
  if (row.objectId) {
    const ests = await listObjectEstimates(db, row.objectId, role);
    const main = ests.find(e => e.kind === 'main') ?? ests[0];
    if (main) {
      const rev = Number(main.totals.revenue);
      const cost = main.totals.cost !== null ? Number(main.totals.cost) : null;
      const margin = cost !== null ? rev - cost : null;
      const pct = margin !== null && rev > 0 ? (margin / rev) * 100 : null;
      estimate = {
        estimateId: main.id,
        revenue: main.totals.revenue,
        cost: main.totals.cost,
        margin: margin !== null ? margin.toFixed(2) : null,
        marginPct: pct !== null ? pct.toFixed(1) : null,
      };
    }
  }
  return { ...view!, rounds: rounds.map(r => roundWithMargin(r, showCost)), estimate };
}

export async function createTender(db: Db, ctx: TenderCtx, input: TenderCreate): Promise<TenderRow> {
  const number = input.number?.trim() || (await generateTenderNumber(db, ctx.workspaceId));
  const [row] = await db
    .insert(tenders)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ctx.workspaceId,
      number,
      title: input.title,
      tenderType: input.tenderType,
      stage: input.stage,
      customerId: input.customerId ?? null,
      managerId: input.managerId ?? ctx.memberId,
      platformId: input.platformId ?? null,
      platform: input.platform,
      externalNumber: input.externalNumber,
      externalUrl: input.externalUrl,
      address: input.address,
      nmck: input.nmck ?? null,
      submittedPrice: input.submittedPrice ?? null,
      submissionDeadline: input.submissionDeadline ?? null,
      biddingDate: input.biddingDate ?? null,
      hasSecurity: input.hasSecurity,
      bidSecurityKind: input.bidSecurityKind,
      bidSecurityAmount: input.bidSecurityAmount ?? null,
      bidSecurityReturnDate: input.bidSecurityReturnDate ?? null,
      contractSecurityKind: input.contractSecurityKind,
      contractSecurityAmount: input.contractSecurityAmount ?? null,
      contractSecurityReturnDate: input.contractSecurityReturnDate ?? null,
      allowRebidding: input.allowRebidding,
      lostReason: input.lostReason,
      note: input.note,
    })
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'tender', recordId: row!.id, type: 'tender.created', payload: { number: row!.number } });
  return row!;
}

export async function updateTender(db: Db, ctx: TenderCtx, id: string, input: TenderUpdate): Promise<TenderRow> {
  const [existing] = await db.select().from(tenders).where(eq(tenders.id, id)).limit(1);
  if (!existing) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  const [row] = await db
    .update(tenders)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(tenders.id, id))
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'tender', recordId: id, type: 'tender.updated' });
  return row!;
}

export async function setTenderArchived(db: Db, ctx: TenderCtx, id: string, archived: boolean): Promise<TenderRow> {
  const [row] = await db
    .update(tenders)
    .set({ archivedAt: archived ? new Date() : null, updatedAt: new Date() })
    .where(eq(tenders.id, id))
    .returning();
  if (!row) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'tender', recordId: id, type: archived ? 'tender.archived' : 'tender.restored' });
  return row;
}

export async function listTenderPlatforms(db: Db, workspaceId: string): Promise<TenderPlatformRow[]> {
  return db.select().from(tenderPlatforms).where(eq(tenderPlatforms.workspaceId, workspaceId)).orderBy(desc(tenderPlatforms.isActive), asc(tenderPlatforms.name));
}

export async function createTenderPlatform(db: Db, ctx: TenderCtx, input: TenderPlatformCreate): Promise<TenderPlatformRow> {
  const [row] = await db
    .insert(tenderPlatforms)
    .values({ workspaceId: ctx.workspaceId, name: input.name, url: input.url, note: input.note, isActive: input.isActive })
    .returning();
  return row!;
}

export async function updateTenderPlatform(db: Db, id: string, input: TenderPlatformUpdate): Promise<TenderPlatformRow> {
  const [row] = await db
    .update(tenderPlatforms)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(tenderPlatforms.id, id))
    .returning();
  if (!row) throw new DomainError(404, 'tender_platform_not_found', 'Tender platform not found');
  return row;
}

export async function deleteTenderPlatform(db: Db, id: string): Promise<void> {
  const [deleted] = await db.delete(tenderPlatforms).where(eq(tenderPlatforms.id, id)).returning({ id: tenderPlatforms.id });
  if (!deleted) throw new DomainError(404, 'tender_platform_not_found', 'Tender platform not found');
}
