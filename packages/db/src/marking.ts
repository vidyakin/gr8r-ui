/* Настройки и реестр «Честного ЗНАКа» (docs/plans/2026-11-07-marking.md). */
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import {
  CRPT_SECRET_PREFIX, isValidGtin, MARKING_CODE_STATUSES, MARKING_GROUP_IDS, MARKING_GROUPS, MARKING_SECRET_FIELDS, MARKING_TERMINAL_STATUSES,
  parseCsv, parseMarkingCode, type MarkingCodesQuery, type MarkingCodeStatus, type MarkingDocumentsQuery,
  type MarkingGroup, type MarkingOverviewQuery, type MarkingProductsBulk, type MarkingSettingsUpdate, type MarkingSyncRunsQuery,
} from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent, recordEvents } from './events';
import { CrptError, getCrptClient, type CrptChallenge, type CrptConnection } from './marking/crpt';
import { documents, markingCodes, markingDocuments, markingEvents, markingSettings, markingSyncRuns, members, organizations, products, workspaces } from './schema';
import { deleteSecret, readSecret, setSecret } from './secrets';
import { uuidv7 } from './uuid';

type Settings = typeof markingSettings.$inferSelect;
const SECRET_NAMES = { omsId: 'oms_id', omsConnection: 'oms_connection', apiKey: 'api_key' } as const;
const secretKey = (organizationId: string, name: string) => `${CRPT_SECRET_PREFIX}${organizationId}.${name}`;
const settingsScope = (workspaceId: string, organizationId: string) =>
  and(eq(markingSettings.workspaceId, workspaceId), eq(markingSettings.organizationId, organizationId));

function settingsView(org: { id: string; name: string; inn: string }, settings?: Settings | null) {
  return {
    organizationId: org.id,
    configured: !!settings,
    organizationName: org.name,
    inn: org.inn,
    enabledGroups: settings?.enabledGroups ?? [],
    env: settings?.env ?? 'sandbox',
    orderReservePct: settings?.orderReservePct ?? 5,
    syncHour: settings?.syncHour ?? 3,
    hasOmsId: !!settings?.omsIdSecret,
    hasOmsConnection: !!settings?.omsConnectionSecret,
    hasOmsToken: !!settings?.omsTokenSecret,
    hasApiKey: !!settings?.apiKeySecret,
    hasTrueToken: !!settings?.trueTokenSecret,
    trueTokenExpiresAt: settings?.trueTokenExpiresAt ?? null,
    lastSyncAt: settings?.lastSyncAt ?? null,
    lastSyncSummary: settings?.lastSyncSummary ?? null,
    lastError: settings?.lastError ?? null,
  };
}

export async function listMarkingSettings(db: Db, workspaceId: string) {
  const rows = await db.select({
    org: { id: organizations.id, name: organizations.name, inn: organizations.inn },
    settings: markingSettings,
  }).from(organizations)
    .leftJoin(markingSettings, and(eq(markingSettings.workspaceId, organizations.workspaceId), eq(markingSettings.organizationId, organizations.id)))
    .where(and(eq(organizations.workspaceId, workspaceId), isNull(organizations.archivedAt)))
    .orderBy(desc(organizations.isDefault), asc(organizations.name), asc(organizations.id));
  return rows.map(({ org, settings }) => settingsView(org, settings));
}

/** Блокировка организации сериализует запись настроек, выдачу challenge и смену статуса кода. */
async function lockOrganization(db: Db, workspaceId: string, organizationId: string) {
  const [org] = await db.select({ id: organizations.id, name: organizations.name, inn: organizations.inn })
    .from(organizations)
    .where(and(eq(organizations.workspaceId, workspaceId), eq(organizations.id, organizationId), isNull(organizations.archivedAt)))
    .for('no key update');
  if (!org) throw new DomainError(404, 'not_found', 'Organization not found');
  return org;
}

async function dropSecret(db: Db, ctx: DocCtx, key: string) {
  try {
    await deleteSecret(db, ctx, key);
  } catch (error) {
    if (!(error instanceof DomainError) || error.status !== 404) throw error;
  }
}

