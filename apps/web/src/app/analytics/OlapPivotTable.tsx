import * as React from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { OlapMeasureFormat, OlapMeasureMeta, OlapQueryResult } from '@erp/shared';
import { OLAP_DIM_LABELS, OLAP_MEASURE_LABELS } from './data';
import { buildPivotMatrix, formatOlapValue, type PivotNode } from './pivot';

export interface CellClickInfo {
  title: string;
  dims: Record<string, string>;
}

interface Props {
  result: OlapQueryResult;
  measureMeta: readonly OlapMeasureMeta[];
  loading?: boolean;
  onCellClick?: (info: CellClickInfo) => void;
}

export function OlapPivotTable({ result, measureMeta, loading, onCellClick }: Props) {
  const matrix = React.useMemo(() => buildPivotMatrix(result), [result]);
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());
  const fmtOf = React.useMemo(() => {
    const m = new Map<string, OlapMeasureFormat>();
    for (const item of measureMeta) m.set(item.key, item.format);
    return m;
  }, [measureMeta]);

  const toggle = (key: string) =>
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const hasCols = result.cols.length > 0;
  const rowHeader = result.rows.length ? (
    <div className="flex flex-col gap-0.5 leading-snug">
      {result.rows.map((r, idx) => (
        <span
          key={r}
          style={{ paddingLeft: idx * 14 }}
          className={idx === 0 ? 'font-semibold text-foreground' : 'font-normal text-muted-foreground'}
        >
          {OLAP_DIM_LABELS[r] ?? r}
        </span>
      ))}
    </div>
  ) : (
    <span>Показатели</span>
  );

  const renderRows = (nodes: PivotNode[]): React.ReactNode[] => {
    const out: React.ReactNode[] = [];
    for (const node of nodes) {
      const hasChildren = node.children.length > 0;
      const isClosed = collapsed.has(node.key);
      out.push(
        <tr key={node.key} className="border-b border-border/60 hover:bg-muted/40 transition-colors">
          <td
            className="sticky left-0 z-10 bg-background px-3 py-1.5 font-medium whitespace-nowrap border-r border-border/60"
            style={{ paddingLeft: 12 + node.depth * 18 }}
          >
            <div className="flex items-center gap-1.5">
              {hasChildren ? (
                <button type="button" onClick={() => toggle(node.key)} className="text-muted-foreground hover:text-foreground">
                  {isClosed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                </button>
              ) : (
                <span className="inline-block w-3.5" />
              )}
              <span className={node.depth === 0 && hasChildren ? 'font-semibold' : ''}>{node.label}</span>
            </div>
          </td>
          {matrix.cols.map(col =>
            result.measures.map(m => {
              const val = node.cells[col.key]?.[m] ?? null;
              const neg = typeof val === 'number' && val < 0;
              const clickable = Boolean(onCellClick && val !== null);
              return (
                <td
                  key={`${col.key}::${m}`}
                  onClick={
                    clickable
                      ? () =>
                          onCellClick!({
                            title: col.label ? `${node.pathLabel} · ${col.label}` : node.pathLabel,
                            dims: { ...node.dimFilters, ...col.dimFilters },
                          })
                      : undefined
                  }
                  title={clickable ? 'Нажмите для расшифровки по документам' : undefined}
                  className={`px-3 py-1.5 text-right tabular-nums whitespace-nowrap ${neg ? 'text-destructive' : ''} ${
                    clickable ? 'cursor-pointer hover:bg-primary/10 hover:underline' : ''
                  }`}
                >
                  {formatOlapValue(val, fmtOf.get(m) ?? 'number')}
                </td>
              );
            }),
          )}
          {hasCols &&
            result.measures.map(m => {
              const val = node.rowTotals[m];
              const clickable = Boolean(onCellClick && val !== null && val !== undefined);
              return (
                <td
                  key={`tot::${m}`}
                  onClick={clickable ? () => onCellClick!({ title: `${node.pathLabel} · Итого`, dims: { ...node.dimFilters } }) : undefined}
                  title={clickable ? 'Нажмите для расшифровки по документам' : undefined}
                  className={`px-3 py-1.5 text-right tabular-nums whitespace-nowrap font-medium bg-muted/20 border-l border-border/60 ${
                    clickable ? 'cursor-pointer hover:bg-primary/10 hover:underline' : ''
                  }`}
                >
                  {formatOlapValue(val, fmtOf.get(m) ?? 'number')}
                </td>
              );
            })}
        </tr>,
      );
      if (hasChildren && !isClosed) out.push(...renderRows(node.children));
    }
    return out;
  };

  if (!result.items.length) {
    return (
      <div className="rounded-lg border border-border bg-card p-10 text-center text-sm text-muted-foreground">
        Нет данных за выбранный период или по заданным фильтрам.
      </div>
    );
  }

  return (
    <div className={`rounded-lg border border-border bg-card overflow-x-auto ${loading ? 'opacity-60' : ''}`}>
      <table className="w-full border-collapse text-xs">
        <thead className="bg-muted/50 text-muted-foreground">
          {hasCols && (
            <tr className="border-b border-border">
              <th rowSpan={2} className="sticky left-0 z-20 bg-muted/80 px-3 py-2 text-left font-medium border-r border-border align-bottom">
                {rowHeader}
              </th>
              {matrix.cols.map(col => (
                <th key={col.key} colSpan={result.measures.length} className="px-3 py-1.5 text-center font-semibold border-r border-border/60 whitespace-nowrap">
                  {col.label || '—'}
                </th>
              ))}
              <th colSpan={result.measures.length} className="px-3 py-1.5 text-center font-semibold bg-muted/70 border-l border-border">
                Итого
              </th>
            </tr>
          )}
          <tr className="border-b border-border">
            {!hasCols && (
              <th className="sticky left-0 z-20 bg-muted/80 px-3 py-2 text-left font-medium border-r border-border align-bottom">
                {rowHeader}
              </th>
            )}
            {matrix.cols.map(col =>
              result.measures.map(m => (
                <th key={`${col.key}::${m}`} className="px-3 py-1.5 text-right font-medium whitespace-nowrap">
                  {OLAP_MEASURE_LABELS[m] ?? m}
                </th>
              )),
            )}
            {hasCols &&
              result.measures.map(m => (
                <th key={`tot-h::${m}`} className="px-3 py-1.5 text-right font-medium bg-muted/70 border-l border-border whitespace-nowrap">
                  {OLAP_MEASURE_LABELS[m] ?? m}
                </th>
              ))}
          </tr>
        </thead>
        <tbody>{renderRows(matrix.roots)}</tbody>
        <tfoot>
          <tr className="border-t-2 border-border bg-muted/40 font-semibold">
            <td className="sticky left-0 z-10 bg-muted/60 px-3 py-2 border-r border-border">Итого</td>
            {matrix.cols.map(col =>
              result.measures.map(m => (
                <td key={`ft::${col.key}::${m}`} className="px-3 py-2 text-right tabular-nums whitespace-nowrap">
                  {formatOlapValue(matrix.colTotals[col.key]?.[m], fmtOf.get(m) ?? 'number')}
                </td>
              )),
            )}
            {hasCols &&
              result.measures.map(m => (
                <td key={`gt::${m}`} className="px-3 py-2 text-right tabular-nums whitespace-nowrap border-l border-border bg-muted/60">
                  {formatOlapValue(matrix.grandTotals[m], fmtOf.get(m) ?? 'number')}
                </td>
              ))}
          </tr>
        </tfoot>
      </table>
      {result.truncated && (
        <div className="px-3 py-2 text-xs text-muted-foreground border-t border-border bg-muted/20">
          Показаны первые {result.rowCount} строк. Сузьте период или фильтры, либо выгрузите полный отчёт в Excel.
        </div>
      )}
    </div>
  );
}
