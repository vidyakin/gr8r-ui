import { ExternalLink } from 'lucide-react';
import type { OlapCubeId, OlapDrilldownInput } from '@erp/shared';
import { Button, Dialog, DialogClose, DialogContent } from '@/components/ui';
import { OLAP_CUBE_LABELS, useOlapDrilldown } from './data';
import { formatDimLabel, formatOlapValue } from './pivot';

export interface DrilldownTarget {
  title: string;
  input: OlapDrilldownInput;
}

const docHref = (cube: OlapCubeId, id: string) => (cube === 'finance' ? `/money/${id}` : `/documents/${id}`);

const COL_LABELS: Record<OlapCubeId, { title: string; subtitle: string; qty: boolean; amount: string }> = {
  sales: { title: 'Товар', subtitle: 'Контрагент', qty: true, amount: 'Выручка' },
  finance: { title: 'Статья ДДС', subtitle: 'Контрагент / Счёт', qty: false, amount: 'Сумма' },
  production: { title: 'Изделие', subtitle: 'Участок', qty: true, amount: 'Себестоимость' },
};

export function OlapDrilldownDialog({ target, onClose }: { target: DrilldownTarget | null; onClose: () => void }) {
  const q = useOlapDrilldown(target?.input ?? null);
  const cube = target?.input.cube ?? 'sales';
  const labels = COL_LABELS[cube];
  const items = q.data?.items ?? [];
  const showCost = cube === 'sales' && items.some(i => i.cost !== null);
  const sumAmount = items.reduce((s, i) => s + (i.amount ?? 0), 0);
  const sumQty = items.reduce((s, i) => s + (i.qty ?? 0), 0);

  return (
    <Dialog open={!!target} onOpenChange={open => !open && onClose()}>
      <DialogContent
        size="lg"
        style={{ width: 'min(1040px, 94vw)', maxWidth: '94vw' }}
        title={target?.title || 'Расшифровка'}
        description={target ? `${OLAP_CUBE_LABELS[cube]} · первичные документы и строки` : undefined}
        footer={
          <DialogClose asChild>
            <Button size="sm" variant="secondary">Закрыть</Button>
          </DialogClose>
        }
      >
        {q.isLoading && <div className="py-8 text-center text-xs text-muted-foreground">Загрузка документов…</div>}
        {q.isError && (
          <div className="py-4 text-xs text-destructive">
            Ошибка загрузки: {q.error instanceof Error ? q.error.message : 'неизвестная ошибка'}
          </div>
        )}
        {!q.isLoading && !q.isError && !items.length && (
          <div className="py-8 text-center text-xs text-muted-foreground">Документы не найдены.</div>
        )}
        {items.length > 0 && (
          <div className="max-h-[60vh] overflow-auto rounded-md border border-border">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 bg-muted/90 text-muted-foreground border-b border-border">
                <tr>
                  <th className="px-2.5 py-1.5 text-left font-medium whitespace-nowrap">Дата</th>
                  <th className="px-2.5 py-1.5 text-left font-medium whitespace-nowrap">Документ</th>
                  <th className="px-2.5 py-1.5 text-left font-medium">{labels.title}</th>
                  <th className="px-2.5 py-1.5 text-left font-medium">{labels.subtitle}</th>
                  {labels.qty && <th className="px-2.5 py-1.5 text-right font-medium whitespace-nowrap">Кол-во</th>}
                  <th className="px-2.5 py-1.5 text-right font-medium whitespace-nowrap">{labels.amount}</th>
                  {showCost && <th className="px-2.5 py-1.5 text-right font-medium whitespace-nowrap">Себест.</th>}
                </tr>
              </thead>
              <tbody>
                {items.map((row, idx) => (
                  <tr key={`${row.documentId}-${idx}`} className="border-b border-border/50 hover:bg-muted/30">
                    <td className="px-2.5 py-1.5 whitespace-nowrap tabular-nums text-muted-foreground">
                      {formatDimLabel('period_day', row.date)}
                    </td>
                    <td className="px-2.5 py-1.5 whitespace-nowrap">
                      <a
                        href={docHref(cube, row.documentId)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline font-medium"
                      >
                        {row.number || 'Без номера'}
                        <ExternalLink size={11} />
                      </a>
                    </td>
                    <td className="px-2.5 py-1.5">{row.title || '—'}</td>
                    <td className="px-2.5 py-1.5 text-muted-foreground">{row.subtitle || '—'}</td>
                    {labels.qty && <td className="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap">{formatOlapValue(row.qty, 'number')}</td>}
                    <td className={`px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap ${(row.amount ?? 0) < 0 ? 'text-destructive' : ''}`}>
                      {formatOlapValue(row.amount, 'currency')}
                    </td>
                    {showCost && (
                      <td className="px-2.5 py-1.5 text-right tabular-nums whitespace-nowrap text-muted-foreground">
                        {formatOlapValue(row.cost, 'currency')}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot className="sticky bottom-0 bg-muted/80 border-t border-border font-semibold">
                <tr>
                  <td colSpan={4} className="px-2.5 py-1.5">
                    Итого ({items.length}{q.data?.truncated ? '+' : ''})
                  </td>
                  {labels.qty && <td className="px-2.5 py-1.5 text-right tabular-nums">{formatOlapValue(sumQty, 'number')}</td>}
                  <td className="px-2.5 py-1.5 text-right tabular-nums">{formatOlapValue(sumAmount, 'currency')}</td>
                  {showCost && <td />}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