export async function updateMarkingSettings(db: Db, ctx: DocCtx, organizationId: string, input: MarkingSettingsUpdate) {
  const org = await lockOrganization(db, ctx.workspaceId, organizationId);
  const scope = settingsScope(ctx.workspaceId, org.id);
  const [before] = await db.select().from(markingSettings).where(scope);
  const { enabledGroups, env, orderReservePct, syncHour } = input;
  if (enabledGroups) {
    if (enabledGroups.includes('milk') && !before?.enabledGroups.includes('milk')) {
      const [ws] = await db.select({ options: workspaces.industryOptions }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId));
      if (!ws?.options.includes('food')) throw new DomainError(422, 'marking_food_required', 'Dairy marking requires the Food industry option');
    }
    const removed = before?.enabledGroups.filter(group => !enabledGroups.includes(group)) ?? [];
    if (removed.length) {
      const active = await db.select({ group: markingCodes.markingGroup, count: count() }).from(markingCodes)
        .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.organizationId, org.id),
          inArray(markingCodes.markingGroup, removed), notInArray(markingCodes.status, [...MARKING_TERMINAL_STATUSES])))
        .groupBy(markingCodes.markingGroup);
      if (active.length) {
        const count = active.reduce((n, group) => n + group.count, 0);
        throw new DomainError(422, 'marking_group_has_active_codes', `Cannot disable groups with ${count} active marking code(s)`, { count, groups: active });
      }
    }
  }

  const patch: Partial<Settings> = { enabledGroups, env, orderReservePct, syncHour, updatedAt: new Date() };
  // Доступы и результаты проверки привязаны к контуру.
  const envChanged = !!before && env !== undefined && env !== before.env;
  for (const field of MARKING_SECRET_FIELDS) {
    const value = input[field];
    if (value === undefined && !envChanged) continue;
    const key = secretKey(org.id, SECRET_NAMES[field]);
    if (value) await setSecret(db, ctx, key, value);
    else if (before?.[`${field}Secret`]) await dropSecret(db, ctx, key);
    patch[`${field}Secret`] = value ? key : null;
  }
  if (envChanged || input.omsConnection !== undefined) {
    if (before?.omsTokenSecret) await dropSecret(db, ctx, before.omsTokenSecret);
    patch.omsTokenSecret = null;
  }
  if (envChanged) {
    if (before.trueTokenSecret) await dropSecret(db, ctx, before.trueTokenSecret);
    await dropSecret(db, ctx, secretKey(org.id, 'challenge'));
    Object.assign(patch, { trueTokenSecret: null, trueTokenExpiresAt: null, lastSyncAt: null, lastSyncSummary: null, lastError: null });
  }
  const [settings] = await db.insert(markingSettings).values({ ...patch, workspaceId: ctx.workspaceId, organizationId: org.id })
    .onConflictDoUpdate({ target: [markingSettings.workspaceId, markingSettings.organizationId], set: patch })
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_settings.updated', entity: 'marking_settings', recordId: settings!.id, payload: { organizationId } });
  return settingsView(org, settings);
}

/** Подключение организации к ЧЗ: настройки, секреты доступов и адаптер контура. Экспортируется для заказов кодов */
export async function crptConnectionOf(db: Db, ctx: DocCtx, organizationId: string) {
  const org = await lockOrganization(db, ctx.workspaceId, organizationId);
  const [settings] = await db.select().from(markingSettings).where(settingsScope(ctx.workspaceId, org.id));
  if (!settings) throw new DomainError(422, 'marking_settings_required', 'Save marking settings first');
  if (!/^\d{10}(\d{2})?$/.test(org.inn)) throw new DomainError(422, 'marking_inn_required', 'The organization must have a tax ID');
  const connection: CrptConnection = { env: settings.env, inn: org.inn };
  for (const field of MARKING_SECRET_FIELDS) {
    const key = settings[`${field}Secret`];
    if (key) connection[field] = await readSecret(db, ctx.workspaceId, key);
  }
  if (settings.omsTokenSecret) {
    connection.omsToken = await readSecret(db, ctx.workspaceId, settings.omsTokenSecret);
  }
  return { org, settings, connection, client: getCrptClient(settings.env) };
}

