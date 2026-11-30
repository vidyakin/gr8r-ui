import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { archiveAiAdapter, archiveAiProfile, checkAiAdapter, getAiAdapter, getAiProfile, listAiAdapters, listAiProfiles, saveAiAdapter, saveAiProfile } from '@erp/db';
import { aiAdapterInput, aiModelProfileInput } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const id = zValidator('param', z.object({ id: z.string().uuid() }), validationHook);

export const aiAdapterRoutes = new Hono<AppEnv>()
  .get('/', admin, async c => {
    const ctx = ctxOf(c);
    return c.json(await listAiAdapters(ctx.db, ctx.workspaceId));
  })
  .get('/:id', admin, id, async c => {
    const ctx = ctxOf(c);
    return c.json(await getAiAdapter(ctx.db, ctx.workspaceId, c.req.valid('param').id));
  })
  .post('/', admin, zValidator('json', aiAdapterInput, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await saveAiAdapter(ctx.db, ctx, c.req.valid('json')), 201);
  })
  .put('/:id', admin, id, zValidator('json', aiAdapterInput, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await saveAiAdapter(ctx.db, ctx, c.req.valid('json'), c.req.valid('param').id));
  })
  .delete('/:id', admin, id, async c => {
    const ctx = ctxOf(c);
    await archiveAiAdapter(ctx.db, ctx, c.req.valid('param').id);
    return c.json({ ok: true });
  })
  .post('/:id/check', admin, id, async c => {
    const ctx = ctxOf(c);
    return c.json(await checkAiAdapter(ctx.db, ctx.workspaceId, c.req.valid('param').id));
  });

export const aiModelProfileRoutes = new Hono<AppEnv>()
  .get('/', admin, async c => {
    const ctx = ctxOf(c);
    return c.json(await listAiProfiles(ctx.db, ctx.workspaceId));
  })
  .get('/:id', admin, id, async c => {
    const ctx = ctxOf(c);
    return c.json(await getAiProfile(ctx.db, ctx.workspaceId, c.req.valid('param').id));
  })
  .post('/', admin, zValidator('json', aiModelProfileInput, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await saveAiProfile(ctx.db, ctx, c.req.valid('json')), 201);
  })
  .put('/:id', admin, id, zValidator('json', aiModelProfileInput, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await saveAiProfile(ctx.db, ctx, c.req.valid('json'), c.req.valid('param').id));
  })
  .delete('/:id', admin, id, async c => {
    const ctx = ctxOf(c);
    await archiveAiProfile(ctx.db, ctx, c.req.valid('param').id);
    return c.json({ ok: true });
  });
