/* Контракты и схемы конструктора OLAP-отчётов (docs/plans/2026-12-07-olap-analytics.md). */
import { z } from 'zod';

export const OLAP_CUBE_IDS = ['sales', 'finance', 'production'] as const;
export type OlapCubeId = (typeof OLAP_CUBE_IDS)[number];

export type OlapDimensionGroup = 'time' | 'entity' | 'doc';
export type OlapMeasureFormat = 'currency' | 'number' | 'percent';

export interface OlapDimensionMeta {
  key: string;
  group: OlapDimensionGroup;
}

export interface OlapMeasureMeta {
  key: string;
  format: OlapMeasureFormat;
  /** Метрика содержит себестоимость/прибыль — видна только admin и owner */
  costOnly?: boolean;
}

export interface OlapCubeMeta {
  id: OlapCubeId;
  dimensions: readonly OlapDimensionMeta[];
  measures: readonly OlapMeasureMeta[];
  defaultRows: readonly string[];
  defaultCols: readonly string[];
  defaultMeasures: readonly string[];
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const uuidStr = z.string().uuid();

export const olapQuerySchema = z.object({
  cube: z.enum(OLAP_CUBE_IDS).default('sales'),
  rows: z.array(z.string().min(1)).max(4).default(['category']),
  cols: z.array(z.string().min(1)).max(2).default(['period_month']),
  measures: z.array(z.string().min(1)).min(1).max(6).default(['revenue']),
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
  warehouseId: uuidStr.optional(),
  organizationId: uuidStr.optional(),
  departmentId: uuidStr.optional(),
  companyId: uuidStr.optional(),
  responsibleId: uuidStr.optional(),
  categoryId: uuidStr.optional(),
  /** Исключать внутригрупповые обороты (ВГО) в консолидированном отчёте (по умолчанию true) */
  consolidate: z.boolean().default(true),
  limit: z.number().int().min(10).max(5000).default(2000),
});

export type OlapQueryInput = z.infer<typeof olapQuerySchema>;

export interface OlapDataRow {
  dims: Record<string, string>;
  dimIds: Record<string, string>;
  values: Record<string, number | null>;
}

export interface OlapQueryResult {
  cube: OlapCubeId;
  rows: string[];
  cols: string[];
  measures: string[];
  items: OlapDataRow[];
  totals: Record<string, number | null>;
  truncated: boolean;
  rowCount: number;
}

export const olapDrilldownSchema = z.object({
  cube: z.enum(OLAP_CUBE_IDS),
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
  dims: z.record(z.string(), z.string()).default({}),
  limit: z.number().int().min(10).max(500).default(150),
});

export type OlapDrilldownInput = z.infer<typeof olapDrilldownSchema>;

export interface OlapDrilldownItem {
  documentId: string;
  number: string;
  date: string;
  docType: string;
  title: string;
  subtitle: string;
  qty: number | null;
  amount: number | null;
  cost: number | null;
}

export interface OlapDrilldownResult {
  cube: OlapCubeId;
  items: OlapDrilldownItem[];
  truncated: boolean;
}