const CHALLENGE_TTL = 5 * 60 * 1000;
type SavedChallenge = CrptChallenge & {
  omsChallenge?: CrptChallenge;
  memberId: DocCtx['memberId'];
  expiresAt: number;
  simulated: boolean;
  inn: string;
};

export async function createAuthChallenge(db: Db, ctx: DocCtx, organizationId: string) {
  const { client, connection, org } = await crptConnectionOf(db, ctx, organizationId);
  const challenge = await callCrpt(() => client.createAuthChallenge(connection, uuidv7()), 'challenge');
  const omsChallenge = connection.omsConnection
    ? await callCrpt(() => client.createAuthChallenge(connection, uuidv7()), 'challenge')
    : undefined;
  const saved: SavedChallenge = {
    ...challenge,
    ...(omsChallenge ? { omsChallenge } : {}),
    memberId: ctx.memberId,
    expiresAt: Date.now() + CHALLENGE_TTL,
    simulated: !!client.simulated,
    inn: connection.inn,
  };
  await setSecret(db, ctx, secretKey(org.id, 'challenge'), JSON.stringify(saved));
  return {
    challengeId: challenge.id,
    dataBase64: challenge.dataBase64,
    simulated: saved.simulated,
    ...(omsChallenge ? { omsChallenge: { challengeId: omsChallenge.id, dataBase64: omsChallenge.dataBase64 } } : {}),
  };
}

async function callCrpt<T>(action: () => Promise<T>, step?: 'challenge' | 'auth' | 'oms_auth' | 'cises_info' | 'oms_ping'): Promise<T> {
  try {
    return await action();
  } catch (error) {
    const details: Record<string, unknown> = {};
    if (step) details.step = step;
    if (error instanceof CrptError) {
      details.reasonCode = error.reasonCode;
      if (error.httpStatus) details.httpStatus = error.httpStatus;
      if (error.detail) details.remoteMessage = error.detail;
    }
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[marking] CRPT request failed', { step, ...(error instanceof CrptError ? { reasonCode: error.reasonCode, httpStatus: error.httpStatus } : {}), message: error instanceof Error ? error.message : String(error) });
    }
    throw new DomainError(422, 'marking_connection_failed', 'The CRPT connection check failed', Object.keys(details).length ? details : undefined);
  }
}

