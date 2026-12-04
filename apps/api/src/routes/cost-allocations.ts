/* Распределение затрат по отчёту переработчика (задача 1185): журнал, карточка, строки выпуска основания,
   проведение и отмена проведения.

   Документ — запись `documents` типа `cost_allocation`, поэтому проведение идёт общим кодом документов
   (проверки периода, номера, события), а себестоимость меняет хук типа (packages/db/src/cost-allocations.ts).
   Суммы видят admin и owner (canSeeCost), остальным возвращаются без сумм. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  canSeeCost,
  costAllocationBaseLines,
  costAllocationBases,
  costAllocationDetail,
  createCostAllocation,
  deleteCostAllocation,
  listCostAllocations,
  postDocument,
  unpostDocument,
  updateCostAllocation,
} from '@erp/db';
import { costAllocationBaseLinesQuery, costAllocationBasesQuery, costAllocationCreate, costAllocationQuery, costAllocationUpdate } from '@erp/shared';
import { ctxOf, validationHook, type Ctx } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');
const docCtx = (ctx: Ctx) => ({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role });
const cost = (ctx: Ctx) => canSeeCost(ctx.role);

type Detail = Awaited<ReturnType<typeof costAllocationDetail>>;

/** Суммы без права на себестоимость: состав и количества остаются, деньги — null */
function maskDetail(ctx: Ctx, detail: Detail) {
  if (cost(ctx)) return detail;
  return {
    ...detail,
    total: null as string | null,
    lines: detail.lines.map(l => ({ ...l, amount: null as string | null, baseAmount: null as string | null })),
  };
}

export const costAllocationRoutes = new Hono<AppEnv>()
  // основания для выбора в форме: проведённые отчёты переработчика за период
  .get('/bases', zValidator('query', costAllocationBasesQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const res = await costAllocationBases(ctx.db, ctx.workspaceId, c.req.valid('query'));
    const items = cost(ctx) ? res.items : res.items.map(i => ({ ...i, total: null, allocatedAmount: null }));
    return c.json({ items });
  })
  // строки выпуска отчёта-основания: продукция, количество прихода, стоимость строки и вес
  .get('/bases/lines', zValidator('query', costAllocationBaseLinesQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const res = await costAllocationBaseLines(ctx.db, ctx.workspaceId, c.req.valid('query').documentId);
    const lines = cost(ctx) ? res.lines : res.lines.map(l => ({ ...l, baseAmount: null }));
    return c.json({ ...res, lines });
  })
  // журнал
  .get('/', zValidator('query', costAllocationQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const res = await listCostAllocations(ctx.db, ctx.workspaceId, c.req.valid('query'));
    if (cost(ctx)) return c.json({ ...res, costVisible: true });
    return c.json({ ...res, items: res.items.map(i => ({ ...i, total: null })), amount: null, costVisible: false });
  })
  // карточка с долями по строкам выпуска
  .get('/:id', async c => {
    const ctx = ctxOf(c);
    return c.json(maskDetail(ctx, await costAllocationDetail(ctx.db, c.req.param('id'))));
  })
  .post('/', write, zValidator('json', costAllocationCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const id = await createCostAllocation(ctx.db, docCtx(ctx), body);
    return c.json(maskDetail(ctx, await costAllocationDetail(ctx.db, id)), 201);
  })
  .patch('/:id', write, zValidator('json', costAllocationUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.param('id');
    await updateCostAllocation(ctx.db, docCtx(ctx), id, c.req.valid('json'));
    return c.json(maskDetail(ctx, await costAllocationDetail(ctx.db, id)));
  })
  // проведение: распределение пересчитывается по актуальным данным отчёта, цепочка себестоимости — хуком типа
  .post('/:id/post', write, async c => {
    const ctx = ctxOf(c);
    const id = c.req.param('id');
    await postDocument(ctx.db, docCtx(ctx), id);
    return c.json(maskDetail(ctx, await costAllocationDetail(ctx.db, id)));
  })
  .post('/:id/unpost', write, async c => {
    const ctx = ctxOf(c);
    const id = c.req.param('id');
    await unpostDocument(ctx.db, docCtx(ctx), id);
    return c.json(maskDetail(ctx, await costAllocationDetail(ctx.db, id)));
  })
  .delete('/:id', write, async c => {
    const ctx = ctxOf(c);
    await deleteCostAllocation(ctx.db, docCtx(ctx), c.req.param('id'));
    return c.json({ ok: true });
  });
