/* API модуля Intercompany: правила передачи между своими организациями, дефициты, генерация черновиков и взаиморасчёты. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  deleteIntercompanyRule,
  generateIntercompanyTransfers,
  listIntercompanyBalances,
  listIntercompanyRules,
  listOrgStockBalances,
  listOrgStockDeficits,
  upsertIntercompanyRule,
} from '@erp/db';
import { idParam, intercompanyGenerateSchema, intercompanyRuleSave, uuid } from '@erp/shared';
import { z } from 'zod';
import { ctxOf, validationHook, type Ctx } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const write = requireRole('member');
const docCtx = (ctx: Ctx) => ({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role });

export const intercompanyRoutes = new Hono<AppEnv>()
  .get('/rules', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listIntercompanyRules(ctx.db, ctx.workspaceId) });
  })
  .post('/rules', admin, zValidator('json', intercompanyRuleSave, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await upsertIntercompanyRule(ctx.db, docCtx(ctx), c.req.valid('json')), 201);
  })
  .delete('/rules/:id', admin, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    await deleteIntercompanyRule(ctx.db, docCtx(ctx), c.req.valid('param').id);
    return c.body(null, 204);
  })
  .get('/stock-balances', zValidator('query', z.object({ organizationId: uuid.optional() }), validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listOrgStockBalances(ctx.db, ctx.workspaceId, c.req.valid('query').organizationId) });
  })
  .get('/deficits', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listOrgStockDeficits(ctx.db, ctx.workspaceId) });
  })
  .post('/generate-transfers', write, zValidator('json', intercompanyGenerateSchema, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await generateIntercompanyTransfers(ctx.db, docCtx(ctx), c.req.valid('json')), 201);
  })
  .get('/balances', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listIntercompanyBalances(ctx.db, ctx.workspaceId) });
  });
