/* Правила распределения прибыли заказов по видам номенклатуры (в справочниках Зарплаты). */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { POOL_SPLIT_MODES, type PoolSplitMode } from '@erp/shared';
import { IconButton, Input, Select, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { useProductKinds } from '../positions/data';

interface ProfitSplitRule {
  id: string;
  productKindId: string | null;
  productKindName: string | null;
  name: string;
  managerPct: string;
  executorsPct: string;
  companyPct: string;
  poolSplitMode: PoolSplitMode;
  validFrom: string;
  active: boolean;
}

const today = () => new Date().toISOString().slice(0, 10);

export function ProfitRulesPanel() {
  const tt = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const kinds = useProductKinds();
  const key = ['ws', ws, 'payroll', 'profit-rules'] as const;

  const list = useQuery({
    queryKey: key,
    queryFn: () => call<{ items: ProfitSplitRule[] }>(ws, 'GET', '/payroll/profit-rules').then(r => r.items),
  });

  const create = useMutation({
    mutationFn: (body: { productKindId: string | null; name: string; managerPct: string; executorsPct: string; poolSplitMode: PoolSplitMode; validFrom: string }) =>
      call(ws, 'POST', '/payroll/profit-rules', body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });

  const remove = useMutation({
    mutationFn: (id: string) => call(ws, 'DELETE', `/payroll/profit-rules/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: key }),
  });

  const [draft, setDraft] = React.useState({
    productKindId: '',
    name: '',
    managerPct: '30',
    executorsPct: '10',
    poolSplitMode: 'equal' as PoolSplitMode,
    validFrom: today().slice(0, 8) + '01',
  });

  const companyPct = Math.max(0, 100 - (Number(draft.managerPct) || 0) - (Number(draft.executorsPct) || 0));

  const add = async () => {
    if (!draft.name.trim()) return;
    try {
      await create.mutateAsync({
        productKindId: draft.productKindId || null,
        name: draft.name.trim(),
        managerPct: draft.managerPct || '0',
        executorsPct: draft.executorsPct || '0',
        poolSplitMode: draft.poolSplitMode,
        validFrom: draft.validFrom,
      });
      setDraft(d => ({ ...d, name: '' }));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div style={{ marginTop: 16 }}>
      <h3 style={{ fontSize: 14, margin: '0 0 4px' }}>{tt('payroll.profitSplit.title')}</h3>
      <p className="faint" style={{ fontSize: 12, margin: '0 0 8px' }}>{tt('payroll.profitSplit.subtitle')}</p>
      <table className="dtbl" aria-label={tt('payroll.profitSplit.title')}>
        <thead>
          <tr>
            <th>{tt('payroll.profitSplit.productKind')}</th>
            <th>{tt('payroll.profitSplit.name')}</th>
            <th className="num" style={{ width: 95 }}>{tt('payroll.profitSplit.managerPct')}</th>
            <th className="num" style={{ width: 110 }}>{tt('payroll.profitSplit.executorsPct')}</th>
            <th className="num" style={{ width: 95 }}>{tt('payroll.profitSplit.companyPct')}</th>
            <th style={{ width: 130 }}>{tt('payroll.profitSplit.poolMode')}</th>
            <th style={{ width: 125 }}>{tt('payroll.profitSplit.validFrom')}</th>
            <th style={{ width: 36 }} />
          </tr>
        </thead>
        <tbody>
          {(list.data ?? []).map(r => (
            <tr key={r.id}>
              <td className="muted">{r.productKindName ?? tt('payroll.profitSplit.defaultRule')}</td>
              <td>{r.name}</td>
              <td className="num">{r.managerPct}%</td>
              <td className="num">{r.executorsPct}%</td>
              <td className="num">{r.companyPct}%</td>
              <td className="muted">{tt(`payroll.profitSplit.modes.${r.poolSplitMode}`)}</td>
              <td className="mono muted">{r.validFrom}</td>
              <td>
                <IconButton label={tt('payroll.remove')} onClick={() => void remove.mutateAsync(r.id).catch(e => toast.error(errorMessage(e)))}>
                  <Trash2 size={14} />
                </IconButton>
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <Select
                value={draft.productKindId}
                onValueChange={v => setDraft(d => ({ ...d, productKindId: v }))}
                options={[{ value: '', label: tt('payroll.profitSplit.defaultRule') }, ...(kinds.data ?? []).map(k => ({ value: k.id, label: k.name }))]}
              />
            </td>
            <td><Input value={draft.name} onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} placeholder={tt('payroll.profitSplit.name')} /></td>
            <td><Input inputMode="decimal" value={draft.managerPct} onChange={e => setDraft(d => ({ ...d, managerPct: e.target.value }))} /></td>
            <td><Input inputMode="decimal" value={draft.executorsPct} onChange={e => setDraft(d => ({ ...d, executorsPct: e.target.value }))} /></td>
            <td className="num muted">{companyPct.toFixed(0)}%</td>
            <td>
              <Select
                value={draft.poolSplitMode}
                onValueChange={v => setDraft(d => ({ ...d, poolSplitMode: v as PoolSplitMode }))}
                options={POOL_SPLIT_MODES.map(m => ({ value: m, label: tt(`payroll.profitSplit.modes.${m}`) }))}
              />
            </td>
            <td><DateInput value={draft.validFrom} onChange={v => setDraft(d => ({ ...d, validFrom: v }))} required /></td>
            <td>
              <IconButton label={tt('payroll.addLine')} disabled={!draft.name.trim() || create.isPending} onClick={() => void add()}>
                <Plus size={14} />
              </IconButton>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}
