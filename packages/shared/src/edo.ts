/* Константы и типы модуля ЭДО (Контур.Диадок, СБИС, ЭДО Лайт, УПД 5.03, МЧД; задача #1526). */

export const EDO_PROVIDERS = ['diadoc', 'sbis', 'edo_lite', 'fake'] as const;
export type EdoProvider = (typeof EDO_PROVIDERS)[number];

export const EDO_ENVS = ['sandbox', 'production'] as const;
export type EdoEnv = (typeof EDO_ENVS)[number];

export const EDO_DIRECTIONS = ['out', 'in'] as const;
export type EdoDirection = (typeof EDO_DIRECTIONS)[number];

export const EDO_DOC_TYPES = ['upd', 'ukd', 'nonformal'] as const;
export type EdoDocType = (typeof EDO_DOC_TYPES)[number];

export const EDO_UPD_FUNCTIONS = ['СЧФДОП', 'ДОП'] as const;
export type EdoUpdFunction = (typeof EDO_UPD_FUNCTIONS)[number];

export const EDO_DOCUMENT_STATUSES = [
  'draft',
  'prepared',
  'sent',
  'delivered',
  'awaiting_sign',
  'signed',
  'rejected',
  'amendment_requested',
  'revoked',
  'error',
] as const;
export type EdoDocumentStatus = (typeof EDO_DOCUMENT_STATUSES)[number];

/** Статусы, при которых исходный документ учёта заблокирован от отмены проведения */
export const EDO_LOCKING_STATUSES = new Set<EdoDocumentStatus>(['sent', 'delivered', 'signed']);

export const EDO_ROAMING_STATUSES = ['active', 'invited', 'not_found', 'rejected'] as const;
export type EdoRoamingStatus = (typeof EDO_ROAMING_STATUSES)[number];

export const EDO_SYNC_TRIGGERS = ['scheduled', 'manual'] as const;
export type EdoSyncTrigger = (typeof EDO_SYNC_TRIGGERS)[number];

export const EDO_SYNC_STATUSES = ['running', 'ok', 'auth_expired', 'error'] as const;
export type EdoSyncStatus = (typeof EDO_SYNC_STATUSES)[number];

export const EDO_MCHD_GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
