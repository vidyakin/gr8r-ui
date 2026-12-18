/* Хранилище секретов (задача 1174а, docs/architecture/secrets.md). Всё только для admin и owner; значение принимается на запись
   и больше нигде не отдаётся: список — имя, дата, автор + признак, что на сервере задан SECRETS_KEY. */
import { randomBytes } from 'node:crypto';
import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  DomainError,
  addTelegramLeadRecipient,
  deleteSecret,
  listSecrets,
  readSecret,
  readTelegramLeadNotify,
  removeTelegramLeadRecipient,
  saveTelegramLeadNotify,
  secretsAvailable,
  setSecret,
  type TelegramLeadNotifySettings,
} from '@erp/db';
import {
  AI_ADAPTER_SECRET_PREFIX,
  CARRIER_SECRET_PREFIX,
  CRPT_SECRET_PREFIX,
  MAILBOX_SECRET_PREFIX,
  TELEGRAM_TOKEN_SECRET,
  secretKeyParam,
  secretSet,
  telegramGetMe,
  telegramSendMessage,
  telegramSetWebhook,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const reservedPrefixes = [MAILBOX_SECRET_PREFIX, AI_ADAPTER_SECRET_PREFIX, CRPT_SECRET_PREFIX, CARRIER_SECRET_PREFIX];
const admin = requireRole('admin');
const docCtx = (c: ReturnType<typeof ctxOf>) => ({ workspaceId: c.workspaceId, memberId: c.memberId, role: c.role });

const telegramRecipientBody = z.object({
  chatId: z.string().trim().min(1).max(64).refine(v => /^-?\d+$|^@[A-Za-z0-9_]{5,}$/.test(v), 'Invalid Telegram chat ID'),
  label: z.string().trim().max(120).optional(),
});

function formatLeadNotifyView(s: TelegramLeadNotifySettings) {
  const inviteUrl = s.botUsername && s.inviteCode ? `https://t.me/${s.botUsername}?start=leads_${s.inviteCode}` : null;
  return {
    chatId: s.chatId,
    recipients: s.recipients,
    inviteCode: s.inviteCode,
    botUsername: s.botUsername,
    inviteUrl,
  };
}

function resolvePublicOrigin(c: Context<AppEnv>): string | null {
  const fromEnv = process.env.APP_PUBLIC_URL?.trim();
  if (fromEnv && /^https:\/\//i.test(fromEnv)) return fromEnv.replace(/\/+$/, '');
  const origin = c.req.header('origin')?.trim();
  if (origin && /^https:\/\//i.test(origin)) return origin.replace(/\/+$/, '');
  const host = (c.req.header('x-forwarded-host') || c.req.header('host') || '').split(',')[0]?.trim();
  const proto = (c.req.header('x-forwarded-proto') || 'https').split(',')[0]?.trim();
  if (host && /^https$/i.test(proto) && !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host)) return `https://${host}`;
  return null;
}

export const secretRoutes = new Hono<AppEnv>()
  // пароли почтовых ящиков (`mailbox.<id>.password`) — служебные: ими управляет только экран ящиков, в этом списке их нет
  .get('/', admin, async c => c.json({ available: secretsAvailable(), items: (await listSecrets(ctxOf(c).db)).filter(s => !reservedPrefixes.some(prefix => s.key.startsWith(prefix))) }))
  // Проверка токена бота: getMe. В ответе только имя бота, токен не возвращается
  .post('/telegram/check', admin, async c => {
    const ctx = ctxOf(c);
    const token = await readSecret(ctx.db, ctx.workspaceId, TELEGRAM_TOKEN_SECRET);
    if (!token) throw new DomainError(422, 'telegram_token_missing', 'Telegram bot token is not set');
    try {
      const me = await telegramGetMe(token);
      if (me.username) await saveTelegramLeadNotify(ctx.db, ctx.workspaceId, { botUsername: me.username });
      return c.json(me);
    } catch (e) {
      throw new DomainError(422, 'telegram_check_failed', (e as Error).message);
    }
  })
  // Получатели и ссылка-приглашение Telegram для заявок с сайта (лиды)
  .get('/telegram/leads', admin, async c => {
    const ctx = ctxOf(c);
    return c.json(formatLeadNotifyView(await readTelegramLeadNotify(ctx.db, ctx.workspaceId)));
  })
  .post('/telegram/leads/invite', admin, async c => {
    const ctx = ctxOf(c);
    const token = await readSecret(ctx.db, ctx.workspaceId, TELEGRAM_TOKEN_SECRET);
    if (!token) throw new DomainError(422, 'telegram_token_missing', 'Telegram bot token is not set');
    let botUsername: string;
    try {
      const me = await telegramGetMe(token);
      if (!me.username) throw new Error('Bot username is empty');
      botUsername = me.username;
    } catch (e) {
      throw new DomainError(422, 'telegram_check_failed', (e as Error).message);
    }
    const cur = await readTelegramLeadNotify(ctx.db, ctx.workspaceId);
    const inviteCode = randomBytes(9).toString('base64url');
    const webhookSecret = cur.webhookSecret || randomBytes(24).toString('hex');
    const origin = resolvePublicOrigin(c);
    let webhookRegistered = false;
    if (origin) {
      try {
        await telegramSetWebhook(token, { url: `${origin}/api/hooks/telegram/${ctx.workspaceId}`, secretToken: webhookSecret });
        webhookRegistered = true;
      } catch (e) {
        throw new DomainError(422, 'telegram_check_failed', (e as Error).message);
      }
    }
    const saved = await saveTelegramLeadNotify(ctx.db, ctx.workspaceId, { inviteCode, webhookSecret, botUsername });
    return c.json({ ...formatLeadNotifyView(saved), webhookRegistered });
  })
  .post('/telegram/leads/recipients', admin, zValidator('json', telegramRecipientBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const { chatId, label } = c.req.valid('json');
    const saved = await addTelegramLeadRecipient(ctx.db, ctx.workspaceId, { chatId, label });
    return c.json(formatLeadNotifyView(saved));
  })
  .delete('/telegram/leads/recipients/:chatId', admin, async c => {
    const ctx = ctxOf(c);
    const saved = await removeTelegramLeadRecipient(ctx.db, ctx.workspaceId, decodeURIComponent(c.req.param('chatId')));
    return c.json(formatLeadNotifyView(saved));
  })
  .post('/telegram/leads/test', admin, async c => {
    const ctx = ctxOf(c);
    const token = await readSecret(ctx.db, ctx.workspaceId, TELEGRAM_TOKEN_SECRET);
    if (!token) throw new DomainError(422, 'telegram_token_missing', 'Telegram bot token is not set');
    const { recipients } = await readTelegramLeadNotify(ctx.db, ctx.workspaceId);
    if (!recipients.length) throw new DomainError(422, 'telegram_chat_missing', 'Telegram chat ID is not set');
    const text = '✅ <b>Тестовое уведомление</b>\nЗаявки с сайта будут приходить в этот чат.';
    const results = await Promise.allSettled(recipients.map(r => telegramSendMessage(token, { chatId: r.chatId, text, parseMode: 'HTML' })));
    const sent = results.filter(r => r.status === 'fulfilled').length;
    const firstErr = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (sent === 0 && firstErr) throw new DomainError(422, 'telegram_check_failed', firstErr.reason instanceof Error ? firstErr.reason.message : String(firstErr.reason));
    return c.json({ sent, failed: results.length - sent });
  })
  .put('/:key', admin, zValidator('param', secretKeyParam, validationHook), zValidator('json', secretSet, validationHook), async c => {
    const ctx = ctxOf(c);
    if (reservedPrefixes.some(prefix => c.req.valid('param').key.startsWith(prefix))) throw new DomainError(422, 'secret_reserved', 'This secret is managed in its dedicated settings');
    return c.json(await setSecret(ctx.db, docCtx(ctx), c.req.valid('param').key, c.req.valid('json').value));
  })
  .delete('/:key', admin, zValidator('param', secretKeyParam, validationHook), async c => {
    const ctx = ctxOf(c);
    if (reservedPrefixes.some(prefix => c.req.valid('param').key.startsWith(prefix))) throw new DomainError(422, 'secret_reserved', 'This secret is managed in its dedicated settings');
    await deleteSecret(ctx.db, docCtx(ctx), c.req.valid('param').key);
    return c.json({ ok: true });
  });
