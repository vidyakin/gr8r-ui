/* Zod-схемы API модуля ЭДО (задача #1526). */
import { z } from 'zod';
import {
  EDO_DIRECTIONS, EDO_DOC_TYPES, EDO_DOCUMENT_STATUSES, EDO_ENVS, EDO_MCHD_GUID_RE, EDO_PROVIDERS, EDO_SYNC_STATUSES,
} from '../edo';
import { uuid } from './common';

export const edoProvider = z.enum(EDO_PROVIDERS);
export const edoEnv = z.enum(EDO_ENVS);
export const edoMchdGuid = z.string().trim().regex(EDO_MCHD_GUID_RE, 'Expected MCHD GUID');

const secretField = z.string().trim().min(1).max(8192).nullish();

export const edoConnectionUpsert = z.object({
  organizationId: uuid,
  provider: edoProvider,
  env: edoEnv.default('sandbox'),
  enabled: z.boolean().default(true),
  boxId: z.string().trim().max(128).nullish(),
  fnsParticipantId: z.string().trim().max(64).nullish(),
  mchdDefaultGuid: edoMchdGuid.nullish(),
  syncEnabled: z.boolean().default(true),
  syncIntervalMin: z.number().int().min(1).max(1440).default(5),
  /** Секреты (null — очистить, undefined — не менять) */
  login: secretField,
  password: secretField,
  apiKey: secretField,
}).strict();
export type EdoConnectionUpsert = z.infer<typeof edoConnectionUpsert>;

export const edoConnectionIdParam = z.object({ id: uuid });

export const edoCounterpartyBoxCheck = z.object({
  connectionId: uuid,
});
export type EdoCounterpartyBoxCheck = z.infer<typeof edoCounterpartyBoxCheck>;

export const edoDocumentsQuery = z.object({
  organizationId: uuid.optional(),
  connectionId: uuid.optional(),
  counterpartyId: uuid.optional(),
  sourceDocId: uuid.optional(),
  direction: z.enum(EDO_DIRECTIONS).optional(),
  docType: z.enum(EDO_DOC_TYPES).optional(),
  status: z.enum(EDO_DOCUMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type EdoDocumentsQuery = z.infer<typeof edoDocumentsQuery>;

export const edoSyncRunsQuery = z.object({
  connectionId: uuid.optional(),
  status: z.enum(EDO_SYNC_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type EdoSyncRunsQuery = z.infer<typeof edoSyncRunsQuery>;

/* ---------- исходящие документы ЭДО (задача #1528) ---------- */

const base64Re = /^[A-Za-z0-9+/]+={0,2}$/;

export const edoOutgoingPrepare = z.object({
  sourceDocId: uuid,
  connectionId: uuid.optional(),
  docType: z.enum(['upd', 'nonformal']).default('upd'),
  volumeForm: z.enum(['count', 'package']).optional(),
  /** Для неформализованного документа (PDF/договор/счёт): имя файла и base64 содержимого (до 10 МБ) */
  fileName: z.string().trim().min(1).max(255).optional(),
  contentBase64: z.string().min(1).max(14_000_000).regex(base64Re, 'Invalid base64 content').optional(),
  comment: z.string().trim().max(500).optional(),
}).strict();
export type EdoOutgoingPrepare = z.infer<typeof edoOutgoingPrepare>;

export const edoOutgoingSend = z.object({
  signatureBase64: z.string().min(1).max(256_000).regex(base64Re, 'Invalid base64 signature'),
  mchdGuid: edoMchdGuid.nullish(),
  comment: z.string().trim().max(500).optional(),
}).strict();
export type EdoOutgoingSend = z.infer<typeof edoOutgoingSend>;

/* ---------- входящие документы ЭДО (задача #1530) ---------- */

export const edoIncomingSign = z.object({
  signatureBase64: z.string().min(1).max(256_000).regex(base64Re, 'Invalid base64 signature'),
  mchdGuid: edoMchdGuid.nullish(),
}).strict();
export type EdoIncomingSign = z.infer<typeof edoIncomingSign>;

export const edoIncomingReject = z.object({
  reason: z.string().trim().min(1).max(1000),
  signatureBase64: z.string().min(1).max(256_000).regex(base64Re, 'Invalid base64 signature').optional(),
}).strict();
export type EdoIncomingReject = z.infer<typeof edoIncomingReject>;

export const edoIncomingCreatePurchase = z.object({
  warehouseId: uuid.optional(),
  /** Сопоставление номера строки УПД ("1", "2"…) с productId в каталоге */
  lineProductIds: z.record(z.string(), uuid).optional(),
}).strict();
export type EdoIncomingCreatePurchase = z.infer<typeof edoIncomingCreatePurchase>;
