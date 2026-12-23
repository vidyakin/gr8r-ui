/* Калькулятор сроков производства и графика закупок: темп (шт/день), остатки, leadDays и MOQ. */
import * as React from 'react';
import { Calculator } from 'lucide-react';
import type { ScheduleCalcResult } from '@erp/shared';
import { Alert, Badge, Button, Checkbox, EmptyState, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useWarehouses } from '../docs/data';
import { fmtDate } from '../lib/dates';
import { call, useWsId } from '../meta/data';
import { useSnapshot } from './data';

const ALL = '__all__';
const today = () => new Date().toISOString().slice(0, 10);
const fmtQty = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString('ru-RU', { maximumFractionDigits: 3 }) : v;
};

export function ScheduleCalcPage() {
  const t = useT();
  const ws = useWsId();
  const snap = useSnapshot();
  const warehouses = useWarehouses();
  const items = snap.data?.items ?? [];

  const [itemId, setItemId] = React.useState('');
  const [qty, setQty] = React.useState('100');
  const [dailyRate, setDailyRate] = React.useState('10');
  const [startDate, setStartDate] = React.useState(today());
  const [warehouseId, setWarehouseId] = React.useState(ALL);
  const [skipWeekends, setSkipWeekends] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<ScheduleCalcResult | null>(null);

  React.useEffect(() => {
    if (!itemId && items.length > 0) setItemId(items[0]!.id);
  }, [items, itemId]);

  const calculate = async () => {
    if (!ws || !itemId) return;
    setBusy(true);
    try {
      const res = await call<ScheduleCalcResult>(ws, 'POST', '/production-plans/schedule-calc', {
        itemId,
        qty: qty.trim().replace(',', '.'),
        dailyRate: dailyRate.trim().replace(',', '.'),
        startDate,
        warehouseId: warehouseId === ALL ? null : warehouseId,
        skipWeekends,
      });
      setResult(res);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('production.scheduleCalc.title')}</h1>
          <p>{t('production.scheduleCalc.lead')}</p>
        </div>
      </div>

      <div className="row" style={{ gap: 10, padding: '0 var(--gutter) 14px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ minWidth: 260, flex: '1 1 260px', maxWidth: 380 }}>
          <Field label={t('production.scheduleCalc.item')}>
            {p => (
              <Select
                {...p}
                value={itemId}
                onValueChange={setItemId}
                options={items.map(i => ({ value: i.id, label: i.code ? `${i.code} · ${i.name}` : i.name }))}
              />
            )}
          </Field>
        </div>
        <div style={{ width: 120 }}>
          <Field label={t('production.scheduleCalc.qty')}>
            {p => <Input {...p} value={qty} onChange={e => setQty(e.target.value)} />}
          </Field>
        </div>
        <div style={{ width: 130 }}>
          <Field label={t('production.scheduleCalc.dailyRate')}>
            {p => <Input {...p} value={dailyRate} onChange={e => setDailyRate(e.target.value)} />}
          </Field>
        </div>
        <div style={{ width: 150 }}>
          <Field label={t('production.scheduleCalc.startDate')}>
            {() => <DateInput value={startDate} onChange={setStartDate} />}
          </Field>
        </div>
        <div style={{ width: 190 }}>
          <Field label={t('production.scheduleCalc.warehouse')}>
            {p => (
              <Select
                {...p}
                value={warehouseId}
                onValueChange={setWarehouseId}
                options={[{ value: ALL, label: t('production.scheduleCalc.allWarehouses') }, ...(warehouses.data ?? []).map(w => ({ value: w.id, label: w.name }))]}
              />
            )}
          </Field>
        </div>
        <label className="row" style={{ gap: 6, cursor: 'pointer', alignItems: 'center', height: 34 }}>
          <Checkbox checked={skipWeekends} onChange={e => setSkipWeekends(e.target.checked)} />
          <span style={{ fontSize: 13 }}>{t('production.scheduleCalc.skipWeekends')}</span>
        </label>
        <Button variant="primary" disabled={busy || !itemId} onClick={() => void calculate()}>
          <Calculator size={14} />
          {t('production.scheduleCalc.calc')}
        </Button>
      </div>

      {busy ? (
        <div style={{ padding: '0 var(--gutter)' }}><Skeleton style={{ width: '100%', height: 220, display: 'block' }} /></div>
      ) : !result ? (
        <EmptyState icon={<Calculator size={20} />} title={t('production.scheduleCalc.emptyTitle')}>
          {t('production.scheduleCalc.emptyHint')}
        </EmptyState>
      ) : (
        <div className="col" style={{ gap: 14, padding: '0 var(--gutter) 24px' }}>
          {result.delayDays > 0 && (
            <Alert tone="warn" title={t('production.scheduleCalc.delayAlert', { days: result.delayDays, start: fmtDate(result.actualStartDate), finish: fmtDate(result.actualFinishDate) })} />
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
            <div className="card" style={{ padding: '10px 14px' }}>
              <div className="muted" style={{ fontSize: 11 }}>{t('production.scheduleCalc.kpiDesired')}</div>
              <div style={{ fontWeight: 600 }}>{fmtDate(result.desiredStartDate)} — {fmtDate(result.desiredFinishDate)}</div>
            </div>
            <div className="card" style={{ padding: '10px 14px' }}>
              <div className="muted" style={{ fontSize: 11 }}>{t('production.scheduleCalc.kpiActual')}</div>
              <div style={{ fontWeight: 600, color: result.delayDays > 0 ? 'var(--amber, #b45309)' : undefined }}>
                {fmtDate(result.actualStartDate)} — {fmtDate(result.actualFinishDate)}
              </div>
            </div>
            <div className="card" style={{ padding: '10px 14px' }}>
              <div className="muted" style={{ fontSize: 11 }}>{t('production.scheduleCalc.kpiDays')}</div>
              <div style={{ fontWeight: 600 }}>{result.productionDays}{result.delayDays > 0 ? ` (+${result.delayDays})` : ''}</div>
            </div>
            <div className="card" style={{ padding: '10px 14px' }}>
              <div className="muted" style={{ fontSize: 11 }}>{t('production.scheduleCalc.kpiToOrder')}</div>
              <div style={{ fontWeight: 600 }}>{result.summary.toOrderCount} / {result.summary.totalMaterials}</div>
            </div>
          </div>

          <div className="table-wrap" style={{ width: '100%' }}>
            <table className="dtbl" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>{t('production.scheduleCalc.colMaterial')}</th>
                  <th>{t('production.scheduleCalc.colSupplier')}</th>
                  <th style={{ textAlign: 'right' }}>{t('production.scheduleCalc.colNeed')}</th>
                  <th style={{ textAlign: 'right' }}>{t('production.scheduleCalc.colOnHand')}</th>
                  <th style={{ textAlign: 'right' }}>{t('production.scheduleCalc.colOrderQty')}</th>
                  <th style={{ textAlign: 'right' }}>{t('production.scheduleCalc.colLead')}</th>
                  <th>{t('production.scheduleCalc.colDepletion')}</th>
                  <th>{t('production.scheduleCalc.colOrderBy')}</th>
                  <th>{t('production.scheduleCalc.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {result.materials.map(m => (
                  <tr key={m.productId}>
                    <td>
                      <div style={{ fontWeight: 500 }}>{m.productName}</div>
                      {m.sku && <div className="muted mono" style={{ fontSize: 11 }}>{m.sku}</div>}
                    </td>
                    <td className="muted">{m.supplierName ?? '—'}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtQty(m.totalNeed)} {m.unitCode ?? ''}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtQty(m.onHand)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap', fontWeight: m.status !== 'ok' ? 600 : 400 }}>
                      {m.status === 'ok' ? '—' : fmtQty(m.recommendedOrderQty)}
                      {m.minOrderQty && m.status !== 'ok' && <div className="muted" style={{ fontSize: 11 }}>MOQ {fmtQty(m.minOrderQty)}</div>}
                    </td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {m.leadDays}{m.safetyLeadDays > 0 ? `+${m.safetyLeadDays}` : ''} дн.
                    </td>
                    <td className="muted" style={{ whiteSpace: 'nowrap' }}>{m.depletionDate ? fmtDate(m.depletionDate) : '—'}</td>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: m.status === 'late' ? 600 : 400, color: m.status === 'late' ? 'var(--red, #b91c1c)' : undefined }}>
                      {m.orderByDate ? fmtDate(m.orderByDate) : '—'}
                    </td>
                    <td>
                      <Badge tone={m.status === 'late' ? 'red' : m.status === 'order_soon' ? 'amber' : 'green'} dot>
                        {t(`production.scheduleCalc.status.${m.status}`)}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
