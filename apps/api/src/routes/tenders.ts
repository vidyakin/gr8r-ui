/* HTTP-маршруты раздела «Тендеры». */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  convertTenderToObject,
  createTender,
  createTenderPlatform,
  createTenderRound,
  deleteTenderPlatform,
  deleteTenderRound,
  ensureTenderEstimateObject,
  ensureTenderFilesFolder,
  getTender,
  listTenderFiles,
  listTenderPlatforms,
  listTenders,
  setTenderArchived,
  updateTender,
  updateTenderPlatform,
  updateTenderRound,
} from '@erp/db';
import {
  tenderConvertSchema,
  tenderCreate,
  tenderListQuery,
  tenderPlatformCreate,
  tenderPlatformUpdate,
  tenderRoundCreate,
  tenderRoundUpdate,
  tenderUpdate,
  uuid,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const idParam = z.object({ id: uuid });
const platformParam = z.object({ platformId: uuid });
const roundParam = z.object({ id: uuid, roundId: uuid });
const member = requireRole('member');

const tenderCtx = (ctx: ReturnType<typeof ctxOf>) => ({
  workspaceId: ctx.workspaceId,
  memberId: ctx.memberId,
  role: ctx.role,
});

export const tenderRoutes = new Hono<AppEnv>()
  .get('/', zValidator('query', tenderListQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await listTenders(ctx.db, ctx.workspaceId, c.req.valid('query'), ctx.role));
  })
  .get('/platforms', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listTenderPlatforms(ctx.db, ctx.workspaceId) });
  })
  .post('/platforms', member, zValidator('json', tenderPlatformCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await createTenderPlatform(ctx.db, tenderCtx(ctx), c.req.valid('json')), 201);
  })
  .patch('/platforms/:platformId', member, zValidator('param', platformParam, validationHook), zValidator('json', tenderPlatformUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await updateTenderPlatform(ctx.db, c.req.valid('param').platformId, c.req.valid('json')));
  })
  .delete('/platforms/:platformId', member, zValidator('param', platformParam, validationHook), async c => {
    const ctx = ctxOf(c);
    await deleteTenderPlatform(ctx.db, c.req.valid('param').platformId);
    return c.json({ ok: true });
  })
  .get('/:id', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await getTender(ctx.db, c.req.valid('param').id, ctx.role));
  })
  .post('/', member, zValidator('json', tenderCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const row = await createTender(ctx.db, tenderCtx(ctx), c.req.valid('json'));
    return c.json(await getTender(ctx.db, row.id, ctx.role), 201);
  })
  .patch('/:id', member, zValidator('param', idParam, validationHook), zValidator('json', tenderUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await updateTender(ctx.db, tenderCtx(ctx), id, c.req.valid('json'));
    return c.json(await getTender(ctx.db, id, ctx.role));
  })
  .post('/:id/archive', member, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await setTenderArchived(ctx.db, tenderCtx(ctx), id, true);
    return c.json(await getTender(ctx.db, id, ctx.role));
  })
  .post('/:id/restore', member, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await setTenderArchived(ctx.db, tenderCtx(ctx), id, false);
    return c.json(await getTender(ctx.db, id, ctx.role));
  })
  .post('/:id/estimate-object', member, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const res = await ensureTenderEstimateObject(ctx.db, tenderCtx(ctx), id);
    return c.json(res);
  })
  .get('/:id/files', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await listTenderFiles(ctx.db, ctx.workspaceId, c.req.valid('param').id));
  })
  .post('/:id/files-folder', member, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await ensureTenderFilesFolder(ctx.db, tenderCtx(ctx), c.req.valid('param').id));
  })
  .post('/:id/convert', member, zValidator('param', idParam, validationHook), zValidator('json', tenderConvertSchema, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const res = await convertTenderToObject(ctx.db, tenderCtx(ctx), id, c.req.valid('json'));
    return c.json(res);
  })
  .post('/:id/rounds', member, zValidator('param', idParam, validationHook), zValidator('json', tenderRoundCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const round = await createTenderRound(ctx.db, tenderCtx(ctx), id, c.req.valid('json'));
    return c.json(round, 201);
  })
  .patch('/:id/rounds/:roundId', member, zValidator('param', roundParam, validationHook), zValidator('json', tenderRoundUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, roundId } = c.req.valid('param');
    return c.json(await updateTenderRound(ctx.db, tenderCtx(ctx), id, roundId, c.req.valid('json')));
  })
  .delete('/:id/rounds/:roundId', member, zValidator('param', roundParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, roundId } = c.req.valid('param');
    await deleteTenderRound(ctx.db, id, roundId);
    return c.json({ ok: true });
  });
