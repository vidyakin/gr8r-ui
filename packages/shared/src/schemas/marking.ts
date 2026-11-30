import { z } from 'zod';
import { isValidGtin, MARKING_CODE_STATUSES, MARKING_ENVS, MARKING_GROUP_IDS, MARKING_KINDS } from '../marking';
import { uuid } from './common';

export const markingGroup = z.enum(MARKING_GROUP_IDS);
export const markingKind = z.enum(MARKING_KINDS);
export const markingGtin = z.string().trim().refine(isValidGtin, 'Expected a 14-digit GTIN with a valid check digit');

export const productMarkingFields = {
  markingEnabled: z.boolean().optional(),
  markingGroup: markingGroup.nullish(),
  markingKind: markingKind.optional(),
  gtin: markingGtin.nullish(),
};

const secret = z.string().trim().min(1).max(8192).nullish();
export const markingSettingsUpdate = z.object({
  enabledGroups: z.array(markingGroup).max(MARKING_GROUP_IDS.length).refine(v => new Set(v).size === v.length).optional(),
  env: z.enum(MARKING_ENVS).optional(),
  orderReservePct: z.number().int().min(0).max(100).optional(),
  syncHour: z.number().int().min(0).max(23).optional(),
  omsId: secret,
  omsConnection: secret,
  omsToken: secret,
  apiKey: secret,
}).strict();
export type MarkingSettingsUpdate = z.infer<typeof markingSettingsUpdate>;

export const markingOrganization = z.object({ organizationId: uuid });
export const markingAuthVerify = markingOrganization.extend({
  challengeId: z.string().min(1).max(128),
  signature: z.string().max(256_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const markingProductsBulk = z.object({
  productIds: z.array(uuid).min(1).max(500),
  markingEnabled: z.boolean(),
  markingGroup: markingGroup.optional(),
  markingKind: markingKind.optional(),
}).refine(v => !v.markingEnabled || v.markingGroup !== undefined, { path: ['markingGroup'] });
export type MarkingProductsBulk = z.infer<typeof markingProductsBulk>;

export const markingImportGtin = z.object({ csv: z.string().min(1).max(1_000_000) });
export const markingCodesQuery = z.object({
  organizationId: uuid.optional(),
  productId: uuid.optional(),
  batchId: uuid.optional(),
  ownerInn: z.string().regex(/^\d{10}(\d{2})?$/).optional(),
  markingGroup: markingGroup.optional(),
  status: z.enum(MARKING_CODE_STATUSES).optional(),
  gtin: markingGtin.optional(),
  q: z.string().trim().max(256).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type MarkingCodesQuery = z.infer<typeof markingCodesQuery>;
