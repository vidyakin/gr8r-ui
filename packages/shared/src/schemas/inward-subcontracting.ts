/* Давальческое сырьё: полный цикл (задача 1386) — заказ давальца, приёмка, резерв, списание, возврат и отчёт. */
import { z } from 'zod';
import { clientId, decimal, isoDate, listQuery, queryBool, uuid } from './common';

export const INWARD_ORDER_STATUSES = ['draft', 'confirmed', 'in_progress', 'completed', 'cancelled'] as const;
export const INWARD_LINE_KINDS = ['material', 'product'] as const;
export const INWARD_MOVE_KINDS = ['receipt', 'reserve', 'release_reserve', 'consume', 'return_unused', 'return_defect'] as const;

const positive = (max = 1e12) => decimal.refine(v => Number(v) > 0 && Number(v) < max, 'Must be greater than zero');

/** Строка заказа: сырьё давальца или планируемая продукция */
export const inwardOrderLineInput = z.object({
  id: clientId,
  kind: z.enum(INWARD_LINE_KINDS),
  productId: uuid,
  qty: positive(),
  comment: z.string().max(2000).default(''),
  sortOrder: z.number().int().min(0).max(100000).optional(),
});

/** Заказ давальца на переработку */
export const inwardOrderCreate = z.object({
  id: clientId,
  number: z.string().trim().max(40).optional(),
  date: isoDate.optional(),
  companyId: uuid,
  contractId: uuid.nullish(),
  warehouseId: uuid,
  plannedFrom: isoDate.nullish(),
  plannedTo: isoDate.nullish(),
  comment: z.string().max(5000).default(''),
  lines: z.array(inwardOrderLineInput).min(1).max(500),
});

export const inwardOrderUpdate = z.object({
  number: z.string().trim().max(40).optional(),
  date: isoDate.optional(),
  companyId: uuid.optional(),
  contractId: uuid.nullish(),
  warehouseId: uuid.optional(),
  plannedFrom: isoDate.nullish(),
  plannedTo: isoDate.nullish(),
  comment: z.string().max(5000).optional(),
  lines: z.array(inwardOrderLineInput).min(1).max(500).optional(),
});

export const inwardOrderQuery = listQuery.extend({
  status: z.enum(INWARD_ORDER_STATUSES).optional(),
  companyId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const inwardOrderStatusUpdate = z.object({ status: z.enum(INWARD_ORDER_STATUSES) });

/** Приёмка сырья: партия, сроки и серийные номера по строке заказа */
export const inwardReceiptLine = z.object({
  lineId: uuid,
  qty: positive(),
  batchNumber: z.string().trim().max(120).nullish(),
  producedAt: isoDate.nullish(),
  expiresAt: isoDate.nullish(),
  serials: z.array(z.string().trim().min(1).max(120)).max(1000).optional(),
});

export const inwardReceiptCreate = z.object({
  date: isoDate.optional(),
  comment: z.string().max(5000).optional(),
  lines: z.array(inwardReceiptLine).min(1).max(500),
});

/** Порция резерва: строка заказа и (необязательно) конкретная партия или серийный номер */
export const inwardReservePortion = z.object({
  lineId: uuid,
  qty: positive().optional(),
  batchId: uuid.nullish(),
  serialId: uuid.nullish(),
});

export const inwardReserveCreate = z.object({
  date: isoDate.optional(),
  /** Явные партии/номера; без них весь остаток к резерву раскладывается по FEFO */
  portions: z.array(inwardReservePortion).max(5000).optional(),
});

export const inwardReserveRelease = z.object({
  date: isoDate.optional(),
  lineIds: z.array(uuid).max(500).optional(),
  portions: z.array(inwardReservePortion).max(5000).optional(),
  all: z.boolean().optional(),
});

/** Строка списания или возврата: количество, при необходимости конкретная партия/номер */
export const inwardStockLine = z.object({
  lineId: uuid,
  qty: positive(),
  batchId: uuid.nullish(),
  serialId: uuid.nullish(),
});

export const inwardConsumeCreate = z.object({
  date: isoDate.optional(),
  comment: z.string().max(5000).optional(),
  lines: z.array(inwardStockLine).min(1).max(500),
});

export const inwardReturnCreate = z.object({
  date: isoDate.optional(),
  reason: z.enum(['unused', 'defect']),
  comment: z.string().max(5000).optional(),
  lines: z.array(inwardStockLine).min(1).max(500),
});

/** Сверка остатков и движений по давальцам и заказам */
export const inwardReportQuery = z.object({
  companyId: uuid.optional(),
  orderId: uuid.optional(),
  status: z.enum(INWARD_ORDER_STATUSES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(200).optional(),
  nonZero: queryBool.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Журнал движений давальческого сырья */
export const inwardMovementQuery = z.object({
  orderId: uuid.optional(),
  companyId: uuid.optional(),
  kind: z.enum(INWARD_MOVE_KINDS).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
  offset: z.coerce.number().int().min(0).default(0),
});
