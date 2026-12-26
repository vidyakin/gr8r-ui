/* Справочник групп и разбор кодов GS1 DataMatrix для маркировки. */
export const MARKING_GROUPS = {
  milk: { name: 'Молочная продукция', crptPg: 'milk', crptGroupId: 11, omsTemplateId: 20, mode: 'instance', requiresVsd: true, requiresBatch: true, permissiveMode: true },
  cosmetics: { name: 'Косметика и бытовая химия', crptPg: 'chemistry', crptGroupId: 12, omsTemplateId: 46, mode: 'volume', requiresVsd: false, requiresBatch: false, permissiveMode: false },
  lp: { name: 'Одежда и лёгкая промышленность', crptPg: 'lp', crptGroupId: 1, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true },
  shoes: { name: 'Обувь', crptPg: 'shoes', crptGroupId: 2, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true },
  perfumery: { name: 'Парфюмерия', crptPg: 'perfumery', crptGroupId: 4, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true },
  tires: { name: 'Шины и покрышки', crptPg: 'tires', crptGroupId: 5, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true },
  photo: { name: 'Фотоаппараты и вспышки', crptPg: 'electronics', crptGroupId: 6, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true },
  bicycle: { name: 'Велосипеды', crptPg: 'bicycle', crptGroupId: 9, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true },
  water: { name: 'Упакованная вода', crptPg: 'water', crptGroupId: 13, omsTemplateId: 16, mode: 'instance', requiresVsd: false, requiresBatch: true, permissiveMode: true },
  bio: { name: 'БАДы', crptPg: 'bio', crptGroupId: 17, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: true, permissiveMode: true },
  antiseptic: { name: 'Антисептики', crptPg: 'antiseptic', crptGroupId: 19, omsTemplateId: 25, mode: 'instance', requiresVsd: false, requiresBatch: true, permissiveMode: true },
  softdrinks: { name: 'Безалкогольные напитки', crptPg: 'softdrinks', crptGroupId: 23, omsTemplateId: 29, mode: 'instance', requiresVsd: false, requiresBatch: true, permissiveMode: true },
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

/** Причины вывода из оборота при списании (п. 10 плана): брак, порча, образцы, собственные нужды, утрата.
    Справочник, а не таблица: причина — часть тела документа ЧЗ, новая причина добавляется строкой здесь.
    `crptCode` — код причины в документе True API; названия и коды сверить в песочнице (шаг 0 плана, задача 1376). */
export const MARKING_RETIRE_REASONS = {
  defect: { name: 'Брак', crptCode: 'DEFECT' },
  spoilage: { name: 'Порча, истёк срок годности', crptCode: 'EXPIRED' },
  samples: { name: 'Образцы, испытания', crptCode: 'SAMPLE' },
  own_needs: { name: 'Собственные нужды', crptCode: 'OWN_USE' },
  loss: { name: 'Утрата', crptCode: 'LOSS' },
  distance_sale: { name: 'Дистанционная продажа', crptCode: 'DISTANCE' },
} as const;
export type MarkingRetireReason = keyof typeof MARKING_RETIRE_REASONS;
export const MARKING_RETIRE_REASON_IDS = Object.keys(MARKING_RETIRE_REASONS) as [MarkingRetireReason, ...MarkingRetireReason[]];

/** Статусы кодов, которые можно привязать к списанию: код получен, принадлежит организации и ещё не выведен.
    `retired` и `rejected` — конечные: повторно списать выбывший код нельзя (ЧЗ отклонит документ). */
export const MARKING_WRITEOFF_ATTACHABLE_STATUSES = ['printed', 'applied', 'introduced'] as const;
/** Сколько кодов принимает одно списание: больше — ручной ввод превращается в загрузку файлом (следующий шаг) */
export const MARKING_WRITEOFF_MAX_CODES = 1_000;
/** Коды, которые ночная синхронизация спрашивает у ГИС МТ: остальные статусы конечны или ещё не в ЧЗ. */
export const MARKING_SYNCABLE_STATUSES = ['introduced', 'transferred'] as const;
/** Сколько кодов уходит в один запрос сведений о кодах (`cises/info`): ЧЗ ограничивает размер пакета. */
export const MARKING_SYNC_BATCH_SIZE = 500;
export const MARKING_SYNC_TRIGGERS = ['nightly', 'manual'] as const;
export type MarkingSyncTrigger = (typeof MARKING_SYNC_TRIGGERS)[number];
export const MARKING_SYNC_STATUSES = ['running', 'ok', 'token_expired', 'error'] as const;
export type MarkingSyncStatus = (typeof MARKING_SYNC_STATUSES)[number];
/** Заказ кодов (п. 7 плана): черновик → отправлен в СУЗ → опрашивается → коды получены; failed — СУЗ вернул ошибку */
export const MARKING_ORDER_STATUSES = ['draft', 'sent', 'polling', 'received', 'failed', 'cancelled'] as const;
export type MarkingOrderStatus = (typeof MARKING_ORDER_STATUSES)[number];
/** Статусы, из которых заказ можно отправить повторно (после ошибки) или отменить */
export const MARKING_ORDER_EDITABLE_STATUSES = ['draft', 'failed'] as const;
/** Способ серийного номера: сейчас только генерирует оператор ЦРПТ (свои серийники — позже) */
export const MARKING_SERIAL_METHODS = ['operator'] as const;
export type MarkingSerialMethod = (typeof MARKING_SERIAL_METHODS)[number];
/** Форматы печати этикеток DataMatrix (мм; a4 — лист стикеров) */
export const MARKING_LABEL_FORMATS = ['58x40', '43x25', 'a4'] as const;
export type MarkingLabelFormat = (typeof MARKING_LABEL_FORMATS)[number];
/** Форматы выгрузки кодов для принтеров этикеток и линий нанесения */
export const MARKING_EXPORT_FORMATS = ['csv', 'txt'] as const;
export type MarkingExportFormat = (typeof MARKING_EXPORT_FORMATS)[number];
export const MARKING_ORDER_MAX_QUANTITY = 1_000_000;
/** Этикетка — inline-SVG DataMatrix (~8 КБ): печать разом большего числа кодов раздувает страницу; остальное — выгрузкой */
export const MARKING_PRINT_MAX_CODES = 500;
export const MARKING_EXPORT_MAX_CODES = 10_000;

/** Количество кодов заказа «на основании» заказа на производство: выпуск плюс запас, %.
    Целочисленная арифметика: 100 × 1.05 во float даёт 105.00000000000001 и ceil — лишний код. */
export function markingOrderQuantity(baseQty: number, reservePct: number): number {
  return Math.ceil((baseQty * (100 + reservePct)) / 100);
}
export const CRPT_SECRET_PREFIX = 'crpt.';
export const MARKING_SECRET_FIELDS = ['omsId', 'omsConnection', 'apiKey'] as const;
/** Задача воркера: опрос документа ЧЗ и переход к вводу в оборот (задача 1379, план п. 9) */
export const MARKING_POLL_DOCUMENT_JOB = 'marking.poll_document';
/** Документы ЧЗ, после которых код уже нельзя перепривязать к другой строке без отправки нового документа */
export const MARKING_SENT_DOCUMENT_STATUSES = ['sent', 'processing', 'accepted'] as const;

export function isValidGtin(value: string): boolean {
  if (value.length !== 14 || !/^\d{14}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i++) sum += Number(value[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - sum % 10) % 10 === Number(value[13]);
}

/** Приводит GTIN к 14-значному виду: 13-значный EAN-13 из выгрузок ЧЗ дополняется ведущим нулём. */
export function normalizeGtin(value: string): string | null {
  const digits = value.trim();
  const candidate = /^\d{13}$/.test(digits) ? `0${digits}` : digits;
  return isValidGtin(candidate) ? candidate : null;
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
