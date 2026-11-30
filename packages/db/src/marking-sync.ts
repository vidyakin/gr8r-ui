/* Ночная синхронизация статусов кодов с ГИС МТ (docs/plans/2026-11-07-marking.md, п. 11).
   Проход воркера (apps/worker/src/marking-sync.ts) раз в сутки на организацию: коды в статусах `introduced` и `transferred`
   пакетами уходят в True API (`cises/info`), из ответа обновляются статус, владелец, дата выбытия и причина.

   Авторизация: если в настройках есть постоянный токен ЛК (`crpt.<org>.api_key`) — работаем им, подпись ночью не нужна;
   иначе берём токен True API, полученный днём подписью. Токен живёт ~10 часов: если он истёк, проход закрывается
   статусом `token_expired` с понятной ошибкой, а не падает — иначе одна организация ломала бы весь проход воркера.

   Идемпотентность и параллельность:
   - частичный уникальный индекс `marking_sync_runs_running_uq` (workspace_id, organization_id) WHERE status = 'running'
     не даёт двум запускам (воркер и кнопка «Синхронизировать сейчас») идти одновременно;
   - проход воркера дополнительно проверяет час синхронизации и успешность сегодняшнего запуска (см. `markingSyncDue`).

   Размер пакета — MARKING_SYNC_BATCH_SIZE (500 кодов): `cises/info` принимает коды пачкой, но у запроса есть предел,
   и слишком большой пакет возвращается ошибкой целиком. Коды группируются по товарным группам: метод спрашивается
   отдельно по каждой группе (`?pg=`), сведения доступны только по подключённым группам участника. */
import { and, asc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import {
  MARKING_SYNC_BATCH_SIZE, MARKING_SYNCABLE_STATUSES,
  type MarkingCodeStatus, type MarkingGroup, type MarkingSyncStatus, type MarkingSyncTrigger,
} from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { getCrptClient, parseCisState, type CrptConnection } from './marking/crpt';
import { markingCodes, markingEvents, markingSettings, markingSyncRuns, organizations } from './schema';
import { readSecret } from './secrets';

export type MarkingSyncRun = typeof markingSyncRuns.$inferSelect;
type Settings = typeof markingSettings.$inferSelect;

/** Инициатор запуска: член воркспейса (ручная кнопка) или сам воркер (memberId = null) */
export interface MarkingSyncCtx {
  workspaceId: string;
  memberId: string | null;
}

/** Незакрытый проход старше этого времени считается зависшим (упавший воркер) и закрывается ошибкой */
const STALE_RUN_MS = 30 * 60 * 1000;

const settingsScope = (workspaceId: string, organizationId: string) =>
  and(eq(markingSettings.workspaceId, workspaceId), eq(markingSettings.organizationId, organizationId));

/** Ответ проверки доступа: либо рабочее подключение, либо причина, которую пишем в журнал синхронизации */
type SyncAuth =
  | { ok: true; connection: CrptConnection; token?: string }
  | { ok: false; status: Extract<MarkingSyncStatus, 'token_expired' | 'error'>; message: string };

/**
 * Доступ к True API для ночного прохода. Секреты читаются из хранилища (они зашифрованы и в API не отдаются),
 * поэтому ошибку расшифровки (сменился SECRETS_KEY) возвращаем как обычную ошибку прохода, а не 500.
 */
async function readAuth(db: Db, workspaceId: string, org: { id: string; inn: string }, settings: Settings): Promise<SyncAuth> {
  const connection: CrptConnection = { env: settings.env, inn: org.inn };
  const read = async (field: 'omsId' | 'omsConnection' | 'omsToken' | 'apiKey' | 'trueToken') => {
    const key = settings[`${field}Secret`];
    if (!key) return null;
    try {
      return await readSecret(db, workspaceId, key);
    } catch {
      return null;
    }
  };
  connection.omsId = await read('omsId');
  connection.omsConnection = await read('omsConnection');
  connection.omsToken = await read('omsToken');
  const apiKey = await read('apiKey');
  if (apiKey) return { ok: true, connection: { ...connection, apiKey } };
  const token = await read('trueToken');
  if (!token) {
    return {
      ok: false,
      status: 'error',
      message: 'Marking is not connected: save the CRPT credentials or sign in with the UKEP certificate to get a True API token',
    };
  }
  if (!settings.trueTokenExpiresAt || settings.trueTokenExpiresAt.getTime() <= Date.now()) {
    return {
      ok: false,
      status: 'token_expired',
      message: 'The True API token has expired: sign in with the UKEP certificate to renew it, or save a permanent API token',
    };
  }
  return { ok: true, connection, token };
}

/** Закрывает проход итогом и обновляет состояние настроек: срок/итог синхронизации и понятную ошибку. */
async function finishRun(
  db: Db,
  ctx: MarkingSyncCtx,
  run: MarkingSyncRun,
  result: { status: Exclude<MarkingSyncStatus, 'running'>; checked: number; updated: number; transferred: number; retired: number; error?: string },
) {
  const finishedAt = new Date();
  const [closed] = await db.update(markingSyncRuns).set({
    status: result.status,
    checkedCount: result.checked,
    updatedCount: result.updated,
    transferredCount: result.transferred,
    retiredCount: result.retired,
    errorMessage: result.error ?? null,
    finishedAt,
  }).where(and(eq(markingSyncRuns.workspaceId, ctx.workspaceId), eq(markingSyncRuns.id, run.id))).returning();
  const summary = {
    runId: run.id,
    trigger: run.trigger,
    status: result.status,
    checked: result.checked,
    updated: result.updated,
    transferred: result.transferred,
    retired: result.retired,
    finishedAt: finishedAt.toISOString(),
    ...(result.error ? { error: result.error } : {}),
  };
  await db.update(markingSettings).set({
    // при ошибке срок синхронизации не сдвигаем: в интерфейсе видно, когда проход последний раз удался
    ...(result.status === 'ok' ? { lastSyncAt: finishedAt } : {}),
    lastSyncSummary: summary,
    lastError: result.error ?? null,
    updatedAt: finishedAt,
  }).where(settingsScope(ctx.workspaceId, run.organizationId));
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.memberId,
    type: 'marking_sync.finished',
    entity: 'marking_sync',
    recordId: run.id,
    payload: { organizationId: run.organizationId, ...summary },
  });
  return closed!;
}

