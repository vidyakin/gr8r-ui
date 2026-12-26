import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  attachProductionMarkingCodes, attachShipmentCodes, attachWriteoffCodes, applyMarkingGtin, bulkUpdateProductMarking, cancelMarkingOrder,
  createAuthChallenge, createMarkingOrder, exportMarkingCodes, exportShipmentUpdXml, importMarkingGtin, listMarkingCodeEvents,
  listMarkingCodes, listMarkingDocuments, listMarkingOrders, listMarkingSettings, listMarkingSyncRuns, listUnintroduced,
  markingOrderBasis, markingOverview, pollMarkingDocumentById, pollMarkingOrder, prepareMarkingOrderSubmit, prepareProductionMarking, prepareWriteoffRetire,
  previewMarkingGtinTable, printMarkingCodes, productionMarkingState, sendProductionMarking, sendWriteoffRetire, shipmentMarkingView, submitMarkingOrder,
  confirmWriteoffShipment,
  listExpiringCodes,
  listWriteoffQueue,
  lookupMarkingCode,
  remarkMarkingCode,
  returnMarkingCodeToCirculation,
  syncOrganizationMarkingCodes, updateMarkingSettings, verifyAuthSignature, writeoffRetireState,
} from '@erp/db';
import {
  idParam, markingAuthVerify, markingCodeEventsParams, markingCodeExport, markingCodePrint, markingCodesQuery,
  markingDocumentsQuery, markingImportGtin, markingImportGtinApply, markingImportGtinPreview, markingOrderBasisQuery, markingOrderCreate, markingOrdersQuery, markingOrderSubmit,
  markingOrganization, markingOverviewQuery, markingProductionAttach, markingProductionSend, markingProductsBulk, markingSettingsUpdate,
  markingShipmentAttach, markingShipmentParams, markingShipmentUpdQuery, markingSyncRunsQuery, markingUnintroducedQuery,
  markingWriteoffAttach, markingWriteoffParams, markingWriteoffSend,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { AppError } from '../errors';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';
import { readTable, XlsxError } from '../xlsx';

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
    const { organizationId, challengeId, signature, omsChallengeId, omsSignature } = c.req.valid('json');
    return c.json(await verifyAuthSignature(c.var.db, ctxOf(c), organizationId, challengeId, signature, {
      challengeId: omsChallengeId,
      signature: omsSignature,
    }));
  })
  .post('/products/bulk', admin, zValidator('json', markingProductsBulk, validationHook), async c =>
    c.json(await bulkUpdateProductMarking(c.var.db, ctxOf(c), c.req.valid('json'))))
  .post('/products/import-gtin', admin, zValidator('json', markingImportGtin, validationHook), async c =>
    c.json(await importMarkingGtin(c.var.db, ctxOf(c), c.req.valid('json').csv)))
  .post('/products/import-gtin/preview', admin, zValidator('json', markingImportGtinPreview, validationHook), async c => {
    const { fileName, data } = c.req.valid('json');
    let rows: string[][];
    try {
      rows = readTable(fileName, new Uint8Array(Buffer.from(data, 'base64')), { maxRows: 5_050 });
    } catch (error) {
      if (error instanceof XlsxError && error.reason === 'xls') throw new AppError(422, 'import_file_xls', error.message);
      throw new AppError(422, 'marking_csv_invalid', error instanceof Error ? error.message : 'Invalid spreadsheet file');
    }
    return c.json(await previewMarkingGtinTable(c.var.db, c.var.workspaceId, rows));
  })
  .post('/products/import-gtin/apply', admin, zValidator('json', markingImportGtinApply, validationHook), async c =>
    c.json(await applyMarkingGtin(c.var.db, ctxOf(c), c.req.valid('json').items)))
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
  .post('/orders/:id/prepare', admin, zValidator('param', idParam, validationHook), async c =>
    c.json(await prepareMarkingOrderSubmit(c.var.db, ctxOf(c), c.req.valid('param').id)))
  .post('/orders/:id/submit', admin, zValidator('param', idParam, validationHook), async c => {
    const raw = await c.req.json().catch(() => undefined);
    const parsed = raw === undefined ? undefined : markingOrderSubmit.safeParse(raw);
    if (parsed && !parsed.success) throw new AppError(400, 'validation_error', 'Invalid order signature payload');
    return c.json(await submitMarkingOrder(c.var.db, ctxOf(c), c.req.valid('param').id, parsed?.data));
  })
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
  /* ---------- выпуск: коды в строках, отчёт о нанесении и ввод в оборот (п. 9 плана, задача 1379) ---------- */
  // Состояние блока маркировки в документе выпуска: строки, коды, документы ЧЗ и что мешает отправке
  .get('/production/:id', zValidator('param', idParam, validationHook), async c =>
    c.json(await productionMarkingState(c.var.db, c.var.workspaceId, c.req.valid('param').id)))
  // Привязка кодов к строкам: список из сканера/файла или автоподбор из напечатанных; здесь же номер ВСД
  .post('/production/:id/attach', write, zValidator('param', idParam, validationHook), zValidator('json', markingProductionAttach, validationHook), async c =>
    c.json(await attachProductionMarkingCodes(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json'))))
  // Подготовка тела отчёта о нанесении и base64 для подписи УКЭП в браузере (документ остаётся черновиком)
  .post('/production/:id/prepare', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await prepareProductionMarking(c.var.db, ctxOf(c), c.req.valid('param').id)))
  // Отправка подписанного отчёта о нанесении; после принятия СУЗ сервис отправляет ввод в оборот по токену True API
  .post('/production/:id/send', write, zValidator('param', idParam, validationHook), zValidator('json', markingProductionSend, validationHook), async c =>
    c.json(await sendProductionMarking(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json'))))
  // Ручной опрос документа ЧЗ: то же, что делает воркер по задаче marking.poll_document
  .post('/documents/:id/poll', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await pollMarkingDocumentById(c.var.db, ctxOf(c), c.req.valid('param').id)))
  // Отчёт «Не введено в оборот»: проведённые выпуски, где коды ещё не introduced
  .get('/unintroduced', zValidator('query', markingUnintroducedQuery, validationHook), async c =>
    c.json(await listUnintroduced(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  // Монитор «сгорающих» кодов (заказаны, но долго не введены в оборот)
  .get('/expiring', zValidator('query', z.object({
    warnDays: z.coerce.number().int().min(1).max(365).default(30),
    criticalDays: z.coerce.number().int().min(1).max(365).default(60),
  }), validationHook), async c => {
    const q = c.req.valid('query');
    return c.json(await listExpiringCodes(c.var.db, c.var.workspaceId, q.warnDays, q.criticalDays));
  })
  // Поиск кода по DataMatrix / shortCode, возврат в оборот и пометка на перемаркировку
  .post('/codes/lookup', zValidator('json', z.object({ code: z.string().trim().min(1).max(256) }), validationHook), async c =>
    c.json(await lookupMarkingCode(c.var.db, c.var.workspaceId, c.req.valid('json').code)))
  .post('/codes/:id/return', write, zValidator('param', idParam, validationHook), zValidator('json', z.object({ reason: z.string().max(400).optional() }), validationHook), async c =>
    c.json(await returnMarkingCodeToCirculation(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json').reason)))
  .post('/codes/:id/remark', write, zValidator('param', idParam, validationHook), zValidator('json', z.object({ reason: z.string().max(400).optional() }), validationHook), async c =>
    c.json(await remarkMarkingCode(c.var.db, ctxOf(c), c.req.valid('param').id, c.req.valid('json').reason)))
  /* ---------- вывод из оборота при списании и браке ОТК (п. 10 плана, задача 1381) ---------- */
  // Очередь документов «На погашение» для мобильного сканирования
  .get('/writeoff-queue', async c =>
    c.json({ items: await listWriteoffQueue(c.var.db, c.var.workspaceId) }))
  // Вкладка маркировки в документе списания: причина, привязанные коды, что можно подобрать, документы ЧЗ
  .get('/writeoff/:docId', zValidator('param', markingWriteoffParams, validationHook), async c =>
    c.json(await writeoffRetireState(c.var.db, c.var.workspaceId, c.req.valid('param').docId)))
  // Привязка кодов к списанию: сканирование или подбор по количеству маркируемых строк + причина вывода
  .post('/writeoff/:docId/attach', write, zValidator('param', markingWriteoffParams, validationHook),
    zValidator('json', markingWriteoffAttach, validationHook), async c =>
      c.json(await attachWriteoffCodes(c.var.db, ctxOf(c), c.req.valid('param').docId, c.req.valid('json'))))
  // Подтверждение отправки с телефона: исходящий webhook `marking.shipment_confirmed` для 2-го чека в магазине
  .post('/writeoff/:docId/confirm-shipment', write, zValidator('param', markingWriteoffParams, validationHook), async c =>
    c.json(await confirmWriteoffShipment(c.var.db, ctxOf(c), c.req.valid('param').docId)))
  // Подготовка тела документа вывода из оборота: base64 для подписи УКЭП в браузере
  .post('/writeoff/:docId/prepare', write, zValidator('param', markingWriteoffParams, validationHook), async c =>
    c.json(await prepareWriteoffRetire(c.var.db, ctxOf(c), c.req.valid('param').docId)))
  // Отправка подписанного документа в ЧЗ: коды переходят в «выведен из оборота»
  .post('/writeoff/:docId/send', write, zValidator('param', markingWriteoffParams, validationHook),
    zValidator('json', markingWriteoffSend, validationHook), async c =>
      c.json(await sendWriteoffRetire(c.var.db, ctxOf(c), c.req.valid('param').docId, c.req.valid('json'))))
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
