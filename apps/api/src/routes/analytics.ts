/* API модуля «Аналитика (OLAP)»: метаданные кубов, выполнение сводных запросов и экспорт XLSX.
   Путь `/analytics` в TENANT_PATHS и модуле лицензирования `analytics` (премиум-опция тарифа). */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { isNotNull } from 'drizzle-orm';
import { canSeeCost, listOlapCubes, loadInventorySettings, organizations, runOlapDrilldown, runOlapQuery } from '@erp/db';
import { olapDrilldownSchema, olapQuerySchema } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { hiddenFieldsOf, recordScopeOf, requireVisibleFields } from '../field-access';
import type { AppEnv } from '../types';
import { buildXlsx, type Cell } from '../xlsx';

export const analyticsRoutes = new Hono<AppEnv>()
  .get('/cubes', async c => {
    const ctx = ctxOf(c);
    const [settings, [hasSeparate]] = await Promise.all([
      loadInventorySettings(ctx.db, ctx.workspaceId),
      ctx.db.select({ id: organizations.id }).from(organizations).where(isNotNull(organizations.parentOrganizationId)).limit(1),
    ]);
    return c.json({ items: listOlapCubes(canSeeCost(ctx.role), settings.useDepartmentsInAccounting, !!hasSeparate) });
  })
  .post('/query', zValidator('json', olapQuerySchema, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    if (body.cube === 'sales') {
      requireVisibleFields((await hiddenFieldsOf(ctx)).filter(key => key === 'document.total'));
    }
    const scope = await recordScopeOf(ctx);
    const result = await runOlapQuery(ctx.db, ctx.workspaceId, body, canSeeCost(ctx.role), scope.allowedDepartmentIds);
    return c.json(result);
  })
  .post('/drilldown', zValidator('json', olapDrilldownSchema, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    if (body.cube === 'sales') {
      requireVisibleFields((await hiddenFieldsOf(ctx)).filter(key => key === 'document.total'));
    }
    const scope = await recordScopeOf(ctx);
    const result = await runOlapDrilldown(ctx.db, ctx.workspaceId, body, canSeeCost(ctx.role), scope.allowedDepartmentIds);
    return c.json(result);
  })
  .post('/export', zValidator('json', olapQuerySchema, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    if (body.cube === 'sales') {
      requireVisibleFields((await hiddenFieldsOf(ctx)).filter(key => key === 'document.total'));
    }
    const scope = await recordScopeOf(ctx);
    const res = await runOlapQuery(ctx.db, ctx.workspaceId, { ...body, limit: 5000 }, canSeeCost(ctx.role), scope.allowedDepartmentIds);
    const dimKeys = [...res.rows, ...res.cols];
    const header: Cell[] = [...dimKeys, ...res.measures];
    const table: Cell[][] = [header];
    for (const item of res.items) {
      table.push([
        ...dimKeys.map(k => item.dims[k] || '—'),
        ...res.measures.map(m => item.values[m] ?? null),
      ]);
    }
    if (dimKeys.length) {
      table.push([
        'Total',
        ...dimKeys.slice(1).map(() => ''),
        ...res.measures.map(m => res.totals[m] ?? null),
      ]);
    }
    const stamp = body.dateTo ?? new Date().toISOString().slice(0, 10);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    c.header('Content-Disposition', `attachment; filename="olap-${body.cube}-${stamp}.xlsx"`);
    return c.body(buildXlsx(`OLAP ${body.cube}`, table) as unknown as ArrayBuffer);
  });
