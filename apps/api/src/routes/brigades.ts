/* Справочник бригад (docs/architecture/construction.md): свои и внешние подрядные бригады.
   Путь `/brigades` в TENANT_PATHS (модуль construction). Чтение — любой участник, создание/правка — member+,
   архивирование и восстановление — admin+. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { archiveBrigade, createBrigade, getBrigade, listBrigades, restoreBrigade, updateBrigade } from '@erp/db';
import { brigadeCreate, brigadeQuery, brigadeUpdate, idParam } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

export const brigadeRoutes = new Hono<AppEnv>()
  .get('/', zValidator('query', brigadeQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const { archived, external, q, limit } = c.req.valid('query');
    return c.json({ items: await listBrigades(ctx.db, { archived, external, q, limit }) });
  })
  .get('/:id', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await getBrigade(ctx.db, c.req.valid('param').id));
  })
  .post('/', requireRole('member'), zValidator('json', brigadeCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await createBrigade(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId }, c.req.valid('json')), 201);
  })
  .patch('/:id', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', brigadeUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await updateBrigade(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId }, c.req.valid('param').id, c.req.valid('json')));
  })
  .delete('/:id', requireRole('admin'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    await archiveBrigade(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId }, c.req.valid('param').id);
    return c.json({ ok: true });
  })
  .post('/:id/restore', requireRole('admin'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await restoreBrigade(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId }, c.req.valid('param').id));
  });
