/* Сервис управления подключениями ЭДО, кэшем ящиков контрагентов и реестрами (задача #1526). */
import { and, desc, eq } from 'drizzle-orm';
import type { EdoConnectionUpsert, EdoDocumentsQuery, EdoSyncRunsQuery } from '@erp/shared';
import type { Db } from '../client';
import type { DocCtx } from '../documents';
import { DomainError } from '../errors';
import { recordEvent } from '../events';
import { companies, edoConnections, edoCounterpartyBoxes, edoDocuments, edoSyncRuns, organizations } from '../schema';
import { deleteSecret, readSecret, setSecret } from '../secrets';
import type { EdoAuthContext } from './adapter';
import { resolveEdoAdapter } from './fake-adapter';

const secretKey = (connectionId: string, field: 'login' | 'password' | 'api_key' | 'token') =>
  `edo.${connectionId}.${field}`;

async function removeSecretSafe(db: Db, ctx: DocCtx, key: string | null | undefined): Promise<void> {
  if (!key) return;
  try {
    await deleteSecret(db, ctx, key);
  } catch (err) {
    if (err instanceof DomainError && err.code === 'not_found') return;
    throw err;
  }
}

export interface EdoConnectionView {
  id: string;
  organizationId: string;
  organizationName: string;
  provider: string;
  env: string;
  enabled: boolean;
  boxId: string | null;
  fnsParticipantId: string | null;
  mchdDefaultGuid: string | null;
  syncEnabled: boolean;
  syncIntervalMin: number;
  lastEventCursor: string | null;
  lastSyncAt: Date | null;
  lastError: string | null;
  hasLogin: boolean;
  hasPassword: boolean;
  hasApiKey: boolean;
  hasToken: boolean;
  tokenExpiresAt: Date | null;
  updatedAt: Date;
}

/** Список подключений ЭДО воркспейса без раскрытия секретов */
export async function listEdoConnections(db: Db, workspaceId: string): Promise<EdoConnectionView[]> {
  const rows = await db
    .select({
      conn: edoConnections,
      orgName: organizations.name,
    })
    .from(edoConnections)
    .innerJoin(organizations, and(eq(organizations.workspaceId, edoConnections.workspaceId), eq(organizations.id, edoConnections.organizationId)))
    .where(eq(edoConnections.workspaceId, workspaceId))
    .orderBy(desc(edoConnections.updatedAt));

  return rows.map(({ conn, orgName }) => ({
    id: conn.id,
    organizationId: conn.organizationId,
    organizationName: orgName,
    provider: conn.provider,
    env: conn.env,
    enabled: conn.enabled,
    boxId: conn.boxId,
    fnsParticipantId: conn.fnsParticipantId,
    mchdDefaultGuid: conn.mchdDefaultGuid,
    syncEnabled: conn.syncEnabled,
    syncIntervalMin: conn.syncIntervalMin,
    lastEventCursor: conn.lastEventCursor,
    lastSyncAt: conn.lastSyncAt,
    lastError: conn.lastError,
    hasLogin: Boolean(conn.loginSecret),
    hasPassword: Boolean(conn.passwordSecret),
    hasApiKey: Boolean(conn.apiKeySecret),
    hasToken: Boolean(conn.tokenSecret),
    tokenExpiresAt: conn.tokenExpiresAt,
    updatedAt: conn.updatedAt,
  }));
}

