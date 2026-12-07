/* Построение 2D-сводной матрицы (иерархия строк × колонки × метрики) из плоского ответа OLAP API. */
import type { OlapMeasureFormat, OlapQueryResult } from '@erp/shared';
import { OLAP_ENUM_LABELS } from './data';

export interface PivotCol {
  key: string;
  label: string;
  dimFilters: Record<string, string>;
}

export interface PivotNode {
  key: string;
  label: string;
  pathLabel: string;
  depth: number;
  dimFilters: Record<string, string>;
  children: PivotNode[];
  /** colKey -> measureKey -> value */
  cells: Record<string, Record<string, number | null>>;
  /** Итог по строке (по всем колонкам): measureKey -> value */
  rowTotals: Record<string, number | null>;
}

export interface PivotMatrix {
  cols: PivotCol[];
  roots: PivotNode[];
  /** colKey -> measureKey -> value */
  colTotals: Record<string, Record<string, number | null>>;
  grandTotals: Record<string, number | null>;
}

const ALL_COL = '__all__';

const MONTHS_SHORT = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];

export function formatDimLabel(dimKey: string, raw: string): string {
  if (!raw) return '—';
  if (dimKey === 'period_month') {
    const m = /^(\d{4})-(\d{2})$/.exec(raw);
    if (m) {
      const idx = Number(m[2]) - 1;
      if (idx >= 0 && idx < 12) return `${MONTHS_SHORT[idx]} ${m[1]}`;
    }
  }
  if (dimKey === 'period_quarter') {
    const q = /^(\d{4})-Q([1-4])$/.exec(raw);
    if (q) return `${q[2]} кв. ${q[1]}`;
  }
  if (dimKey === 'period_day') {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
    if (d) return `${d[3]}.${d[2]}.${d[1]}`;
  }
  const map = OLAP_ENUM_LABELS[dimKey];
  if (map) return map[raw] ?? raw;
  return raw;
}

function addInto(target: Record<string, number | null>, values: Record<string, number | null>, measures: string[]) {
  for (const m of measures) {
    const v = values[m];
    if (v === null || v === undefined) continue;
    target[m] = (target[m] ?? 0) + v;
  }
}

function finalizeDerived(bucket: Record<string, number | null>, measures: string[]) {
  if (measures.includes('margin_pct')) {
    const rev = bucket.revenue ?? 0;
    const prof = bucket.gross_profit ?? (rev - (bucket.cogs ?? 0));
    bucket.margin_pct = rev === 0 ? null : Math.round((prof / rev) * 10000) / 100;
  }
  if (measures.includes('avg_check')) {
    const rev = bucket.revenue ?? 0;
    const cnt = bucket.doc_count ?? 0;
    bucket.avg_check = cnt === 0 ? null : Math.round((rev / cnt) * 100) / 100;
  }
  if (measures.includes('defect_pct') && bucket.qty !== undefined && bucket.defect_qty !== undefined) {
    const q = bucket.qty ?? 0;
    const d = bucket.defect_qty ?? 0;
    bucket.defect_pct = q === 0 ? null : Math.round((d / q) * 10000) / 100;
  }
  if (measures.includes('unit_cost') && bucket.good_qty !== undefined && bucket.total_cost !== undefined) {
    const g = bucket.good_qty ?? 0;
    const c = bucket.total_cost ?? 0;
    bucket.unit_cost = g === 0 ? null : Math.round((c / g) * 100) / 100;
  }
}

export function buildPivotMatrix(res: OlapQueryResult): PivotMatrix {
  const { rows, cols, measures, items } = res;
  const colMap = new Map<string, PivotCol>();
  const colTotals: Record<string, Record<string, number | null>> = {};

  if (!cols.length) {
    colMap.set(ALL_COL, { key: ALL_COL, label: '', dimFilters: {} });
    colTotals[ALL_COL] = {};
  }

  const rootMap = new Map<string, PivotNode>();
  const ensureNode = (
    map: Map<string, PivotNode>,
    key: string,
    label: string,
    pathLabel: string,
    depth: number,
    dimFilters: Record<string, string>,
  ): PivotNode => {
    let node = map.get(key);
    if (!node) {
      node = { key, label, pathLabel, depth, dimFilters, children: [], cells: {}, rowTotals: {} };
      map.set(key, node);
    }
    return node;
  };
  const childMaps = new WeakMap<PivotNode, Map<string, PivotNode>>();

  for (const item of items) {
    const colKey = cols.length ? cols.map(c => item.dimIds[c] || '').join('│') : ALL_COL;
    if (!colMap.has(colKey)) {
      const colLabel = cols.map(c => formatDimLabel(c, item.dims[c] ?? '')).join(' / ');
      const colFilters: Record<string, string> = {};
      for (const c of cols) colFilters[c] = item.dimIds[c] ?? '';
      colMap.set(colKey, { key: colKey, label: colLabel, dimFilters: colFilters });
      colTotals[colKey] = {};
    }
    addInto(colTotals[colKey]!, item.values, measures);

    if (!rows.length) {
      const n = ensureNode(rootMap, '__total__', 'Итого', 'Итого', 0, {});
      n.cells[colKey] ??= {};
      addInto(n.cells[colKey]!, item.values, measures);
      addInto(n.rowTotals, item.values, measures);
      continue;
    }

    let currentMap = rootMap;
    let path = '';
    let pathLabel = '';
    const rowFilters: Record<string, string> = {};
    for (let depth = 0; depth < rows.length; depth++) {
      const dim = rows[depth]!;
      const idPart = item.dimIds[dim] || 'empty';
      path = path ? `${path}│${idPart}` : idPart;
      const label = formatDimLabel(dim, item.dims[dim] ?? '');
      pathLabel = pathLabel ? `${pathLabel} → ${label}` : label;
      rowFilters[dim] = item.dimIds[dim] ?? '';
      const node = ensureNode(currentMap, path, label, pathLabel, depth, { ...rowFilters });
      node.cells[colKey] ??= {};
      addInto(node.cells[colKey]!, item.values, measures);
      addInto(node.rowTotals, item.values, measures);

      if (depth < rows.length - 1) {
        let nextMap = childMaps.get(node);
        if (!nextMap) {
          nextMap = new Map<string, PivotNode>();
          childMaps.set(node, nextMap);
        }
        currentMap = nextMap;
      }
    }
  }

  const primary = measures[0] ?? 'revenue';
  const finalizeTree = (map: Map<string, PivotNode>): PivotNode[] => {
    const list = [...map.values()];
    for (const n of list) {
      const cMap = childMaps.get(n);
      if (cMap) n.children = finalizeTree(cMap);
      for (const ck of Object.keys(n.cells)) finalizeDerived(n.cells[ck]!, measures);
      finalizeDerived(n.rowTotals, measures);
    }
    list.sort((a, b) => (b.rowTotals[primary] ?? -Infinity) - (a.rowTotals[primary] ?? -Infinity));
    return list;
  };

  for (const ck of Object.keys(colTotals)) finalizeDerived(colTotals[ck]!, measures);
  const sortedCols = [...colMap.values()].sort((a, b) => a.key.localeCompare(b.key));
  return { cols: sortedCols, roots: finalizeTree(rootMap), colTotals, grandTotals: res.totals };
}

const numFmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const curFmt = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 0, maximumFractionDigits: 2 });

export function formatOlapValue(v: number | null | undefined, format: OlapMeasureFormat): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—';
  if (format === 'percent') return `${numFmt.format(v)} %`;
  if (format === 'currency') return `${curFmt.format(v)} ₽`;
  return numFmt.format(v);
}
