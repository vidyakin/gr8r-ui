import { z } from 'zod';
import {
  isValidGtin, MARKING_CODE_STATUSES, MARKING_DOCUMENT_STATUSES, MARKING_DOCUMENT_TYPES, MARKING_ENVS, MARKING_EXPORT_FORMATS,
  MARKING_EXPORT_MAX_CODES, MARKING_GROUP_IDS, MARKING_KINDS, MARKING_LABEL_FORMATS, MARKING_ORDER_MAX_QUANTITY,
  MARKING_ORDER_STATUSES, MARKING_PRINT_MAX_CODES, MARKING_RETIRE_REASON_IDS, MARKING_SERIAL_METHODS, MARKING_SYNC_STATUSES,
  MARKING_WRITEOFF_MAX_CODES,
} from '../marking';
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
  apiKey: secret,
}).strict();
export type MarkingSettingsUpdate = z.infer<typeof markingSettingsUpdate>;

const base64Signature = z.string().max(256_000).regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const markingOrganization = z.object({ organizationId: uuid });
export const markingAuthVerify = markingOrganization.extend({
  challengeId: z.string().min(1).max(128),
  signature: base64Signature,
  omsChallengeId: z.string().min(1).max(128).optional(),
  omsSignature: base64Signature.optional(),
});
export const markingProductsBulk = z.object({
  productIds: z.array(uuid).min(1).max(500),
  markingEnabled: z.boolean(),
  markingGroup: markingGroup.optional(),
  markingKind: markingKind.optional(),
}).refine(v => !v.markingEnabled || v.markingGroup !== undefined, { path: ['markingGroup'] });
export type MarkingProductsBulk = z.infer<typeof markingProductsBulk>;

