/* Справочник групп и разбор кодов GS1 DataMatrix для маркировки. */
export const MARKING_GROUPS = {
  milk: { name: 'Молочная продукция', mode: 'instance', requiresVsd: true, requiresBatch: true, permissiveMode: true },
  cosmetics: { name: 'Косметика и бытовая химия', mode: 'volume', requiresVsd: false, requiresBatch: false, permissiveMode: false },
} as const;

export type MarkingGroup = keyof typeof MARKING_GROUPS;
export const MARKING_GROUP_IDS = Object.keys(MARKING_GROUPS) as [MarkingGroup, ...MarkingGroup[]];
export const MARKING_KINDS = ['unit', 'set'] as const;
export type MarkingKind = (typeof MARKING_KINDS)[number];
export const MARKING_ENVS = ['sandbox', 'prod'] as const;
export type MarkingEnv = (typeof MARKING_ENVS)[number];
export const MARKING_CODE_STATUSES = ['received', 'printed', 'applied', 'introduced', 'transferred', 'retired', 'rejected'] as const;
export type MarkingCodeStatus = (typeof MARKING_CODE_STATUSES)[number];
export const MARKING_TERMINAL_STATUSES = ['retired', 'rejected'] as const;
export const MARKING_DOCUMENT_TYPES = ['utilisation', 'introduce', 'retire'] as const;
export type MarkingDocumentType = (typeof MARKING_DOCUMENT_TYPES)[number];
export const MARKING_DOCUMENT_STATUSES = ['draft', 'sent', 'processing', 'accepted', 'rejected'] as const;
export type MarkingDocumentStatus = (typeof MARKING_DOCUMENT_STATUSES)[number];
/** Коды, которые ночная синхронизация спрашивает у ГИС МТ: остальные статусы конечны или ещё не в ЧЗ. */
export const MARKING_SYNCABLE_STATUSES = ['introduced', 'transferred'] as const;
/** Сколько кодов уходит в один запрос сведений о кодах (`cises/info`): ЧЗ ограничивает размер пакета. */
export const MARKING_SYNC_BATCH_SIZE = 500;
export const MARKING_SYNC_TRIGGERS = ['nightly', 'manual'] as const;
export type MarkingSyncTrigger = (typeof MARKING_SYNC_TRIGGERS)[number];
export const MARKING_SYNC_STATUSES = ['running', 'ok', 'token_expired', 'error'] as const;
export type MarkingSyncStatus = (typeof MARKING_SYNC_STATUSES)[number];
export const CRPT_SECRET_PREFIX = 'crpt.';
export const MARKING_SECRET_FIELDS = ['omsId', 'omsConnection', 'omsToken', 'apiKey'] as const;

export function isValidGtin(value: string): boolean {
  if (value.length !== 14 || !/^\d{14}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(value[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - sum % 10) % 10 === Number(value[13]);
}

export interface MarkingCodeParts {
  gtin: string;
  serial: string;
  shortCode: string;
  crypto: Partial<Record<'91' | '92' | '93', string>>;
}

const GS = '\x1d';
// Набор символов GS1 X для AI 21.
const SERIAL_RE = /^[0-9A-Za-z!"%&'()*+,\-./:;<=>?_]{1,20}$/;

export function parseMarkingCode(code: string): MarkingCodeParts | null {
  const [shortCode = '', ...tail] = code.replace(/^\]d2/, '').split(GS);
  const match = /^01(\d{14})21(.+)$/.exec(shortCode);
  if (!match || match[0] !== shortCode) return null;
  const [, gtin = '', serial = ''] = match;
  if (!isValidGtin(gtin) || !SERIAL_RE.test(serial)) return null;

  const crypto: MarkingCodeParts['crypto'] = {};
  if (tail.length) {
    const aiList = tail.map(field => field.slice(0, 2)).join(',');
    if (aiList !== '91,92' && aiList !== '93') return null;
    for (const field of tail) {
      const ai = field.slice(0, 2) as keyof typeof crypto;
      const value = field.slice(2);
      if (!value.length || value.length > 90 || /[^!-~]/.test(value)) return null;
      crypto[ai] = value;
    }
  }
  return { gtin, serial, shortCode, crypto };
}
