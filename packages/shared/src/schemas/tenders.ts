/* Схемы раздела «Тендеры»: коммерческие (стройка, электромонтаж) и с заделом под 44-ФЗ / 223-ФЗ. */
import { z } from 'zod';
import { TENDER_ROUND_KINDS, TENDER_ROUND_STATUSES, TENDER_SECURITY_KINDS, TENDER_STAGES, TENDER_TYPES } from '../constants';
import { isoDate, listQuery, uuid } from './common';

const trimText = (min: number, max: number) => z.string().trim().min(min).max(max);

const moneyOpt = z
  .union([z.string(), z.number()])
  .transform(v => (typeof v === 'number' ? String(v) : v.trim().replace(',', '.')))
  .refine(v => v === '' || /^\d{1,12}(\.\d{1,2})?$/.test(v), 'Invalid amount')
  .transform(v => (v === '' ? null : v))
  .nullable()
  .optional();

const dateOpt = z.union([isoDate, z.literal(''), z.null()]).transform(v => (v === '' ? null : v)).optional();

export const tenderPlatformCreate = z.object({
  name: trimText(1, 160),
  url: trimText(0, 500).default(''),
  note: trimText(0, 500).default(''),
  isActive: z.boolean().default(true),
});

export const tenderPlatformUpdate = tenderPlatformCreate.partial();

export type TenderPlatformCreate = z.infer<typeof tenderPlatformCreate>;
export type TenderPlatformUpdate = z.infer<typeof tenderPlatformUpdate>;

export const tenderCreate = z.object({
  id: uuid.optional(),
  number: trimText(1, 60).optional(),
  title: trimText(1, 240),
  tenderType: z.enum(TENDER_TYPES).default('commercial'),
  stage: z.enum(TENDER_STAGES).default('new'),
  customerId: uuid.nullable().optional(),
  managerId: uuid.nullable().optional(),
  platformId: uuid.nullable().optional(),
  platform: trimText(0, 160).default(''),
  externalNumber: trimText(0, 120).default(''),
  externalUrl: trimText(0, 500).default(''),
  address: trimText(0, 300).default(''),
  nmck: moneyOpt,
  submittedPrice: moneyOpt,
  submissionDeadline: dateOpt,
  biddingDate: dateOpt,
  hasSecurity: z.boolean().default(false),
  bidSecurityKind: z.enum(TENDER_SECURITY_KINDS).default('none'),
  bidSecurityAmount: moneyOpt,
  bidSecurityReturnDate: dateOpt,
  contractSecurityKind: z.enum(TENDER_SECURITY_KINDS).default('none'),
  contractSecurityAmount: moneyOpt,
  contractSecurityReturnDate: dateOpt,
  allowRebidding: z.boolean().default(false),
  lostReason: trimText(0, 400).default(''),
  note: trimText(0, 4000).default(''),
});

export const tenderUpdate = tenderCreate.partial().omit({ id: true });

export const tenderListQuery = listQuery.extend({
  stage: z.enum(TENDER_STAGES).optional(),
  tenderType: z.enum(TENDER_TYPES).optional(),
  managerId: uuid.optional(),
  archived: z.enum(['exclude', 'include', 'only']).default('exclude'),
});

export const tenderRoundCreate = z.object({
  kind: z.enum(TENDER_ROUND_KINDS).default('rebid'),
  roundDate: isoDate,
  proposedPrice: z
    .union([z.string(), z.number()])
    .transform(v => (typeof v === 'number' ? String(v) : v.trim().replace(',', '.')))
    .refine(v => /^\d{1,12}(\.\d{1,2})?$/.test(v), 'Invalid amount'),
  costEstimate: moneyOpt,
  status: z.enum(TENDER_ROUND_STATUSES).default('draft'),
  note: trimText(0, 1000).default(''),
});

export const tenderRoundUpdate = tenderRoundCreate.partial();

export const tenderConvertSchema = z.object({
  objectNumber: trimText(1, 40).optional(),
  objectName: trimText(1, 200).optional(),
  startDate: dateOpt,
  dueDate: dateOpt,
});

export type TenderCreate = z.infer<typeof tenderCreate>;
export type TenderUpdate = z.infer<typeof tenderUpdate>;
export type TenderListQuery = z.infer<typeof tenderListQuery>;
export type TenderRoundCreate = z.infer<typeof tenderRoundCreate>;
export type TenderRoundUpdate = z.infer<typeof tenderRoundUpdate>;
export type TenderConvertInput = z.infer<typeof tenderConvertSchema>;
