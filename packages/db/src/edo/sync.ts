/* Синхронизация событий ЭДО (опрос оператора, обновление статусов, журнал проходов, обзор; задача #1529). */
import { and, count, eq, lt, sql } from 'drizzle-orm';
import type { EdoSyncTrigger } from '@erp/shared';
import type { Db } from '../client';
import type { DocCtx } from '../documents';
import { DomainError } from '../errors';
import { recordEvent } from '../events';
import { companies, edoConnections, edoDocuments, edoEvents, edoSyncRuns } from '../schema';
import { resolveEdoAdapter } from './fake-adapter';
import { loadEdoAuthContext } from './service';

const STALE_RUN_MS = 15 * 60 * 1000;

/** Пора ли запускать плановый опрос подключения с учётом syncIntervalMin */
export function edoSyncDue(
  conn: { enabled: boolean; syncEnabled: boolean; syncIntervalMin: number; lastSyncAt: Date | null },
  at: Date = new Date(),
): boolean {
  if (!conn.enabled || !conn.syncEnabled) return false;
  if (!conn.lastSyncAt) return true;
  return at.getTime() - conn.lastSyncAt.getTime() >= conn.syncIntervalMin * 60_000;
}

/** Опрос событий одного подключения ЭДО, обновление статусов и запись в edo_sync_runs */
export async function syncEdoConnection(
  db: Db,
  ctx: DocCtx,
  connectionId: string,
  trigger: EdoSyncTrigger = 'scheduled',
  procEnv = process.env,
) {
  const { conn, auth } = await loadEdoAuthContext(db, ctx.workspaceId, connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) {
    throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered yet`);
  }

  // Закрываем зависшие проходы старше 15 минут
  const staleBefore = new Date(Date.now() - STALE_RUN_MS);
  await db
    .update(edoSyncRuns)
    .set({ status: 'error', errorText: 'Sync run timed out', finishedAt: new Date() })
    .where(
      and(
        eq(edoSyncRuns.workspaceId, ctx.workspaceId),
        eq(edoSyncRuns.connectionId, conn.id),
        eq(edoSyncRuns.status, 'running'),
        lt(edoSyncRuns.startedAt, staleBefore),
      ),
    );

  let run: typeof edoSyncRuns.$inferSelect;
  try {
    const [inserted] = await db
      .insert(edoSyncRuns)
      .values({ workspaceId: ctx.workspaceId, connectionId: conn.id, trigger, status: 'running' })
      .returning();
    run = inserted!;
  } catch (err) {
    const code = (err as { code?: string; cause?: { code?: string } })?.code ?? (err as { cause?: { code?: string } })?.cause?.code;
    if (code === '23505') throw new DomainError(409, 'edo_sync_running', 'EDO sync is already running for this connection');
    throw err;
  }

  let fetchedCount = 0;
  let updatedCount = 0;

  try {
    const polled = await adapter.pollEvents(auth, conn.lastEventCursor);
    fetchedCount = polled.events.length;

    for (const ev of polled.events) {
      const [existing] = await db
        .select()
        .from(edoDocuments)
        .where(
          and(
            eq(edoDocuments.workspaceId, ctx.workspaceId),
            eq(edoDocuments.connectionId, conn.id),
            eq(edoDocuments.externalEntityId, ev.externalEntityId),
          ),
        )
        .limit(1);

      if (existing) {
        if (existing.status !== ev.status || (ev.rejectionReason && existing.rejectionReason !== ev.rejectionReason)) {
          const now = new Date();
          await db
            .update(edoDocuments)
            .set({
              status: ev.status,
              rejectionReason: ev.rejectionReason ?? existing.rejectionReason,
              signedAt: ev.status === 'signed' ? (existing.signedAt ?? now) : existing.signedAt,
              updatedAt: now,
            })
            .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, existing.id)));

          await db.insert(edoEvents).values({
            workspaceId: ctx.workspaceId,
            edoDocId: existing.id,
            eventType: 'sync.status_changed',
            statusFrom: existing.status,
            statusTo: ev.status,
            externalEventId: ev.externalEventId,
            payload: ev.raw ?? null,
          });

          await recordEvent(db, {
            workspaceId: ctx.workspaceId,
            type: 'edo.document_updated',
            entity: 'edo_document',
            actorId: ctx.memberId,
            payload: { edoDocId: existing.id, sourceDocId: existing.sourceDocId, status: ev.status },
          });
          updatedCount++;
        }
      } else if (ev.direction === 'in') {
        let counterpartyId: string | null = null;
        if (ev.counterpartyInn) {
          const [cp] = await db
            .select({ id: companies.id })
            .from(companies)
            .where(and(eq(companies.workspaceId, ctx.workspaceId), eq(companies.inn, ev.counterpartyInn)))
            .limit(1);
          counterpartyId = cp?.id ?? null;
        }

        const [created] = await db
          .insert(edoDocuments)
          .values({
            workspaceId: ctx.workspaceId,
            connectionId: conn.id,
            organizationId: conn.organizationId,
            counterpartyId,
            direction: 'in',
            docType: ev.docType,
            status: ev.status,
            externalMessageId: ev.externalMessageId,
            externalEntityId: ev.externalEntityId,
            fileName: ev.fileName ?? null,
            docNumber: ev.docNumber ?? null,
            docDate: ev.docDate ?? null,
            totalAmount: ev.totalAmount ?? null,
          })
          .onConflictDoNothing()
          .returning();

        if (created) {
          await db.insert(edoEvents).values({
            workspaceId: ctx.workspaceId,
            edoDocId: created.id,
            eventType: 'incoming.received',
            statusFrom: null,
            statusTo: created.status,
            externalEventId: ev.externalEventId,
            payload: ev.raw ?? null,
          });
          await recordEvent(db, {
            workspaceId: ctx.workspaceId,
            type: 'edo.document_received',
            entity: 'edo_document',
            actorId: ctx.memberId,
            payload: { edoDocId: created.id, docNumber: created.docNumber, status: created.status },
          });
          updatedCount++;
        }
      }
    }

    const finishedAt = new Date();
    await db
      .update(edoConnections)
      .set({
        lastEventCursor: polled.nextCursor ?? conn.lastEventCursor,
        lastSyncAt: finishedAt,
        lastError: null,
        updatedAt: finishedAt,
      })
      .where(and(eq(edoConnections.workspaceId, ctx.workspaceId), eq(edoConnections.id, conn.id)));

    const [doneRun] = await db
      .update(edoSyncRuns)
      .set({ status: 'ok', fetchedCount, updatedCount, finishedAt })
      .where(and(eq(edoSyncRuns.workspaceId, ctx.workspaceId), eq(edoSyncRuns.id, run.id)))
      .returning();
    return doneRun!;
  } catch (err) {
    const isAuth = err instanceof DomainError && err.status === 401;
    const errText = (err instanceof Error ? err.message : String(err)).slice(0, 500);
    const finishedAt = new Date();
    await db
      .update(edoConnections)
      .set({ lastSyncAt: finishedAt, lastError: errText, updatedAt: finishedAt })
      .where(and(eq(edoConnections.workspaceId, ctx.workspaceId), eq(edoConnections.id, conn.id)));
    const [failedRun] = await db
      .update(edoSyncRuns)
      .set({ status: isAuth ? 'auth_expired' : 'error', fetchedCount, updatedCount, errorText: errText, finishedAt })
      .where(and(eq(edoSyncRuns.workspaceId, ctx.workspaceId), eq(edoSyncRuns.id, run.id)))
      .returning();
    return failedRun!;
  }
}

/** Сводка раздела /edo: счётчики документов по направлениям и статусам, активные подключения */
export async function edoOverview(db: Db, workspaceId: string) {
  const rows = await db
    .select({
      direction: edoDocuments.direction,
      status: edoDocuments.status,
      cnt: count(),
    })
    .from(edoDocuments)
    .where(eq(edoDocuments.workspaceId, workspaceId))
    .groupBy(edoDocuments.direction, edoDocuments.status);

  const [connStats] = await db
    .select({
      total: count(),
      active: sql<number>`count(*) filter (where ${edoConnections.enabled} = true)`,
      lastSyncAt: sql<Date | null>`max(${edoConnections.lastSyncAt})`,
    })
    .from(edoConnections)
    .where(eq(edoConnections.workspaceId, workspaceId));

  let outTotal = 0;
  let outSigned = 0;
  let inTotal = 0;
  let inAwaitingSign = 0;
  let errors = 0;

  for (const r of rows) {
    const n = Number(r.cnt);
    if (r.direction === 'out') {
      outTotal += n;
      if (r.status === 'signed') outSigned += n;
    } else {
      inTotal += n;
      if (r.status === 'awaiting_sign') inAwaitingSign += n;
    }
    if (r.status === 'error' || r.status === 'rejected') errors += n;
  }

  return {
    outTotal,
    outSigned,
    inTotal,
    inAwaitingSign,
    errors,
    connectionsTotal: Number(connStats?.total ?? 0),
    connectionsActive: Number(connStats?.active ?? 0),
    lastSyncAt: connStats?.lastSyncAt ?? null,
  };
}
