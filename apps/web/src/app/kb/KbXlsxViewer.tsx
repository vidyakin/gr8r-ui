/* Встроенный просмотрщик XLSX/XLS/CSV на xlsx с ленивым импортом, вкладками листов и объединением ячеек */
import * as React from 'react';
import type { Range, WorkBook, WorkSheet } from 'xlsx';
import { CircleAlert, Download, Loader2 } from 'lucide-react';
import { Button, EmptyState } from '@/components/ui';

export interface KbXlsxViewerProps {
  fileUrl: string;
  downloadUrl: string;
}

const MAX_ROWS = 2000;

interface MergeInfo {
  colSpan: number;
  rowSpan: number;
}

interface ParsedSheet {
  colCount: number;
  totalRows: number;
  displayRows: number;
  truncated: boolean;
  rows: { rowIdx: number; cells: { colIdx: number; text: string; merge?: MergeInfo }[] }[];
}

function colLetters(index: number): string {
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode((n % 26) + 65) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

function parseSheet(XLSX: typeof import('xlsx'), sheet: WorkSheet): ParsedSheet {
  const ref = sheet['!ref'];
  if (!ref) return { colCount: 0, totalRows: 0, displayRows: 0, truncated: false, rows: [] };

  const range: Range = XLSX.utils.decode_range(ref);
  const totalRows = range.e.r - range.s.r + 1;
  const colCount = range.e.c - range.s.c + 1;
  const displayRows = Math.min(totalRows, MAX_ROWS);
  const truncated = totalRows > MAX_ROWS;

  const merges = sheet['!merges'] ?? [];
  const mergeStart = new Map<string, MergeInfo>();
  const mergeCovered = new Set<string>();

  for (const m of merges) {
    if (m.s.r > range.s.r + displayRows - 1) continue;
    const rowSpan = Math.min(m.e.r, range.s.r + displayRows - 1) - m.s.r + 1;
    const colSpan = m.e.c - m.s.c + 1;
    if (rowSpan > 1 || colSpan > 1) {
      mergeStart.set(`${m.s.r}:${m.s.c}`, { rowSpan, colSpan });
      for (let r = m.s.r; r <= Math.min(m.e.r, range.s.r + displayRows - 1); r += 1) {
        for (let c = m.s.c; c <= m.e.c; c += 1) {
          if (r !== m.s.r || c !== m.s.c) mergeCovered.add(`${r}:${c}`);
        }
      }
    }
  }

  const rows: ParsedSheet['rows'] = [];
  for (let r = range.s.r; r < range.s.r + displayRows; r += 1) {
    const cells: ParsedSheet['rows'][number]['cells'] = [];
    for (let c = range.s.c; c <= range.e.c; c += 1) {
      const key = `${r}:${c}`;
      if (mergeCovered.has(key)) continue;
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = sheet[addr];
      const text = cell ? XLSX.utils.format_cell(cell) : '';
      cells.push({ colIdx: c - range.s.c, text, merge: mergeStart.get(key) });
    }
    rows.push({ rowIdx: r + 1, cells });
  }

  return { colCount, totalRows, displayRows, truncated, rows };
}

export function KbXlsxViewer({ fileUrl, downloadUrl }: KbXlsxViewerProps) {
  const [xlsxMod, setXlsxMod] = React.useState<typeof import('xlsx') | null>(null);
  const [workbook, setWorkbook] = React.useState<WorkBook | null>(null);
  const [activeSheet, setActiveSheet] = React.useState<string>('');
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    setWorkbook(null);

    void (async () => {
      const res = await fetch(fileUrl, { credentials: 'include' });
      if (!res.ok) throw new Error(`Ошибка загрузки таблицы (${res.status})`);
      const buf = await res.arrayBuffer();
      if (!active) return;
      const XLSX = await import('xlsx');
      if (!active) return;
      const wb = XLSX.read(buf, { type: 'array' });
      setXlsxMod(() => XLSX);
      setWorkbook(wb);
      setActiveSheet(wb.SheetNames[0] ?? '');
      setLoading(false);
    })().catch(err => {
      if (!active) return;
      setError(err instanceof Error ? err.message : 'Не удалось открыть таблицу');
      setLoading(false);
    });

    return () => {
      active = false;
    };
  }, [fileUrl]);

  const parsed = React.useMemo(() => {
    if (!xlsxMod || !workbook || !activeSheet) return null;
    const sheet = workbook.Sheets[activeSheet];
    if (!sheet) return null;
    return parseSheet(xlsxMod, sheet);
  }, [xlsxMod, workbook, activeSheet]);

  return (
    <div className="kb-doc-wrap">
      <div className="kb-pdf-bar">
        <div className="row" style={{ gap: 4, flexWrap: 'wrap', flex: '1 1 auto', minWidth: 0 }}>
          {workbook?.SheetNames.map(name => (
            <Button key={name} variant={name === activeSheet ? 'primary' : 'ghost'} size="sm" onClick={() => setActiveSheet(name)}>
              {name}
            </Button>
          ))}
        </div>

        <div className="row" style={{ gap: 10 }}>
          {parsed && (
            <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-3)' }}>
              {parsed.totalRows} строк × {parsed.colCount} колонок
            </span>
          )}
          <Button asChild variant="secondary" size="sm">
            <a href={downloadUrl} download>
              <Download size={14} />
              Скачать
            </a>
          </Button>
        </div>
      </div>

      {loading && (
        <div className="kb-pdf-stage">
          <div className="kb-pdf-status">
            <Loader2 size={20} className="animate-spin" />
            <span>Загрузка таблицы...</span>
          </div>
        </div>
      )}

      {error && !loading && (
        <div className="kb-pdf-stage">
          <EmptyState
            icon={<CircleAlert size={20} />}
            error
            title="Не удалось открыть таблицу"
            action={
              <Button asChild variant="primary" size="sm">
                <a href={downloadUrl} download>
                  <Download size={14} />
                  Скачать
                </a>
              </Button>
            }
          >
            {error}
          </EmptyState>
        </div>
      )}

      {!loading && !error && parsed && (
        <div className="kb-xlsx-stage">
          {parsed.truncated && (
            <div className="kb-xlsx-notice">
              Показаны первые {MAX_ROWS} из {parsed.totalRows} строк. Для просмотра всех данных скачайте файл.
            </div>
          )}
          {parsed.rows.length === 0 ? (
            <div style={{ padding: 24, color: 'var(--text-3)', fontSize: 'var(--fs-sm)' }}>Лист пуст.</div>
          ) : (
            <table className="kb-xlsx-table">
              <thead>
                <tr>
                  <th className="kb-xlsx-corner" />
                  {Array.from({ length: parsed.colCount }, (_, c) => (
                    <th key={c}>{colLetters(c)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {parsed.rows.map(r => (
                  <tr key={r.rowIdx}>
                    <th className="kb-xlsx-row-num">{r.rowIdx}</th>
                    {r.cells.map(cell => (
                      <td key={cell.colIdx} colSpan={cell.merge?.colSpan} rowSpan={cell.merge?.rowSpan}>
                        {cell.text}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