interface CodePatch {
  id: string;
  fromStatus: MarkingCodeStatus;
  toStatus: MarkingCodeStatus;
  ownerInn: string | null;
  ownerChangedAt: string | null;
  retiredAt: string | null;
  retireReason: string | null;
  error: string | null;
}

/** Обновляет пакет кодов одним запросом (jsonb_to_recordset) и пишет события только по изменившимся статусам. */
async function applyPatches(db: Db, ctx: MarkingSyncCtx, run: MarkingSyncRun, patches: CodePatch[]) {
  if (!patches.length) return 0;
  await db.execute(sql`update marking_codes c set
      status = imported.status,
      owner_inn = coalesce(imported.owner_inn, c.owner_inn),
      owner_changed_at = coalesce(imported.owner_changed_at::timestamptz, c.owner_changed_at),
      retired_at = coalesce(imported.retired_at::timestamptz, c.retired_at),
      retire_reason = coalesce(imported.retire_reason, c.retire_reason),
      last_checked_at = now(),
      last_error = imported.error,
      updated_at = now()
    from jsonb_to_recordset(${JSON.stringify(patches.map(p => ({
      id: p.id,
      status: p.toStatus,
      owner_inn: p.ownerInn,
      owner_changed_at: p.ownerChangedAt,
      retired_at: p.retiredAt,
      retire_reason: p.retireReason,
      error: p.error,
    })))}::jsonb) as imported(id uuid, status text, owner_inn text, owner_changed_at text, retired_at text, retire_reason text, error text)
    where c.workspace_id = ${ctx.workspaceId} and c.id = imported.id`);
  const changed = patches.filter(p => p.fromStatus !== p.toStatus);
  if (changed.length) {
    await db.insert(markingEvents).values(changed.map(p => ({
      workspaceId: ctx.workspaceId,
      codeId: p.id,
      eventType: p.toStatus === 'retired' ? 'sync.retired' : 'sync.transferred',
      fromStatus: p.fromStatus,
      toStatus: p.toStatus,
      payload: {
        runId: run.id,
        trigger: run.trigger,
        ...(p.ownerInn ? { ownerInn: p.ownerInn } : {}),
        ...(p.retiredAt ? { retiredAt: p.retiredAt } : {}),
        ...(p.retireReason ? { retireReason: p.retireReason } : {}),
      },
    })));
  }
  return changed.length;
}

