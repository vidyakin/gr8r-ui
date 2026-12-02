/* Спецтехника в разделе «Производство» (/production/machinery): работает независимо от модуля «Транспорт»,
   переиспользует таблицу vehicles с жёсткой фиксацией kind = 'special'. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { archiveVehicle, createVehicle, getVehicle, listVehicles, updateVehicle } from '@erp/db';
import { idParam, vehicleQuery, vehicleSave, vehicleUpdate } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { AppError } from '../errors';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');
const docCtx = (c: ReturnType<typeof ctxOf>) => ({ workspaceId: c.workspaceId, memberId: c.memberId, role: c.role });
const ok = { ok: true } as const;

async function requireSpecial(db: ReturnType<typeof ctxOf>['db'], id: string) {
  const v = await getVehicle(db, id);
  if (v.kind !== 'special') throw new AppError(404, 'not_found', 'Special machinery not found');
  return v;
}

export const machineryRoutes = new Hono<AppEnv>()
  .get('/machinery', zValidator('query', vehicleQuery, validationHook), async c => {
    const q = c.req.valid('query');
    const items = (await listVehicles(ctxOf(c).db, q)).filter(v => v.kind === 'special');
    return c.json({ items, total: items.length, limit: items.length, offset: 0 });
  })
  .post('/machinery', write, zValidator('json', vehicleSave, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    return c.json(await createVehicle(ctx.db, docCtx(ctx), { ...body, kind: 'special' }), 201);
  })
  .get('/machinery/:id', zValidator('param', idParam, validationHook), async c => {
    return c.json(await requireSpecial(ctxOf(c).db, c.req.valid('param').id));
  })
  .patch('/machinery/:id', write, zValidator('param', idParam, validationHook), zValidator('json', vehicleUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await requireSpecial(ctx.db, id);
    const body = c.req.valid('json');
    return c.json(await updateVehicle(ctx.db, docCtx(ctx), id, { ...body, kind: 'special' }));
  })
  .post('/machinery/:id/archive', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await requireSpecial(ctx.db, id);
    await archiveVehicle(ctx.db, docCtx(ctx), id, true);
    return c.json(ok);
  })
  .post('/machinery/:id/restore', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await requireSpecial(ctx.db, id);
    await archiveVehicle(ctx.db, docCtx(ctx), id, false);
    return c.json(ok);
  });
