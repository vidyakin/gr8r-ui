import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  activateAiEmployeeVersion, addAiEmployeeVersion, archiveAiEmployee, chatWithAiEmployee, createAiEmployee,
  getAiEmployee, getAiEmployeeChat, listAiEmployees, listAiEmployeeVersions, updateAiEmployee,
  addAiEmployeeSample, draftAiEmployeeInstruction, listAiEmployeeSamples, testAiEmployee,
} from '@erp/db';
import { aiEmployeeChat, aiEmployeeCreate, aiEmployeeDetails, aiEmployeeSampleInput, aiEmployeeSampleSelection, aiEmployeeVersionSave, idParam } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const member = requireRole('member');
const byId = zValidator('param', idParam, validationHook);
const filter = z.object({ companyId: z.string().uuid().optional(), projectId: z.string().uuid().optional() });
const versionPath = idParam.extend({ versionId: z.string().uuid() });
const sessionPath = idParam.extend({ sessionId: z.string().uuid() });

const publicEmployee = <T extends { id: string; name: string; roleTitle: string; avatar: string; isActive: boolean }>(employee: T, role: string) =>
  role === 'owner' || role === 'admin' ? employee : {
    id: employee.id, name: employee.name, roleTitle: employee.roleTitle, avatar: employee.avatar, isActive: employee.isActive,
  };

export const aiEmployeeRoutes = new Hono<AppEnv>()
  .get('/', zValidator('query', filter, validationHook), async c => {
    const ctx = ctxOf(c);
    const rows = await listAiEmployees(ctx.db, ctx, c.req.valid('query'));
    return c.json(rows.map(row => publicEmployee(row, ctx.role)));
  })
  .get('/:id', byId, async c => {
    const ctx = ctxOf(c);
    return c.json(publicEmployee(await getAiEmployee(ctx.db, ctx, c.req.valid('param').id, { manage: true }), ctx.role));
  })
  .post('/', admin, zValidator('json', aiEmployeeCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { version, ...details } = c.req.valid('json');
    return c.json(await createAiEmployee(ctx.db, ctx, details, version), 201);
  })
  .put('/:id', admin, byId, zValidator('json', aiEmployeeDetails, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await updateAiEmployee(ctx.db, ctx, c.req.valid('param').id, c.req.valid('json')));
  })
  .delete('/:id', admin, byId, async c => {
    const ctx = ctxOf(c);
    await archiveAiEmployee(ctx.db, ctx, c.req.valid('param').id);
    return c.json({ ok: true });
  })
  .get('/:id/versions', admin, byId, async c => {
    const ctx = ctxOf(c);
    return c.json(await listAiEmployeeVersions(ctx.db, ctx, c.req.valid('param').id));
  })
  .post('/:id/versions', admin, byId, zValidator('json', aiEmployeeVersionSave, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await addAiEmployeeVersion(ctx.db, ctx, c.req.valid('param').id, c.req.valid('json')), 201);
  })
  .post('/:id/versions/:versionId/activate', admin, zValidator('param', versionPath, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, versionId } = c.req.valid('param');
    return c.json(await activateAiEmployeeVersion(ctx.db, ctx, id, versionId));
  })
  .get('/:id/chat/:sessionId', member, zValidator('param', sessionPath, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, sessionId } = c.req.valid('param');
    return c.json(await getAiEmployeeChat(ctx.db, ctx, id, sessionId));
  })
  .post('/:id/chat', member, byId, zValidator('json', aiEmployeeChat, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await chatWithAiEmployee(ctx.db, ctx, c.req.valid('param').id, c.req.valid('json')));
  })
  .get('/:id/samples', admin, byId, async c => {
    const ctx = ctxOf(c);
    return c.json(await listAiEmployeeSamples(ctx.db, ctx, c.req.valid('param').id));
  })
  .post('/:id/samples', admin, byId, zValidator('json', aiEmployeeSampleInput, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await addAiEmployeeSample(ctx.db, ctx, c.req.valid('param').id, c.req.valid('json')), 201);
  })
  .post('/:id/compose-instruction', admin, byId, zValidator('json', aiEmployeeSampleSelection, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await draftAiEmployeeInstruction(ctx.db, ctx, c.req.valid('param').id, c.req.valid('json').sampleIds));
  })
  .post('/:id/test-run', admin, byId, zValidator('json', aiEmployeeChat.pick({ question: true }), validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await testAiEmployee(ctx.db, ctx, c.req.valid('param').id, c.req.valid('json').question));
  });
