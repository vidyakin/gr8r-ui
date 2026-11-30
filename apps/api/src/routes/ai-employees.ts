import { Hono, type Context } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  aiEmployeeUsage, bootstrapAiClientTeam, listAiClientKnowledge, activateAiEmployeeVersion, addAiEmployeeVersion, archiveAiEmployee, chatWithAiEmployee, createAiEmployee,
  getAiEmployee, getAiEmployeeChat, listAiEmployees, listAiEmployeeVersions, updateAiEmployee,
  DomainError, decideAiEmployeeArtifact, listAiEmployeeArtifacts, addAiEmployeeSample, draftAiEmployeeInstruction, listAiEmployeeSamples, testAiEmployee,
} from '@erp/db';
import { aiEmployeeUsageQuery, aiEmployeeBootstrap, aiEmployeeArtifactDecision, aiEmployeeChat, aiEmployeeCreate, aiEmployeeDetails, aiEmployeeSampleInput, aiEmployeeSampleSelection, aiEmployeeVersionSave, idParam } from '@erp/shared';
import { AppError } from '../errors';
import { callApi, type WriteMethod } from '../mcp/call';
import { ctxOf, validationHook } from '../crud';
import { hasRole, requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const member = requireRole('member');
const byId = zValidator('param', idParam, validationHook);
const filter = z.object({ companyId: z.string().uuid().optional(), projectId: z.string().uuid().optional() });
const versionPath = idParam.extend({ versionId: z.string().uuid() });
const sessionPath = idParam.extend({ sessionId: z.string().uuid() });

const publicEmployee = <T extends { id: string; name: string; roleTitle: string; avatar: string; isActive: boolean; canChat?: boolean }>(employee: T, role: string) =>
  role === 'owner' || role === 'admin' ? employee : {
    id: employee.id, name: employee.name, roleTitle: employee.roleTitle, avatar: employee.avatar, isActive: employee.isActive, canChat: employee.canChat,
  };

const artifactPath = idParam.extend({ artifactId: z.string().uuid() });
const writeResponse = z.object({ id: z.string().uuid(), version: z.number().int().positive() });
const taskResponse = z.object({ id: z.string().uuid() });

function writer(c: Context<AppEnv>, app: Hono<AppEnv>) {
  const { user, sessionId, workspaceId, memberId, role, ip, db, tx } = c.var;
  return async (method: WriteMethod, path: string, body: unknown) => {
    const result = await callApi(app, path, {
      workspaceId, ip, method, body, userAgent: c.req.header('user-agent'),
      tenant: { user, sessionId, workspaceId, memberId, role, tx, db },
    });
    if (!result.ok) throw new AppError(result.status as AppError['status'], result.code, result.message);
    return result.data;
  };
}

export const aiEmployeeRoutes = (getApp: () => Hono<AppEnv>) => new Hono<AppEnv>()
  .get('/', zValidator('query', filter, validationHook), async c => {
    const ctx = ctxOf(c);
    const rows = await listAiEmployees(ctx.db, ctx, c.req.valid('query'));
    return c.json(rows.map(row => publicEmployee(row, ctx.role)));
  })
  .get('/usage', admin, zValidator('query', aiEmployeeUsageQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await aiEmployeeUsage(ctx.db, ctx.workspaceId, c.req.valid('query')));
  })
  .get('/client-knowledge', zValidator('query', filter.refine(value => !!(value.companyId || value.projectId)), validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await listAiClientKnowledge(ctx.db, ctx, c.req.valid('query')));
  })
  .post('/bootstrap-client-team', admin, zValidator('json', aiEmployeeBootstrap, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await bootstrapAiClientTeam(ctx.db, ctx, c.req.valid('json')), 201);
  })
  .get('/:id', byId, async c => {
    const ctx = ctxOf(c);
    const employee = await getAiEmployee(ctx.db, ctx, c.req.valid('param').id, { manage: true });
    const canChat = employee.isActive && ctx.role !== 'guest' && await getAiEmployee(ctx.db, ctx, employee.id).then(() => true, error => {
      if (error instanceof DomainError && error.status === 404) return false;
      throw error;
    });
    return c.json(publicEmployee({ ...employee, canChat }, ctx.role));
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
  })
  .get('/:id/artifacts', member, byId, async c => {
    const ctx = ctxOf(c);
    return c.json(await listAiEmployeeArtifacts(ctx.db, ctx, c.req.valid('param').id));
  })
  .post('/:id/artifacts/:artifactId/decision', member, zValidator('param', artifactPath, validationHook), zValidator('json', aiEmployeeArtifactDecision, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, artifactId } = c.req.valid('param');
    const input = c.req.valid('json');
    if (input.action !== 'submit' && !hasRole(c, 'admin')) throw new AppError(403, 'forbidden', 'Administrator approval is required');
    const write = writer(c, getApp());
    return c.json(await decideAiEmployeeArtifact(ctx.db, ctx, id, artifactId, input, {
      note: async (itemId, body) => writeResponse.parse(await write(itemId ? 'PATCH' : 'POST', '/kb/items' + (itemId ? '/' + itemId : ''), body)),
      task: async body => taskResponse.parse(await write('POST', '/tasks', {
        ...body, description: body.description.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'),
      })),
    }));
  });
