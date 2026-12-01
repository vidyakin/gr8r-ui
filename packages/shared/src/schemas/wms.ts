/* zod-схемы адресного хранения WMS: зоны, стеллажи, генерация ячеек, остатки, правила размещения, ABC/XYZ (задача 1218). */
import { z } from 'zod';
import { ABC_CLASSES, WMS_BIN_TYPES, WMS_PUTAWAY_STRATEGIES, WMS_ZONE_KINDS, XYZ_CLASSES } from '../wms-abc-xyz';
import { decimal, shortText, toPatch, uuid } from './common';

const nonNeg = () => decimal.refine(v => Number(v) >= 0 && Number(v) < 1e12, 'Must not be negative');
const codeText = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u);

/* ---------------- зоны ---------------- */

export const wmsZoneCreate = z.object({
  warehouseId: uuid,
  code: codeText,
  name: shortText,
  kind: z.enum(WMS_ZONE_KINDS).default('storage'),
  priority: z.number().int().min(0).max(10000).default(100),
  active: z.boolean().default(true),
});
export const wmsZoneUpdate = toPatch(wmsZoneCreate.omit({ warehouseId: true }));
export const wmsZoneQuery = z.object({
  warehouseId: uuid.optional(),
});
export type WmsZoneInput = z.output<typeof wmsZoneCreate>;
export type WmsZonePatch = z.output<typeof wmsZoneUpdate>;

/* ---------------- стеллажи и генератор ячеек ---------------- */

export const wmsRackCreate = z.object({
  warehouseId: uuid,
  zoneId: uuid.nullish(),
  code: codeText,
  name: z.string().trim().max(200).default(''),
  aisle: z.string().trim().max(64).default(''),
  levels: z.number().int().min(1).max(50).default(1),
  cellsPerLevel: z.number().int().min(1).max(200).default(1),
  sortOrder: z.number().int().min(0).max(100000).default(0),
  active: z.boolean().default(true),
});
export const wmsRackUpdate = toPatch(wmsRackCreate.omit({ warehouseId: true }));
export const wmsRackQuery = z.object({
  warehouseId: uuid.optional(),
  zoneId: uuid.optional(),
});
export type WmsRackInput = z.output<typeof wmsRackCreate>;
export type WmsRackPatch = z.output<typeof wmsRackUpdate>;

export const generateBinsBody = z.object({
  rackId: uuid.optional(),
  levels: z.number().int().min(1).max(50),
  cellsPerLevel: z.number().int().min(1).max(200),
  prefix: z.string().trim().max(32).optional(),
  binType: z.enum(WMS_BIN_TYPES).default('cell'),
  maxWeightKg: nonNeg().nullish(),
  maxVolumeM3: nonNeg().nullish(),
});
export type GenerateBinsInput = z.output<typeof generateBinsBody>;

/* ---------------- расширенные остатки по ячейкам ---------------- */

export const wmsBalanceQuery = z.object({
  warehouseId: uuid.optional(),
  zoneId: uuid.optional(),
  rackId: uuid.optional(),
  productId: uuid.optional(),
  abcClass: z.enum(ABC_CLASSES).optional(),
  xyzClass: z.enum(XYZ_CLASSES).optional(),
  q: z.string().trim().max(200).optional(),
});
export type WmsBalanceQuery = z.output<typeof wmsBalanceQuery>;

/* ---------------- правила размещения и подбор ---------------- */

export const wmsPutawayRuleCreate = z.object({
  warehouseId: uuid,
  name: shortText,
  priority: z.number().int().min(0).max(10000).default(100),
  productId: uuid.nullish(),
  categoryId: uuid.nullish(),
  abcClass: z.enum(ABC_CLASSES).nullish(),
  xyzClass: z.enum(XYZ_CLASSES).nullish(),
  targetZoneId: uuid.nullish(),
  targetRackId: uuid.nullish(),
  targetBinId: uuid.nullish(),
  strategy: z.enum(WMS_PUTAWAY_STRATEGIES).default('empty_first'),
  active: z.boolean().default(true),
});
export const wmsPutawayRuleUpdate = toPatch(wmsPutawayRuleCreate.omit({ warehouseId: true }));
export const wmsPutawayRuleQuery = z.object({
  warehouseId: uuid.optional(),
});
export type WmsPutawayRuleInput = z.output<typeof wmsPutawayRuleCreate>;
export type WmsPutawayRulePatch = z.output<typeof wmsPutawayRuleUpdate>;

export const putawaySuggestBody = z.object({
  warehouseId: uuid,
  items: z
    .array(
      z.object({
        productId: uuid,
        qty: decimal.refine(v => Number(v) > 0 && Number(v) < 1e12, 'Quantity must be positive'),
      }),
    )
    .min(1)
    .max(200),
});
export type PutawaySuggestInput = z.output<typeof putawaySuggestBody>;

/* ---------------- ABC/XYZ-анализ ---------------- */

export const wmsAbcXyzQuery = z.object({
  warehouseId: uuid,
  days: z.coerce.number().int().min(1).max(3650).default(90),
  basis: z.enum(['amount', 'qty']).default('amount'),
});
export type WmsAbcXyzQuery = z.output<typeof wmsAbcXyzQuery>;

export const wmsAbcXyzApplyBody = z.object({
  warehouseId: uuid,
  days: z.number().int().min(1).max(3650).default(90),
  basis: z.enum(['amount', 'qty']).default('amount'),
});
export type WmsAbcXyzApplyInput = z.output<typeof wmsAbcXyzApplyBody>;
