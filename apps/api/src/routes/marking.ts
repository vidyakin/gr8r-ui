import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import {
  bulkUpdateProductMarking, createAuthChallenge, importMarkingGtin, listMarkingCodeEvents, listMarkingCodes, listMarkingDocuments,
  listMarkingSettings, listMarkingSyncRuns, markingOverview, syncOrganizationMarkingCodes, updateMarkingSettings, verifyAuthSignature,
} from '@erp/db';
import {
  markingAuthVerify, markingCodeEventsParams, markingCodesQuery, markingDocumentsQuery, markingImportGtin, markingOrganization,
  markingOverviewQuery, markingProductsBulk, markingSettingsUpdate, markingSyncRunsQuery,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
// Синхронизацию запускает участник (кнопка «Синхронизировать сейчас»), гость — только чтение
const write = requireRole('member');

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
    c.json(await syncOrganizationMarkingCodes(c.var.db, { workspaceId: c.var.workspaceId, memberId: c.var.memberId }, c.req.valid('json').organizationId, 'manual')));
