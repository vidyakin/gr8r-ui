import {
  aiAgentDailyUsage, aiAgentMessages, appendAiAgentTurn, confirmAiAgentMessage, createAiAgentSession,
  deleteSecret, drizzleOf, getAiAgentMessage, getAiAgentSession, listAiAgentMessages, listAiAgentSessions, lockAiAgentDocuments,
  listSecrets, readAiAgentSettings, readSecret, recordEvent, resolveAiModelProfile, saveAiAgentSettings, secretsAvailable, setSecret, type Tx,
} from '@erp/db';
import { AI_AGENT_API_KEY, aiAgentPrompt, aiAgentSettings, aiAgentSettingsUpdate, LOCALES, type AiAgentSettings } from '@erp/shared';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { type AiAgentComplete } from '../ai-agent/provider';
import { aiAgentTools, documentFingerprint, isWriteTool, readPlan } from '../ai-agent/tools';
import { runAiAgentTurn } from '../ai-agent/turn';
import { ctxOf, validationHook } from '../crud';
import { AppError } from '../errors';
import { callApi, type CallResult, type Query } from '../mcp/call';
import { hasRole, requireRole } from '../middleware';
import type { AppEnv } from '../types';

const sessionId = z.object({ id: z.uuid() });
const confirmId = sessionId.extend({ messageId: z.uuid() });
const admin = requireRole('admin');
const unavailable = () => new AppError(422, 'ai_agent_not_configured', 'Configure the AI agent in workspace integrations');

const publicMessage = ({ plan, seq, ...rest }: typeof aiAgentMessages.$inferSelect) => ({
  ...rest, plan: readPlan(plan)?.changes ?? null,
});

async function usageOf(c: Context<AppEnv>, settings: AiAgentSettings | null) {
  const usage = await aiAgentDailyUsage(c.var.db, ctxOf(c));
  const dailyTokenLimit = settings?.dailyTokenLimit ?? null;
  const limitReached = dailyTokenLimit !== null && usage.workspace.promptTokens + usage.workspace.completionTokens >= dailyTokenLimit;
  return { usage, dailyTokenLimit, limitReached };
}

async function settingsOf(c: Context<AppEnv>, lock?: 'share' | 'update') {
  const result = aiAgentSettings.safeParse(await readAiAgentSettings(c.var.db, c.var.workspaceId, lock));
  return result.success ? result.data : null;
}

async function keySet(c: Context<AppEnv>, settings?: AiAgentSettings | null) {
  if (settings?.modelProfileId) {
    const resolved = await resolveAiModelProfile(c.var.db, c.var.workspaceId, settings.modelProfileId);
    return !!resolved?.hasApiKey;
  }
  return (await listSecrets(c.var.db)).some(item => item.key === AI_AGENT_API_KEY);
}

function toolRequest(c: Context<AppEnv>, tx = c.var.tx) {
  const { user, sessionId, workspaceId, memberId, role, ip, db } = c.var;
  return { workspaceId, ip, userAgent: c.req.header('user-agent'), tenant: { user, sessionId, workspaceId, memberId, role, tx, db: tx === c.var.tx ? db : drizzleOf(tx) } };
}

class ReadRejected extends Error {
  constructor(readonly result: CallResult) {
    super('Tool read rejected');
  }
}

/** Резервируем соединения для обычных запросов до входа в tenant(). */
export function limitAiAgentTurns() {
  let running = 0;
  return createMiddleware<AppEnv>(async (c, next) => {
    const capacity = Math.max(1, Math.floor(c.var.config.dbPoolMax / 2));
    if (running >= capacity) throw new AppError(429, 'ai_agent_busy', 'The AI agent is busy. Try again shortly.', { retryAfter: 1 });
    running++;
    try {
      await next();
    } finally {
      running--;
    }
  });
}