export const markingImportGtin = z.object({ csv: z.string().min(1).max(1_000_000) });
export const markingImportGtinPreview = z.object({
  fileName: z.string().trim().min(1).max(255),
  data: z.string().min(1).max(8_000_000),
});
export const markingImportGtinApply = z.object({
  items: z.array(z.object({ productId: uuid, gtin: markingGtin })).min(1).max(5_000),
});
export type MarkingImportGtinApply = z.infer<typeof markingImportGtinApply>;
export const markingCodesQuery = z.object({
  organizationId: uuid.optional(),
  productId: uuid.optional(),
  /** Коды конкретного заказа кодов: печать и сверка после выдачи */
  orderId: uuid.optional(),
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

/* ---------------- ночная синхронизация и экраны реестра (задача 1380) ---------------- */

/** Обзор раздела: счётчики по статусам, ошибки и последняя синхронизация; организация — необязательный фильтр. */
export const markingOverviewQuery = z.object({ organizationId: uuid.optional() });
export type MarkingOverviewQuery = z.infer<typeof markingOverviewQuery>;

/** Журнал синхронизаций: фильтры по организации и статусу прохода. */
export const markingSyncRunsQuery = z.object({
  organizationId: uuid.optional(),
  status: z.enum(MARKING_SYNC_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type MarkingSyncRunsQuery = z.infer<typeof markingSyncRunsQuery>;

/** Реестр документов ЧЗ: фильтры по организации, виду и статусу документа. */
export const markingDocumentsQuery = z.object({
  organizationId: uuid.optional(),
  docType: z.enum(MARKING_DOCUMENT_TYPES).optional(),
  status: z.enum(MARKING_DOCUMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type MarkingDocumentsQuery = z.infer<typeof markingDocumentsQuery>;

/** Параметр маршрута истории событий кода. */
export const markingCodeEventsParams = z.object({ id: uuid });

/* ---------- выпуск: коды в строках, отчёт о нанесении и ввод в оборот (п. 9 плана, задача 1379) ---------- */

/** Коды маркировки строки выпуска: либо явный список (сканер, файл с линии), либо автоподбор из напечатанных.
    `vsdUuid` для молочки можно передать вместе с кодами или отдельно (без кодов и без auto). */
export const markingProductionAttachLine = z.object({
  lineId: uuid,
  auto: z.boolean().optional(),
  codes: z.array(z.string().trim().min(1).max(256)).min(1).max(10_000).optional(),
  /** Номер ВСД «Меркурия»; null — очистить, undefined — не трогать */
  vsdUuid: z.string().trim().min(1).max(128).nullish(),
}).strict().refine(v => !(v.auto && v.codes), { path: ['codes'], message: 'Specify either an automatic selection or a list of codes' });
export type MarkingProductionAttachLine = z.infer<typeof markingProductionAttachLine>;

export const markingProductionAttach = z.object({
  lines: z.array(markingProductionAttachLine).min(1).max(500),
}).strict();
export type MarkingProductionAttach = z.infer<typeof markingProductionAttach>;

/** Отправка подписанного документа ЧЗ: `documentId` — черновик `marking_documents` из подготовки. */
export const markingProductionSend = z.object({
  documentId: uuid,
  /** Подпись CAdES-BES отчёта о нанесении; не нужна для повторного ввода в оборот по токену True API */
  signature: z.string().max(256_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).optional(),
}).strict();
export type MarkingProductionSend = z.infer<typeof markingProductionSend>;

/** Отчёт «Не введено в оборот»: проведённые выпуски, у которых есть маркируемые строки без кодов в статусе `introduced` */
export const markingUnintroducedQuery = z.object({
  organizationId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type MarkingUnintroducedQuery = z.infer<typeof markingUnintroducedQuery>;
/* ---------- заказы кодов (п. 7 плана) ---------- */

export const markingOrderStatus = z.enum(MARKING_ORDER_STATUSES);
export const markingSerialMethod = z.enum(MARKING_SERIAL_METHODS);
export const markingLabelFormat = z.enum(MARKING_LABEL_FORMATS);
export const markingExportFormat = z.enum(MARKING_EXPORT_FORMATS);

/** Создание заказа кодов: количество обязательно, если заказ не «на основании» заказа на производство */
export const markingOrderCreate = z.object({
  organizationId: uuid,
  productId: uuid,
  /** Количество кодов; у заказа «на основании» не передаётся — считается по количеству выпуска и запасу, % */
  quantity: z.number().int().min(1).max(MARKING_ORDER_MAX_QUANTITY).optional(),
  /** Заказ на производство (`documents.type = production_order`), на основании которого заказываются коды */
  productionOrderId: uuid.nullish(),
  serialMethod: markingSerialMethod.optional(),
}).strict();
export type MarkingOrderCreate = z.infer<typeof markingOrderCreate>;

/** Подписанное тело заказа на эмиссию для СУЗ 3.0 (откреплённая подпись УКЭП в X-Signature). */
export const markingOrderSubmit = z.object({
  body: z.string().min(1).max(256_000).optional(),
  signature: base64Signature.optional(),
}).strict();
export type MarkingOrderSubmit = z.infer<typeof markingOrderSubmit>;

/** Подсчёт количества кодов «на основании» заказа на производство — до создания заказа (форма показывает число) */
export const markingOrderBasisQuery = z.object({
  organizationId: uuid,
  productId: uuid,
  productionOrderId: uuid,
});
export type MarkingOrderBasisQuery = z.infer<typeof markingOrderBasisQuery>;

export const markingOrdersQuery = z.object({
  organizationId: uuid.optional(),
  productId: uuid.optional(),
  status: markingOrderStatus.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export type MarkingOrdersQuery = z.infer<typeof markingOrdersQuery>;

/** Что печатать или выгружать: заказ целиком или выбранные коды реестра (ровно одно из двух) */
const exactSelection = (v: { orderId?: string; codeIds?: string[] }) => !!v.orderId !== !!v.codeIds;
const selectionError = { path: ['orderId'], message: 'Specify either an order or a list of codes' };

export const markingCodePrint = z.object({
  format: markingLabelFormat.default('58x40'),
  templateId: uuid.optional(),
  startCell: z.number().int().min(1).max(600).optional(),
  orderId: uuid.optional(),
  codeIds: z.array(uuid).min(1).max(MARKING_PRINT_MAX_CODES).optional(),
}).strict().refine(exactSelection, selectionError);
export type MarkingCodePrint = z.infer<typeof markingCodePrint>;

export const markingCodeExport = z.object({
  format: markingExportFormat,
  orderId: uuid.optional(),
  codeIds: z.array(uuid).min(1).max(MARKING_EXPORT_MAX_CODES).optional(),
  /** Выгрузка для линии нанесения приравнивается к печати: коды переходят в «Напечатан» */
  markPrinted: z.boolean().default(true),
}).strict().refine(exactSelection, selectionError);
export type MarkingCodeExport = z.infer<typeof markingCodeExport>;

/* ---------- вывод из оборота при списании (п. 10 плана, задача 1381) ---------- */

export const markingRetireReason = z.enum(MARKING_RETIRE_REASON_IDS);
/** Параметр маршрутов вкладки маркировки в документе списания */
export const markingWriteoffParams = z.object({ docId: uuid });
export type MarkingWriteoffParams = z.infer<typeof markingWriteoffParams>;

/** Привязка кодов к списанию: причина вывода из оборота и коды (отсканированы или подобраны).
    `autoPick` добирает недостающие коды сам — по товару, самые старые в обороте первыми. */
export const markingWriteoffAttach = z.object({
  reason: markingRetireReason,
  codes: z.array(z.string().trim().min(1).max(256)).max(MARKING_WRITEOFF_MAX_CODES).default([]),
  autoPick: z.boolean().default(false),
}).strict().refine(v => v.autoPick || v.codes.length > 0, { path: ['codes'], message: 'Enter marking codes or enable automatic selection' });
export type MarkingWriteoffAttach = z.infer<typeof markingWriteoffAttach>;

/** Отправка подписанного документа вывода из оборота: подпись УКЭП из браузера и группа (если групп в списании несколько) */
export const markingWriteoffSend = z.object({
  signature: z.string().min(1).max(256_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  markingGroup: markingGroup.optional(),
}).strict();
export type MarkingWriteoffSend = z.infer<typeof markingWriteoffSend>;
/* ---------- отгрузка покупателю: подбор кодов и УПД (задача 1382, п. 12 плана) ---------- */

/** Предел кодов на строку реализации: больше физически не отгружают одним документом */
export const MARKING_SHIPMENT_MAX_CODES = 10_000;

/** Параметр маршрутов отгрузки: документ реализации */
export const markingShipmentParams = z.object({ docId: uuid });

/** Подбор кодов строки реализации: сканированный список заменяет набор, `pick` добирает свободные из реестра */
export const markingShipmentAttach = z.object({
  lineId: uuid,
  codes: z.array(z.string().trim().min(1).max(255)).max(MARKING_SHIPMENT_MAX_CODES).optional(),
  pick: z.literal(true).optional(),
}).strict().refine(v => (v.codes !== undefined) !== (v.pick === true), {
  path: ['codes'],
  message: 'Pass either the codes or pick=true',
});
export type MarkingShipmentAttach = z.infer<typeof markingShipmentAttach>;

/** Как передавать объёмно-сортовой учёт: количество (ГТИН + КолВедМарк) или упаковка (НомУпак) */
export const markingShipmentUpdQuery = z.object({ volumeForm: z.enum(['count', 'package']).optional() });
export type MarkingShipmentUpdQuery = z.infer<typeof markingShipmentUpdQuery>;
