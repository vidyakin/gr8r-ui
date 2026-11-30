import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  attachShipmentCodes, bulkUpdateProductMarking, cancelMarkingOrder, createAuthChallenge, createMarkingOrder, exportMarkingCodes,
  exportShipmentUpdXml, importMarkingGtin, listMarkingCodeEvents, listMarkingCodes, listMarkingDocuments, listMarkingOrders, listMarkingSettings,
  listMarkingSyncRuns, markingOrderBasis, markingOverview, pollMarkingOrder, printMarkingCodes, shipmentMarkingView, submitMarkingOrder,
  syncOrganizationMarkingCodes, updateMarkingSettings, verifyAuthSignature,
} from '@erp/db';
import {
  idParam, markingAuthVerify, markingCodeEventsParams, markingCodeExport, markingCodePrint, markingCodesQuery,
  markingDocumentsQuery, markingImportGtin, markingOrderBasisQuery, markingOrderCreate, markingOrdersQuery,
  markingOrganization, markingOverviewQuery, markingProductsBulk, markingSettingsUpdate, markingShipmentAttach, markingShipmentParams,
  markingShipmentUpdQuery, markingSyncRunsQuery,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
// Синхронизацию запускает участник (кнопка «Синхронизировать сейчас»), гость — только чтение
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
  // История событий кода: раскрывается из реестра (задача 1380)
  .get('/codes/:id/events', zValidator('param', markingCodeEventsParams, validationHook), async c =>
    c.json(await listMarkingCodeEvents(c.var.db, c.var.workspaceId, c.req.valid('param').id)))
  // Обзор раздела: счётчики статусов, ошибки и последняя синхронизация
  .get('/overview', zValidator('query', markingOverviewQuery, validationHook), async c =>
    c.json(await markingOverview(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  // Документы ЧЗ и журнал синхронизаций
  .get('/documents', zValidator('query', markingDocumentsQuery, validationHook), async c =>
    c.json(await listMarkingDocuments(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  .get('/sync-runs', zValidator('query', markingSyncRunsQuery, validationHook), async c =>
    c.json(await listMarkingSyncRuns(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  // Ручной запуск синхронизации: результат (включая token_expired) отдаётся записью журнала, а не ошибкой 500
  .post('/sync', write, zValidator('json', markingOrganization, validationHook), async c =>
    c.json(await syncOrganizationMarkingCodes(c.var.db, { workspaceId: c.var.workspaceId, memberId: c.var.memberId }, c.req.valid('json').organizationId, 'manual')))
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
  })
  /* ---------- отгрузка: подбор кодов в реализации и УПД XML (задача 1382, п. 12) ---------- */
  .get('/shipment/:docId', zValidator('param', markingShipmentParams, validationHook), async c =>
    c.json(await shipmentMarkingView(c.var.db, c.var.workspaceId, c.req.valid('param').docId)))
  // подбор и сканирование кодов строки: возвращает состояние подбора всего документа
  .post('/shipment/:docId/attach', write, zValidator('param', markingShipmentParams, validationHook), zValidator('json', markingShipmentAttach, validationHook), async c =>
    c.json(await attachShipmentCodes(c.var.db, ctxOf(c), c.req.valid('param').docId, c.req.valid('json'))))
  // УПД XML (формат ФНС 5.03) — файл в windows-1251: коды уходят через оператора ЭДО клиента
  .get('/shipment/:docId/upd-xml', zValidator('param', markingShipmentParams, validationHook), zValidator('query', markingShipmentUpdQuery, validationHook), async c => {
    const file = await exportShipmentUpdXml(c.var.db, ctxOf(c), c.req.valid('param').docId, { volumeForm: c.req.valid('query').volumeForm });
    c.header('Content-Type', file.contentType);
    c.header('Content-Disposition', `attachment; filename="${file.filename}"`);
    c.header('X-Content-Type-Options', 'nosniff');
    return c.body(file.bytes);
  });