/** Создание или обновление подключения ЭДО организации с шифрованием секретов в workspace_secrets */
export async function upsertEdoConnection(db: Db, ctx: DocCtx, input: EdoConnectionUpsert): Promise<EdoConnectionView> {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(and(eq(organizations.workspaceId, ctx.workspaceId), eq(organizations.id, input.organizationId)))
    .limit(1);
  if (!org) throw new DomainError(404, 'organization_not_found', 'Organization not found');

  const [existing] = await db
    .select()
    .from(edoConnections)
    .where(
      and(
        eq(edoConnections.workspaceId, ctx.workspaceId),
        eq(edoConnections.organizationId, input.organizationId),
        eq(edoConnections.provider, input.provider),
      ),
    )
    .limit(1);

  const now = new Date();
  const row = existing
    ? (
        await db
          .update(edoConnections)
          .set({
            env: input.env,
            enabled: input.enabled,
            boxId: input.boxId !== undefined ? input.boxId : existing.boxId,
            fnsParticipantId: input.fnsParticipantId !== undefined ? input.fnsParticipantId : existing.fnsParticipantId,
            mchdDefaultGuid: input.mchdDefaultGuid !== undefined ? input.mchdDefaultGuid : existing.mchdDefaultGuid,
            syncEnabled: input.syncEnabled,
            syncIntervalMin: input.syncIntervalMin,
            updatedAt: now,
          })
          .where(and(eq(edoConnections.workspaceId, ctx.workspaceId), eq(edoConnections.id, existing.id)))
          .returning()
      )[0]!
    : (
        await db
          .insert(edoConnections)
          .values({
            workspaceId: ctx.workspaceId,
            organizationId: input.organizationId,
            provider: input.provider,
            env: input.env,
            enabled: input.enabled,
            boxId: input.boxId ?? null,
            fnsParticipantId: input.fnsParticipantId ?? null,
            mchdDefaultGuid: input.mchdDefaultGuid ?? null,
            syncEnabled: input.syncEnabled,
            syncIntervalMin: input.syncIntervalMin,
            updatedAt: now,
          })
          .returning()
      )[0]!;

  const syncSecretField = async (
    val: string | null | undefined,
    field: 'login' | 'password' | 'api_key',
    currentKey: string | null,
  ): Promise<{ key: string | null; changed: boolean }> => {
    if (val === undefined) return { key: currentKey, changed: false };
    const k = secretKey(row.id, field);
    if (val === null) {
      await removeSecretSafe(db, ctx, currentKey ?? k);
      return { key: null, changed: true };
    }
    await setSecret(db, ctx, k, val);
    return { key: k, changed: true };
  };

  const loginRes = await syncSecretField(input.login, 'login', row.loginSecret);
  const passRes = await syncSecretField(input.password, 'password', row.passwordSecret);
  const apiKeyRes = await syncSecretField(input.apiKey, 'api_key', row.apiKeySecret);
  const resetToken = Boolean(existing && existing.env !== input.env) || loginRes.changed || passRes.changed || apiKeyRes.changed;

  if (resetToken) await removeSecretSafe(db, ctx, row.tokenSecret);

  const [finalRow] = await db
    .update(edoConnections)
    .set({
      loginSecret: loginRes.key,
      passwordSecret: passRes.key,
      apiKeySecret: apiKeyRes.key,
      ...(resetToken ? { tokenSecret: null, tokenExpiresAt: null, lastError: null } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(edoConnections.workspaceId, ctx.workspaceId), eq(edoConnections.id, row.id)))
    .returning();

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'edo.connection_updated',
    entity: 'edo_connection',
    actorId: ctx.memberId,
    payload: { connectionId: row.id, organizationId: input.organizationId, provider: input.provider, env: input.env, enabled: input.enabled },
  });

  const c = finalRow!;
  return {
    id: c.id,
    organizationId: c.organizationId,
    organizationName: org.name,
    provider: c.provider,
    env: c.env,
    enabled: c.enabled,
    boxId: c.boxId,
    fnsParticipantId: c.fnsParticipantId,
    mchdDefaultGuid: c.mchdDefaultGuid,
    syncEnabled: c.syncEnabled,
    syncIntervalMin: c.syncIntervalMin,
    lastEventCursor: c.lastEventCursor,
    lastSyncAt: c.lastSyncAt,
    lastError: c.lastError,
    hasLogin: Boolean(c.loginSecret),
    hasPassword: Boolean(c.passwordSecret),
    hasApiKey: Boolean(c.apiKeySecret),
    hasToken: Boolean(c.tokenSecret),
    tokenExpiresAt: c.tokenExpiresAt,
    updatedAt: c.updatedAt,
  };
}

/** Собирает EdoAuthContext с расшифрованными секретами для вызова адаптера (не отдавать в API!) */
export async function loadEdoAuthContext(db: Db, workspaceId: string, connectionId: string, procEnv = process.env): Promise<{
  conn: typeof edoConnections.$inferSelect;
  auth: EdoAuthContext;
}> {
  const [conn] = await db
    .select()
    .from(edoConnections)
    .where(and(eq(edoConnections.workspaceId, workspaceId), eq(edoConnections.id, connectionId)))
    .limit(1);
  if (!conn) throw new DomainError(404, 'edo_connection_not_found', 'EDO connection not found');

  const tokenValid = Boolean(conn.tokenSecret && (!conn.tokenExpiresAt || conn.tokenExpiresAt.getTime() > Date.now()));
  const [login, password, apiKey, token] = await Promise.all([
    conn.loginSecret ? readSecret(db, workspaceId, conn.loginSecret, procEnv) : Promise.resolve(null),
    conn.passwordSecret ? readSecret(db, workspaceId, conn.passwordSecret, procEnv) : Promise.resolve(null),
    conn.apiKeySecret ? readSecret(db, workspaceId, conn.apiKeySecret, procEnv) : Promise.resolve(null),
    tokenValid && conn.tokenSecret ? readSecret(db, workspaceId, conn.tokenSecret, procEnv) : Promise.resolve(null),
  ]);

  return {
    conn,
    auth: {
      connectionId: conn.id,
      provider: conn.provider,
      env: conn.env,
      boxId: conn.boxId,
      fnsParticipantId: conn.fnsParticipantId,
      login,
      password,
      apiKey,
      token,
      developerKey: procEnv.EDO_DIADOC_DEV_KEY?.trim() || null,
      onTokenRefresh: async (nextToken, expiresAt) => {
        const key = secretKey(conn.id, 'token');
        await setSecret(db, { workspaceId, memberId: null }, key, nextToken, procEnv);
        await db
          .update(edoConnections)
          .set({ tokenSecret: key, tokenExpiresAt: expiresAt, updatedAt: new Date() })
          .where(and(eq(edoConnections.workspaceId, workspaceId), eq(edoConnections.id, conn.id)));
      },
    },
  };
}

