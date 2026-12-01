/* Фоновая синхронизация трекинга отправлений ТК (задача 1215):
   обработчик задачи delivery.carrier_track и периодический проход по активным отправлениям с безопасным пропуском без ключей. */
import { and, eq, inArray, sql as dsql } from 'drizzle-orm';
import {
  activeCarrierShipmentsForSync,
  DomainError,
  jobs,
  modulesByWorkspace,
  trackCarrierShipment,
  withContext,
  workspaceSecrets,
  type Sql,
} from '@erp/db';
import {
  CARRIER_PROVIDERS,
  CarrierApiError,
  carrierSecretKey,
  DELIVERY_CARRIER_TRACK_JOB,
  isCarrierProviderId,
  TransientError,
} from '@erp/shared';

export async function runCarrierTrackJob(sql: Sql, workspaceId: string, deliveryId: string): Promise<void> {
  try {
    await withContext(
      sql,
      { workspaceId, system: true },
      db => trackCarrierShipment(db, { workspaceId, memberId: null, role: 'owner' }, deliveryId, undefined, { rawErrors: true }),
      'app_user',
    );
  } catch (e) {
    if (e instanceof DomainError && (e.code === 'carrier_secret_missing' || e.code === 'not_found')) {
      return;
    }
    if (e instanceof CarrierApiError && e.kind === 'transient') {
      throw new TransientError(e.message);
    }
    throw e;
  }
}

export async function runCarrierSyncOnce(sql: Sql): Promise<number> {
  const candidates = await withContext(sql, {}, db => activeCarrierShipmentsForSync(db), 'app_worker');
  if (!candidates.length) return 0;
  const modules = await modulesByWorkspace(sql);
  let queued = 0;

  for (const s of candidates) {
    if (!modules.get(s.workspaceId)?.has('services')) continue;
    if (!isCarrierProviderId(s.provider)) continue;
    const reqFields = CARRIER_PROVIDERS[s.provider].secrets.required;
    const keys = reqFields.map(f => carrierSecretKey(s.provider as keyof typeof CARRIER_PROVIDERS, f));

    const added = await withContext(
      sql,
      {},
      async db => {
        if (keys.length) {
          const found = await db
            .select({ key: workspaceSecrets.key })
            .from(workspaceSecrets)
            .where(and(eq(workspaceSecrets.workspaceId, s.workspaceId), inArray(workspaceSecrets.key, keys)));
          if (found.length < keys.length) return false;
        }
        const [dup] = await db
          .select({ id: jobs.id })
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, s.workspaceId),
              eq(jobs.type, DELIVERY_CARRIER_TRACK_JOB),
              inArray(jobs.status, ['queued', 'running']),
              dsql`${jobs.payload}->>'deliveryId' = ${s.deliveryId}`,
            ),
          )
          .limit(1);
        if (dup) return false;
        await db.insert(jobs).values({
          workspaceId: s.workspaceId,
          type: DELIVERY_CARRIER_TRACK_JOB,
          payload: { deliveryId: s.deliveryId },
          maxAttempts: 4,
        });
        return true;
      },
      'app_worker',
    );
    if (added) queued++;
  }
  return queued;
}
