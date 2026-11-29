/* Маршруты аналогов / замен материалов: /products/:id/substitutes. */
import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { idParam, productSubstituteCreate, productSubstituteUpdate, uuid } from '@erp/shared';
import { createProductSubstitute, deleteProductSubstitute, listProductSubstitutes, updateProductSubstitute } from '@erp/db';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const subParam = z.object({ id: uuid, subId: uuid });

export const productSubstituteRoutes = new Hono<AppEnv>()
  .get('/:id/substitutes', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const items = await listProductSubstitutes(ctx.db, ctx.workspaceId, c.req.valid('param').id);
    return c.json({ items });
  })
  .post('/:id/substitutes', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', productSubstituteCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const created = await createProductSubstitute(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role }, c.req.valid('param').id, c.req.valid('json'));
    return c.json(created, 201);
  })
  .patch('/:id/substitutes/:subId', requireRole('member'), zValidator('param', subParam, validationHook), zValidator('json', productSubstituteUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, subId } = c.req.valid('param');
    const updated = await updateProductSubstitute(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role }, id, subId, c.req.valid('json'));
    return c.json(updated);
  })
  .delete('/:id/substitutes/:subId', requireRole('member'), zValidator('param', subParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, subId } = c.req.valid('param');
    await deleteProductSubstitute(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role }, id, subId);
    return c.json({ ok: true });
  });
