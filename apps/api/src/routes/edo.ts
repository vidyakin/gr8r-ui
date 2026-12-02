/* Маршруты модуля ЭДО: подключения по организациям, проверка ящиков контрагентов, реестры (задача #1526). */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  checkCounterpartyEdoBox, createPurchaseFromIncomingEdo, edoOverview, listEdoConnections, listEdoDocuments,
  listEdoSyncRuns, prepareIncomingBuyerTitle, prepareOutgoingEdo, previewIncomingEdo, rejectIncomingEdo,
  sendOutgoingEdo, signIncomingEdo, syncEdoConnection, testEdoConnection, upsertEdoConnection,
} from '@erp/db';
import {
  edoConnectionIdParam, edoConnectionUpsert, edoCounterpartyBoxCheck, edoDocumentsQuery, edoIncomingCreatePurchase,
  edoIncomingReject, edoIncomingSign, edoOutgoingPrepare, edoOutgoingSend, edoSyncRunsQuery, idParam,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const write = requireRole('member');

export const edoRoutes = new Hono<AppEnv>()
  .get('/connections', admin, async c => c.json(await listEdoConnections(c.var.db, c.var.workspaceId)))
  .put('/connections', admin, zValidator('json', edoConnectionUpsert, validationHook), async c =>
    c.json(await upsertEdoConnection(c.var.db, ctxOf(c), c.req.valid('json'))))
  .post('/connections/:id/test', admin, zValidator('param', edoConnectionIdParam, validationHook), async c =>
    c.json(await testEdoConnection(c.var.db, ctxOf(c), c.req.valid('param').id)))
  .post(
    '/counterparties/:id/check-box',
    write,
    zValidator('param', idParam, validationHook),
    zValidator('json', edoCounterpartyBoxCheck, validationHook),
    async c => c.json(await checkCounterpartyEdoBox(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json').connectionId)),
  )
  .post('/outgoing/prepare', write, zValidator('json', edoOutgoingPrepare, validationHook), async c =>
    c.json(await prepareOutgoingEdo(c.var.db, ctxOf(c), c.req.valid('json'))))
  .post(
    '/outgoing/:id/send',
    write,
    zValidator('param', idParam, validationHook),
    zValidator('json', edoOutgoingSend, validationHook),
    async c => c.json(await sendOutgoingEdo(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json'))),
  )
  .get('/incoming/:id/preview', zValidator('param', idParam, validationHook), async c =>
    c.json(await previewIncomingEdo(c.var.db, ctxOf(c), c.req.valid('param').id)))
  .post('/incoming/:id/prepare-title2', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await prepareIncomingBuyerTitle(c.var.db, ctxOf(c), c.req.valid('param').id)))
  .post(
    '/incoming/:id/sign',
    write,
    zValidator('param', idParam, validationHook),
    zValidator('json', edoIncomingSign, validationHook),
    async c => c.json(await signIncomingEdo(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json'))),
  )
  .post(
    '/incoming/:id/reject',
    write,
    zValidator('param', idParam, validationHook),
    zValidator('json', edoIncomingReject, validationHook),
    async c => c.json(await rejectIncomingEdo(c.var.db, ctxOf(c), c.req.valid('param').id, 'reject', c.req.valid('json'))),
  )
  .post(
    '/incoming/:id/amendment',
    write,
    zValidator('param', idParam, validationHook),
    zValidator('json', edoIncomingReject, validationHook),
    async c => c.json(await rejectIncomingEdo(c.var.db, ctxOf(c), c.req.valid('param').id, 'amendment', c.req.valid('json'))),
  )
  .post(
    '/incoming/:id/create-purchase',
    write,
    zValidator('param', idParam, validationHook),
    zValidator('json', edoIncomingCreatePurchase, validationHook),
    async c => c.json(await createPurchaseFromIncomingEdo(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json')), 201),
  )
  .get('/overview', async c => c.json(await edoOverview(c.var.db, c.var.workspaceId)))
  .post('/sync', write, zValidator('json', edoCounterpartyBoxCheck, validationHook), async c =>
    c.json(await syncEdoConnection(c.var.db, ctxOf(c), c.req.valid('json').connectionId, 'manual')))
  .get('/documents', zValidator('query', edoDocumentsQuery, validationHook), async c =>
    c.json(await listEdoDocuments(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  .get('/sync-runs', zValidator('query', edoSyncRunsQuery, validationHook), async c =>
    c.json(await listEdoSyncRuns(c.var.db, c.var.workspaceId, c.req.valid('query'))));
