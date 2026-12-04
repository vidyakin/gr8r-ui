/* Схемы API модуля «Девелопмент» (задача 1534): реестр квартир/помещений и импорт из XLSX. */
import { z } from 'zod';
import { DEFECT_SEVERITIES, DEFECT_STATUSES, FINISH_CALC_BASES, FINISH_ITEM_KINDS, UNIT_KINDS, UNIT_STAGE_STATUSES, UNIT_STATUSES } from '../constants';
import { clientId, decimal, isoDate, listQuery, queryBool, toPatch, uuid } from './common';

const areaDecimal = decimal.refine(v => Number(v) >= 0, 'Area cannot be negative');

const unitHead = {
  entrance: z.string().trim().max(60).default(''),
  floor: z.number().int().min(-20).max(200).default(1),
  number: z.string().trim().min(1).max(60),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  unitKind: z.enum(UNIT_KINDS).default('apartment'),
  layoutCode: z.string().trim().max(60).default(''),
  finishPackageId: uuid.nullish(),
  totalArea: areaDecimal.default('0'),
  floorArea: areaDecimal.default('0'),
  wallArea: areaDecimal.default('0'),
  ceilingArea: areaDecimal.default('0'),
  wetZoneArea: areaDecimal.default('0'),
  roomsCount: z.number().int().min(0).max(100).default(1),
  status: z.enum(UNIT_STATUSES).default('pending'),
  note: z.string().max(2000).default(''),
};

export const objectUnitCreate = z.object({ id: clientId, ...unitHead });
export const objectUnitUpdate = toPatch(objectUnitCreate.omit({ id: true }));

export const objectUnitQuery = listQuery.extend({
  entrance: z.string().max(60).optional(),
  floor: z.coerce.number().int().optional(),
  unitKind: z.enum(UNIT_KINDS).optional(),
  status: z.enum(UNIT_STATUSES).optional(),
  layoutCode: z.string().max(60).optional(),
});

/** Предпросмотр таблицы XLSX/CSV (base64 до ~15 МБ) */
export const unitImportPreviewBody = z.object({
  fileName: z.string().trim().min(1).max(255),
  dataBase64: z.string().min(1).max(20_000_000),
});

/** Сопоставление колонок (0-based индекс или null) и режим обновления дублей */
export const unitImportBody = unitImportPreviewBody.extend({
  headerRow: z.number().int().min(0).max(50).default(0),
  updateExisting: z.boolean().default(true),
  columns: z.object({
    number: z.number().int().min(0).max(100),
    entrance: z.number().int().min(0).max(100).nullish(),
    floor: z.number().int().min(0).max(100).nullish(),
    unitKind: z.number().int().min(0).max(100).nullish(),
    layoutCode: z.number().int().min(0).max(100).nullish(),
    totalArea: z.number().int().min(0).max(100).nullish(),
    floorArea: z.number().int().min(0).max(100).nullish(),
    wallArea: z.number().int().min(0).max(100).nullish(),
    ceilingArea: z.number().int().min(0).max(100).nullish(),
    wetZoneArea: z.number().int().min(0).max(100).nullish(),
    roomsCount: z.number().int().min(0).max(100).nullish(),
    note: z.number().int().min(0).max(100).nullish(),
  }),
});

export type ObjectUnitCreate = z.infer<typeof objectUnitCreate>;
export type ObjectUnitUpdate = z.infer<typeof objectUnitUpdate>;
export type UnitImportBody = z.infer<typeof unitImportBody>;

/* ---------- шаблоны отделки и автосмета (задача 1536) ---------- */

const checklistItem = z.object({
  id: z.string().trim().min(1).max(60),
  title: z.string().trim().min(1).max(300),
});

export const finishStageCreate = z.object({
  id: clientId,
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  color: z.string().trim().min(1).max(30).default('slate'),
  defaultChecklist: z.array(checklistItem).max(100).default([]),
});
export const finishStageUpdate = toPatch(finishStageCreate.omit({ id: true }));

export const finishPackageCreate = z.object({
  id: clientId,
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(160),
  description: z.string().max(2000).default(''),
});
export const finishPackageUpdate = toPatch(finishPackageCreate.omit({ id: true }));

export const finishPackageItemInput = z.object({
  stageId: uuid.nullish(),
  sortOrder: z.number().int().min(0).max(10000).default(0),
  kind: z.enum(FINISH_ITEM_KINDS).default('work'),
  name: z.string().trim().min(1).max(300),
  productId: uuid.nullish(),
  unitCode: z.string().trim().min(1).max(20).default('796'),
  calcBasis: z.enum(FINISH_CALC_BASES).default('per_total_m2'),
  normQty: decimal.refine(v => Number(v) >= 0, 'Norm quantity cannot be negative').default('1'),
  wastePct: decimal.refine(v => Number(v) >= 0 && Number(v) <= 100, 'Waste percent must be 0..100').default('0'),
  price: decimal.refine(v => Number(v) >= 0, 'Price cannot be negative').default('0'),
  costPrice: decimal.refine(v => Number(v) >= 0, 'Cost price cannot be negative').default('0'),
  laborHours: decimal.refine(v => Number(v) >= 0, 'Labor hours cannot be negative').default('0'),
  note: z.string().max(1000).default(''),
});

