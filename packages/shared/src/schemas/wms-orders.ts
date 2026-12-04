/* zod-схемы ордерной схемы WMS: складские ордера, строки, задания и волны отбора (задача 1219). */
import { z } from 'zod';
import { decimal, shortText, toPatch, uuid } from './common';

export const WMS_ORDER_KINDS = ['inbound', 'outbound'] as const;
export type WmsOrderKind = (typeof WMS_ORDER_KINDS)[number];

export const WMS_ORDER_STATUSES = ['draft', 'in_progress', 'completed', 'cancelled'] as const;
export type WmsOrderStatus = (typeof WMS_ORDER_STATUSES)[number];

export const WMS_WAVE_STATUSES = ['draft', 'released', 'in_progress', 'completed', 'cancelled'] as const;
export type WmsWaveStatus = (typeof WMS_WAVE_STATUSES)[number];

export const WMS_WAVE_STRATEGIES = ['by_order', 'batch', 'zone'] as const;
export type WmsWaveStrategy = (typeof WMS_WAVE_STRATEGIES)[number];

export const WMS_TASK_KINDS = ['receive', 'putaway', 'pick', 'pack'] as const;
export type WmsTaskKind = (typeof WMS_TASK_KINDS)[number];

export const WMS_TASK_STATUSES = ['pending', 'assigned', 'in_progress', 'done', 'cancelled'] as const;
export type WmsTaskStatus = (typeof WMS_TASK_STATUSES)[number];

const posQty = () => decimal.refine(v => Number(v) > 0 && Number(v) < 1e12, 'Quantity must be positive');
const nonNegQty = () => decimal.refine(v => Number(v) >= 0 && Number(v) < 1e12, 'Quantity must not be negative');
const codeText = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u);

/* ---------------- складские ордера ---------------- */

export const wmsOrderLineInput = z.object({
  productId: uuid,
  plannedQty: posQty(),
  binId: uuid.nullish(),
  batchNumber: z.string().trim().max(120).nullish(),
  serialNumber: z.string().trim().max(120).nullish(),
  documentLineId: uuid.nullish(),
});
export type WmsOrderLineInput = z.output<typeof wmsOrderLineInput>;

export const wmsOrderCreate = z.object({
  warehouseId: uuid,
  kind: z.enum(WMS_ORDER_KINDS),
  number: codeText.optional(),
  documentId: uuid.nullish(),
  priority: z.number().int().min(0).max(10000).default(100),
  note: z.string().trim().max(1000).default(''),
  lines: z.array(wmsOrderLineInput).min(1).max(500),
});
export type WmsOrderCreateInput = z.output<typeof wmsOrderCreate>;

export const wmsOrderFromDocumentBody = z.object({
  documentId: uuid,
  warehouseId: uuid.optional(),
  kind: z.enum(WMS_ORDER_KINDS).optional(),
  priority: z.number().int().min(0).max(10000).default(100),
  note: z.string().trim().max(1000).default(''),
  autoGenerateTasks: z.boolean().default(false),
});
export type WmsOrderFromDocumentInput = z.output<typeof wmsOrderFromDocumentBody>;

export const wmsOrderUpdate = toPatch(
  z.object({
    number: codeText,
    priority: z.number().int().min(0).max(10000),
    note: z.string().trim().max(1000),
    lines: z.array(wmsOrderLineInput).min(1).max(500),
  }),
);
export type WmsOrderUpdateInput = z.output<typeof wmsOrderUpdate>;

export const wmsOrderQuery = z.object({
  warehouseId: uuid.optional(),
  kind: z.enum(WMS_ORDER_KINDS).optional(),
  status: z.enum(WMS_ORDER_STATUSES).optional(),
  waveId: uuid.optional(),
  documentId: uuid.optional(),
  q: z.string().trim().max(200).optional(),
});
export type WmsOrderQuery = z.output<typeof wmsOrderQuery>;

export const wmsOrderToDocumentBody = z.object({
  type: z.enum(['receipt', 'stock_posting', 'realization', 'write_off']).optional(),
  organizationId: uuid.optional(),
  counterpartyId: uuid.nullish(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  comment: z.string().trim().max(1000).optional(),
});
export type WmsOrderToDocumentInput = z.output<typeof wmsOrderToDocumentBody>;

/* ---------------- складские задания ---------------- */

export const wmsTaskCreate = z.object({
  warehouseId: uuid,
  kind: z.enum(WMS_TASK_KINDS),
  productId: uuid,
  plannedQty: posQty(),
  priority: z.number().int().min(0).max(10000).default(100),
  orderId: uuid.nullish(),
  fromBinId: uuid.nullish(),
  toBinId: uuid.nullish(),
  assigneeId: uuid.nullish(),
  batchNumber: z.string().trim().max(120).nullish(),
  serialNumber: z.string().trim().max(120).nullish(),
  note: z.string().trim().max(1000).default(''),
});
export type WmsTaskCreateInput = z.output<typeof wmsTaskCreate>;

export const wmsTaskQuery = z.object({
  warehouseId: uuid.optional(),
  kind: z.enum(WMS_TASK_KINDS).optional(),
  status: z.enum(WMS_TASK_STATUSES).optional(),
  orderId: uuid.optional(),
  waveId: uuid.optional(),
  assigneeId: uuid.optional(),
});
export type WmsTaskQuery = z.output<typeof wmsTaskQuery>;

export const wmsTaskAssignBody = z.object({
  assigneeId: uuid.nullable(),
});
export type WmsTaskAssignInput = z.output<typeof wmsTaskAssignBody>;

export const wmsTaskCompleteBody = z.object({
  factQty: nonNegQty().optional(),
  fromBinId: uuid.nullish(),
  toBinId: uuid.nullish(),
  note: z.string().trim().max(1000).optional(),
});
export type WmsTaskCompleteInput = z.output<typeof wmsTaskCompleteBody>;

/* ---------------- волны отбора ---------------- */

export const wmsWaveCreate = z.object({
  warehouseId: uuid,
  code: codeText.optional(),
  name: z.string().trim().max(200).default(''),
  strategy: z.enum(WMS_WAVE_STRATEGIES).default('by_order'),
  priority: z.number().int().min(0).max(10000).default(100),
  note: z.string().trim().max(1000).default(''),
  orderIds: z.array(uuid).max(200).default([]),
});
export type WmsWaveCreateInput = z.output<typeof wmsWaveCreate>;

export const wmsWaveUpdate = toPatch(
  z.object({
    code: codeText,
    name: shortText.or(z.literal('')),
    strategy: z.enum(WMS_WAVE_STRATEGIES),
    priority: z.number().int().min(0).max(10000),
    note: z.string().trim().max(1000),
    orderIds: z.array(uuid).max(200),
  }),
);
export type WmsWaveUpdateInput = z.output<typeof wmsWaveUpdate>;

export const wmsWaveQuery = z.object({
  warehouseId: uuid.optional(),
  status: z.enum(WMS_WAVE_STATUSES).optional(),
});
export type WmsWaveQuery = z.output<typeof wmsWaveQuery>;