/** Проверка подключения к оператору ЭДО и автозаполнение boxId/fnsParticipantId */
export async function testEdoConnection(db: Db, ctx: DocCtx, connectionId: string, procEnv = process.env) {
  const { conn, auth } = await loadEdoAuthContext(db, ctx.workspaceId, connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) {
    throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered yet`);
  }
  const result = await adapter.testConnection(auth);
  const firstBox = result.boxes[0];
  await db
    .update(edoConnections)
    .set({
      boxId: conn.boxId ?? firstBox?.boxId ?? null,
      fnsParticipantId: conn.fnsParticipantId ?? firstBox?.fnsParticipantId ?? null,
      lastError: result.ok ? null : (result.error ?? 'Connection check failed'),
      updatedAt: new Date(),
    })
    .where(and(eq(edoConnections.workspaceId, ctx.workspaceId), eq(edoConnections.id, conn.id)));
  return result;
}

/** Поиск и кэширование ящика контрагента в ЭДО по ИНН/КПП */
export async function checkCounterpartyEdoBox(db: Db, ctx: DocCtx, counterpartyId: string, connectionId: string, procEnv = process.env) {
  const [cp] = await db
    .select({ id: companies.id, inn: companies.inn, kpp: companies.kpp })
    .from(companies)
    .where(and(eq(companies.workspaceId, ctx.workspaceId), eq(companies.id, counterpartyId)))
    .limit(1);
  if (!cp) throw new DomainError(404, 'counterparty_not_found', 'Counterparty not found');
  if (!cp.inn.trim()) throw new DomainError(422, 'edo_counterparty_no_inn', 'Counterparty INN is required to check EDO box');

  const { conn, auth } = await loadEdoAuthContext(db, ctx.workspaceId, connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) {
    throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered yet`);
  }

  const found = await adapter.findCounterpartyBox(auth, cp.inn, cp.kpp || undefined);
  const now = new Date();
  const [saved] = await db
    .insert(edoCounterpartyBoxes)
    .values({
      workspaceId: ctx.workspaceId,
      counterpartyId: cp.id,
      provider: conn.provider,
      boxId: found.boxId,
      fnsParticipantId: found.fnsParticipantId,
      roamingStatus: found.roamingStatus,
      checkedAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [edoCounterpartyBoxes.workspaceId, edoCounterpartyBoxes.counterpartyId, edoCounterpartyBoxes.provider],
      set: {
        boxId: found.boxId,
        fnsParticipantId: found.fnsParticipantId,
        roamingStatus: found.roamingStatus,
        checkedAt: now,
        updatedAt: now,
      },
    })
    .returning();
  return saved!;
}

/** Список документов ЭДО с фильтрацией */
export async function listEdoDocuments(db: Db, workspaceId: string, q: EdoDocumentsQuery) {
  const conds = [eq(edoDocuments.workspaceId, workspaceId)];
  if (q.organizationId) conds.push(eq(edoDocuments.organizationId, q.organizationId));
  if (q.connectionId) conds.push(eq(edoDocuments.connectionId, q.connectionId));
  if (q.counterpartyId) conds.push(eq(edoDocuments.counterpartyId, q.counterpartyId));
  if (q.sourceDocId) conds.push(eq(edoDocuments.sourceDocId, q.sourceDocId));
  if (q.direction) conds.push(eq(edoDocuments.direction, q.direction));
  if (q.docType) conds.push(eq(edoDocuments.docType, q.docType));
  if (q.status) conds.push(eq(edoDocuments.status, q.status));

  return db
    .select()
    .from(edoDocuments)
    .where(and(...conds))
    .orderBy(desc(edoDocuments.createdAt))
    .limit(q.limit)
    .offset(q.offset);
}

/** Журнал проходов фоновой синхронизации ЭДО */
export async function listEdoSyncRuns(db: Db, workspaceId: string, q: EdoSyncRunsQuery) {
  const conds = [eq(edoSyncRuns.workspaceId, workspaceId)];
  if (q.connectionId) conds.push(eq(edoSyncRuns.connectionId, q.connectionId));
  if (q.status) conds.push(eq(edoSyncRuns.status, q.status));

  return db
    .select()
    .from(edoSyncRuns)
    .where(and(...conds))
    .orderBy(desc(edoSyncRuns.startedAt))
    .limit(q.limit)
    .offset(q.offset);
}
