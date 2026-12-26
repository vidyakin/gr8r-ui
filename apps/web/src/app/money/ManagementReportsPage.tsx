/* Управленческая отчётность: ОПиУ (P&L) по месяцам и Управленческий баланс. */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { Button, EmptyState, Field, Select, Skeleton } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { fmtAmount, useT, type TKey } from '@/i18n';
import { useOrganizations } from '../docs/data';
import { call, useWsId } from '../meta/data';

const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getFullYear()}-01-01`;

interface PnlMonthRow {
  month: string;
  revenue: string;
  cogs: string;
  grossProfit: string;
  grossMarginPct: string | null;
  otherCosts: string;
  payroll: string;
  netProfit: string;
  netMarginPct: string | null;
}

interface PnlReport {
  from: string;
  to: string;
  months: PnlMonthRow[];
  totals: Omit<PnlMonthRow, 'month'>;
}

interface BalanceLine {
  key: 'cash' | 'accountable_asset' | 'inventory' | 'receivables' | 'supplier_advances' | 'payables' | 'customer_advances' | 'payroll_debt' | 'accountable_debt' | 'equity';
  amount: string;
}

interface BalanceReport {
  asOf: string;
  assets: BalanceLine[];
  liabilities: BalanceLine[];
  equity: BalanceLine;
  totals: { assets: string; liabilities: string; equity: string; liabilitiesAndEquity: string };
}

const ALL_ORGS = '__all__';

export function PnlPage() {
  const t = useT();
  const ws = useWsId();
  const orgs = useOrganizations();
  const [from, setFrom] = React.useState(yearStart());
  const [to, setTo] = React.useState(today());
  const [orgId, setOrgId] = React.useState(ALL_ORGS);

  const sp = new URLSearchParams({ from, to });
  if (orgId !== ALL_ORGS) sp.set('organizationId', orgId);

  const q = useQuery({
    queryKey: ['money', ws, 'pnl', from, to, orgId],
    enabled: !!ws && !!from && !!to,
    queryFn: () => call<PnlReport>(ws!, 'GET', `/payments/reports/pnl?${sp.toString()}`),
  });
  const d = q.data;

  const rows: { label: TKey; pick: (r: Omit<PnlMonthRow, 'month'>) => string; pctPick?: (r: Omit<PnlMonthRow, 'month'>) => string | null; strong?: boolean }[] = [
    { label: 'money.mgmt.pnl.revenue', pick: r => r.revenue },
    { label: 'money.mgmt.pnl.cogs', pick: r => r.cogs },
    { label: 'money.mgmt.pnl.grossProfit', pick: r => r.grossProfit, pctPick: r => r.grossMarginPct, strong: true },
    { label: 'money.mgmt.pnl.otherCosts', pick: r => r.otherCosts },
    { label: 'money.mgmt.pnl.payroll', pick: r => r.payroll },
    { label: 'money.mgmt.pnl.netProfit', pick: r => r.netProfit, pctPick: r => r.netMarginPct, strong: true },
  ];

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('money.mgmt.pnl.title')}</h1>
          <p>{t('money.mgmt.pnl.lead')}</p>
        </div>
      </div>
      <div className="row" style={{ gap: 8, padding: '0 var(--gutter) 12px', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Field label={t('money.mgmt.from')}>{() => <DateInput value={from} onChange={setFrom} />}</Field>
        <Field label={t('money.mgmt.to')}>{() => <DateInput value={to} onChange={setTo} />}</Field>
        <Field label={t('money.mgmt.org')}>
          {p => (
            <Select
              {...p}
              value={orgId}
              onValueChange={setOrgId}
              options={[{ value: ALL_ORGS, label: t('money.mgmt.allOrgs') }, ...(orgs.data ?? []).map(o => ({ value: o.id, label: o.name }))]}
            />
          )}
        </Field>
      </div>
      {q.isError ? (
        <EmptyState icon={<CircleAlert size={20} />} error title={t('money.mgmt.pnl.title')} action={<Button size="sm" onClick={() => q.refetch()}>{t('money.common.retry')}</Button>}>
          {(q.error as Error).message}
        </EmptyState>
      ) : q.isPending || !d ? (
        <div style={{ padding: '0 var(--gutter)' }}><Skeleton style={{ width: '100%', height: 220, display: 'block' }} /></div>
      ) : (
        <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px', width: '100%', boxSizing: 'border-box', overflowX: 'auto' }}>
          <table className="dtbl" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th style={{ minWidth: 220 }}>{t('money.mgmt.pnl.line')}</th>
                {d.months.map(m => (
                  <th key={m.month} style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{m.month}</th>
                ))}
                <th style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{t('money.mgmt.total')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.label} style={{ fontWeight: row.strong ? 600 : 400 }}>
                  <td>{t(row.label)}</td>
                  {d.months.map(m => {
                    const val = row.pick(m);
                    const p = row.pctPick?.(m);
                    return (
                      <td key={m.month} style={{ textAlign: 'right', whiteSpace: 'nowrap', color: row.strong && Number(val) < 0 ? 'var(--red, #b91c1c)' : undefined }}>
                        {fmtAmount(val)}{p ? <span className="muted" style={{ fontSize: 11, marginLeft: 4 }}>({p}%)</span> : null}
                      </td>
                    );
                  })}
                  {(() => {
                    const val = row.pick(d.totals);
                    const p = row.pctPick?.(d.totals);
                    return (
                      <td style={{ textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 600, color: row.strong && Number(val) < 0 ? 'var(--red, #b91c1c)' : undefined }}>
                        {fmtAmount(val)}{p ? <span className="muted" style={{ fontSize: 11, marginLeft: 4 }}>({p}%)</span> : null}
                      </td>
                    );
                  })()}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function BalanceSheetPage() {
  const t = useT();
  const ws = useWsId();
  const [asOf, setAsOf] = React.useState(today());

  const q = useQuery({
    queryKey: ['money', ws, 'balance-sheet', asOf],
    enabled: !!ws && !!asOf,
    queryFn: () => call<BalanceReport>(ws!, 'GET', `/payments/reports/balance-sheet?asOf=${encodeURIComponent(asOf)}`),
  });
  const d = q.data;

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('money.mgmt.balance.title')}</h1>
          <p>{t('money.mgmt.balance.lead')}</p>
        </div>
      </div>
      <div className="row" style={{ gap: 8, padding: '0 var(--gutter) 12px', alignItems: 'flex-end' }}>
        <Field label={t('money.mgmt.asOf')}>{() => <DateInput value={asOf} onChange={setAsOf} />}</Field>
      </div>
      {q.isError ? (
        <EmptyState icon={<CircleAlert size={20} />} error title={t('money.mgmt.balance.title')} action={<Button size="sm" onClick={() => q.refetch()}>{t('money.common.retry')}</Button>}>
          {(q.error as Error).message}
        </EmptyState>
      ) : q.isPending || !d ? (
        <div style={{ padding: '0 var(--gutter)' }}><Skeleton style={{ width: '100%', height: 220, display: 'block' }} /></div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16, padding: '0 var(--gutter) 24px' }}>
          <div className="table-wrap">
            <table className="dtbl" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>{t('money.mgmt.balance.assets')}</th>
                  <th style={{ textAlign: 'right', width: 160 }}>{t('money.mgmt.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {d.assets.map(l => (
                  <tr key={l.key}>
                    <td>{t(`money.mgmt.balance.lines.${l.key}`)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtAmount(l.amount)}</td>
                  </tr>
                ))}
                <tr style={{ fontWeight: 600 }}>
                  <td>{t('money.mgmt.balance.totalAssets')}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtAmount(d.totals.assets)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="table-wrap">
            <table className="dtbl" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>{t('money.mgmt.balance.liabilities')}</th>
                  <th style={{ textAlign: 'right', width: 160 }}>{t('money.mgmt.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {d.liabilities.map(l => (
                  <tr key={l.key}>
                    <td>{t(`money.mgmt.balance.lines.${l.key}`)}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtAmount(l.amount)}</td>
                  </tr>
                ))}
                <tr style={{ fontWeight: 600 }}>
                  <td>{t('money.mgmt.balance.totalLiabilities')}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtAmount(d.totals.liabilities)}</td>
                </tr>
                <tr style={{ fontWeight: 600 }}>
                  <td>{t('money.mgmt.balance.lines.equity')}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap', color: Number(d.equity.amount) < 0 ? 'var(--red, #b91c1c)' : undefined }}>{fmtAmount(d.equity.amount)}</td>
                </tr>
                <tr style={{ fontWeight: 700 }}>
                  <td>{t('money.mgmt.balance.totalPassives')}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtAmount(d.totals.liabilitiesAndEquity)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
