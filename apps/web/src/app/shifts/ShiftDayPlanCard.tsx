/* План на неделю / день в «Смене прораба»: показывает бригадиру недельную норму, сколько уже выполнено (% от нормы)
   и остаток, с 2 действиями в 1 клик — «Подтвердить по плану» или «Заполнить по плану (для правки +/−)». */
import { CheckCheck, ClipboardList } from 'lucide-react';
import { Badge, Button } from '@/components/ui';
import { fmtNumber } from '@/i18n/format';
import { useT } from '@/i18n';
import { fmtDate } from '../lib/dates';
import type { ShiftDayPlan } from '../objects/shifts-data';

interface Props {
  plan: ShiftDayPlan;
  canEdit: boolean;
  confirmed: boolean;
  busy: boolean;
  onFill: () => void;
  onConfirmAsPlanned: () => void;
}

export function ShiftDayPlanCard({ plan, canEdit, confirmed, busy, onFill, onConfirmAsPlanned }: Props) {
  const tt = useT();
  const total = plan.volumes.length + plan.materials.length + plan.equipment.length;
  if (!total) return null;

  const heading =
    plan.isWeekly && plan.periodStart && plan.periodEnd
      ? tt('shifts.plan.weekTitle', { from: fmtDate(plan.periodStart), to: fmtDate(plan.periodEnd) })
      : tt('shifts.plan.title');

  const renderProgress = (actual: string, planned: string, pct: string | null, unit: string) => {
    const pctNum = pct != null ? Number(pct) : null;
    return (
      <div className="row" style={{ gap: 8, alignItems: 'center' }}>
        <span className="num faint" style={{ fontSize: 12 }}>
          {fmtNumber(Number(actual), { maximumFractionDigits: 2 })} / {fmtNumber(Number(planned), { maximumFractionDigits: 2 })} {unit}
        </span>
        {pctNum != null && (
          <Badge tone={pctNum >= 100 ? 'green' : pctNum > 0 ? 'amber' : 'gray'}>
            {fmtNumber(pctNum, { maximumFractionDigits: 1 })}%
          </Badge>
        )}
      </div>
    );
  };

  return (
    <section className="panel panel-b stack" aria-label={heading} style={{ gap: 10, borderColor: 'var(--accent, #2563eb)' }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div className="row" style={{ gap: 6, alignItems: 'center' }}>
          <ClipboardList size={16} />
          <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{heading}</h2>
          <Badge tone="neutral">{total}</Badge>
        </div>
        {canEdit && !confirmed && (
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Button size="sm" variant="secondary" disabled={busy} onClick={onFill}>
              {tt('shifts.plan.fillFromPlan')}
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={onConfirmAsPlanned}>
              <CheckCheck size={14} />
              {tt('shifts.plan.confirmAsPlanned')}
            </Button>
          </div>
        )}
      </div>
      <p className="faint" style={{ margin: 0, fontSize: 12 }}>{tt('shifts.plan.subtitle')}</p>

      <div className="stack" style={{ gap: 6, fontSize: 13 }}>
        {plan.volumes.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <span className="faint" style={{ fontSize: 11 }}>{tt('shifts.plan.works')}</span>
            {plan.volumes.map(v => (
              <div key={v.planId} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span>{v.estimateItemName}</span>
                {renderProgress(v.actualQty, v.plannedQty, v.completionPct, v.unitSymbol)}
              </div>
            ))}
          </div>
        )}
        {plan.materials.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <span className="faint" style={{ fontSize: 11 }}>{tt('shifts.plan.materials')}</span>
            {plan.materials.map(m => (
              <div key={m.planId} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span>{m.productName}</span>
                {renderProgress(m.actualQty, m.plannedQty, m.completionPct, m.unitSymbol)}
              </div>
            ))}
          </div>
        )}
        {plan.equipment.length > 0 && (
          <div className="stack" style={{ gap: 4 }}>
            <span className="faint" style={{ fontSize: 11 }}>{tt('shifts.plan.equipment')}</span>
            {plan.equipment.map(e => (
              <div key={e.planId} className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <span>{e.equipmentName}</span>
                {renderProgress(e.actualHours, e.plannedHours, e.completionPct, 'ч')}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
