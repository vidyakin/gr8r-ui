import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  bulkUpdateProductMarking, cancelMarkingOrder, createAuthChallenge, createMarkingOrder, exportMarkingCodes, importMarkingGtin, listMarkingCodes,
  listMarkingOrders, listMarkingSettings, markingOrderBasis, pollMarkingOrder, printMarkingCodes, submitMarkingOrder, updateMarkingSettings, verifyAuthSignature,
} from '@erp/db';
import {
  idParam, markingAuthVerify, markingCodeExport, markingCodePrint, markingCodesQuery, markingImportGtin, markingOrderBasisQuery, markingOrderCreate,
  markingOrdersQuery, markingOrganization, markingProductsBulk, markingSettingsUpdate,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const write = requireRole('member');
/** Печатная форма этикеток и выгрузка кодов — HTML и файл, без внешних ресурсов */
const printHeaders = { 'Content-Security-Policy': "default-src 'none'; img-src * data:; style-src 'unsafe-inline'", 'X-Content-Type-Options': 'nosniff' };

export const markingRoutes = new Hono<AppEnv>()
  .get('/settings', admin, async c => c.json(await listMarkingSettings(c.var.db, c.var.workspaceId)))
  .put('/settings/:organizationId', admin, zValidator('param', markingOrganization, validationHook), zValidator('json', markingSettingsUpdate, validationHook), async c =>
    c.json(await updateMarkingSettings(c.var.db, ctxOf(c), c.req.valid('param').organizationId, c.req.valid('json'))))
  .post('/auth/challenge', admin, zValidator('json', markingOrganization, validationHook), async c =>
    c.json(await createAuthChallenge(c.var.db, ctxOf(c), c.req.valid('json').organizationId)))
  .post('/auth/verify', admin, zValidator('json', markingAuthVerify, validationHook), async c => {
    const { organizationId, challengeId, signature } = c.req.valid('json');
    return c.json(await verifyAuthSignature(c.var.db, ctxOf(c), organizationId, challengeId, signature));
  })
  .post('/products/bulk', admin, zValidator('json', markingProductsBulk, validationHook), async c =>
    c.json(await bulkUpdateProductMarking(c.var.db, ctxOf(c), c.req.valid('json'))))
  .post('/products/import-gtin', admin, zValidator('json', markingImportGtin, validationHook), async c =>
    c.json(await importMarkingGtin(c.var.db, ctxOf(c), c.req.valid('json').csv)))
  .get('/codes', zValidator('query', markingCodesQuery, validationHook), async c =>
    c.json(await listMarkingCodes(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  /* ---------- заказы кодов (коды платные, отправка в СУЗ — только admin) ---------- */
  .get('/orders', zValidator('query', markingOrdersQuery, validationHook), async c =>
    c.json(await listMarkingOrders(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  // количество кодов по заказу на производство до создания заказа (форма показывает сумму к оплате)
  .get('/orders/basis', admin, zValidator('query', markingOrderBasisQuery, validationHook), async c =>
    c.json(await markingOrderBasis(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  .post('/orders', write, zValidator('json', markingOrderCreate, validationHook), async c =>
    c.json(await createMarkingOrder(c.var.db, ctxOf(c), c.req.valid('json')), 201))
  .post('/orders/:id/submit', admin, zValidator('param', idParam, validationHook), async c =>
    c.json(await submitMarkingOrder(c.var.db, ctxOf(c), c.req.valid('param').id)))
  // ручной опрос готовности: то же, что делает воркер по задаче marking.poll_order
  .post('/orders/:id/poll', admin, zValidator('param', idParam, validationHook), async c =>
    c.json(await pollMarkingOrder(c.var.db, c.var.workspaceId, c.req.valid('param').id, ctxOf(c).memberId)))
  .post('/orders/:id/cancel', admin, zValidator('param', idParam, validationHook), async c =>
    c.json(await cancelMarkingOrder(c.var.db, ctxOf(c), c.req.valid('param').id)))
  /* ---------- печать этикеток DataMatrix и выгрузка кодов ---------- */
  .post('/codes/print', write, zValidator('json', markingCodePrint, validationHook), async c => {
    const { html, count, printed, truncated } = await printMarkingCodes(c.var.db, ctxOf(c), c.req.valid('json'));
    for (const [name, value] of Object.entries(printHeaders)) c.header(name, value);
    // сколько этикеток в форме и влез ли заказ целиком: следующее нажатие заберёт оставшиеся коды
    c.header('X-Marking-Count', String(count));
    c.header('X-Marking-Printed', String(printed));
    c.header('X-Marking-Truncated', truncated ? '1' : '0');
    return c.html(html);
  })
  .post('/codes/export', write, zValidator('json', markingCodeExport, validationHook), async c => {
    const file = await exportMarkingCodes(c.var.db, ctxOf(c), c.req.valid('json'));
    c.header('Content-Type', file.contentType);
    c.header('Content-Disposition', `attachment; filename="${file.filename}"`);
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(file.body);
  });