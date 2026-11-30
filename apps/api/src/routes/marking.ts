import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { bulkUpdateProductMarking, createAuthChallenge, importMarkingGtin, listMarkingCodes, listMarkingSettings, updateMarkingSettings, verifyAuthSignature } from '@erp/db';
import { markingAuthVerify, markingCodesQuery, markingImportGtin, markingOrganization, markingProductsBulk, markingSettingsUpdate } from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');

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
    c.json(await listMarkingCodes(c.var.db, c.var.workspaceId, c.req.valid('query'))));