export async function verifyAuthSignature(
  db: Db,
  ctx: DocCtx,
  organizationId: string,
  challengeId: string,
  signature: string,
  oms?: { challengeId?: string; signature?: string },
) {
  const { client, org, connection, settings } = await crptConnectionOf(db, ctx, organizationId);
  const challengeKey = secretKey(org.id, 'challenge');
  const raw = await readSecret(db, ctx.workspaceId, challengeKey);
  const saved: SavedChallenge | null = raw ? JSON.parse(raw) : null;
  if (!saved || saved.id !== challengeId || saved.memberId !== ctx.memberId || saved.expiresAt <= Date.now() ||
    saved.inn !== org.inn || saved.simulated !== !!client.simulated) {
    throw new DomainError(422, 'marking_challenge_invalid', 'The signing challenge is invalid or has expired');
  }
  if (saved.omsChallenge && (!oms?.signature || oms.challengeId !== saved.omsChallenge.id)) {
    throw new DomainError(422, 'marking_challenge_invalid', 'The signing challenge is invalid or has expired');
  }
  const { token, expiresIn } = await callCrpt(() => client.verifyAuthSignature(connection, saved, signature), 'auth');
  let omsToken: string | undefined;
  if (saved.omsChallenge && oms?.signature && connection.omsConnection) {
    omsToken = (await callCrpt(() => client.verifyOmsAuthSignature(connection, saved.omsChallenge!, oms.signature!), 'oms_auth')).token;
  }
  const effectiveConnection: CrptConnection = omsToken ? { ...connection, omsToken } : connection;
  const [code] = await db.select({ shortCode: markingCodes.shortCode, markingGroup: markingCodes.markingGroup }).from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.organizationId, org.id),
      settings.enabledGroups.length ? inArray(markingCodes.markingGroup, settings.enabledGroups) : sql`false`))
    .orderBy(markingCodes.id).limit(1);
  if (code) {
    await callCrpt(async () => {
      const rows = await client.cisesInfo(effectiveConnection, code.markingGroup, [code.shortCode], token);
      if (!rows.some(row => row && typeof row === 'object' && 'cisInfo' in row && !('errorCode' in row && row.errorCode))) {
        throw new Error('CRPT did not return code information');
      }
    }, 'cises_info');
  } else if (effectiveConnection.omsId && effectiveConnection.omsToken) {
    await callCrpt(() => client.ping(effectiveConnection), 'oms_ping');
  }
  const trueTokenSecret = secretKey(org.id, 'true_token');
  const trueTokenExpiresAt = new Date(Date.now() + expiresIn * 1000);
  await setSecret(db, ctx, trueTokenSecret, token);
  let omsTokenSecret = settings.omsTokenSecret;
  if (omsToken) {
    omsTokenSecret = secretKey(org.id, 'oms_token');
    await setSecret(db, ctx, omsTokenSecret, omsToken);
  }
  await deleteSecret(db, ctx, challengeKey);
  const [updated] = await db.update(markingSettings).set({ trueTokenSecret, trueTokenExpiresAt, omsTokenSecret, updatedAt: new Date() })
    .where(settingsScope(ctx.workspaceId, org.id)).returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_settings.updated', entity: 'marking_settings', recordId: settings.id, payload: { organizationId } });
  return { ...settingsView(org, updated), simulated: saved.simulated };
}

export async function enabledMarkingGroups(db: Db, workspaceId: string): Promise<MarkingGroup[]> {
  const rows = await db.select({ groups: markingSettings.enabledGroups }).from(markingSettings)
    .innerJoin(organizations, and(eq(markingSettings.workspaceId, organizations.workspaceId), eq(markingSettings.organizationId, organizations.id)))
    .where(and(eq(markingSettings.workspaceId, workspaceId), isNull(organizations.archivedAt)));
  const enabled = new Set(rows.flatMap(row => row.groups));
  return MARKING_GROUP_IDS.filter(group => enabled.has(group));
}

export async function requireEnabledMarkingGroup(db: Db, workspaceId: string, group: MarkingGroup | null | undefined) {
  if (!group || !(await enabledMarkingGroups(db, workspaceId)).includes(group)) {
    throw new DomainError(422, 'marking_group_disabled', 'Select an enabled marking group');
  }
  return group;
}

export function assertMarkableProduct(kind: string, isKit: boolean) {
  if (kind !== 'goods' || isKit) throw new DomainError(422, 'marking_goods_only', 'Only stock goods can be marked');
}

async function recordProductUpdates(db: Db, ctx: DocCtx, productIds: string[]) {
  await recordEvents(db, productIds.map(recordId => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'product.updated', entity: 'product', recordId,
  })), { notify: productIds.length <= 50 });
}

export async function bulkUpdateProductMarking(db: Db, ctx: DocCtx, input: MarkingProductsBulk) {
  const productIds = [...new Set(input.productIds.map(id => id.toLowerCase()))].sort();
  const group = input.markingEnabled ? await requireEnabledMarkingGroup(db, ctx.workspaceId, input.markingGroup) : null;
  const rows: { id: string; kind: string; isKit: boolean }[] = [];
  for (let i = 0; i < productIds.length; i += 5000) {
    rows.push(
      ...(await db.select({ id: products.id, kind: products.kind, isKit: products.isKit }).from(products)
        .where(and(eq(products.workspaceId, ctx.workspaceId), inArray(products.id, productIds.slice(i, i + 5000)), isNull(products.archivedAt)))
        .orderBy(products.id).for('update')),
    );
  }
  if (rows.length !== productIds.length) throw new DomainError(404, 'not_found', 'Some products were not found');
  if (group) for (const product of rows) assertMarkableProduct(product.kind, product.isKit);
  const patch = {
    markingEnabled: input.markingEnabled,
    ...(group ? { markingGroup: group, markingKind: input.markingKind } : {}),
    ...(group && MARKING_GROUPS[group].requiresBatch ? { trackBatches: true } : {}),
  };
  const now = new Date();
  for (let i = 0; i < productIds.length; i += 5000) {
    await db.update(products).set({ ...patch, updatedAt: now })
      .where(and(eq(products.workspaceId, ctx.workspaceId), inArray(products.id, productIds.slice(i, i + 5000))));
  }
  await recordProductUpdates(db, ctx, productIds);
  return { updated: rows.length };
}

