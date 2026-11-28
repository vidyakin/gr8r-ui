/* Вкладка «План работ» карточки объекта: генерация дневного плана работ, материалов и техники на весь срок из сметы
   и контроль выполнения (План / Факт / Отклонение ±) по дням. */
import * as React from 'react';
import { Link } from 'react-router';
import { CalendarDays, Sparkles, Trash2 } from 'lucide-react';
import { Badge, Button, EmptyState, Field, IconButton, Select, Skeleton, Switch, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { fmtNumber } from '@/i18n/format';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { fmtDate, iso, today } from '../lib/dates';
import { useBrigades, useDailyPlanApi, useObjectDailyPlan, type DailyPlanRowView } from './shifts-data';

interface Props {
  objectId: string;
  startDate?: string | null;
  dueDate?: string | null;
  canWrite: boolean;
}

const addDays = (base: string, n: number) => {
  const d = new Date(`${base}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export function WorkPlanTab({ objectId, startDate, dueDate, canWrite }: Props) {
  const tt = useT();
  const todayIso = iso(today());
  const [from, setFrom] = React.useState(startDate || todayIso);
  const [to, setTo] = React.useState(dueDate || addDays(startDate || todayIso, 27));
  const [granularity, setGranularity] = React.useState<'week' | 'day'>('week');
  const [brigadeId, setBrigadeId] = React.useState('');
  const [skipWeekends, setSkipWeekends] = React.useState(true);
  const [onlyRemaining, setOnlyRemaining] = React.useState(true);
  const [busy, setBusy] = React.useState(false);

  const brigades = useBrigades();
  const plan = useObjectDailyPlan(objectId, { from, to, brigadeId: brigadeId || undefined });
  const api = useDailyPlanApi(objectId);

  const generate = async () => {
    if (!from || !to) return;
    setBusy(true);
    try {
      const res = await api.generate({ from, to, granularity, brigadeId: brigadeId || null, skipWeekends, onlyRemaining, replaceExisting: true });
      toast(tt('shifts.plan.generated', { n: res.created, days: res.periods }), { duration: 2500 });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api.remove(id);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const kindLabel = (k: DailyPlanRowView['kind']) =>
    k === 'volume' ? tt('shifts.plan.kindVolume') : k === 'material' ? tt('shifts.plan.kindMaterial') : tt('shifts.plan.kindEquipment');

  return (
    <div className="stack" style={{ gap: 12 }}>
      <section className="panel panel-b stack" style={{ gap: 10 }}>
        <h3 style={{ margin: 0, fontSize: 'var(--fs-md)' }}>{tt('shifts.plan.generateTitle')}</h3>
        <div className="row" style={{ gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label={tt('shifts.plan.from')}>
            {p => <DateInput {...p} value={from} onChange={v => v && setFrom(v)} required />}
          </Field>
          <Field label={tt('shifts.plan.to')}>
            {p => <DateInput {...p} value={to} min={from} onChange={v => v && setTo(v)} required />}
          </Field>
          <div style={{ minWidth: 150 }}>
            <Field label={tt('shifts.plan.granularity')}>
              {p => (
                <Select
                  id={p.id}
                  value={granularity}
                  onValueChange={v => setGranularity(v as 'week' | 'day')}
                  options={[
                    { value: 'week', label: tt('shifts.plan.byWeek') },
                    { value: 'day', label: tt('shifts.plan.byDay') },
                  ]}
                />
              )}
            </Field>
          </div>
          <div style={{ minWidth: 200 }}>
            <Field label={tt('shifts.plan.brigade')}>
              {p => (
                <Select
                  id={p.id}
                  value={brigadeId}
                  onValueChange={setBrigadeId}
                  options={[
                    { value: '', label: tt('shifts.pick.noBrigade') },
                    ...(brigades.data ?? []).map(b => ({ value: b.id, label: b.name })),
                  ]}
                />
              )}
            </Field>
          </div>
          {canWrite && (
            <Button variant="primary" disabled={busy || !from || !to} onClick={() => void generate()}>
              <Sparkles size={14} />
              {tt('shifts.plan.generate')}
            </Button>
          )}
        </div>
        {canWrite && (
          <div className="row" style={{ gap: 16, flexWrap: 'wrap', fontSize: 12 }}>
            <label className="row" style={{ gap: 6 }}>
              <Switch checked={skipWeekends} onChange={e => setSkipWeekends(e.target.checked)} />
              <span>{tt('shifts.plan.skipWeekends')}</span>
            </label>
            <label className="row" style={{ gap: 6 }}>
              <Switch checked={onlyRemaining} onChange={e => setOnlyRemaining(e.target.checked)} />
              <span>{tt('shifts.plan.onlyRemaining')}</span>
            </label>
          </div>
        )}
      </section>

      {plan.isPending ? (
        <Skeleton w="100%" h={140} />
      ) : !plan.data?.length ? (
        <EmptyState icon={<CalendarDays size={20} />} title={tt('shifts.plan.empty')} />
      ) : (
        <div className="panel panel-b">
          <table className="dtbl" aria-label={tt('shifts.plan.tab')}>
            <thead>
              <tr>
                <th>{tt('shifts.plan.colDate')}</th>
                <th>{tt('shifts.plan.colKind')}</th>
                <th>{tt('shifts.plan.colItem')}</th>
                <th>{tt('shifts.plan.colBrigade')}</th>
                <th className="r">{tt('shifts.plan.colPlan')}</th>
                <th className="r">{tt('shifts.plan.colFact')}</th>
                <th className="r">{tt('shifts.plan.colPct')}</th>
                <th className="r">{tt('shifts.plan.colDiff')}</th>
                <th style={{ width: 110 }} />
              </tr>
            </thead>
            <tbody>
              {plan.data.map(r => {
                const isEq = r.kind === 'equipment';
                const planNum = Number(isEq ? r.plannedHours : r.plannedQty);
                const factNum = Number(isEq ? r.actualHours : r.actualQty);
                const diff = factNum - planNum;
                const pct = r.completionPct != null ? Number(r.completionPct) : null;
                const unit = isEq ? 'ч' : r.unitSymbol;
                const label = r.kind === 'material' ? r.productName : r.kind === 'equipment' ? r.equipmentName : r.estimateItemName;
                const periodLabel = r.planEndDate > r.planDate ? `${fmtDate(r.planDate)} — ${fmtDate(r.planEndDate)}` : fmtDate(r.planDate);
                return (
                  <tr key={r.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{periodLabel}</td>
                    <td>
                      <Badge tone={r.kind === 'volume' ? 'neutral' : r.kind === 'material' ? 'amber' : 'green'}>
                        {kindLabel(r.kind)}
                      </Badge>
                    </td>
                    <td>{label || '—'}</td>
                    <td>{r.brigadeName ?? '—'}</td>
                    <td className="r num">{fmtNumber(planNum, { maximumFractionDigits: 2 })} {unit}</td>
                    <td className="r num">{fmtNumber(factNum, { maximumFractionDigits: 2 })} {unit}</td>
                    <td className="r num">
                      {pct != null ? (
                        <Badge tone={pct >= 100 ? 'green' : pct > 0 ? 'amber' : 'gray'}>
                          {fmtNumber(pct, { maximumFractionDigits: 1 })}%
                        </Badge>
                      ) : '—'}
                    </td>
                    <td className="r num" style={{ color: diff > 0 ? 'var(--green, #15803d)' : diff < 0 ? 'var(--amber, #b45309)' : undefined }}>
                      {diff > 0 ? '+' : ''}{fmtNumber(diff, { maximumFractionDigits: 2 })}
                    </td>
                    <td>
                      <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                        <Link className="btn btn-sm btn-secondary" to={`/shifts?object=${objectId}&date=${r.planDate}`}>
                          {tt('shifts.plan.openShift')}
                        </Link>
                        {canWrite && (
                          <IconButton size="sm" label={tt('shifts.materials.remove')} onClick={() => void remove(r.id)}>
                            <Trash2 size={13} />
                          </IconButton>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
