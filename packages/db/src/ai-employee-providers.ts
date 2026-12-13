// Провайдеры и бюджеты ИИ-сотрудников (docs/architecture/licensing.md).
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { AI_ADAPTER_SECRET_PREFIX, AI_PROVIDER_DEFAULT_URL, aiRunCost, aiCompletionResponse, type AiAdapterInput, type AiModelProfileInput } from '@erp/shared';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { aiAdapters, aiEmployeeRuns, aiModelProfiles } from './schema/ai-employees';
import { deleteSecret, readSecret, setSecret } from './secrets';
import type { DocCtx } from './documents';
import type { Db } from './client';
import { uuidv7 } from './uuid';

type Adapter = typeof aiAdapters.$inferSelect;
type Profile = typeof aiModelProfiles.$inferSelect;
type AdapterEndpoint = Pick<Adapter, 'baseUrl' | 'provider'>;

function isPublicHttpsOrigin(url: URL): boolean {
  if (url.protocol !== 'https:') return false;
  const host = url.hostname.toLowerCase();
  if (!host || !host.includes('.') || host.startsWith('[') || host.endsWith('.local') || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.lan')) {
    return false;
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) {
      return false;
    }
  }
  return true;
}

export function aiProviderUrl(adapter: AdapterEndpoint, endpoint: 'chat/completions' | 'models'): URL {
  const url = new URL(adapter.baseUrl);
  const managed = AI_PROVIDER_DEFAULT_URL[adapter.provider];
  const trusted = new Set(
    (process.env.AI_EMPLOYEE_PROVIDER_ORIGINS ?? '').split(',').map(origin => origin.trim()).filter(Boolean),
  );
  const globalBase = process.env.AI_API_BASE?.trim();
  if (globalBase) {
    try { trusted.add(new URL(globalBase).origin); } catch { /* ignore invalid env */ }
  }
  const allowed = managed
    ? url.origin === new URL(managed).origin
    : trusted.has(url.origin) || (adapter.provider === 'custom' && isPublicHttpsOrigin(url));
  if (!allowed || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new DomainError(422, 'ai_provider_origin', 'AI provider origin is not approved');
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + endpoint;
  return url;
}

export const publicAiAdapter = ({ secretName, ...adapter }: Adapter) => ({ ...adapter, hasApiKey: secretName !== null });

export async function listAiAdapters(db: Db, workspaceId: string) {
  const rows = await db.select().from(aiAdapters)
    .where(and(eq(aiAdapters.workspaceId, workspaceId), isNull(aiAdapters.archivedAt))).orderBy(aiAdapters.name);
  return rows.map(publicAiAdapter);
}

async function aiAdapter(db: Db, workspaceId: string, id: string, lock = false) {
  const query = db.select().from(aiAdapters)
    .where(and(eq(aiAdapters.workspaceId, workspaceId), eq(aiAdapters.id, id), isNull(aiAdapters.archivedAt)));
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw new DomainError(404, 'not_found', 'AI adapter not found');
  return row;
}

export async function getAiAdapter(db: Db, workspaceId: string, id: string) {
  return publicAiAdapter(await aiAdapter(db, workspaceId, id));
}

/** Профиль модели и его адаптер (для ИИ-чатбота и других потребителей профилей) */
export async function resolveAiModelProfile(db: Db, workspaceId: string, profileId: string) {
  const [profile] = await db
    .select()
    .from(aiModelProfiles)
    .where(and(eq(aiModelProfiles.workspaceId, workspaceId), eq(aiModelProfiles.id, profileId), isNull(aiModelProfiles.archivedAt)))
    .limit(1);
  if (!profile) return null;
  const [adapter] = await db
    .select()
    .from(aiAdapters)
    .where(and(eq(aiAdapters.workspaceId, workspaceId), eq(aiAdapters.id, profile.adapterId), isNull(aiAdapters.archivedAt)))
    .limit(1);
  if (!adapter || !adapter.isActive) return null;
  return {
    profileId: profile.id,
    model: profile.modelId,
    baseUrl: adapter.baseUrl.replace(/\/+$/, ''),
    secretName: adapter.secretName,
    hasApiKey: adapter.secretName !== null,
  };
}

export async function saveAiAdapter(db: Db, ctx: DocCtx, input: AiAdapterInput, id?: string) {
  const { apiKey, ...fields } = input;
  aiProviderUrl(fields, 'models');
  const existing = id ? await aiAdapter(db, ctx.workspaceId, id, true) : undefined;
  if (existing?.secretName && apiKey === undefined && (existing.baseUrl !== fields.baseUrl || existing.provider !== fields.provider)) {
    throw new DomainError(422, 'ai_provider_key_required', 'Replace or remove the key when changing the provider address');
  }
  const adapterId = existing?.id ?? uuidv7();
  const key = AI_ADAPTER_SECRET_PREFIX + adapterId;
  let secretName = existing?.secretName ?? null;
  if (apiKey) {
    await setSecret(db, ctx, key, apiKey);
    secretName = key;
  } else if (apiKey === null && secretName) {
    await deleteSecret(db, ctx, secretName);
    secretName = null;
  }
  const patch = { ...fields, secretName, updatedAt: new Date() };
  const [row] = existing
    ? await db.update(aiAdapters).set(patch).where(and(eq(aiAdapters.workspaceId, ctx.workspaceId), eq(aiAdapters.id, adapterId))).returning()
    : await db.insert(aiAdapters).values({ ...patch, id: adapterId, workspaceId: ctx.workspaceId }).returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_adapter', type: 'ai_adapter.saved', recordId: adapterId });
  return publicAiAdapter(row!);
}

export async function archiveAiAdapter(db: Db, ctx: DocCtx, id: string) {
  const row = await aiAdapter(db, ctx.workspaceId, id, true);
  if (row.secretName) await deleteSecret(db, ctx, row.secretName);
  await db.update(aiAdapters).set({ archivedAt: new Date(), secretName: null, isActive: false })
    .where(and(eq(aiAdapters.workspaceId, ctx.workspaceId), eq(aiAdapters.id, id)));
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_adapter', type: 'ai_adapter.archived', recordId: id });
}

export function listAiProfiles(db: Db, workspaceId: string) {
  return db.select().from(aiModelProfiles)
    .where(and(eq(aiModelProfiles.workspaceId, workspaceId), isNull(aiModelProfiles.archivedAt))).orderBy(aiModelProfiles.name);
}

export async function getAiProfile(db: Db, workspaceId: string, id: string) {
  const [profile] = await db.select().from(aiModelProfiles)
    .where(and(eq(aiModelProfiles.workspaceId, workspaceId), eq(aiModelProfiles.id, id), isNull(aiModelProfiles.archivedAt)));
  if (!profile) throw new DomainError(404, 'not_found', 'AI model profile not found');
  return profile;
}

export async function saveAiProfile(db: Db, ctx: DocCtx, input: AiModelProfileInput, id?: string) {
  await aiAdapter(db, ctx.workspaceId, input.adapterId);
  const [row] = id
    ? await db.update(aiModelProfiles).set({ ...input, updatedAt: new Date() }).where(and(eq(aiModelProfiles.workspaceId, ctx.workspaceId), eq(aiModelProfiles.id, id), isNull(aiModelProfiles.archivedAt))).returning()
    : await db.insert(aiModelProfiles).values({ ...input, workspaceId: ctx.workspaceId }).returning();
  if (!row) throw new DomainError(404, 'not_found', 'AI model profile not found');
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_model_profile', type: 'ai_model_profile.saved', recordId: row.id });
  return row;
}

export async function archiveAiProfile(db: Db, ctx: DocCtx, id: string) {
  const [row] = await db.update(aiModelProfiles).set({ archivedAt: new Date() })
    .where(and(eq(aiModelProfiles.workspaceId, ctx.workspaceId), eq(aiModelProfiles.id, id), isNull(aiModelProfiles.archivedAt))).returning({ id: aiModelProfiles.id });
  if (!row) throw new DomainError(404, 'not_found', 'AI model profile not found');
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_model_profile', type: 'ai_model_profile.archived', recordId: id });
}

export type AiProviderMessage = { role: 'system' | 'user' | 'assistant'; content: string };

async function readProviderJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('Empty AI provider response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let json = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4 * 1024 * 1024) throw new Error('AI provider response exceeds the size limit');
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}


async function providerOperation<T>(
  db: Db, adapter: Adapter, endpoint: 'chat/completions' | 'models', body: unknown,
  consume: (response: Response, token: string | null) => Promise<T>,
  fetchImpl: typeof fetch,
): Promise<T> {
  if (!adapter.isActive) throw new DomainError(422, 'ai_provider_inactive', 'AI provider is disabled');
  const url = aiProviderUrl(adapter, endpoint);
  const token = adapter.secretName === AI_ADAPTER_SECRET_PREFIX + adapter.id
    ? await readSecret(db, adapter.workspaceId, adapter.secretName) : null;
  if (!token && (adapter.secretName || adapter.provider === 'openai' || adapter.provider === 'openrouter')) {
    throw new DomainError(422, 'ai_provider_secret_missing', 'AI provider API key is missing');
  }
  const headers = new Headers({ accept: 'application/json' });
  try {
    if (token) headers.set('authorization', 'Bearer ' + token);
    if (body) headers.set('content-type', 'application/json');
    const response = await fetchImpl(url, {
      method: body ? 'POST' : 'GET', headers, redirect: 'error',
      body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('AI provider rejected the request');
    }
    return await consume(response, token);
  } catch {
    throw new DomainError(422, 'ai_provider_failed', 'AI provider request failed');
  }
}

export async function checkAiAdapter(db: Db, workspaceId: string, id: string) {
  const adapter = await aiAdapter(db, workspaceId, id);
  return providerOperation(db, adapter, 'models', undefined, async response => {
    await response.body?.cancel();
    return { ok: true as const };
  }, fetch);
}

async function assertBudget(db: Db, profile: Profile, messages: AiProviderMessage[]) {
  if (profile.monthlyBudgetLimit === null) return;
  const inputEstimate = messages.reduce((total, message) => total + Buffer.byteLength(message.content) + 32, 32);
  const reserve = aiRunCost(profile, inputEstimate, profile.maxTokens);
  const [usage] = await db.execute<{ available: boolean }>(sql`
    select ${profile.monthlyBudgetLimit}::numeric > 0
      and coalesce(sum(cost_usd), 0) + ${reserve}::numeric <= ${profile.monthlyBudgetLimit}::numeric as available
    from ai_employee_runs
    where workspace_id = ${profile.workspaceId} and model_profile_id = ${profile.id}
      and created_at >= date_trunc('month', statement_timestamp(), 'UTC')
  `);
  if (!usage?.available) throw new DomainError(422, 'ai_budget_exceeded', 'AI model profile monthly budget exceeded');
}

export async function runAiCompletion(
  db: Db,
  scope: { workspaceId: string; modelProfileId: string; employeeId?: string; versionId?: string; sessionId?: string; companyId?: string; departmentId?: string },
  messages: AiProviderMessage[],
  options: { json?: boolean; fetchImpl?: typeof fetch } = {},
) {
  // Блокировка профиля сериализует проверку бюджета и запись расхода.
  const [profile] = await db.select().from(aiModelProfiles)
    .where(and(eq(aiModelProfiles.workspaceId, scope.workspaceId), eq(aiModelProfiles.id, scope.modelProfileId), isNull(aiModelProfiles.archivedAt))).for('update');
  if (!profile) throw new DomainError(404, 'not_found', 'AI model profile not found');
  const started = performance.now();
  let content: string | null = null;
  let errorCode: string | null = null;
  let promptTokens = 0;
  let completionTokens = 0;
  try {
    await assertBudget(db, profile, messages);
    const adapter = await aiAdapter(db, scope.workspaceId, profile.adapterId);
    const completion = await providerOperation(db, adapter, 'chat/completions', {
      model: profile.modelId, messages, max_tokens: profile.maxTokens, temperature: Number(profile.temperature),
      ...(options.json ? { response_format: { type: 'json_object' } } : {}),
    }, async (response, token) => {
      const payload = aiCompletionResponse.parse(await readProviderJson(response));
      const answer = payload.choices[0]!.message.content.replaceAll('\0', '');
      return { content: token ? answer.replaceAll(token, '[redacted]') : answer, usage: payload.usage };
    }, options.fetchImpl ?? fetch);
    content = completion.content;
    promptTokens = completion.usage.prompt_tokens;
    completionTokens = completion.usage.completion_tokens;
  } catch (error) {
    if (!(error instanceof DomainError)) throw error;
    errorCode = error.code;
  }
  const [run] = await db.insert(aiEmployeeRuns).values({
    ...scope, status: errorCode ? 'failed' : 'succeeded', errorCode, promptTokens, completionTokens,
    costUsd: aiRunCost(profile, promptTokens, completionTokens), latencyMs: Math.round(performance.now() - started),
  }).returning();
  return { run: run!, content };
}

/** Последний активный профиль модели компании из «Настройки → ИИ-провайдеры и модели»
    (используется воркером распознавания документов, когда в «ИИ-агенте» нет отдельной настройки). */
export async function resolveWorkspaceAiProviderLlm(
  db: Db,
  workspaceId: string,
): Promise<{ baseUrl: string; apiKey: string; model: string; maxTokens: number } | null> {
  const rows = await db
    .select({ adapter: aiAdapters, profile: aiModelProfiles })
    .from(aiModelProfiles)
    .innerJoin(
      aiAdapters,
      and(eq(aiAdapters.workspaceId, aiModelProfiles.workspaceId), eq(aiAdapters.id, aiModelProfiles.adapterId)),
    )
    .where(and(
      eq(aiModelProfiles.workspaceId, workspaceId),
      isNull(aiModelProfiles.archivedAt),
      isNull(aiAdapters.archivedAt),
      eq(aiAdapters.isActive, true),
    ))
    .orderBy(desc(aiModelProfiles.updatedAt), desc(aiModelProfiles.id));

  for (const { adapter, profile } of rows) {
    const token = adapter.secretName === AI_ADAPTER_SECRET_PREFIX + adapter.id
      ? (await readSecret(db, workspaceId, adapter.secretName))?.trim() ?? null
      : null;
    const keyRequired = adapter.secretName !== null || adapter.provider === 'openai' || adapter.provider === 'openrouter';
    if (!token && keyRequired) continue;
    return {
      baseUrl: adapter.baseUrl.replace(/\/+$/, ''),
      apiKey: token ?? '',
      model: profile.modelId,
      maxTokens: profile.maxTokens,
    };
  }
  return null;
}