export async function importMarkingGtin(db: Db, ctx: DocCtx, csv: string) {
  const maxRows = 5_000;
  let records: string[][];
  try {
    records = parseCsv(csv, maxRows + 2, true);
  } catch {
    throw new DomainError(422, 'marking_csv_invalid', 'Invalid CSV format');
  }
  const entries = records.map((fields, index) => ({ row: index + 1, fields: fields.map(value => value.trim()) }))
    .filter(({ fields }) => fields.some(Boolean));
  const header = entries[0]?.fields.map(value => value.toLowerCase());
  if (header?.length === 2 && ['артикул', 'sku'].includes(header[0]!) && header[1] === 'gtin') entries.shift();
  if (records.length > maxRows + 1 || entries.length > maxRows) throw new DomainError(422, 'marking_csv_limit', 'The GTIN CSV can contain at most 5000 rows');
  const skus = [...new Set(entries.flatMap(({ fields }) => {
    const [sku, gtin] = fields;
    return fields.length === 2 && sku && sku.length <= 64 && gtin && isValidGtin(gtin) ? [sku] : [];
  }))];
  const rows = skus.length ? await db.select({ id: products.id, sku: products.sku }).from(products)
    .where(and(eq(products.workspaceId, ctx.workspaceId), inArray(products.sku, skus), isNull(products.archivedAt)))
    .orderBy(products.id).for('update') : [];
  const bySku = new Map<string, string | null>();
  for (const row of rows) bySku.set(row.sku, bySku.has(row.sku) ? null : row.id);

  type ImportError = 'invalid_row' | 'invalid_gtin' | 'sku_not_found' | 'sku_ambiguous' | 'sku_duplicate';
  const errors: { row: number; sku: string; code: ImportError }[] = [];
  const seen = new Set<string>();
  const updates: { id: string; gtin: string }[] = [];
  for (const { row, fields } of entries) {
    const [sku = '', gtin = ''] = fields;
    const id = bySku.get(sku);
    let code: ImportError | undefined;
    if (fields.length !== 2 || !sku || sku.length > 64) code = 'invalid_row';
    else if (!isValidGtin(gtin)) code = 'invalid_gtin';
    else if (id === undefined) code = 'sku_not_found';
    else if (id === null) code = 'sku_ambiguous';
    else if (seen.has(sku)) code = 'sku_duplicate';
    if (code) errors.push({ row, sku: sku.slice(0, 64), code });
    else {
      updates.push({ id: id!, gtin });
      seen.add(sku);
    }
  }
  if (updates.length) {
    await db.execute(sql`update products p set gtin = imported.gtin, updated_at = now()
      from jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) as imported(id uuid, gtin text)
      where p.workspace_id = ${ctx.workspaceId} and p.id = imported.id`);
    await recordProductUpdates(db, ctx, updates.map(row => row.id));
  }
  return { updated: updates.length, errors };
}

