/* Давальческое сырьё: полный цикл (задача 1386) — заказы давальца, приёмка с партиями и серийными номерами,
   резерв под заказ, списание в производство, возврат неиспользованного сырья и брака, сверка и журнал.
   Чтение — любой участник, действия — member и выше (как у документов переработки). */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  consumeInwardMaterials,
  createInwardOrder,
  deleteInwardOrder,
  inwardOrderDetail,
  inwardOrderState,
  inwardStockMovementRows,
  inwardSubcontractReport,
  listInwardOrders,
  receiveInwardMaterials,
  releaseInwardReserve,
  reserveInwardMaterials,
  returnInwardMaterials,
  setInwardOrderStatus,
  updateInwardOrder,
} from '@erp/db';
import {
  idParam,
  inwardConsumeCreate,
  inwardMovementQuery,
  inwardOrderCreate,
  inwardOrderQuery,
  inwardOrderStatusUpdate,
  inwardOrderUpdate,
  inwardReceiptCreate,
  inwardReportQuery,
  inwardReserveCreate,
  inwardReserveRelease,
  inwardReturnCreate,
} from '@erp/shared';
import { ctxOf, validationHook, type Ctx } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');
const orderCtx = (ctx: Ctx) => ({ workspaceId: ctx.workspaceId, memberId: ctx.memberId });

export const inwardSubcontractRoutes = new Hono<AppEnv>()
  // сверка остатков и движений по давальцам и заказам
  .get('/report', zValidator('query', inwardReportQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await inwardSubcontractReport(ctx.db, ctx.workspaceId, c.req.valid('query')));
  })
  // журнал движений: приход, резерв, списание, возвраты
  .get('/movements', zValidator('query', inwardMovementQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await inwardStockMovementRows(ctx.db, ctx.workspaceId, c.req.valid('query')));
  })
  // журнал заказов давальца
  .get('/orders', zValidator('query', inwardOrderQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await listInwardOrders(ctx.db, ctx.workspaceId, c.req.valid('query')));
  })
  .post('/orders', write, zValidator('json', inwardOrderCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = await createInwardOrder(ctx.db, orderCtx(ctx), c.req.valid('json'));
    return c.json(await inwardOrderDetail(ctx.db, ctx.workspaceId, id), 201);
  })
  // карточка: строки с остатками, партии/номера и журнал
  .get('/orders/:id', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await inwardOrderDetail(ctx.db, ctx.workspaceId, c.req.valid('param').id));
  })
  .patch('/orders/:id', write, zValidator('param', idParam, validationHook), zValidator('json', inwardOrderUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await updateInwardOrder(ctx.db, orderCtx(ctx), id, c.req.valid('json'));
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  })
  .delete('/orders/:id', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    await deleteInwardOrder(ctx.db, orderCtx(ctx), c.req.valid('param').id);
    return c.json({ ok: true });
  })
  .post('/orders/:id/status', write, zValidator('param', idParam, validationHook), zValidator('json', inwardOrderStatusUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await setInwardOrderStatus(ctx.db, orderCtx(ctx), id, c.req.valid('json').status);
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  })
  // приёмка сырья с партией, сроком и серийными номерами
  .post('/orders/:id/receipts', write, zValidator('param', idParam, validationHook), zValidator('json', inwardReceiptCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await receiveInwardMaterials(ctx.db, orderCtx(ctx), id, c.req.valid('json'));
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  })
  // резерв под заказ: вручную по партии/номеру или автоматически FEFO
  .post('/orders/:id/reserve', write, zValidator('param', idParam, validationHook), zValidator('json', inwardReserveCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await reserveInwardMaterials(ctx.db, orderCtx(ctx), id, c.req.valid('json'));
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  })
  // снятие резерва: весь или по строкам/партиям
  .post('/orders/:id/release-reserve', write, zValidator('param', idParam, validationHook), zValidator('json', inwardReserveRelease, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await releaseInwardReserve(ctx.db, orderCtx(ctx), id, c.req.valid('json'));
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  })
  // списание в производство
  .post('/orders/:id/consume', write, zValidator('param', idParam, validationHook), zValidator('json', inwardConsumeCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await consumeInwardMaterials(ctx.db, orderCtx(ctx), id, c.req.valid('json'));
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  })
  // возврат неиспользованного сырья или брака
  .post('/orders/:id/returns', write, zValidator('param', idParam, validationHook), zValidator('json', inwardReturnCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await returnInwardMaterials(ctx.db, orderCtx(ctx), id, c.req.valid('json'));
    return c.json(await inwardOrderState(ctx.db, ctx.workspaceId, id));
  });
