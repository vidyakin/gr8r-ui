/* Хранилище секретов (задача 1174а, docs/architecture/secrets.md). Всё только для admin и owner; значение принимается на запись
   и больше нигде не отдаётся: список — имя, дата, автор + признак, что на сервере задан SECRETS_KEY. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { DomainError, deleteSecret, listSecrets, readSecret, readTelegramLeadNotify, saveTelegramLeadNotify, secretsAvailable, setSecret } from '@erp/db';
import { AI_ADAPTER_SECRET_PREFIX, CARRIER_SECRET_PREFIX, CRPT_SECRET_PREFIX, MAILBOX_SECRET_PREFIX, TELEGRAM_TOKEN_SECRET, secretKeyParam, secretSet, telegramGetMe, telegramSendMessage } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const reservedPrefixes = [MAILBOX_SECRET_PREFIX, AI_ADAPTER_SECRET_PREFIX, CRPT_SECRET_PREFIX, CARRIER_SECRET_PREFIX];
const admin = requireRole('admin');
const docCtx = (c: ReturnType<typeof ctxOf>) => ({ workspaceId: c.workspaceId, memberId: c.memberId, role: c.role });

const telegramLeadNotifyBody = z.object({
  chatId: z.string().trim().max(64).refine(v => !v || /^-?\d+$|^@[A-Za-z0-9_]{5,}$/.test(v), 'Invalid Telegram chat ID').nullable(),
});

export const secretRoutes = new Hono<AppEnv>()
  // пароли почтовых ящиков (`mailbox.<id>.password`) — служебные: ими управляет только экран ящиков, в этом списке их нет
  .get('/', admin, async c => c.json({ available: secretsAvailable(), items: (await listSecrets(ctxOf(c).db)).filter(s => !reservedPrefixes.some(prefix => s.key.startsWith(prefix))) }))
  // Проверка токена бота: getMe. В ответе только имя бота, токен не возвращается
  .post('/telegram/check', admin, async c => {
    const ctx = ctxOf(c);
    const token = await readSecret(ctx.db, ctx.workspaceId, TELEGRAM_TOKEN_SECRET);
    if (!token) throw new DomainError(422, 'telegram_token_missing', 'Telegram bot token is not set');
    try {
      return c.json(await telegramGetMe(token));
    } catch (e) {
      throw new DomainError(422, 'telegram_check_failed', (e as Error).message);
    }
  })
  // Чат Telegram для уведомлений о заявках с сайта (лиды)
  .get('/telegram/leads', admin, async c => {
    const ctx = ctxOf(c);
    return c.json(await readTelegramLeadNotify(ctx.db, ctx.workspaceId));
  })
  .put('/telegram/leads', admin, zValidator('json', telegramLeadNotifyBody, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await saveTelegramLeadNotify(ctx.db, ctx.workspaceId, c.req.valid('json').chatId));
  })
  .post('/telegram/leads/test', admin, async c => {
    const ctx = ctxOf(c);
    const token = await readSecret(ctx.db, ctx.workspaceId, TELEGRAM_TOKEN_SECRET);
    if (!token) throw new DomainError(422, 'telegram_token_missing', 'Telegram bot token is not set');
    const { chatId } = await readTelegramLeadNotify(ctx.db, ctx.workspaceId);
    if (!chatId) throw new DomainError(422, 'telegram_chat_missing', 'Telegram chat ID is not set');
    try {
      return c.json(await telegramSendMessage(token, { chatId, text: '✅ <b>Тестовое уведомление</b>\nЗаявки с сайта будут приходить в этот чат.', parseMode: 'HTML' }));
    } catch (e) {
      throw new DomainError(422, 'telegram_check_failed', (e as Error).message);
    }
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
