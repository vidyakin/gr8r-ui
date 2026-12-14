import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { catalogKey } from '../catalog/data';
import { apiFor, errorMessage, ok } from '../data/api';
import { ProductPicker } from '../docs/pickers';

type PickedProduct = { id: string; label: string } | null;

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function GtinImport({ ws, readOnly }: { ws: string; readOnly: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [file, setFile] = React.useState<File | null>(null);
  const [picked, setPicked] = React.useState<Record<number, PickedProduct>>({});
  const api = apiFor(ws).marking.products['import-gtin'];

  const preview = useMutation({
    mutationFn: async (next: File) => {
      if (next.size > 5_000_000) throw new Error('Файл слишком большой (максимум 5 МБ).');
      return ok(api.preview.$post({ json: { fileName: next.name, data: await fileToBase64(next) } }));
    },
    onSuccess: () => setPicked({}),
  });

  const apply = useMutation({
    mutationFn: (items: { productId: string; gtin: string }[]) => ok(api.apply.$post({ json: { items } })),
    onSuccess: async res => {
      await qc.invalidateQueries({ queryKey: catalogKey(ws) });
      preview.reset();
      setPicked({});
      setFile(null);
      toast(t('marking.importResult', { count: fmtNumber(res.updated) }));
    },
  });

  const rows = preview.data?.rows ?? [];
  const selectionOf = (row: (typeof rows)[number]): PickedProduct => {
    if (Object.prototype.hasOwnProperty.call(picked, row.row)) return picked[row.row]!;
    return row.productId ? { id: row.productId, label: row.productSku ? `${row.productName} (${row.productSku})` : (row.productName ?? '') } : null;
  };
  const readyItems = rows.flatMap(row => {
    const sel = row.gtin ? selectionOf(row) : null;
    return sel && row.gtin ? [{ productId: sel.id, gtin: row.gtin }] : [];
  });
  const busy = preview.isPending || apply.isPending;
  const err = preview.error ?? apply.error;

  return (
    <div className="sblock boxed grid grid-cols-1 gap-3 min-w-0">
      <h2>{t('marking.importTitle')}</h2>
      <Field label={t('marking.csvFile')} hint={t('marking.csvHint')}>
        {p => (
          <Input
            {...p}
            type="file"
            accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
            disabled={readOnly || busy}
            onChange={e => {
              const next = e.target.files?.[0] ?? null;
              apply.reset();
              preview.reset();
              setPicked({});
              setFile(next);
              if (next) preview.mutate(next);
            }}
          />
        )}
      </Field>
      {preview.isPending && <p className="muted text-sm">Читаем файл и подбираем товары…</p>}
      {err && <Alert tone="danger">{errorMessage(err)}</Alert>}
      {apply.data && <Alert tone="info">{t('marking.importResult', { count: fmtNumber(apply.data.updated) })}</Alert>}

      {preview.data && (
        <div className="grid gap-3 min-w-0">
          <div className="flex flex-wrap gap-1.5">
            <Badge>Строк: {fmtNumber(preview.data.total)}</Badge>
            <Badge>Готово к записи: {fmtNumber(readyItems.length)}</Badge>
            {preview.data.unmatched > 0 && <Badge>Нужно выбрать: {fmtNumber(Math.max(0, preview.data.total - preview.data.invalid - readyItems.length))}</Badge>}
            {preview.data.invalid > 0 && <Badge>Неверный GTIN: {fmtNumber(preview.data.invalid)}</Badge>}
          </div>
          {rows.length > 0 && (
            <div className="overflow-x-auto border rounded-md" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
                <thead>
                  <tr className="text-left muted" style={{ borderBottom: '1px solid var(--divider)' }}>
                    <th className="py-2 px-3">GTIN</th>
                    <th className="py-2 px-3">В файле</th>
                    <th className="py-2 px-3" style={{ minWidth: 260 }}>Товар в каталоге</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(row => {
                    const sel = selectionOf(row);
                    const meta = [row.sku, row.brand, row.status].filter(Boolean).join(' · ');
                    return (
                      <tr key={row.row} style={{ borderBottom: '1px solid var(--divider)' }}>
                        <td className="py-2 px-3 align-top font-mono text-xs whitespace-nowrap">
                          {row.gtin ? (
                            <>
                              <div>{row.gtin}</div>
                              {row.rawGtin !== row.gtin && <div className="muted">{row.rawGtin}</div>}
                            </>
                          ) : (
                            <span className="text-red-500">{row.rawGtin || '—'}</span>
                          )}
                        </td>
                        <td className="py-2 px-3 align-top">
                          <div>{row.name || row.sku || '—'}</div>
                          {meta && <div className="muted text-xs">{meta}</div>}
                        </td>
                        <td className="py-2 px-3 align-top">
                          {!row.gtin ? (
                            <span className="muted text-xs">Некорректный GTIN</span>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <div className="grow min-w-0">
                                <ProductPicker
                                  price="price"
                                  disabled={readOnly || busy}
                                  value={sel?.label ?? ''}
                                  placeholder="Выберите товар из каталога…"
                                  onPick={p => setPicked(prev => ({ ...prev, [row.row]: { id: p.id, label: p.sku ? `${p.name} (${p.sku})` : p.name } }))}
                                />
                              </div>
                              {sel && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={readOnly || busy}
                                  title="Очистить выбор"
                                  onClick={() => setPicked(prev => ({ ...prev, [row.row]: null }))}
                                >
                                  <X size={14} />
                                </Button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              disabled={!readyItems.length || readOnly || busy}
              loading={apply.isPending}
              onClick={() => apply.mutate(readyItems)}
            >
              Применить ({fmtNumber(readyItems.length)})
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => { preview.reset(); setPicked({}); setFile(null); }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}
      {!preview.data && file && !preview.isPending && (
        <div>
          <Button disabled={readOnly || busy} onClick={() => preview.mutate(file)}>{t('marking.importTitle')}</Button>
        </div>
      )}
    </div>
  );
}