export const finishPackageItemsReplace = z.object({
  items: z.array(finishPackageItemInput).max(500),
});

export const generateEstimateBody = z.object({
  /** Пакет отделки по умолчанию для квартир без указанного finishPackageId */
  defaultPackageId: uuid.nullish(),
  /** Имя основной сметы (если создаётся новая) */
  estimateName: z.string().trim().max(200).optional(),
});

export type FinishStageCreate = z.infer<typeof finishStageCreate>;
export type FinishPackageCreate = z.infer<typeof finishPackageCreate>;
export type FinishPackageItemInput = z.infer<typeof finishPackageItemInput>;

/* ---------- шахматка, массовые операции и акты по квартирам (задача 1537) ---------- */

export const unitStageChecklistEntry = z.object({
  itemId: z.string().trim().min(1).max(60),
  passed: z.boolean(),
  note: z.string().max(500).optional(),
});

export const unitStageProgressUpdate = z.object({
  status: z.enum(UNIT_STAGE_STATUSES).optional(),
  brigadeId: uuid.nullish(),
  subcontractorId: uuid.nullish(),
  foremanId: uuid.nullish(),
  plannedStart: isoDate.nullish(),
  plannedEnd: isoDate.nullish(),
  checklistState: z.array(unitStageChecklistEntry).max(100).optional(),
  note: z.string().max(1000).optional(),
});

export const unitsBulkActionBody = z.object({
  unitIds: z.array(uuid).min(1).max(1000),
  finishPackageId: uuid.nullish(),
  stageId: uuid.optional(),
  status: z.enum(UNIT_STAGE_STATUSES).optional(),
  brigadeId: uuid.nullish(),
  subcontractorId: uuid.nullish(),
  foremanId: uuid.nullish(),
});

export const actsFromUnitsBody = z.object({
  target: z.enum(['customer_act', 'sub_act']),
  unitIds: z.array(uuid).min(1).max(1000).optional(),
  stageId: uuid.optional(),
  counterpartyId: uuid.optional(),
  periodFrom: isoDate.optional(),
  periodTo: isoDate.optional(),
  actDate: isoDate.optional(),
  note: z.string().max(2000).default(''),
});

export type UnitStageProgressUpdate = z.infer<typeof unitStageProgressUpdate>;
export type UnitsBulkActionBody = z.infer<typeof unitsBulkActionBody>;
export type ActsFromUnitsBody = z.infer<typeof actsFromUnitsBody>;

/* ---------- лимитно-заборные карты (ЛЗК, задача 1538) ---------- */

export const objectLzkQuery = z.object({
  entrance: z.string().max(60).optional(),
  floor: z.coerce.number().int().optional(),
  unitId: uuid.optional(),
  brigadeId: uuid.optional(),
  overOnly: z.coerce.boolean().optional(),
  q: z.string().trim().max(120).optional(),
});

export const lzkRecalculateBody = z.object({
  defaultPackageId: uuid.nullish(),
});

export const lzkApproveExtraBody = z.object({
  extraQty: decimal.refine(v => Number(v) >= 0, 'Extra quantity cannot be negative'),
  reason: z.string().trim().min(1, 'Reason is required').max(1000),
});

export type ObjectLzkQuery = z.infer<typeof objectLzkQuery>;
export type LzkApproveExtraBody = z.infer<typeof lzkApproveExtraBody>;

/* ---------- технадзор и дефектовка (задача 1539) ---------- */

const defectHead = {
  objectId: uuid,
  unitId: uuid,
  stageId: uuid.nullish(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).default(''),
  roomLabel: z.string().trim().max(120).default(''),
  severity: z.enum(DEFECT_SEVERITIES).default('major'),
  status: z.enum(DEFECT_STATUSES).default('open'),
  assignedBrigadeId: uuid.nullish(),
  assignedSubcontractorId: uuid.nullish(),
  dueDate: isoDate.nullish(),
};

export const unitDefectCreate = z.object({ id: clientId, ...defectHead });
export const unitDefectUpdate = toPatch(unitDefectCreate.omit({ id: true, objectId: true, unitId: true }));

export const unitDefectQuery = listQuery.extend({
  objectId: uuid.optional(),
  unitId: uuid.optional(),
  stageId: uuid.optional(),
  status: z.enum(DEFECT_STATUSES).optional(),
  severity: z.enum(DEFECT_SEVERITIES).optional(),
  brigadeId: uuid.optional(),
  subcontractorId: uuid.optional(),
  overdue: queryBool.optional(),
});

export type UnitDefectCreate = z.infer<typeof unitDefectCreate>;
export type UnitDefectUpdate = z.infer<typeof unitDefectUpdate>;
export type UnitDefectQuery = z.infer<typeof unitDefectQuery>;
