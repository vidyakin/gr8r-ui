/* Схемы калькулятора сроков производства и графика закупок (от темпа шт/день, leadDays и MOQ). */
import { z } from 'zod';
import { decimal, isoDate, uuid } from './common';

export const scheduleCalcInput = z.object({
  itemId: uuid,
  qty: decimal.refine(v => Number(v) > 0, 'Quantity must be positive'),
  dailyRate: decimal.refine(v => Number(v) > 0, 'Daily rate must be positive'),
  startDate: isoDate,
  warehouseId: uuid.nullable().optional(),
  skipWeekends: z.boolean().default(true),
});

export type ScheduleCalcInput = z.infer<typeof scheduleCalcInput>;

export interface ScheduleCalcMaterialRow {
  productId: string;
  productName: string;
  sku: string | null;
  unitCode: string | null;
  supplierId: string | null;
  supplierName: string | null;
  perUnit: string;
  totalNeed: string;
  onHand: string;
  shortage: string;
  recommendedOrderQty: string;
  minOrderQty: string | null;
  orderMultiple: string | null;
  leadDays: number;
  safetyLeadDays: number;
  depletionDate: string | null;
  orderByDate: string | null;
  earliestArrivalDate: string | null;
  delayDays: number;
  status: 'ok' | 'order_soon' | 'late';
}

export interface ScheduleCalcResult {
  itemId: string;
  itemName: string;
  qty: string;
  dailyRate: string;
  productionDays: number;
  today: string;
  desiredStartDate: string;
  desiredFinishDate: string;
  actualStartDate: string;
  actualFinishDate: string;
  delayDays: number;
  materials: ScheduleCalcMaterialRow[];
  summary: {
    totalMaterials: number;
    toOrderCount: number;
    lateCount: number;
  };
}
