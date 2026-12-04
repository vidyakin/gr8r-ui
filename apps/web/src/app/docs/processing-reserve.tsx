/* Резерв сырья под заказ переработчику (задача 1387): вкладка «Резерв сырья» заказа поставщику с видом операции
   «Переработка» — по строкам видно, сколько заказано, передано переработчику, в резерве и свободно на складе;
   рядом — партии и серийные номера резерва. Кнопки «Зарезервировать сырьё» и «Снять резерв» есть и в шапке заказа,
   а «Передать в переработку» создаёт перемещение из зарезервированного количества, партий и номеров. */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PackageCheck, PackageMinus } from 'lucide-react';
import { Badge, Button, EmptyState, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { call, useWsId } from '../meta/data';
import { errorMessage } from '../data/api';
import { PROCESSING_RESERVE_TONE, docsKey, useProcessingReserve, type ProcessingReserveRow } from './data';

/** Общий хук действий резерва: сохраняет ответ и обновляет кэш документов */
function useReserveApi(orderId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(
    async (method: string, path: string) => {
      setBusy(true);
      try {
        const r = await call<unknown>(ws, method, path);
        void qc.invalidateQueries({ queryKey: docsKey(ws) });
        return r;
      } catch (e) {
        toast.error(errorMessage(e));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [ws, qc],
  );
  return {
    busy,
    reserve: () => run('POST', `/supplier-orders/${orderId}/processing-reserve`),
    release: () => run('DELETE', `/supplier-orders/${orderId}/processing-reserve`),
  };
}

/** Кнопки резерва в шапке заказа переработчику */
export function ProcessingReserveActions({ orderId, canWrite }: { orderId: string; canWrite: boolean }) {
  const t = useT();
  const api = useReserveApi(orderId);
  const rows = useProcessingReserve(orderId).data ?? [];
  if (!canWrite) return null;
  const anyReserved = rows.some(r => Number(r.reserved) > 0);
  const anyFree = rows.some(r => Number(r.free) > 0 && Number(r.qty) - Number(r.transferred) > Number(r.reserved));
  return (
    <>
      <Button disabled={api.busy || !anyFree} onClick={() => void api.reserve().then(r => r && toast(t('docs.processingReserve.reserved')))}>
        <PackageCheck size={14} />
        {t('docs.processingReserve.reserveBtn')}
      </Button>
      <Button variant="ghost" disabled={api.busy || !anyReserved} onClick={() => void api.release().then(r => r && toast(t('docs.processingReserve.released')))}>
        <PackageMinus size={14} />
        {t('docs.processingReserve.releaseBtn')}
      </Button>
    </>
  );
}

/** Вкладка «Резерв сырья»: строки материалов заказа, партии и серийные номера резерва */
export function ProcessingReserveTab({ orderId, canWrite }: { orderId: string; canWrite: boolean }) {
  const t = useT();
  const api = useReserveApi(orderId);
  const rows = useProcessingReserve(orderId).data ?? [];
  if (!rows.length) {
    return (
      <EmptyState icon={<PackageCheck size={20} />} title={t('docs.processingReserve.tab')}>
        {t('docs.processingReserve.empty')}
      </EmptyState>
    );
  }
  const anyReserved = rows.some(r => Number(r.reserved) > 0);
  const anyFree = rows.some(r => Number(r.free) > 0 && Number(r.qty) - Number(r.transferred) > Number(r.reserved));
  return (
    <section className="doc-links panel" aria-label={t('docs.processingReserve.tab')}>
      <p className="faint" style={{ fontSize: 12 }}>
        {t('docs.processingReserve.lead')}
      </p>
      <div className="table-wrap">
        <table className="dtbl" aria-label={t('docs.processingReserve.tab')}>
          <thead>
            <tr>
              <th>{t('docs.processingReserve.col.product')}</th>
              <th style={{ width: 96 }} className="r">
                {t('docs.processingReserve.col.qty')}
              </th>
              <th style={{ width: 96 }} className="r">
                {t('docs.processingReserve.col.transferred')}
              </th>
              <th style={{ width: 96 }} className="r">
                {t('docs.processingReserve.col.reserved')}
              </th>
              <th style={{ width: 96 }} className="r">
                {t('docs.processingReserve.col.free')}
              </th>
              <th style={{ width: 150 }}>{t('docs.processingReserve.col.batches')}</th>
              <th style={{ width: 170 }}>{t('docs.processingReserve.serials')}</th>
              <th style={{ width: 110 }}>{t('docs.processingReserve.col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <Row key={r.lineId} row={r} />
            ))}
          </tbody>
        </table>
      </div>
      {canWrite && (
        <div className="doc-add" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" disabled={api.busy || !anyFree} onClick={() => void api.reserve().then(x => x && toast(t('docs.processingReserve.reserved')))}>
            <PackageCheck size={13} />
            {t('docs.processingReserve.reserveBtn')}
          </Button>
          <Button size="sm" variant="ghost" disabled={api.busy || !anyReserved} onClick={() => void api.release().then(x => x && toast(t('docs.processingReserve.released')))}>
            <PackageMinus size={13} />
            {t('docs.processingReserve.releaseBtn')}
          </Button>
        </div>
      )}
    </section>
  );
}

/** Строка резерва: количества, партии и серийные номера */
function Row({ row }: { row: ProcessingReserveRow }) {
  const t = useT();
  return (
    <tr>
      <td className="trunc">{row.productName}</td>
      <td className="r num">{row.qty}</td>
      <td className="r num">{row.transferred}</td>
      <td className="r num">{row.reserved}</td>
      <td className="r num muted">{row.free}</td>
      <td className="faint" style={{ fontSize: 12 }}>
        {row.batches.length ? row.batches.map(b => `${b.number} × ${b.qty}${b.expiresAt ? ` · ${t('docs.processingReserve.expires', { date: b.expiresAt })}` : ''}`).join('; ') : row.trackBatches ? t('docs.processingReserve.noBatch') : '—'}
      </td>
      <td className="faint" style={{ fontSize: 12 }}>
        {row.serials.length ? row.serials.map(s => s.serial).join(', ') : row.trackSerials ? t('docs.processingReserve.noSerial') : '—'}
      </td>
      <td>
        <Badge tone={PROCESSING_RESERVE_TONE[row.status]}>{t(`docs.processingReserve.status.${row.status}`)}</Badge>
      </td>
    </tr>
  );
}