export async function listMarkingCodes(db: Db, workspaceId: string, query: MarkingCodesQuery) {
  const { organizationId, productId, orderId, batchId, ownerInn, markingGroup, status, gtin, q, limit, offset } = query;
  const term = q && (parseMarkingCode(q)?.shortCode ?? q);
  const where = and(
    eq(markingCodes.workspaceId, workspaceId),
    organizationId ? eq(markingCodes.organizationId, organizationId) : undefined,
    productId ? eq(markingCodes.productId, productId) : undefined,
    orderId ? eq(markingCodes.orderId, orderId) : undefined,
    batchId ? eq(markingCodes.batchId, batchId) : undefined,
    ownerInn ? eq(markingCodes.ownerInn, ownerInn) : undefined,
    markingGroup ? eq(markingCodes.markingGroup, markingGroup) : undefined,
    status ? eq(markingCodes.status, status) : undefined,
    gtin ? eq(markingCodes.gtin, gtin) : undefined,
    term ? sql`strpos(${markingCodes.shortCode}, ${term}) > 0` : undefined,
  );
  const [{ total }] = await db.select({ total: count() }).from(markingCodes).where(where);
  const items = await db.select().from(markingCodes).where(where)
    .orderBy(desc(markingCodes.createdAt), desc(markingCodes.id)).limit(limit).offset(offset);
  return { items, total, limit, offset };
}

interface MarkingEventInput {
  codeId: string;
  eventType: string;
  toStatus: MarkingCodeStatus;
  documentId?: string | null;
  payload?: Record<string, unknown>;
}

export async function recordMarkingEvent(db: Db, ctx: DocCtx, input: MarkingEventInput) {
  const scope = and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.id, input.codeId));
  const [code] = await db.select().from(markingCodes).where(scope);
  if (!code) throw new DomainError(404, 'not_found', 'Marking code not found');
  await lockOrganization(db, ctx.workspaceId, code.organizationId);
  const [current] = await db.select().from(markingCodes).where(scope).for('update');
  if (!current) throw new DomainError(404, 'not_found', 'Marking code not found');
  const terminal = (status: MarkingCodeStatus) => MARKING_TERMINAL_STATUSES.some(value => value === status);
  if (terminal(current.status) && !terminal(input.toStatus)) {
    const [settings] = await db.select({ groups: markingSettings.enabledGroups }).from(markingSettings)
      .where(settingsScope(ctx.workspaceId, current.organizationId));
    if (!settings?.groups.includes(current.markingGroup)) throw new DomainError(422, 'marking_group_disabled', 'The marking group is disabled');
  }
  const [event] = await db.insert(markingEvents).values({ ...input, workspaceId: ctx.workspaceId, actorId: ctx.memberId, fromStatus: current.status }).returning();
  await db.update(markingCodes).set({ status: input.toStatus, updatedAt: new Date() }).where(scope);
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: current.id });
  return event!;
}

/** Проверяет количество в базовых единицах для маркируемых позиций документа. */
export async function assertMarkingQuantities(db: Db, workspaceId: string, organizationId: string | null, lines: readonly { productId: string | null; qty: bigint }[]) {
  const ids = [...new Set(lines.flatMap(line => line.productId && line.qty % 1_000_000n !== 0n ? [line.productId] : []))];
  if (!ids.length || !organizationId) return;
  const [product] = await db.select({ id: products.id, name: products.name }).from(products)
    .innerJoin(markingSettings, and(eq(markingSettings.workspaceId, products.workspaceId),
      eq(markingSettings.organizationId, organizationId), sql`${products.markingGroup} = any(${markingSettings.enabledGroups})`))
    .where(and(eq(products.workspaceId, workspaceId), inArray(products.id, ids), eq(products.markingEnabled, true))).limit(1);
  if (product) throw new DomainError(422, 'marking_qty_not_integer', `"${product.name}": the quantity of a marked product must be a whole number`, { productId: product.id });
}

/* ---------------- экраны раздела «Маркировка» (задача 1380, plan п. 13) ---------------- */

/**
 * Обзор раздела: счётчики кодов по статусам, активные ошибки и итог последнего прохода синхронизации.
 * Организация — необязательный фильтр: обзор по умолчанию показывает весь воркспейс, а карточки подключений —
 * состояние каждой организации (срок токена и итог синхронизации объясняют, почему ночью не обновились статусы).
 */