export function aiAgentRoutes(getApp: () => Hono<AppEnv>, complete: AiAgentComplete) {
  return new Hono<AppEnv>()
    .get('/settings', admin, async c => {
      const settings = await settingsOf(c);
      return c.json({ settings, keySet: await keySet(c, settings), available: secretsAvailable() });
    })
    .put('/settings', admin, zValidator('json', aiAgentSettingsUpdate, validationHook), async c => {
      const body = c.req.valid('json');
      const ctx = ctxOf(c);
      if ('modelProfileId' in body && body.modelProfileId) {
        const resolved = await resolveAiModelProfile(ctx.db, ctx.workspaceId, body.modelProfileId);
        if (!resolved) throw new AppError(422, 'not_found', 'AI model profile not found or provider is inactive');
        const settings: AiAgentSettings = {
          modelProfileId: resolved.profileId,
          baseUrl: resolved.baseUrl,
          model: resolved.model,
          dailyTokenLimit: body.dailyTokenLimit,
        };
        await saveAiAgentSettings(ctx.db, ctx.workspaceId, settings);
        await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_agent', type: 'ai_agent.settings_updated', payload: {} });
        return c.json({ settings, keySet: resolved.hasApiKey, available: secretsAvailable() });
      }
      const { apiKey, ...rest } = body as Extract<typeof body, { baseUrl: string }>;
      const settings: AiAgentSettings = { ...rest, modelProfileId: null };
      const previous = await settingsOf(c, 'update');
      const hasKey = await keySet(c);
      if (hasKey && !previous?.modelProfileId && previous?.baseUrl !== settings.baseUrl && apiKey === undefined)
        throw new AppError(422, 'ai_agent_key_required', 'Replace or remove the API key when changing the provider URL');
      if (apiKey) await setSecret(ctx.db, ctx, AI_AGENT_API_KEY, apiKey);
      if (apiKey === null && hasKey) await deleteSecret(ctx.db, ctx, AI_AGENT_API_KEY);
      await saveAiAgentSettings(ctx.db, ctx.workspaceId, settings);
      await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_agent', type: 'ai_agent.settings_updated', payload: {} });
      return c.json({ settings, keySet: apiKey === undefined ? hasKey : apiKey !== null, available: secretsAvailable() });
    })
    .get('/status', async c => {
      const settings = await settingsOf(c);
      return c.json({ configured: !!settings && secretsAvailable() && await keySet(c, settings), ...await usageOf(c, settings) });
    })
    .get('/sessions', async c => c.json({ items: await listAiAgentSessions(c.var.db, ctxOf(c)) }))
    .post('/sessions', async c => c.json(await createAiAgentSession(c.var.db, ctxOf(c)), 201))
    .get('/sessions/:id', zValidator('param', sessionId, validationHook), async c => {
      const session = await getAiAgentSession(c.var.db, ctxOf(c), c.req.valid('param').id);
      return c.json({ session, messages: (await listAiAgentMessages(c.var.db, session.id)).map(publicMessage) });
    })
    .post('/sessions/:id/messages', zValidator('param', sessionId, validationHook), zValidator('json', aiAgentPrompt, validationHook), async c => {
      const ctx = ctxOf(c);
      const session = await getAiAgentSession(ctx.db, ctx, c.req.valid('param').id, true);
      const settings = await settingsOf(c, 'share');
      if (!settings || !secretsAvailable()) throw unavailable();
      let providerBaseUrl = settings.baseUrl;
      let providerModel = settings.model;
      let apiKey: string | null = null;
      if (settings.modelProfileId) {
        const resolved = await resolveAiModelProfile(ctx.db, ctx.workspaceId, settings.modelProfileId);
        if (!resolved || !resolved.secretName) throw unavailable();
        providerBaseUrl = resolved.baseUrl;
        providerModel = resolved.model;
        apiKey = await readSecret(ctx.db, ctx.workspaceId, resolved.secretName);
      } else {
        apiKey = await readSecret(ctx.db, ctx.workspaceId, AI_AGENT_API_KEY);
      }
      if (!apiKey) throw unavailable();
      const { content, locale } = c.req.valid('json');
      const signal = AbortSignal.timeout(Math.min(24_000, Math.max(1, c.var.config.txTimeoutMs - 3000)));
      // Один savepoint за раз: search читает несколько разделов параллельно, транзакция одна.
      let previous: Promise<unknown> = Promise.resolve();
      const call = (path: string, query?: Query): Promise<CallResult> => {
        const result = previous.then(async () => {
          signal.throwIfAborted();
          try {
            return await ctx.tx.savepoint(async nested => {
              const reply = await callApi(getApp(), path, { ...toolRequest(c, nested as Tx), query });
              if (!reply.ok) throw new ReadRejected(reply);
              return reply;
            });
          } catch (error) {
            if (error instanceof ReadRejected) return error.result;
            throw error;
          }
        });
        previous = result.catch(() => {});
        return result;
      };
      const reply = await runAiAgentTurn({
        provider: { ...settings, baseUrl: providerBaseUrl, model: providerModel, apiKey }, complete, history: await listAiAgentMessages(ctx.db, session.id, 16),
        prompt: content, locale: locale ?? z.enum(LOCALES).safeParse(c.var.user.locale).data ?? 'en',
        readOnly: !hasRole(c, 'member'), call, signal,
      });
      return c.json({ message: publicMessage(await appendAiAgentTurn(ctx.db, session, content, reply)), ...await usageOf(c, settings) });
    })
    .post('/sessions/:id/messages/:messageId/confirm', requireRole('member'), zValidator('param', confirmId, validationHook), async c => {
      const ctx = ctxOf(c);
      const { id, messageId } = c.req.valid('param');
      await getAiAgentSession(ctx.db, ctx, id, true);
      const message = await getAiAgentMessage(ctx.db, id, messageId);
      const plan = readPlan(message.plan);
      if (!plan || message.discardedAt) throw new AppError(409, 'ai_agent_plan_unavailable', 'This plan is no longer pending');
      if (message.confirmedAt) return c.json({ message: publicMessage(message) });
      const documentIds = Object.keys(plan.documentFingerprints);
      await lockAiAgentDocuments(ctx.db, documentIds);
      for (const documentId of documentIds) {
        const result = await callApi(getApp(), `/documents/${documentId}`, toolRequest(c));
        if (!result.ok || documentFingerprint(result.data) !== plan.documentFingerprints[documentId])
          throw new AppError(409, 'ai_agent_document_changed', 'The draft document changed after the plan was prepared');
      }
      // Контекст тот же, но обычные маршруты заново применяют проверки лицензии, должностей и предметных прав.
      const tools = aiAgentTools(
        async () => ({ ok: false, code: 'invalid_plan', message: 'A plan must use write tools only', status: 422 }),
        async (method, path, body) => {
          const result = await callApi(getApp(), path, { ...toolRequest(c), method, body });
          if (!result.ok) throw new AppError(result.status as AppError['status'], result.code, result.message);
          return result;
        },
        false,
      );
      for (const [index, change] of plan.changes.entries()) {
        const tool = tools.get(change.action);
        if (!tool || !isWriteTool(change.action)) throw new AppError(422, 'ai_agent_plan_unavailable', 'This plan cannot be executed');
        if (!(await tool.invoke(plan.arguments[index])).ok)
          throw new AppError(422, 'ai_agent_plan_failed', 'A change in the plan could not be applied');
      }
      return c.json({ message: publicMessage(await confirmAiAgentMessage(ctx.db, id, messageId)) });
    });
}
