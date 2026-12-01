/* Маршруты ордерной схемы WMS (задача 1219): складские ордера, задания (приёмка/размещение/отбор/упаковка) и волны отбора. */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  assignWmsTask,
  cancelWmsOrder,
  cancelWmsTask,
  cancelWmsWave,
  completeWmsOrder,
  completeWmsTask,
  completeWmsWave,
  createDocumentFromWmsOrder,
  createWmsOrder,
  createWmsOrderFromDocument,
  createWmsTask,
  createWmsWave,
  generateWmsOrderTasks,
  getWmsOrder,
  getWmsWave,
  listWmsOrders,
  listWmsTasks,
  listWmsWaves,
  releaseWmsWave,
  startWmsTask,
  updateWmsOrder,
  updateWmsWave,
} from '@erp/db';
import {
  idParam,
  wmsOrderCreate,
  wmsOrderFromDocumentBody,
  wmsOrderQuery,
  wmsOrderToDocumentBody,
  wmsOrderUpdate,
  wmsTaskAssignBody,
  wmsTaskCompleteBody,
  wmsTaskCreate,
  wmsTaskQuery,
  wmsWaveCreate,
  wmsWaveQuery,
  wmsWaveUpdate,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const member = requireRole('member');

export const wmsOrderRoutes = new Hono<AppEnv>()
  /* ---------------- складские ордера ---------------- */
  .get('/orders', zValidator('query', wmsOrderQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsOrders(db, workspaceId, c.req.valid('query'));
    return c.json({ items, total: items.length });
  })
  .get('/orders/:id', zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    return c.json(await getWmsOrder(db, workspaceId, c.req.valid('param').id));
  })
  .post('/orders', member, zValidator('json', wmsOrderCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsOrder(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .post('/orders/from-document', member, zValidator('json', wmsOrderFromDocumentBody, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsOrderFromDocument(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .post('/orders/:id/create-document', member, zValidator('param', idParam, validationHook), zValidator('json', wmsOrderToDocumentBody, validationHook), async c => {
    const { db, workspaceId, memberId, role } = ctxOf(c);
    return c.json(await createDocumentFromWmsOrder(db, { workspaceId, memberId, role }, c.req.valid('param').id, c.req.valid('json')), 201);
  })
  .patch('/orders/:id', member, zValidator('param', idParam, validationHook), zValidator('json', wmsOrderUpdate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await updateWmsOrder(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .post('/orders/:id/generate-tasks', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    const items = await generateWmsOrderTasks(db, workspaceId, c.req.valid('param').id, memberId);
    return c.json({ items, total: items.length }, 201);
  })
  .post('/orders/:id/complete', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await completeWmsOrder(db, workspaceId, c.req.valid('param').id, memberId));
  })
  .post('/orders/:id/cancel', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await cancelWmsOrder(db, workspaceId, c.req.valid('param').id, memberId));
  })

  /* ---------------- складские задания ---------------- */
  .get('/tasks', zValidator('query', wmsTaskQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsTasks(db, workspaceId, c.req.valid('query'));
    return c.json({ items, total: items.length });
  })
  .post('/tasks', member, zValidator('json', wmsTaskCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsTask(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .post('/tasks/:id/assign', member, zValidator('param', idParam, validationHook), zValidator('json', wmsTaskAssignBody, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await assignWmsTask(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .post('/tasks/:id/start', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await startWmsTask(db, workspaceId, c.req.valid('param').id, memberId));
  })
  .post('/tasks/:id/complete', member, zValidator('param', idParam, validationHook), zValidator('json', wmsTaskCompleteBody, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await completeWmsTask(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .post('/tasks/:id/cancel', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await cancelWmsTask(db, workspaceId, c.req.valid('param').id, memberId));
  })

  /* ---------------- волны отбора ---------------- */
  .get('/waves', zValidator('query', wmsWaveQuery, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    const items = await listWmsWaves(db, workspaceId, c.req.valid('query'));
    return c.json({ items, total: items.length });
  })
  .get('/waves/:id', zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    return c.json(await getWmsWave(db, workspaceId, c.req.valid('param').id));
  })
  .post('/waves', member, zValidator('json', wmsWaveCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWmsWave(db, workspaceId, c.req.valid('json'), memberId), 201);
  })
  .patch('/waves/:id', member, zValidator('param', idParam, validationHook), zValidator('json', wmsWaveUpdate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await updateWmsWave(db, workspaceId, c.req.valid('param').id, c.req.valid('json'), memberId));
  })
  .post('/waves/:id/release', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await releaseWmsWave(db, workspaceId, c.req.valid('param').id, memberId));
  })
  .post('/waves/:id/complete', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await completeWmsWave(db, workspaceId, c.req.valid('param').id, memberId));
  })
  .post('/waves/:id/cancel', member, zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await cancelWmsWave(db, workspaceId, c.req.valid('param').id, memberId));
  });
