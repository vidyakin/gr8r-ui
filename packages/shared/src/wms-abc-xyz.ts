/* Чистый расчёт ABC/XYZ-анализа для адресного хранения (задача 1218). */
import { dec, div, fmt, mul } from './decimal';

export const WMS_ZONE_KINDS = ['receiving', 'storage', 'picking', 'shipping', 'quarantine', 'cold', 'bulk'] as const;
export type WmsZoneKind = (typeof WMS_ZONE_KINDS)[number];

export const WMS_BIN_TYPES = ['shelf', 'pallet', 'floor', 'cell', 'dock'] as const;
export type WmsBinType = (typeof WMS_BIN_TYPES)[number];

export const WMS_PUTAWAY_STRATEGIES = ['empty_first', 'consolidate', 'nearest_exit', 'max_capacity'] as const;
export type WmsPutawayStrategy = (typeof WMS_PUTAWAY_STRATEGIES)[number];

export const ABC_CLASSES = ['A', 'B', 'C'] as const;
export type AbcClass = (typeof ABC_CLASSES)[number];

export const XYZ_CLASSES = ['X', 'Y', 'Z'] as const;
export type XyzClass = (typeof XYZ_CLASSES)[number];

export const ABC_XYZ_CODES = ['AX', 'AY', 'AZ', 'BX', 'BY', 'BZ', 'CX', 'CY', 'CZ'] as const;
export type AbcXyzCode = (typeof ABC_XYZ_CODES)[number];

export type AbcXyzBasis = 'amount' | 'qty';

/** Порог веса единицы товара (кг), при котором CZ/CX рекомендуется в зону bulk */
export const DEFAULT_BULK_WEIGHT_KG = 25;

export interface AbcXyzInputItem {
  productId: string;
  productName: string;
  sku?: string;
  unitCode?: string;
  /** Расход по периодам (равные окна времени; нули для пустых окон включены) */
  periodQtys: readonly (number | string)[];
  periodAmounts?: readonly (number | string)[];
  totalQty?: number | string;
  totalAmount?: number | string;
  /** Количество расходных событий/движений (если 1 или меньше — класс Z) */
  eventCount?: number;
  weightKg?: number | string | null;
  isBulk?: boolean;
}

export interface AbcXyzItemResult {
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  demandQty: string;
  demandAmount: string;
  abcClass: AbcClass;
  xyzClass: XyzClass;
  combinedClass: AbcXyzCode;
  /** Коэффициент вариации σ / μ */
  cv: string;
  sharePct: string;
  cumulativePct: string;
  recommendedZoneKind: WmsZoneKind;
  eventCount: number;
}

export interface AbcXyzMatrixCell {
  code: AbcXyzCode;
  abcClass: AbcClass;
  xyzClass: XyzClass;
  count: number;
  demandQty: string;
  demandAmount: string;
  recommendedZoneKind: WmsZoneKind;
}

export interface AbcXyzAnalysisResult {
  basis: AbcXyzBasis;
  items: AbcXyzItemResult[];
  matrix: Record<AbcXyzCode, AbcXyzMatrixCell>;
  totals: { count: number; demandQty: string; demandAmount: string };
}

/** Рекомендуемый вид зоны по классу ABC/XYZ и крупногабаритности/весу */
export function recommendZoneKind(
  abcClass: AbcClass,
  xyzClass: XyzClass,
  opts?: { weightKg?: number | string | null; isBulk?: boolean; bulkWeightThresholdKg?: number },
): WmsZoneKind {
  const code = `${abcClass}${xyzClass}` as AbcXyzCode;
  if (code === 'AX' || code === 'AY' || code === 'BX') return 'picking';
  if (code === 'CZ' || code === 'CX') {
    const threshold = opts?.bulkWeightThresholdKg ?? DEFAULT_BULK_WEIGHT_KG;
    const weight = opts?.weightKg == null ? 0 : Number(opts.weightKg);
    if (opts?.isBulk || (Number.isFinite(weight) && weight >= threshold)) return 'bulk';
  }
  return 'storage';
}

function classifyXyz(periodValues: readonly number[], eventCount: number): { xyzClass: XyzClass; cv: number } {
  if (eventCount <= 1 || periodValues.length <= 1) return { xyzClass: 'Z', cv: 0 };
  const mean = periodValues.reduce((sum, v) => sum + v, 0) / periodValues.length;
  if (mean <= 0) return { xyzClass: 'Z', cv: 0 };
  const variance = periodValues.reduce((sum, v) => sum + (v - mean) ** 2, 0) / periodValues.length;
  const cv = Math.sqrt(variance) / mean;
  const xyzClass: XyzClass = cv <= 0.1 + 1e-9 ? 'X' : cv <= 0.25 + 1e-9 ? 'Y' : 'Z';
  return { xyzClass, cv };
}

/**
 * Расчёт ABC/XYZ-анализа для размещения на складе:
 * - ABC по сумме или количеству с порогами 80 / 15 / 5 %
 * - XYZ по коэффициенту вариации CV = σ / μ по периодам (X ≤ 0.10, Y ≤ 0.25, Z > 0.25 или ≤ 1 события)
 */
