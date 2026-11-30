/* CRM telephony routes and provider callbacks. See docs/architecture/tenancy.md for the two database contexts. */
import { zValidator } from '@hono/zod-validator';
import { eq } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import {
  audioFileExtension, clickToCall, deleteTelephonyConnection, deleteTelephonyExtension, enqueueTranscribe,
  findTelephonyConnectionByToken, getCall, getCallStats, getFileStore, getTelephonyConnection, isTelephonyProvider,
  listCalls, listTelephonyConnections, listTelephonyExtensions, processTelephonyEvent, publicTelephonyCall, readMyModules,
  readTelephonyCredentials, routeTelephonyCaller, saveTelephonyConnection, saveTelephonyExtension, telephonyAdapters,
  telephonyConnections, withContext,
} from '@erp/db';
import { crmCallsListQuerySchema, telephonyClickToCallSchema, telephonyConnectionUpsertSchema, telephonyExtensionUpsertSchema, uuid } from '@erp/shared';
import { z } from 'zod';
import { ctxOf, validationHook } from '../crud';
import { AppError, notFound } from '../errors';
import { parseRangeHeader } from '../http-range';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const idParams = zValidator('param', z.object({ id: uuid }), validationHook);

export const telephonyRoutes = new Hono<AppEnv>()
  .get('/connections', requireRole('admin'), async c => c.json({ items: await listTelephonyConnections(ctxOf(c).db) }))
  .post('/connections', requireRole('admin'), zValidator('json', telephonyConnectionUpsertSchema, validationHook), async c => {
    const input = c.req.valid('json');
    const ctx = ctxOf(c);
    const row = await saveTelephonyConnection(ctx.db, ctx, input);
    return c.json(row, input.id ? 200 : 201);
  })
  .delete('/connections/:id', requireRole('admin'), idParams, async c => {
    const ctx = ctxOf(c);
    await deleteTelephonyConnection(ctx.db, ctx, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .get('/extensions', requireRole('admin'), async c => c.json({ items: await listTelephonyExtensions(ctxOf(c).db) }))
  .post('/extensions', requireRole('admin'), zValidator('json', telephonyExtensionUpsertSchema, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await saveTelephonyExtension(ctx.db, ctx.workspaceId, c.req.valid('json')), 200);
  })
  .delete('/extensions/:id', requireRole('admin'), idParams, async c => {
    await deleteTelephonyExtension(ctxOf(c).db, c.req.valid('param').id);
    return c.body(null, 204);
  })
  .get('/calls', zValidator('query', crmCallsListQuerySchema, validationHook), async c =>
    c.json(await listCalls(ctxOf(c).db, c.req.valid('query'))))
  .get('/calls/stats', zValidator('query', crmCallsListQuerySchema, validationHook), async c =>
    c.json(await getCallStats(ctxOf(c).db, c.req.valid('query'))))
  .get('/calls/:id', idParams, async c =>
    c.json(publicTelephonyCall(await getCall(ctxOf(c).db, c.req.valid('param').id))))
  .get('/calls/:id/recording', idParams, async c => {
    const call = await getCall(ctxOf(c).db, c.req.valid('param').id);
    if (!call.recordingS3Key || call.recordingStatus !== 'ready') throw notFound('Recording');
    const store = getFileStore();
    if (!store) throw new AppError(503, 'storage_unavailable', 'Recording storage is unavailable');
    const mime = call.recordingMime ?? 'audio/mpeg';
    const headers = new Headers({
      'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
      'content-type': mime, 'x-content-type-options': 'nosniff',
      'content-disposition': `inline; filename="call.${audioFileExtension(mime)}"`,
    });
    const range = c.req.header('range');
    if (range) {
      const size = call.recordingSize ?? (await store.stat(call.recordingS3Key))?.size;
      if (size === undefined) throw notFound('Recording');
      const parsed = parseRangeHeader(range, size);
      if (typeof parsed === 'string') {
        headers.set('content-range', `bytes */${size}`);
        return new Response(null, { status: 416, headers });
      }
      const chunk = await store.getRange(call.recordingS3Key, parsed.start, parsed.end, size);
      if (!chunk) throw notFound('Recording');
      headers.set('content-range', `bytes ${parsed.start}-${parsed.end}/${chunk.totalSize}`);
      headers.set('content-length', String(chunk.data.byteLength));
      return new Response(new Uint8Array(chunk.data), { status: 206, headers });
    }
    const data = await store.get(call.recordingS3Key);
    if (!data) throw notFound('Recording');
    headers.set('content-length', String(data.byteLength));
    return new Response(new Uint8Array(data), { headers });
  })
  .post('/calls/:id/transcribe', requireRole('member'), idParams, async c =>
    c.json(await enqueueTranscribe(ctxOf(c).db, c.req.valid('param').id), 202))
  .post('/call', requireRole('member'), zValidator('json', telephonyClickToCallSchema, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await clickToCall(ctx.db, ctx, c.req.valid('json')), 202);
  });

async function receiveWebhook(c: Context<AppEnv, '/telephony/:provider/:token'>) {
  const provider = c.req.param('provider');
  const token = c.req.param('token');
  if (!isTelephonyProvider(provider)) throw notFound('Telephony webhook');
  const pool = c.get('sql');
  const target = await findTelephonyConnectionByToken(pool, provider, token);
  if (!target) throw notFound('Telephony webhook');

  const path = c.req.path.split('/').slice(5).join('/');
  const reply = await withContext(pool, { workspaceId: target.workspaceId, system: true }, async db => {
    if (!(await readMyModules(db)).has('crm')) throw notFound('Telephony webhook');
    const connection = await getTelephonyConnection(db, target.id, true);
    if (!connection?.enabled || connection.webhookToken !== token) throw notFound('Telephony webhook');
    const credentials = await readTelephonyCredentials(db, connection);
    const event = await telephonyAdapters[provider].verifyAndParseWebhook(c.req.raw, path, credentials);
    const response = event?.event === 'route_lookup' ? await routeTelephonyCaller(db, connection, event.clientPhone) : null;
    if (event && event.event !== 'route_lookup') await processTelephonyEvent(db, connection, event);
    await db.update(telephonyConnections).set({ lastEventAt: new Date(), lastError: null }).where(eq(telephonyConnections.id, connection.id));
    return response;
  });
  if (reply) return c.json(reply);
  if (provider === 'megafon' || provider === 'mango') return c.body(null, 200);
  return c.json({ ok: true as const });
}

export const telephonyHookRoutes = new Hono<AppEnv>()
  .post('/telephony/:provider/:token', receiveWebhook)
  .post('/telephony/:provider/:token/*', receiveWebhook);