export async function markingOverview(db: Db, workspaceId: string, query: MarkingOverviewQuery) {
  const orgId = query.organizationId;
  const rows = await db.select({ status: markingCodes.status, n: count() }).from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, workspaceId), orgId ? eq(markingCodes.organizationId, orgId) : undefined))
    .groupBy(markingCodes.status);
  const counts = Object.fromEntries(MARKING_CODE_STATUSES.map(status => [status, 0])) as Record<MarkingCodeStatus, number>;
  for (const row of rows) counts[row.status] = row.n;

  // Активные ошибки — коды, которые ещё в работе: у выбывших и отклонённых ошибка уже не требует действия
  const [codeErrors] = await db.select({ n: count() }).from(markingCodes)
    .where(and(
      eq(markingCodes.workspaceId, workspaceId),
      orgId ? eq(markingCodes.organizationId, orgId) : undefined,
      isNotNull(markingCodes.lastError),
      notInArray(markingCodes.status, [...MARKING_TERMINAL_STATUSES]),
    ));
  const [documentErrors] = await db.select({ n: count() }).from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, workspaceId),
      orgId ? eq(markingDocuments.organizationId, orgId) : undefined,
      eq(markingDocuments.status, 'rejected'),
    ));
  const [lastRun] = await db.select().from(markingSyncRuns)
    .where(and(eq(markingSyncRuns.workspaceId, workspaceId), orgId ? eq(markingSyncRuns.organizationId, orgId) : undefined))
    .orderBy(desc(markingSyncRuns.startedAt), desc(markingSyncRuns.id)).limit(1);
  // Только организации с сохранёнными настройками: остальные ещё не подключали маркировку
  const connections = (await listMarkingSettings(db, workspaceId)).filter(settings => settings.configured).map(settings => ({
    organizationId: settings.organizationId,
    organizationName: settings.organizationName,
    inn: settings.inn,
    enabledGroups: settings.enabledGroups,
    env: settings.env,
    syncHour: settings.syncHour,
    hasApiKey: settings.hasApiKey,
    hasTrueToken: settings.hasTrueToken,
    trueTokenExpiresAt: settings.trueTokenExpiresAt,
    // Подключение готово к ночному проходу: постоянный токен либо живой токен True API
    credentialsUsable: settings.hasApiKey ||
      (settings.hasTrueToken && !!settings.trueTokenExpiresAt && settings.trueTokenExpiresAt.getTime() > Date.now()),
    lastSyncAt: settings.lastSyncAt,
    lastSyncSummary: settings.lastSyncSummary,
    lastError: settings.lastError,
  }));

  return {
    organizationId: orgId ?? null,
    counts,
    total: Object.values(counts).reduce((sum, value) => sum + value, 0),
    errors: { codes: codeErrors?.n ?? 0, documents: documentErrors?.n ?? 0 },
    lastSync: lastRun ?? null,
    connections,
  };
}

/** История событий кода: шаги документа, ручные правки и ночная синхронизация в порядке seq (как у серийных номеров). */
export async function listMarkingCodeEvents(db: Db, workspaceId: string, codeId: string) {
  const [code] = await db.select({
    id: markingCodes.id,
    organizationId: markingCodes.organizationId,
    productId: markingCodes.productId,
    gtin: markingCodes.gtin,
    shortCode: markingCodes.shortCode,
    fullCode: markingCodes.fullCode,
    markingGroup: markingCodes.markingGroup,
    status: markingCodes.status,
    ownerInn: markingCodes.ownerInn,
    ownerChangedAt: markingCodes.ownerChangedAt,
    retiredAt: markingCodes.retiredAt,
    retireReason: markingCodes.retireReason,
    lastCheckedAt: markingCodes.lastCheckedAt,
    lastError: markingCodes.lastError,
    createdAt: markingCodes.createdAt,
  }).from(markingCodes).where(and(eq(markingCodes.workspaceId, workspaceId), eq(markingCodes.id, codeId)));
  if (!code) throw new DomainError(404, 'not_found', 'Marking code not found');
  const rows = await db.select({
    id: markingEvents.id,
    seq: markingEvents.seq,
    eventType: markingEvents.eventType,
    fromStatus: markingEvents.fromStatus,
    toStatus: markingEvents.toStatus,
    documentId: markingEvents.documentId,
    actorId: markingEvents.actorId,
    actorName: members.name,
    payload: markingEvents.payload,
    createdAt: markingEvents.createdAt,
  }).from(markingEvents)
    .leftJoin(members, and(eq(members.workspaceId, markingEvents.workspaceId), eq(members.id, markingEvents.actorId)))
    .where(and(eq(markingEvents.workspaceId, workspaceId), eq(markingEvents.codeId, codeId)))
    .orderBy(asc(markingEvents.seq), asc(markingEvents.id));
  // seq — bigint: в JSON он уходит строкой, иначе сериализация ответа падает
  const items = rows.map(row => ({ ...row, seq: row.seq.toString() }));
  return { code, items };
}

