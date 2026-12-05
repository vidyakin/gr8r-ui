/* Карточка распределения прибыли по документу (реализация / заказ покупателя / заказ-наряд), видна admin и owner.
   Здесь же — ручное переопределение долей для нестандартных сделок: оно важнее правил по видам номенклатуры. */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { POOL_SPLIT_MODES, type PoolSplitMode } from '@erp/shared';
import { Button, Input, Select, toast } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useIsAdmin } from '../catalog/data';
import { call, useWsId } from '../meta/data';

/** Виды документов, где доли прибыли можно задать вручную */
const OVERRIDE_TYPES = ['realization', 'customer_order', 'work_order'];

interface ProfitSplitOverride {
  managerPct: number;
  executorsPct: number;
  poolSplitMode: PoolSplitMode;
}

interface DocumentProfitSplit {
  documentId: string;
  revenue: string;
  cost: string;
  grossProfit: string;
  manager: { memberId: string; memberName: string; amount: string } | null;
  executors: { memberId: string; memberName: string; amount: string }[];
  executorsTotal: string;
  companyShare: string;
  override: ProfitSplitOverride | null;
  overrideFromBasedOn: boolean;
}

export function DocumentProfitSplitCard({ documentId, docType, status }: { documentId: string | undefined; docType: string; status: string }) {
  const tt = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const enabled = isAdmin && !!documentId && OVERRIDE_TYPES.includes(docType);
  const key = ['ws', ws, 'documents', documentId, 'profit-split'] as const;

  const q = useQuery({
    queryKey: key,
    queryFn: () => call<DocumentProfitSplit>(ws, 'GET', `/documents/${documentId}/profit-split`),
    enabled,
  });

  const save = useMutation({
    mutationFn: (override: ProfitSplitOverride | null) =>
      call<DocumentProfitSplit>(ws, 'PATCH', `/documents/${documentId}/profit-split-override`, { profitSplitOverride: override }),
    onSuccess: (_data, override) => {
      void qc.invalidateQueries({ queryKey: key });
      setEditing(false);
      toast(override ? tt('docs.profitOverride.saved') : tt('docs.profitOverride.resetDone'));
    },
    onError: e => toast.error(errorMessage(e)),
  });

  const [editing, setEditing] = React.useState(false);
  const [draft, setDraft] = React.useState({ managerPct: '0', executorsPct: '0', poolSplitMode: 'equal' as PoolSplitMode });

  if (!enabled || !q.data) return null;
  const d = q.data;
  const managerPct = Number(draft.managerPct) || 0;
  const executorsPct = Number(draft.executorsPct) || 0;
  const companyPct = Math.max(0, 100 - managerPct - executorsPct);
  const invalidSum = managerPct + executorsPct > 100;
  // сводка сумм осмысленна только у проведённых документов с движениями склада
  const showSummary = status === 'posted' && (docType === 'realization' || docType === 'work_order');
  const locked = status === 'cancelled';

  const startEdit = () => {
    setDraft({
      managerPct: String(d.override?.managerPct ?? 0),
      executorsPct: String(d.override?.executorsPct ?? 0),
      poolSplitMode: d.override?.poolSplitMode ?? 'equal',
    });
    setEditing(true);
  };

  return (
    <section
      className="panel"
      style={{ margin: '12px var(--gutter) 0', padding: '12px 16px', display: 'grid', gap: 8 }}
      aria-label={tt('docs.profitOverride.title')}
    >
      <div className="row" style={{ justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <strong style={{ fontSize: 13 }}>{tt('payroll.profitSplit.cardTitle')}</strong>
        <span className="faint" style={{ fontSize: 12 }}>
          {d.override ? (d.overrideFromBasedOn ? tt('docs.profitOverride.fromOrder') : tt('docs.profitOverride.active')) : tt('docs.profitOverride.inherit')}
        </span>
      </div>

      {showSummary && (
        <div className="row" style={{ gap: 20, flexWrap: 'wrap', fontSize: 13 }}>
          <span>
            <span className="faint">{tt('payroll.profitSplit.revenue')}: </span>
            <strong>{fmtAmount(d.revenue)}</strong>
          </span>
          <span>
            <span className="faint">{tt('payroll.profitSplit.cost')}: </span>
            <strong>{fmtAmount(d.cost)}</strong>
          </span>
          <span>
            <span className="faint">{tt('payroll.profitSplit.grossProfit')}: </span>
            <strong>{fmtAmount(d.grossProfit)}</strong>
          </span>
          {d.manager && (
            <span>
              <span className="faint">{tt('payroll.profitSplit.managerShare')} ({d.manager.memberName}): </span>
              <strong>{fmtAmount(d.manager.amount)}</strong>
            </span>
          )}
          {d.executors.length > 0 && (
            <span>
              <span className="faint">{tt('payroll.profitSplit.executorsShare')}: </span>
              <strong>{fmtAmount(d.executorsTotal)}</strong>{' '}
              <span className="faint" style={{ fontSize: 12 }}>
                ({d.executors.map(e => `${e.memberName}: ${fmtAmount(e.amount)}`).join(', ')})
              </span>
            </span>
          )}
          <span>
            <span className="faint">{tt('payroll.profitSplit.companyShare')}: </span>
            <strong style={{ color: 'var(--green)' }}>{fmtAmount(d.companyShare)}</strong>
          </span>
        </div>
      )}

      {d.override && (
        <div className="row" style={{ gap: 16, flexWrap: 'wrap', fontSize: 12 }}>
          <span>
            <span className="faint">{tt('docs.profitOverride.managerPct')}: </span>
            <strong>{d.override.managerPct}%</strong>
          </span>
          <span>
            <span className="faint">{tt('docs.profitOverride.executorsPct')}: </span>
            <strong>{d.override.executorsPct}%</strong>
          </span>
          <span>
            <span className="faint">{tt('docs.profitOverride.companyPct')}: </span>
            <strong>{Math.max(0, 100 - d.override.managerPct - d.override.executorsPct)}%</strong>
          </span>
          <span className="faint">{tt('docs.profitOverride.poolMode')}: {tt(`docs.profitOverride.modes.${d.override.poolSplitMode}`)}</span>
        </div>
      )}

      {editing ? (
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
            <span className="faint">{tt('docs.profitOverride.managerPct')}</span>
            <Input
              inputMode="decimal"
              style={{ width: 110 }}
              value={draft.managerPct}
              onChange={e => setDraft(s => ({ ...s, managerPct: e.target.value }))}
              aria-label={tt('docs.profitOverride.managerPct')}
            />
          </label>
          <label style={{ display: 'grid', gap: 4, fontSize: 12 }}>
            <span className="faint">{tt('docs.profitOverride.executorsPct')}</span>
            <Input
              inputMode="decimal"
              style={{ width: 110 }}
              value={draft.executorsPct}
              onChange={e => setDraft(s => ({ ...s, executorsPct: e.target.value }))}
              aria-label={tt('docs.profitOverride.executorsPct')}
            />
          </label>
          <div style={{ display: 'grid', gap: 4, fontSize: 12 }}>
            <span className="faint">{tt('docs.profitOverride.companyPct')}</span>
            <strong style={{ padding: '0 2px', lineHeight: '32px' }}>{companyPct}%</strong>
          </div>
          <label style={{ display: 'grid', gap: 4, fontSize: 12, width: 170 }}>
            <span className="faint">{tt('docs.profitOverride.poolMode')}</span>
            <Select
              value={draft.poolSplitMode}
              onValueChange={v => setDraft(s => ({ ...s, poolSplitMode: v as PoolSplitMode }))}
              options={POOL_SPLIT_MODES.map(m => ({ value: m, label: tt(`docs.profitOverride.modes.${m}`) }))}
            />
          </label>
          <div className="row" style={{ gap: 8 }}>
            <Button
              size="sm"
              variant="primary"
              loading={save.isPending}
              disabled={invalidSum}
              title={invalidSum ? tt('docs.profitOverride.invalidSum') : undefined}
              onClick={() => save.mutate({ managerPct, executorsPct, poolSplitMode: draft.poolSplitMode })}
            >
              {tt('common.save')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={save.isPending}>
              {tt('common.cancel')}
            </Button>
          </div>
          {invalidSum && (
            <span className="faint" style={{ fontSize: 12, color: 'var(--red)' }} role="alert">
              {tt('docs.profitOverride.invalidSum')}
            </span>
          )}
        </div>
      ) : (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button size="sm" variant="secondary" onClick={startEdit} disabled={locked}>
            {d.override ? tt('docs.profitOverride.edit') : tt('docs.profitOverride.manual')}
          </Button>
          {d.override && !d.overrideFromBasedOn && (
            <Button size="sm" variant="ghost" onClick={() => save.mutate(null)} disabled={locked || save.isPending}>
              {tt('docs.profitOverride.reset')}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
