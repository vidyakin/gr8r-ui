/* Деньги: остатки, движение денег (ДДС), дебиторская и кредиторская задолженность, кассы и статьи ДДС */
import * as React from 'react';
import { Link } from 'react-router';
import { CircleAlert, Wallet } from 'lucide-react';
import { Badge, Button, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { fmtDate } from '../lib/dates';
import { useCanSeeAmounts as useCanManage } from '../finance/data';
import { typeLabel, useInventorySettings, useOrganizations } from '../docs/data';
import { useBalances, useCashFlowItems, useCashFlowReport, useCashRegisters, useDebtReport, useRefsApi } from './data';
import { DateInput } from '@/components/erp/date-picker';

const today = () => new Date().toISOString().slice(0, 10);
const yearStart = () => `${new Date().getFullYear()}-01-01`;

function Loading({ q }: { q: { isPending: boolean; isError: boolean; error: unknown; refetch: () => unknown } }) {
  const tt = useT();
  if (q.isError)
    return (
      <EmptyState icon={<CircleAlert size={20} />} error title="" action={<Button size="sm" onClick={() => q.refetch()}>{tt('money.common.retry')}</Button>}>
        {(q.error as Error).message}
      </EmptyState>
    );
  return q.isPending ? (
    <div style={{ padding: 16 }}>
      <Skeleton w="100%" h={36} />
    </div>
  ) : null;
}

const Head = ({ title, lead, children }: { title: string; lead: string; children?: React.ReactNode }) => (
  <>
    <div className="ph">
      <div>
        <h1>{title}</h1>
        <p>{lead}</p>
      </div>
    </div>
    <div className="row" style={{ gap: 8, padding: '0 var(--gutter) 12px', alignItems: 'flex-end' }}>
      {children}
    </div>
  </>
);

/* ---------------- остатки ---------------- */

const balanceCardStyle: React.CSSProperties = {
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 10,
  overflow: 'hidden',
};
const balanceTh: React.CSSProperties = { padding: '7px 12px', fontSize: 11.5, fontWeight: 600, whiteSpace: 'nowrap' };
const balanceTd: React.CSSProperties = { padding: '7px 12px', fontSize: 13, verticalAlign: 'middle' };

export function BalancesPage() {
  const tt = useT();
  const [asOf, setAsOf] = React.useState(today());
  const q = useBalances(asOf);
  const d = q.data;
  const accountableTotal = d ? d.accountable.reduce((s, a) => s + Number(a.balance), 0) : 0;
  const table = (rows: { id: string; name: string; organizationName: string; balance: string }[], label: string) => (
    <div className="table-wrap" style={balanceCardStyle}>
      <table className="dtbl" aria-label={label}>
        <thead>
          <tr>
            <th style={balanceTh}>{tt('money.refs.name')}</th>
            <th style={balanceTh}>{tt('money.form.organization')}</th>
            <th style={{ ...balanceTh, width: 160 }} className="r">{tt('money.calendar.colBalance')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.id}>
              <td style={balanceTd}>{r.name}</td>
              <td style={balanceTd} className="muted">{r.organizationName}</td>
              <td
                style={{
                  ...balanceTd,
                  fontWeight: 500,
                  color: Number(r.balance) < 0 ? 'var(--red, #dc2626)' : undefined,
                }}
                className="r num"
              >
                {fmtAmount(r.balance)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
  const kpiCards = d
    ? [
        { key: 'all', label: tt('money.balances.totalAll'), value: d.totals.all, tone: Number(d.totals.all) < 0 ? 'danger' : 'ok' },
        { key: 'cash', label: tt('money.balances.totalCash'), value: d.totals.cash, tone: Number(d.totals.cash) < 0 ? 'danger' : 'neutral' },
        { key: 'bank', label: tt('money.balances.totalBank'), value: d.totals.bank, tone: Number(d.totals.bank) < 0 ? 'danger' : 'neutral' },
        ...(d.accountable.length ? [{ key: 'acc', label: tt('money.balances.accountable'), value: accountableTotal.toFixed(2), tone: accountableTotal < 0 ? 'danger' : 'neutral' }] : []),
      ]
    : [];
  return (
    <div className="page flush">
      <Head title={tt('money.balances.title')} lead={tt('money.balances.subtitle')}>
        <Field label={tt('money.common.asOf')}>{p => <DateInput {...p} value={asOf} onChange={v => setAsOf(v)} />}</Field>
      </Head>
      <Loading q={q} />
      {d && !d.cash.length && !d.bank.length ? (
        <EmptyState icon={<Wallet size={20} />} title={tt('money.balances.noMoney')}>
          {tt('money.form.noAccount')}
        </EmptyState>
      ) : d ? (
        <div style={{ padding: '0 var(--gutter) 28px', display: 'grid', gap: 16, maxWidth: 880 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
            {kpiCards.map(c => (
              <div key={c.key} style={{ ...balanceCardStyle, padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                <span className="faint" style={{ fontSize: 12, fontWeight: 500 }}>{c.label}</span>
                <span
                  className="num"
                  style={{
                    fontSize: 19,
                    fontWeight: 600,
                    letterSpacing: '-0.02em',
                    color: c.tone === 'danger' ? 'var(--red, #dc2626)' : c.tone === 'ok' ? 'var(--green, #16a34a)' : undefined,
                  }}
                >
                  {fmtAmount(c.value)}
                </span>
              </div>
            ))}
          </div>

          {!!d.cash.length && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <h2 style={{ fontSize: 13.5, fontWeight: 600, margin: 0 }}>{tt('money.balances.cash')}</h2>
                <span className="faint" style={{ fontSize: 12 }}>{d.cash.length}</span>
              </div>
              {table(d.cash, tt('money.balances.cash'))}
            </section>
          )}

          {!!d.bank.length && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <h2 style={{ fontSize: 13.5, fontWeight: 600, margin: 0 }}>{tt('money.balances.bank')}</h2>
                <span className="faint" style={{ fontSize: 12 }}>{d.bank.length}</span>
              </div>
              {table(d.bank, tt('money.balances.bank'))}
            </section>
          )}

          {!!d.accountable.length && (
            <section>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <h2 style={{ fontSize: 13.5, fontWeight: 600, margin: 0 }}>{tt('money.balances.accountable')}</h2>
                <span className="faint" style={{ fontSize: 12 }}>{d.accountable.length}</span>
              </div>
              <p className="faint" style={{ fontSize: 12, margin: '0 0 8px' }}>{tt('money.balances.accountableHint')}</p>
              <div className="table-wrap" style={balanceCardStyle}>
                <table className="dtbl" aria-label={tt('money.balances.accountable')}>
                  <thead>
                    <tr>
                      <th style={balanceTh}>{tt('money.refs.name')}</th>
                      <th style={{ ...balanceTh, width: 160 }} className="r">{tt('money.calendar.colBalance')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.accountable.map(a => (
                      <tr key={a.memberId}>
                        <td style={balanceTd}>{a.name}</td>
                        <td style={{ ...balanceTd, fontWeight: 500 }} className="r num">{fmtAmount(a.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- ДДС ---------------- */

export function CashFlowPage() {
  const tt = useT();
  const invSettings = useInventorySettings();
  const [from, setFrom] = React.useState(yearStart());
  const [to, setTo] = React.useState(today());
  const [groupBy, setGroupBy] = React.useState('item');
  const q = useCashFlowReport({ from, to, groupBy });
  const d = q.data;
  const showDeptGroup = (invSettings.data?.useDepartmentsInAccounting ?? false) || groupBy === 'department';
  return (
    <div className="page flush">
      <Head title={tt('money.cashFlow.title')} lead={tt('money.cashFlow.subtitle')}>
        <Field label={tt('money.common.from')}>{p => <DateInput {...p} value={from} onChange={v => setFrom(v)} />}</Field>
        <Field label={tt('money.common.to')}>{p => <DateInput {...p} value={to} onChange={v => setTo(v)} />}</Field>
        <Field label={tt('money.cashFlow.groupBy')}>
          {p => (
            <Select
              id={p.id}
              value={groupBy}
              onValueChange={setGroupBy}
              options={[
                { value: 'item', label: tt('money.cashFlow.item') },
                { value: 'account', label: tt('money.cashFlow.account') },
                { value: 'month', label: tt('money.cashFlow.month') },
                ...(showDeptGroup ? [{ value: 'department', label: 'Подразделение' }] : []),
              ]}
              aria-label={tt('money.cashFlow.groupBy')}
            />
          )}
        </Field>
      </Head>
      <Loading q={q} />
      {d && !d.rows.length ? (
        <EmptyState icon={<Wallet size={20} />} title={tt('money.cashFlow.empty')} />
      ) : d ? (
        <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px', maxWidth: 960 }}>
          <table className="dtbl" aria-label={tt('money.cashFlow.title')}>
            <thead>
              <tr>
                <th>{groupBy === 'item' ? tt('money.cashFlow.item') : groupBy === 'month' ? tt('money.cashFlow.month') : groupBy === 'department' ? 'Подразделение' : tt('money.cashFlow.account')}</th>
                {groupBy === 'account' && <th className="r">{tt('money.cashFlow.opening')}</th>}
                <th className="r">{tt('money.cashFlow.income')}</th>
                <th className="r">{tt('money.cashFlow.expense')}</th>
                <th className="r">{tt('money.cashFlow.net')}</th>
                {groupBy === 'account' && <th className="r">{tt('money.cashFlow.closing')}</th>}
              </tr>
            </thead>
            <tbody>
              {d.rows.map(r => (
                <tr key={r.key}>
                  <td>{r.name}</td>
                  {groupBy === 'account' && <td className="r num">{fmtAmount(r.opening ?? '0')}</td>}
                  <td className="r num">{fmtAmount(r.income)}</td>
                  <td className="r num">{fmtAmount(r.expense)}</td>
                  <td className="r num">{fmtAmount(r.net)}</td>
                  {groupBy === 'account' && <td className="r num">{fmtAmount(r.closing ?? '0')}</td>}
                </tr>
              ))}
              <tr className="bold">
                <td>{tt('money.common.total')}</td>
                {groupBy === 'account' && <td />}
                <td className="r num">{fmtAmount(d.totals.income)}</td>
                <td className="r num">{fmtAmount(d.totals.expense)}</td>
                <td className="r num">{fmtAmount(d.totals.net)}</td>
                {groupBy === 'account' && <td />}
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- задолженность ---------------- */

export function DebtsPage({ side }: { side: 'customer' | 'supplier' }) {
  const tt = useT();
  const [asOf, setAsOf] = React.useState(today());
  const q = useDebtReport(side, asOf);
  const d = q.data;
  const customer = side === 'customer';
  return (
    <div className="page flush">
      <Head title={customer ? tt('money.debts.receivables') : tt('money.debts.payables')} lead={customer ? tt('money.debts.receivablesSubtitle') : tt('money.debts.payablesSubtitle')}>
        <Field label={tt('money.common.asOf')}>{p => <DateInput {...p} value={asOf} onChange={v => setAsOf(v)} />}</Field>
      </Head>
      <Loading q={q} />
      {d && !d.rows.length ? (
        <EmptyState icon={<Wallet size={20} />} title={tt('money.debts.empty')} />
      ) : d ? (
        <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px', maxWidth: 1040 }}>
          <table className="dtbl" aria-label={tt('money.debts.counterparty')}>
            <thead>
              <tr>
                <th>{tt('money.debts.counterparty')}</th>
                {/* шире: в строках документов здесь «Срок оплаты: 25 нояб. 2026» */}
                <th style={{ width: 230 }}>{tt('money.debts.mode')}</th>
                <th style={{ width: 130 }} className="r">{tt('money.debts.debt')}</th>
                <th style={{ width: 130 }} className="r">{tt('money.debts.overdue')}</th>
                <th style={{ width: 130 }} className="r">{tt('money.debts.advance')}</th>
              </tr>
            </thead>
            <tbody>
              {d.rows.map(r => (
                <React.Fragment key={r.companyId}>
                  <tr>
                    <td>
                      <Link to={`/crm/companies?open=${r.companyId}`} className="crm-link">{r.companyName}</Link>
                    </td>
                    <td className="muted">{tt(`money.settlementMode.${r.mode as 'by_documents'}`)}</td>
                    <td className="r num">{fmtAmount(r.debt)}</td>
                    <td className="r num" style={{ color: Number(r.overdue) > 0 ? 'var(--danger, #c0392b)' : undefined }}>{fmtAmount(r.overdue)}</td>
                    <td className="r num">{fmtAmount(r.advance)}</td>
                  </tr>
                  {r.docs.map(x => (
                    <tr key={x.documentId} className="faint">
                      <td style={{ paddingLeft: 28 }}>
                        <Link to={`/documents/${x.documentId}`} className="crm-link">{typeLabel(x.type)} {x.number ?? ''}</Link> · {fmtDate(x.date)}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{x.dueDate ? `${tt('money.debts.due')}: ${fmtDate(x.dueDate)}` : ''}</td>
                      <td className="r num">{fmtAmount(x.amount)}</td>
                      <td className="r num">{x.overdueDays > 0 ? `${x.overdueDays}` : ''}</td>
                      <td />
                    </tr>
                  ))}
                </React.Fragment>
              ))}
              <tr className="bold">
                <td colSpan={2}>{tt('money.common.total')}</td>
                <td className="r num">{fmtAmount(d.totals.debt)}</td>
                <td className="r num">{fmtAmount(d.totals.overdue)}</td>
                <td className="r num">{fmtAmount(d.totals.advance)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}

/* ---------------- кассы и статьи ДДС ---------------- */

export function MoneyReferencesPage() {
  const tt = useT();
  const canManage = useCanManage();
  const registers = useCashRegisters();
  const items = useCashFlowItems();
  const orgs = useOrganizations();
  const api = useRefsApi();
  const [regName, setRegName] = React.useState('');
  const [itemName, setItemName] = React.useState('');
  const [itemKind, setItemKind] = React.useState('expense');
  const [group, setGroup] = React.useState('operating');
  const orgName = (id: string) => orgs.data?.find(o => o.id === id)?.name ?? '';

  return (
    <div className="page flush">
      <Head title={tt('money.refs.title')} lead={tt('money.refs.subtitle')} />
      <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px', display: 'grid', gap: 24, maxWidth: 880 }}>
        <section>
          <h3>{tt('money.refs.registers')}</h3>
          {!(registers.data ?? []).filter(r => !r.archivedAt).length && <p className="faint">{tt('money.refs.noRegisters')}</p>}
          <table className="dtbl">
            <tbody>
              {(registers.data ?? []).filter(r => !r.archivedAt).map(r => (
                <tr key={r.id}>
                  <td>{r.name}</td>
                  <td className="muted">{orgName(r.organizationId)}</td>
                  <td className="r">{canManage && <Button size="sm" variant="ghost" onClick={() => void api.archive('cash-registers', r.id)}>{tt('money.refs.archive')}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {canManage && (
            <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-end' }}>
              <Field label={tt('money.refs.name')}>{p => <Input {...p} value={regName} onChange={e => setRegName(e.target.value)} />}</Field>
              <Button
                disabled={!regName.trim()}
                onClick={() =>
                  void api.create('cash-registers', { name: regName.trim() }).then(() => setRegName(''))
                }
              >
                {tt('money.refs.addRegister')}
              </Button>
            </div>
          )}
        </section>
        <section>
          <h3>{tt('money.refs.items')}</h3>
          <table className="dtbl">
            <thead>
              <tr>
                <th>{tt('money.refs.name')}</th>
                <th style={{ width: 130 }}>{tt('money.refs.kind')}</th>
                <th style={{ width: 200 }}>{tt('money.refs.group')}</th>
                <th style={{ width: 100 }} />
              </tr>
            </thead>
            <tbody>
              {(items.data ?? []).filter(i => !i.archivedAt).map(i => (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td>{tt(`money.refs.${i.kind}`)}</td>
                  <td className="muted">{tt(`money.refs.${i.flowGroup}`)}</td>
                  <td>{i.systemKey ? <Badge tone="gray">{tt('money.refs.system')}</Badge> : canManage && <Button size="sm" variant="ghost" onClick={() => void api.archive('cash-flow-items', i.id)}>{tt('money.refs.archive')}</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {canManage && (
            <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'flex-end' }}>
              <Field label={tt('money.refs.name')}>{p => <Input {...p} value={itemName} onChange={e => setItemName(e.target.value)} />}</Field>
              <Field label={tt('money.refs.kind')}>
                {p => <Select id={p.id} value={itemKind} onValueChange={setItemKind} options={[{ value: 'income', label: tt('money.refs.income') }, { value: 'expense', label: tt('money.refs.expense') }]} aria-label={tt('money.refs.kind')} />}
              </Field>
              <Field label={tt('money.refs.group')}>
                {p => (
                  <Select
                    id={p.id}
                    value={group}
                    onValueChange={setGroup}
                    options={[
                      { value: 'operating', label: tt('money.refs.operating') },
                      { value: 'investing', label: tt('money.refs.investing') },
                      { value: 'financing', label: tt('money.refs.financing') },
                    ]}
                    aria-label={tt('money.refs.group')}
                  />
                )}
              </Field>
              <Button disabled={!itemName.trim()} onClick={() => void api.create('cash-flow-items', { name: itemName.trim(), kind: itemKind, flowGroup: group }).then(() => setItemName(''))}>
                {tt('money.refs.addItem')}
              </Button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