/** Реестр документов ЧЗ (отчёты о нанесении, ввод и вывод из оборота) с фильтрами и номером документа-основания. */
export async function listMarkingDocuments(db: Db, workspaceId: string, query: MarkingDocumentsQuery) {
  const { organizationId, docType, status, limit, offset } = query;
  const where = and(
    eq(markingDocuments.workspaceId, workspaceId),
    organizationId ? eq(markingDocuments.organizationId, organizationId) : undefined,
    docType ? eq(markingDocuments.docType, docType) : undefined,
    status ? eq(markingDocuments.status, status) : undefined,
  );
  const [{ total }] = await db.select({ total: count() }).from(markingDocuments).where(where);
  const rows = await db.select({
    id: markingDocuments.id,
    organizationId: markingDocuments.organizationId,
    docType: markingDocuments.docType,
    markingGroup: markingDocuments.markingGroup,
    sourceDocId: markingDocuments.sourceDocId,
    sourceDocNumber: documents.number,
    sourceDocDate: documents.date,
    externalDocId: markingDocuments.externalDocId,
    status: markingDocuments.status,
    codesCount: markingDocuments.codesCount,
    errorMessage: markingDocuments.errorMessage,
    createdBy: markingDocuments.createdBy,
    createdAt: markingDocuments.createdAt,
    updatedAt: markingDocuments.updatedAt,
  }).from(markingDocuments)
    .leftJoin(documents, and(eq(documents.workspaceId, markingDocuments.workspaceId), eq(documents.id, markingDocuments.sourceDocId)))
    .where(where)
    .orderBy(desc(markingDocuments.createdAt), desc(markingDocuments.id))
    .limit(limit).offset(offset);
  return { items: rows, total, limit, offset };
}

/** Журнал синхронизаций: что и когда проверяли, сколько кодов обновилось и чем закончился проход. */
export async function listMarkingSyncRuns(db: Db, workspaceId: string, query: MarkingSyncRunsQuery) {
  const { organizationId, status, limit, offset } = query;
  const where = and(
    eq(markingSyncRuns.workspaceId, workspaceId),
    organizationId ? eq(markingSyncRuns.organizationId, organizationId) : undefined,
    status ? eq(markingSyncRuns.status, status) : undefined,
  );
  const [{ total }] = await db.select({ total: count() }).from(markingSyncRuns).where(where);
  const items = await db.select({
    id: markingSyncRuns.id,
    organizationId: markingSyncRuns.organizationId,
    organizationName: organizations.name,
    trigger: markingSyncRuns.trigger,
    status: markingSyncRuns.status,
    checkedCount: markingSyncRuns.checkedCount,
    updatedCount: markingSyncRuns.updatedCount,
    transferredCount: markingSyncRuns.transferredCount,
    retiredCount: markingSyncRuns.retiredCount,
    errorMessage: markingSyncRuns.errorMessage,
    startedAt: markingSyncRuns.startedAt,
    finishedAt: markingSyncRuns.finishedAt,
  }).from(markingSyncRuns)
    .leftJoin(organizations, and(eq(organizations.workspaceId, markingSyncRuns.workspaceId), eq(organizations.id, markingSyncRuns.organizationId)))
    .where(where)
    .orderBy(desc(markingSyncRuns.startedAt), desc(markingSyncRuns.id))
    .limit(limit).offset(offset);
  return { items, total, limit, offset };
}