/** Собирает правку кода по ответу ЧЗ: нет сведений по коду (ошибка ЧЗ) — фиксируем проверку и текст ошибки. */
function patchOf(
  code: { id: string; status: MarkingCodeStatus },
  row: unknown,
  ownInn: string,
  observedAt: Date,
): CodePatch {
  const state = parseCisState(row, ownInn);
  if (!state) {
    return { id: code.id, fromStatus: code.status, toStatus: code.status, ownerInn: null, ownerChangedAt: null, retiredAt: null, retireReason: null, error: 'CRPT returned no information for this code' };
  }
  const base = { id: code.id, fromStatus: code.status, ownerInn: state.ownerInn, error: null };
  if (state.state === 'retired') {
    return {
      ...base,
      toStatus: 'retired',
      ownerChangedAt: null,
      retiredAt: (state.retiredAt ?? observedAt).toISOString(),
      retireReason: state.retireReason,
    };
  }
  if (state.state === 'transferred') {
    return {
      ...base,
      toStatus: 'transferred',
      // ЧЗ не всегда отдаёт дату передачи — тогда фиксируем момент, когда её увидели мы
      ownerChangedAt: (state.ownerChangedAt ?? observedAt).toISOString(),
      retiredAt: null,
      retireReason: null,
    };
  }
  return {
    id: code.id,
    fromStatus: code.status,
    toStatus: code.status,
    ownerInn: state.ownerInn,
    ownerChangedAt: null,
    retiredAt: null,
    retireReason: null,
    error: null,
  };
}

/**
 * Один проход синхронизации по организации: коды `introduced` и `transferred` пакетами спрашиваются в True API,
 * ответ применяется к реестру. Любая внешняя ошибка закрывает проход статусом `error` (ручной вызов получает
 * запись журнала, а не 500), и только ошибки правил (нет настроек, нет групп, проход уже идёт) — DomainError.
 */
