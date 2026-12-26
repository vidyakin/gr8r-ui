/* Монитор «сгорающих» кодов ЧЗ, поиск кода, возврат в оборот и пометка на перемаркировку. */
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { parseMarkingCode, type MarkingCodeStatus, type MarkingGroup } from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { markingCodes, markingEvents, products } from './schema';

export interface ExpiringCodeGroup {
  productId: string;
  productName: string;
  gtin: string;
  markingGroup: MarkingGroup;
  status: MarkingCodeStatus;
  count: number;
  oldestCreatedAt: string;
  ageDays: number;
  severity: 'fresh' | 'warn' | 'critical';
}

export async function listExpiringCodes(db: Db, workspaceId: string, warnDays = 30, criticalDays = 60) {
  const rows = await db
    .select({
      productId: markingCodes.productId,
      productName: products.name,
      gtin: markingCodes.gtin,
      markingGroup: markingCodes.markingGroup,
      status: markingCodes.status,
      cnt: sql<number>`count(*)::int`,
      oldest: sql<string>`min(${markingCodes.createdAt})::text`,
    })
    .from(markingCodes)
    .innerJoin(products, and(eq(products.id, markingCodes.productId), eq(products.workspaceId, workspaceId)))
    .where(and(eq(markingCodes.workspaceId, workspaceId), inArray(markingCodes.status, ['received', 'printed', 'applied'])))
    .groupBy(markingCodes.productId, products.name, markingCodes.gtin, markingCodes.markingGroup, markingCodes.status)
    .orderBy(sql`min(${markingCodes.createdAt}) asc`);

  const now = Date.now();
  let totalUnintroduced = 0;
  let warnCount = 0;
  let criticalCount = 0;

  const items: ExpiringCodeGroup[] = rows.map(r => {
    const oldestMs = Date.parse(r.oldest);
    const ageDays = Number.isFinite(oldestMs) ? Math.max(0, Math.floor((now - oldestMs) / 86_400_000)) : 0;
    const severity: 'fresh' | 'warn' | 'critical' = ageDays >= criticalDays ? 'critical' : ageDays >= warnDays ? 'warn' : 'fresh';
    totalUnintroduced += r.cnt;
    if (severity === 'warn') warnCount += r.cnt;
    if (severity === 'critical') criticalCount += r.cnt;
    return {
      productId: r.productId,
      productName: r.productName,
      gtin: r.gtin,
      markingGroup: r.markingGroup,
      status: r.status,
      count: r.cnt,
      oldestCreatedAt: r.oldest,
      ageDays,
      severity,
    };
  });

  return { warnDays, criticalDays, totalUnintroduced, warnCount, criticalCount, items };
}

export async function lookupMarkingCode(db: Db, workspaceId: string, rawCode: string) {
  const trimmed = rawCode.trim();
  if (!trimmed) throw new DomainError(422, 'marking_code_empty', 'Marking code is required');

  let shortCandidate = trimmed;
  try {
    const parsed = parseMarkingCode(trimmed);
    if (parsed?.shortCode) shortCandidate = parsed.shortCode;
  } catch {
    // разрешаем искать по точному shortCode или fullCode
  }

  const [row] = await db
    .select({
      id: markingCodes.id,
      productId: markingCodes.productId,
      productName: products.name,
      sku: products.sku,
      gtin: markingCodes.gtin,
      shortCode: markingCodes.shortCode,
      markingGroup: markingCodes.markingGroup,
      status: markingCodes.status,
      retiredAt: markingCodes.retiredAt,
      retireReason: markingCodes.retireReason,
      lastError: markingCodes.lastError,
      createdAt: markingCodes.createdAt,
    })
    .from(markingCodes)
    .innerJoin(products, and(eq(products.id, markingCodes.productId), eq(products.workspaceId, workspaceId)))
    .where(
      and(
        eq(markingCodes.workspaceId, workspaceId),
        or(eq(markingCodes.shortCode, shortCandidate), eq(markingCodes.fullCode, trimmed), eq(markingCodes.shortCode, trimmed)),
      ),
    )
    .limit(1);

  if (!row) throw new DomainError(404, 'marking_code_not_found', 'Marking code not found in registry');
  return row;
}

export async function returnMarkingCodeToCirculation(db: Db, ctx: DocCtx, codeId: string, reason = '') {
  const [code] = await db
    .select()
    .from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.id, codeId)))
    .limit(1);
  if (!code) throw new DomainError(404, 'marking_code_not_found', 'Marking code not found');
  if (code.status !== 'retired') {
    throw new DomainError(422, 'marking_code_not_retired', 'Only retired codes can be returned to circulation');
  }

  const [updated] = await db
    .update(markingCodes)
    .set({
      status: 'introduced',
      retiredAt: null,
      retireReason: null,
      retireDocId: null,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(markingCodes.id, code.id))
    .returning();

  await db.insert(markingEvents).values({
    workspaceId: ctx.workspaceId,
    codeId: code.id,
    eventType: 'return.to_circulation',
    fromStatus: code.status,
    toStatus: 'introduced',
    actorId: ctx.memberId,
    payload: { reason: reason.trim() },
  });
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.memberId,
    entity: 'marking_code',
    recordId: code.id,
    type: 'marking.returned_to_circulation',
    payload: { shortCode: code.shortCode, reason: reason.trim() },
  });

  return updated!;
}

export async function remarkMarkingCode(db: Db, ctx: DocCtx, codeId: string, reason = '') {
  const [code] = await db
    .select()
    .from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.id, codeId)))
    .limit(1);
  if (!code) throw new DomainError(404, 'marking_code_not_found', 'Marking code not found');
  if (code.status === 'rejected') {
    throw new DomainError(422, 'marking_code_already_rejected', 'Code is already marked for replacement');
  }

  const note = reason.trim() || 'Повреждение этикетки / перемаркировка';
  const [updated] = await db
    .update(markingCodes)
    .set({
      status: 'rejected',
      lastError: note,
      updatedAt: new Date(),
    })
    .where(eq(markingCodes.id, code.id))
    .returning();

  await db.insert(markingEvents).values({
    workspaceId: ctx.workspaceId,
    codeId: code.id,
    eventType: 'code.remark_requested',
    fromStatus: code.status,
    toStatus: 'rejected',
    actorId: ctx.memberId,
    payload: { reason: note },
  });
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.memberId,
    entity: 'marking_code',
    recordId: code.id,
    type: 'marking.remark_requested',
    payload: { shortCode: code.shortCode, reason: note },
  });

  return updated!;
}
