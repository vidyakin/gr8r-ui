import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { aiEmployeeUsageQuery, type AiBudgetLine, type AiExpenseLine } from '@erp/shared';
import { Alert, Field, Input, Select, Skeleton } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { Panel } from '@/components/erp/panel';
import { useT } from '@/i18n';
import { fmtCurrency, fmtNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';
import { aiKey } from './data';

type Dimension = Exclude<AiExpenseLine['dimension'], 'total'>;
const dimensions = ['employee', 'company', 'department'] as const;
type Usage = { usdRubRate: string | null; rows: AiExpenseLine[]; budgets: AiBudgetLine[] };
const usd = (value: string) => fmtCurrency(value, 'USD', { maximumFractionDigits: 8 });

export function EmployeeUsage() {
  const t = useT();
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 7) + '-01');
  const [to, setTo] = useState(today);
  const [rate, setRate] = useState('');
  const [dimension, setDimension] = useState<Dimension>('employee');
  const filter = aiEmployeeUsageQuery.safeParse({ from, to, usdRubRate: rate.trim().replace(',', '.') || undefined });
  const query = useQuery({
    queryKey: [...aiKey(ws, 'usage'), from, to, rate],
    enabled: ready && filter.success,
    refetchInterval: 30_000,
    queryFn: () => {
      const params = new URLSearchParams({ from, to });
      if (filter.success && filter.data.usdRubRate) params.set('usdRubRate', filter.data.usdRubRate);
      return call<Usage>(ws, 'GET', '/ai-employees/usage?' + params.toString());
    },
  });
  const rows = query.data?.rows ?? [];
  const showRub = query.data?.usdRubRate != null;
  const invalidRate = !aiEmployeeUsageQuery.safeParse({ usdRubRate: rate.trim().replace(',', '.') || undefined }).success;
  return (
    <div className="grid gap-4 p-4">
      <Panel title={t('aiEmployees.expenses')}>
        <div className="grid gap-3 p-3">
          <div className="flex flex-wrap gap-3">
            <Field label={t('aiEmployees.expenseFrom')}>{p => <DateInput {...p} value={from} required max={to} onChange={value => { if (value) setFrom(value); }} />}</Field>
            <Field label={t('aiEmployees.expenseTo')}>{p => <DateInput {...p} value={to} required min={from} onChange={value => { if (value) setTo(value); }} />}</Field>
            <Field label={t('aiEmployees.exchangeRate')} hint={t('aiEmployees.exchangeHint')} error={invalidRate ? t('aiEmployees.invalidRate') : undefined}>
              {p => <Input {...p} value={rate} inputMode="decimal" onChange={event => setRate(event.target.value)} />}
            </Field>
            <Field label={t('aiEmployees.groupExpenses')}>
              {p => <Select {...p} value={dimension} options={dimensions.map(value => ({ value, label: t(`aiEmployees.dimensions.${value}`) }))}
                onValueChange={value => { const entry = dimensions.find(dim => dim === value); if (entry) setDimension(entry); }} />}
            </Field>
          </div>
          {!invalidRate && !filter.success && <Alert tone="warn">{t('errors.ai_usage_period')}</Alert>}
          {query.isError && <Alert tone="warn">{errorMessage(query.error)}</Alert>}
          {filter.success && query.isPending && <Skeleton w="100%" h={72} />}
          {query.data && (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead><tr>
                  <th scope="col">{t(`aiEmployees.dimensions.${dimension}`)}</th>
                  <th scope="col">{t('aiEmployees.expenseRuns')}</th>
                  <th scope="col">{t('aiEmployees.promptTokens')}</th>
                  <th scope="col">{t('aiEmployees.completionTokens')}</th>
                  <th scope="col">USD</th>
                  {showRub && <th scope="col">RUB</th>}
                </tr></thead>
                <tbody>
                  {rows.filter(row => row.dimension === dimension || row.dimension === 'total').map(row => (
                    <tr key={row.dimension + ':' + (row.id ?? '')}>
                      <th scope="row">{row.dimension === 'total' ? t('aiEmployees.expenseTotal') : row.name ?? t('aiEmployees.unassigned')}</th>
                      <td>{fmtNumber(row.runs)}</td>
                      <td>{fmtNumber(row.promptTokens)}</td>
                      <td>{fmtNumber(row.completionTokens)}</td>
                      <td>{usd(row.costUsd)}</td>
                      {showRub && <td>{fmtCurrency(row.costRub, 'RUB')}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Panel>
      {query.data && (
        <Panel title={t('aiEmployees.monthlyBudgets')}>
          <div className="grid gap-2 p-3">
            {query.data.budgets.length === 0 && <p>{t('aiEmployees.noBudgets')}</p>}
            {query.data.budgets.map(model => (
              <div key={model.id}>
                <strong>{model.name}</strong>
                <p>{t('aiEmployees.budgetSpend', { spent: usd(model.spentUsd), limit: usd(model.limitUsd) })}</p>
                {model.state !== 'ok' && <Alert tone="warn">{t(`aiEmployees.budgetState.${model.state}`)}</Alert>}
              </div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