export function computeAbcXyzAnalysis(
  items: readonly AbcXyzInputItem[],
  opts: { basis?: AbcXyzBasis; thresholds?: { a: number; b: number }; bulkWeightThresholdKg?: number } = {},
): AbcXyzAnalysisResult {
  const basis = opts.basis ?? 'amount';
  const thresholds = opts.thresholds ?? { a: 80, b: 15 };
  if (!Number.isFinite(thresholds.a) || !Number.isFinite(thresholds.b) || thresholds.a < 0 || thresholds.b < 0 || thresholds.a + thresholds.b > 100) {
    throw new RangeError('Invalid ABC thresholds');
  }

  const normalized = items.map(item => {
    const qtys = item.periodQtys.map(v => Math.max(0, Number(v) || 0));
    const amounts = (item.periodAmounts ?? []).map(v => Math.max(0, Number(v) || 0));
    const demandQtyNum = item.totalQty !== undefined ? Math.max(0, Number(item.totalQty) || 0) : qtys.reduce((s, v) => s + v, 0);
    const demandAmountNum = item.totalAmount !== undefined ? Math.max(0, Number(item.totalAmount) || 0) : amounts.reduce((s, v) => s + v, 0);
    const demandQty = fmt(dec(demandQtyNum.toFixed(3)), 3);
    const demandAmount = fmt(dec(demandAmountNum.toFixed(2)), 2);
    const eventCount = item.eventCount ?? qtys.filter(v => v > 0).length;
    const series = basis === 'amount' && amounts.length === qtys.length && amounts.some(v => v > 0) ? amounts : qtys;
    const { xyzClass, cv } = classifyXyz(series.length ? series : qtys, eventCount);
    const basisDec = dec(basis === 'amount' ? demandAmount : demandQty);
    return { item, demandQty, demandAmount, xyzClass, cv, eventCount, basisDec };
  });

  const sorted = [...normalized].sort((a, b) => {
    const diff = b.basisDec - a.basisDec;
    if (diff !== 0n) return diff > 0n ? 1 : -1;
    return a.item.productName.localeCompare(b.item.productName) || a.item.productId.localeCompare(b.item.productId);
  });

  const totalBasis = sorted.reduce((sum, row) => sum + (row.basisDec > 0n ? row.basisDec : 0n), 0n);
  let cumulative = 0n;

  const matrix = {} as Record<AbcXyzCode, AbcXyzMatrixCell>;
  for (const abc of ABC_CLASSES) {
    for (const xyz of XYZ_CLASSES) {
      const code = `${abc}${xyz}` as AbcXyzCode;
      matrix[code] = {
        code,
        abcClass: abc,
        xyzClass: xyz,
        count: 0,
        demandQty: '0.000',
        demandAmount: '0.00',
        recommendedZoneKind: recommendZoneKind(abc, xyz),
      };
    }
  }

  let totalQtyAcc = 0n;
  let totalAmtAcc = 0n;
  const matrixAcc = new Map<AbcXyzCode, { qty: bigint; amt: bigint }>();

  const resultItems: AbcXyzItemResult[] = sorted.map(row => {
    const val = row.basisDec > 0n ? row.basisDec : 0n;
    const before = cumulative;
    cumulative += val;
    const abcClass: AbcClass =
      val === 0n || totalBasis === 0n
        ? 'C'
        : before * dec('100') < totalBasis * dec(thresholds.a)
          ? 'A'
          : before * dec('100') < totalBasis * dec(thresholds.a + thresholds.b)
            ? 'B'
            : 'C';
    const combinedClass = `${abcClass}${row.xyzClass}` as AbcXyzCode;
    const percent = (n: bigint) => (totalBasis > 0n ? fmt(mul(div(n, totalBasis), dec('100')), 2) : '0.00');
    const recommended = recommendZoneKind(abcClass, row.xyzClass, {
      weightKg: row.item.weightKg,
      isBulk: row.item.isBulk,
      bulkWeightThresholdKg: opts.bulkWeightThresholdKg,
    });

    totalQtyAcc += dec(row.demandQty);
    totalAmtAcc += dec(row.demandAmount);
    matrix[combinedClass].count += 1;
    const prev = matrixAcc.get(combinedClass) ?? { qty: 0n, amt: 0n };
    matrixAcc.set(combinedClass, { qty: prev.qty + dec(row.demandQty), amt: prev.amt + dec(row.demandAmount) });

    return {
      productId: row.item.productId,
      productName: row.item.productName,
      sku: row.item.sku ?? '',
      unitCode: row.item.unitCode ?? '796',
      demandQty: row.demandQty,
      demandAmount: row.demandAmount,
      abcClass,
      xyzClass: row.xyzClass,
      combinedClass,
      cv: row.cv.toFixed(4),
      sharePct: percent(val),
      cumulativePct: percent(cumulative),
      recommendedZoneKind: recommended,
      eventCount: row.eventCount,
    };
  });

  for (const [code, acc] of matrixAcc) {
    matrix[code].demandQty = fmt(acc.qty, 3);
    matrix[code].demandAmount = fmt(acc.amt, 2);
  }

  return {
    basis,
    items: resultItems,
    matrix,
    totals: {
      count: resultItems.length,
      demandQty: fmt(totalQtyAcc, 3),
      demandAmount: fmt(totalAmtAcc, 2),
    },
  };
}