export async function syncOrganizationMarkingCodes(
  db: Db,
  ctx: MarkingSyncCtx,
  organizationId: string,
  trigger: MarkingSyncTrigger,
): Promise<MarkingSyncRun> {
  const [org] = await db.select({ id: organizations.id, name: organizations.name, inn: organizations.inn })
    .from(organizations)
    .where(and(eq(organizations.workspaceId, ctx.workspaceId), eq(organizations.id, organizationId), isNull(organizations.archivedAt)));
  if (!org) throw new DomainError(404, 'not_found', 'Organization not found');
  const [settings] = await db.select().from(markingSettings).where(settingsScope(ctx.workspaceId, org.id));
  if (!settings) throw new DomainError(422, 'marking_settings_required', 'Save marking settings first');
  if (!settings.enabledGroups.length) throw new DomainError(422, 'marking_sync_disabled', 'Marking is disabled: choose at least one product group');

  // Зависший проход (упавший воркер) не должен блокировать организацию навсегда
  const now = new Date();
  await db.update(markingSyncRuns).set({ status: 'error', errorMessage: 'The synchronization run did not finish', finishedAt: now })
    .where(and(
      eq(markingSyncRuns.workspaceId, ctx.workspaceId),
      eq(markingSyncRuns.organizationId, org.id),
      eq(markingSyncRuns.status, 'running'),
      lt(markingSyncRuns.startedAt, new Date(now.getTime() - STALE_RUN_MS)),
    ));

  // Параллельный запуск отсекает частичный уникальный индекс: конфликт не прерывает транзакцию, просто нет строки
  const [created] = await db.insert(markingSyncRuns).values({
    workspaceId: ctx.workspaceId,
    organizationId: org.id,
    trigger,
    status: 'running',
    startedAt: now,
  }).onConflictDoNothing({
    target: [markingSyncRuns.workspaceId, markingSyncRuns.organizationId],
    where: sql`${markingSyncRuns.status} = 'running'`,
  }).returning();
  if (!created) throw new DomainError(409, 'marking_sync_running', 'A marking synchronization is already running for this organization');
  const run = created;

  const auth = await readAuth(db, ctx.workspaceId, org, settings);
  if (!auth.ok) {
    return finishRun(db, ctx, run, { status: auth.status, checked: 0, updated: 0, transferred: 0, retired: 0, error: auth.message });
  }

  const client = getCrptClient(settings.env);
  const counts = { checked: 0, updated: 0, transferred: 0, retired: 0 };
  let cursor: string | null = null;
  // Курсор по id (uuid v7 — монотонный): обновлённые коды не сдвигают страницы и не проверяются дважды за проход
  for (;;) {
    const batch = await db.select({
      id: markingCodes.id,
      shortCode: markingCodes.shortCode,
      markingGroup: markingCodes.markingGroup,
      status: markingCodes.status,
    }).from(markingCodes)
      .where(and(
        eq(markingCodes.workspaceId, ctx.workspaceId),
        eq(markingCodes.organizationId, org.id),
        inArray(markingCodes.status, [...MARKING_SYNCABLE_STATUSES]),
        inArray(markingCodes.markingGroup, settings.enabledGroups),
        cursor ? gt(markingCodes.id, cursor) : undefined,
      ))
      .orderBy(asc(markingCodes.id))
      .limit(MARKING_SYNC_BATCH_SIZE);
    if (!batch.length) break;
    cursor = batch[batch.length - 1]!.id;

    const byGroup = new Map<MarkingGroup, typeof batch>();
    for (const code of batch) byGroup.set(code.markingGroup, [...(byGroup.get(code.markingGroup) ?? []), code]);

    for (const [group, codes] of byGroup) {
      let rows: unknown[];
      try {
        rows = await client.cisesInfo(auth.connection, group, codes.map(code => code.shortCode), auth.token);
      } catch {
        // Текст внешней ошибки не сохраняем: в нём бывают адреса и токены; причина видна по статусу прохода.
        // Уже применённые пакеты остаются в реестре, счётчики — в журнале: проход можно повторить.
        return finishRun(db, ctx, run, { ...counts, status: 'error', error: 'CRPT request failed: code information is unavailable' });
      }
      const byCode = new Map<string, unknown>();
      for (const row of rows) {
        const cis = (row as { cisInfo?: { cis?: unknown } } | null)?.cisInfo?.cis;
        if (typeof cis === 'string') byCode.set(cis, row);
      }
      const observedAt = new Date();
      const patches: CodePatch[] = [];
      for (const code of codes) {
        const row = byCode.get(code.shortCode);
        const patch = row
          ? patchOf(code, row, org.inn, observedAt)
          : { id: code.id, fromStatus: code.status, toStatus: code.status, ownerInn: null, ownerChangedAt: null, retiredAt: null, retireReason: null, error: 'CRPT returned no information for this code' };
        patches.push(patch);
        counts.checked++;
        // Счётчики передачи и выбытия — только по изменившимся кодам: это итог прохода, а не состояние реестра
        if (patch.toStatus !== patch.fromStatus) {
          if (patch.toStatus === 'transferred') counts.transferred++;
          if (patch.toStatus === 'retired') counts.retired++;
        }
      }
      counts.updated += await applyPatches(db, ctx, run, patches);
    }
  }
  return finishRun(db, ctx, run, { ...counts, status: 'ok' });
}

/**
 * Пора ли запускать ночную синхронизацию организации: наступил час синхронизации по часовому поясу воркспейса,
 * успешного прохода сегодня ещё не было, и прошлая попытка не начата только что (повтор после ошибки — не чаще раза в час).
 * Проверка живёт здесь, потому что её же использует воркер: без неё повторный проход плодил бы журнал каждый час.
 */
export async function markingSyncDue(
  db: Db,
  workspaceId: string,
  organizationId: string,
  opts: { syncHour: number; hour: number; today: string; timezone: string; at: Date },
): Promise<boolean> {
  const { syncHour, hour, today, timezone, at } = opts;
  if (hour < syncHour) return false;
  const rows = await db.select({ status: markingSyncRuns.status, startedAt: markingSyncRuns.startedAt })
    .from(markingSyncRuns)
    .where(and(
      eq(markingSyncRuns.workspaceId, workspaceId),
      eq(markingSyncRuns.organizationId, organizationId),
      eq(markingSyncRuns.trigger, 'nightly'),
      // начало локальных суток воркспейса: «сегодня» считается по его часовому поясу, а не по UTC
      gt(markingSyncRuns.startedAt, sql`(${today}::timestamp at time zone ${timezone})`),
    ))
    .orderBy(asc(markingSyncRuns.startedAt));
  if (rows.some(row => row.status === 'ok')) return false;
  const retryGate = at.getTime() - 60 * 60 * 1000;
  return rows.every(row => row.startedAt.getTime() < retryGate);
}