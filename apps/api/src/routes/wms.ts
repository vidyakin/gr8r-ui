/* Маршруты адресного хранения WMS (задача 1218): зоны, стеллажи, генерация ячеек, остатки, правила размещения и ABC/XYZ.
   Модуль `wms` (требует `trade`). Читают все участники, конфигурацию и сохранение классов меняют администраторы; подбор — member+. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  applyWarehouseAbcXyz,
  calculateWarehouseAbcXyz,
  canSeeCost,
  createWmsPutawayRule,
  createWmsRack,
  createWmsZone,
  deleteWmsPutawayRule,
  deleteWmsRack,
  deleteWmsZone,
  generateRackBins,
  listWmsBinBalances,
  listWmsPutawayRules,
  listWmsRacks,
  listWmsZones,
  suggestPutaway,
  updateWmsPutawayRule,
  updateWmsRack,
  updateWmsZone,
} from '@erp/db';
import {
  ABC_XYZ_CODES,
  generateBinsBody,
  idParam,
  putawaySuggestBody,
  wmsAbcXyzApplyBody,
  wmsAbcXyzQuery,
  wmsBalanceQuery,
  wmsPutawayRuleCreate,
  wmsPutawayRuleQuery,
  wmsPutawayRuleUpdate,
  wmsRackCreate,
  wmsRackQuery,
  wmsRackUpdate,
  wmsZoneCreate,
  wmsZoneQuery,
  wmsZoneUpdate,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const member = requireRole('member');

function maskAbcXyzAmounts<T extends { items: { demandAmount: string }[]; matrix: Record<string, { demandAmount: string }>; totals: { demandAmount: string } }>(
  report: T,
  showCost: boolean,
) {
  if (showCost) return { ...report, costVisible: true as const };
  const matrix = Object.fromEntries(
    ABC_XYZ_CODES.map(code => [code, { ...report.matrix[code], demandAmount: null }]),
  );
  return {
    ...report,
    costVisible: false as const,
    items: report.items.map(i => ({ ...i, demandAmount: null })),
    matrix,
    totals: { ...report.totals, demandAmount: null },
  };
}

export const wmsRoutes = new Hono<AppEnv>()
  /* ---------------- зоны ---------------- */
  .get('/zones', zValidator('query', wmsZoneQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsZones(db, workspaceId, c.req.valid('query').warehouseId);
    return c.json({ items, total: items.length });
  })
  .post('/zones', admin, zValidator('json', wmsZoneCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsZone(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .patch('/zones/:id', admin, zValidator('param', idParam, validationHook), zValidator('json', wmsZoneUpdate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await updateWmsZone(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .delete('/zones/:id', admin, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    await deleteWmsZone(db, workspaceId, c.req.valid('param').id, memberId);
    return c.json({ ok: true });
  })

  /* ---------------- стеллажи и генератор ячеек ---------------- */
  .get('/racks', zValidator('query', wmsRackQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsRacks(db, workspaceId, c.req.valid('query'));
    return c.json({ items, total: items.length });
  })
  .post('/racks', admin, zValidator('json', wmsRackCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsRack(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .patch('/racks/:id', admin, zValidator('param', idParam, validationHook), zValidator('json', wmsRackUpdate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await updateWmsRack(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .delete('/racks/:id', admin, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    await deleteWmsRack(db, workspaceId, c.req.valid('param').id, memberId);
    return c.json({ ok: true });
  })
  .post('/racks/:id/generate-bins', admin, zValidator('param', idParam, validationHook), zValidator('json', generateBinsBody, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await generateRackBins(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId), 201);
  })

  /* ---------------- расширенные остатки по ячейкам ---------------- */
  .get('/balances', zValidator('query', wmsBalanceQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsBinBalances(db, workspaceId, c.req.valid('query'));
    return c.json({ items, total: items.length });
  })

  /* ---------------- правила размещения и подбор ---------------- */
  .get('/putaway-rules', zValidator('query', wmsPutawayRuleQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsPutawayRules(db, workspaceId, c.req.valid('query').warehouseId);
    return c.json({ items, total: items.length });
  })
  .post('/putaway-rules', admin, zValidator('json', wmsPutawayRuleCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsPutawayRule(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .patch('/putaway-rules/:id', admin, zValidator('param', idParam, validationHook), zValidator('json', wmsPutawayRuleUpdate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await updateWmsPutawayRule(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .delete('/putaway-rules/:id', admin, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    await deleteWmsPutawayRule(db, workspaceId, c.req.valid('param').id, memberId);
    return c.json({ ok: true });
  })
  .post('/putaway/suggest', member, zValidator('json', putawaySuggestBody, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const { warehouseId, items } = c.req.valid('json');
    const results = await suggestPutaway(db, { workspaceId, warehouseId }, items);
    return c.json({ warehouseId, items: results });
  })

  /* ---------------- ABC/XYZ-анализ ---------------- */
  .get('/abc-xyz', zValidator('query', wmsAbcXyzQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const report = await calculateWarehouseAbcXyz(ctx.db, ctx.workspaceId, c.req.valid('query'));
    return c.json(maskAbcXyzAmounts(report, canSeeCost(ctx.role)));
  })
  .post('/abc-xyz/apply', admin, zValidator('json', wmsAbcXyzApplyBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const report = await applyWarehouseAbcXyz(ctx.db, ctx.workspaceId, c.req.valid('json'), ctx.memberId);
    return c.json(maskAbcXyzAmounts(report, canSeeCost(ctx.role)));
  });
