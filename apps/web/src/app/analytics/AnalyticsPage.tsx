import * as React from 'react';
import { ArrowLeftRight, ChartNoAxesCombined, ChevronLeft, ChevronRight, Download, Plus, X } from 'lucide-react';
import type { OlapCubeId, OlapQueryInput } from '@erp/shared';
import { Button, Switch, toast } from '@/components/ui';
import { PeriodInput } from '@/components/erp/period-input';
import { useInventorySettings } from '../docs/data';
import { useWsId } from '../meta/data';
import {
  CUBE_PRESETS,
  downloadOlapXlsx,
  OLAP_CUBE_LABELS,
  OLAP_DIM_LABELS,
  OLAP_MEASURE_LABELS,
  useOlapCubes,
  useOlapQuery,
  type OlapPreset,
} from './data';
import { OlapDrilldownDialog, type DrilldownTarget } from './OlapDrilldownDialog';
import { OlapPivotTable } from './OlapPivotTable';

function defaultDateRange(): { dateFrom: string; dateTo: string } {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return { dateFrom: `${y}-01-01`, dateTo: `${y}-${m}-${d}` };
}

export function AnalyticsPage() {
  const ws = useWsId();
  const invSettings = useInventorySettings();
  const cubesQ = useOlapCubes();
  const cubes = cubesQ.data?.items ?? [];
  const [cubeId, setCubeId] = React.useState<OlapCubeId>('sales');
  const cube = cubes.find(c => c.id === cubeId) ?? cubes[0];
  const initialRange = React.useMemo(defaultDateRange, []);

  const [rows, setRows] = React.useState<string[]>(['category', 'product']);
  const [cols, setCols] = React.useState<string[]>(['period_month']);
  const [measures, setMeasures] = React.useState<string[]>(['revenue']);
  const [dateFrom, setDateFrom] = React.useState(initialRange.dateFrom);
  const [dateTo, setDateTo] = React.useState(initialRange.dateTo);
  const [consolidate, setConsolidate] = React.useState(true);
  const [exporting, setExporting] = React.useState(false);
  const [drillTarget, setDrillTarget] = React.useState<DrilldownTarget | null>(null);

  const selectCube = (nextId: OlapCubeId) => {
    setCubeId(nextId);
    const meta = cubes.find(c => c.id === nextId);
    if (meta) {
      setRows([...meta.defaultRows]);
      setCols([...meta.defaultCols]);
      setMeasures(meta.defaultMeasures.length ? [...meta.defaultMeasures] : [meta.measures[0]?.key ?? 'revenue']);
    }
  };

  const availableMeasures = React.useMemo(() => new Set(cube?.measures.map(m => m.key) ?? []), [cube]);
  const activeMeasures = React.useMemo(
    () => (cube ? measures.filter(m => availableMeasures.has(m)) : measures),
    [cube, measures, availableMeasures],
  );
  const fallbackMeasure = cube?.measures[0]?.key ?? 'revenue';
  const safeMeasures = activeMeasures.length ? activeMeasures : [fallbackMeasure];

  const queryInput: OlapQueryInput = React.useMemo(
    () => ({
      cube: cubeId,
      rows,
      cols,
      measures: safeMeasures,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
      consolidate,
      limit: 2000,
    }),
    [cubeId, rows, cols, safeMeasures, dateFrom, dateTo, consolidate],
  );

  const queryQ = useOlapQuery(queryInput, !!cube);

  const unusedDims = React.useMemo(
    () => (cube?.dimensions ?? []).filter(d => !rows.includes(d.key) && !cols.includes(d.key)),
    [cube, rows, cols],
  );

  const applyPreset = (p: OlapPreset) => {
    setRows(p.rows);
    setCols(p.cols);
    const filtered = p.measures.filter(m => !cube || availableMeasures.has(m));
    setMeasures(filtered.length ? filtered : ['revenue']);
  };

  const swapAxes = () => {
    setRows(cols.slice(0, 4));
    setCols(rows.slice(0, 2));
  };

  const moveItem = (setter: React.Dispatch<React.SetStateAction<string[]>>, idx: number, dir: -1 | 1) => {
    setter(prev => {
      const nextIdx = idx + dir;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      [copy[idx], copy[nextIdx]] = [copy[nextIdx]!, copy[idx]!];
      return copy;
    });
  };

  const toggleMeasure = (key: string) => {
    setMeasures(prev => {
      if (prev.includes(key)) return prev.length > 1 ? prev.filter(k => k !== key) : prev;
      return prev.length < 6 ? [...prev, key] : prev;
    });
  };

  const handleExport = async () => {
    if (!ws) return;
    setExporting(true);
    try {
      await downloadOlapXlsx(ws, queryInput);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Ошибка выгрузки');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="p-5 space-y-4 max-w-[1600px] mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ChartNoAxesCombined size={20} className="text-primary" />
          <div>
            <h1 className="text-lg font-semibold leading-tight">Аналитика (OLAP)</h1>
            <p className="text-xs text-muted-foreground">
              Куб «{OLAP_CUBE_LABELS[cubeId]}» · меняйте строки, колонки и показатели на лету
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodInput
            size="sm"
            presets
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f);
              setDateTo(t);
            }}
          />
          {invSettings.data?.useIntercompany && (cubeId === 'sales' || cubeId === 'finance') && (
            <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground select-none cursor-pointer" title="Исключить внутригрупповые обороты (Intercompany) из сводного отчёта">
              <Switch checked={consolidate} onChange={e => setConsolidate(e.target.checked)} aria-label="Без ВГО (консолидация)" />
              <span>Без ВГО</span>
            </label>
          )}
          <Button size="sm" variant="secondary" onClick={swapAxes} title="Поменять строки и колонки местами">
            <ArrowLeftRight size={14} /> Транспонировать
          </Button>
          <Button size="sm" variant="secondary" onClick={handleExport} disabled={exporting || !queryQ.data?.items.length}>
            <Download size={14} /> Excel
          </Button>
        </div>
      </div>

      {/* Выбор куба и быстрые пресеты */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
          {cubes.map(c => {
            const on = c.id === cubeId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => selectCube(c.id)}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  on ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {OLAP_CUBE_LABELS[c.id]}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground mr-1">Варианты:</span>
          {(CUBE_PRESETS[cubeId] ?? [])
            .filter(p => !cube || [...p.rows, ...p.cols].every(k => cube.dimensions.some(d => d.key === k)))
            .map(p => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p)}
              className="rounded-full border border-border bg-card px-2.5 py-1 text-xs hover:bg-muted transition-colors"
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {/* Конструктор осей и метрик */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 rounded-lg border border-border bg-card p-3">
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Строки (до 4)</div>
          <div className="flex flex-wrap gap-1.5 min-h-[28px]">
            {rows.map((k, idx) => (
              <span key={k} className="inline-flex items-center gap-1 rounded-md bg-primary/10 text-primary px-1.5 py-0.5 text-xs font-medium">
                {rows.length > 1 && (
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveItem(setRows, idx, -1)}
                    title="Выше в иерархии"
                    className="disabled:opacity-30 hover:text-primary/80"
                  >
                    <ChevronLeft size={12} />
                  </button>
                )}
                <span>{OLAP_DIM_LABELS[k] ?? k}</span>
                {rows.length > 1 && (
                  <button
                    type="button"
                    disabled={idx === rows.length - 1}
                    onClick={() => moveItem(setRows, idx, 1)}
                    title="Ниже в иерархии"
                    className="disabled:opacity-30 hover:text-primary/80"
                  >
                    <ChevronRight size={12} />
                  </button>
                )}
                <button type="button" onClick={() => setRows(r => r.filter(x => x !== k))} title="Убрать">
                  <X size={12} />
                </button>
              </span>
            ))}
            {rows.length < 4 && unusedDims.length > 0 && (
              <select
                value=""
                onChange={e => e.target.value && setRows(r => [...r, e.target.value])}
                className="h-6 rounded-md border border-dashed border-border bg-background px-1.5 text-xs text-muted-foreground"
              >
                <option value="">+ разрез</option>
                {unusedDims.map(d => <option key={d.key} value={d.key}>{OLAP_DIM_LABELS[d.key] ?? d.key}</option>)}
              </select>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Колонки (до 2)</div>
          <div className="flex flex-wrap gap-1.5 min-h-[28px]">
            {cols.map((k, idx) => (
              <span key={k} className="inline-flex items-center gap-1 rounded-md bg-secondary text-secondary-foreground px-1.5 py-0.5 text-xs font-medium">
                {cols.length > 1 && (
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => moveItem(setCols, idx, -1)}
                    title="Левее"
                    className="disabled:opacity-30 hover:opacity-75"
                  >
                    <ChevronLeft size={12} />
                  </button>
                )}
                <span>{OLAP_DIM_LABELS[k] ?? k}</span>
                {cols.length > 1 && (
                  <button
                    type="button"
                    disabled={idx === cols.length - 1}
                    onClick={() => moveItem(setCols, idx, 1)}
                    title="Правее"
                    className="disabled:opacity-30 hover:opacity-75"
                  >
                    <ChevronRight size={12} />
                  </button>
                )}
                <button type="button" onClick={() => setCols(c => c.filter(x => x !== k))} title="Убрать">
                  <X size={12} />
                </button>
              </span>
            ))}
            {cols.length < 2 && unusedDims.length > 0 && (
              <select
                value=""
                onChange={e => e.target.value && setCols(c => [...c, e.target.value])}
                className="h-6 rounded-md border border-dashed border-border bg-background px-1.5 text-xs text-muted-foreground"
              >
                <option value="">+ разрез</option>
                {unusedDims.map(d => <option key={d.key} value={d.key}>{OLAP_DIM_LABELS[d.key] ?? d.key}</option>)}
              </select>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Показатели</div>
          <div className="flex flex-wrap gap-1.5">
            {(cube?.measures ?? []).map(m => {
              const on = safeMeasures.includes(m.key);
              return (
                <button
                  key={m.key}
                  type="button"
                  onClick={() => toggleMeasure(m.key)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs border transition-colors ${
                    on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {!on && <Plus size={11} />}
                  {OLAP_MEASURE_LABELS[m.key] ?? m.key}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Таблица */}
      {queryQ.isError && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/5 p-4 text-xs text-destructive">
          Не удалось загрузить отчёт: {queryQ.error instanceof Error ? queryQ.error.message : 'ошибка запроса'}
        </div>
      )}
      {queryQ.data && cube && (
        <OlapPivotTable
          result={queryQ.data}
          measureMeta={cube.measures}
          loading={queryQ.isFetching}
          onCellClick={info =>
            setDrillTarget({
              title: info.title,
              input: {
                cube: cubeId,
                dateFrom: dateFrom || undefined,
                dateTo: dateTo || undefined,
                dims: info.dims,
                limit: 150,
              },
            })
          }
        />
      )}
      <OlapDrilldownDialog target={drillTarget} onClose={() => setDrillTarget(null)} />
    </div>
  );
}
