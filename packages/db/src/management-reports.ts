/* Управленческая отчётность для собственника: ОПиУ (P&L) по месяцам и Управленческий баланс.
   Все цифры берутся из уже проведённых документов и регистров без двойной записи по плану счетов. */
import { sql } from 'drizzle-orm';
import { dec, fmt } from '@erp/shared';
import type { Db } from './client';
import { accountableBalances, cashBalances } from './payments';
import { payrollBalances } from './payroll';
import { debtReport } from './settlements';

export interface PnlMonthRow {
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

export interface PnlReport {
  from: string;
  to: string;
  organizationId: string | null;
  months: PnlMonthRow[];
  totals: Omit<PnlMonthRow, 'month'>;
}

export interface ManagementBalanceLine {
  key: 'cash' | 'accountable_asset' | 'inventory' | 'receivables' | 'supplier_advances' | 'payables' | 'customer_advances' | 'payroll_debt' | 'accountable_debt' | 'equity';
  amount: string;
}

export interface ManagementBalanceReport {
  asOf: string;
  assets: ManagementBalanceLine[];
  liabilities: ManagementBalanceLine[];
  equity: ManagementBalanceLine;
  totals: {
    assets: string;
    liabilities: string;
    equity: string;
    liabilitiesAndEquity: string;
  };
}

function pct(part: bigint, whole: bigint): string | null {
  if (whole === 0n) return null;
  return ((Number(part) / Number(whole)) * 100).toFixed(1);
}

function buildMonths(from: string, to: string): string[] {
  const res: string[] = [];
  const [fy, fm] = from.slice(0, 7).split('-').map(Number);
  const [ty, tm] = to.slice(0, 7).split('-').map(Number);
  if (!fy || !fm || !ty || !tm) return res;
  let y = fy;
  let m = fm;
  while (y < ty || (y === ty && m <= tm)) {
    res.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
    if (res.length > 36) break;
  }
  return res;
}

export async function pnlReport(db: Db, workspaceId: string, q: { from: string; to: string; organizationId?: string | undefined }): Promise<PnlReport> {
  const orgCond = q.organizationId ? sql`and d.organization_id = ${q.organizationId}` : sql``;

  const [revRows, cogsRows, otherRows, payrollRows] = await Promise.all([
    db.execute(sql`
      select to_char(d.date, 'YYYY-MM') as m,
             coalesce(sum(case when d.type = 'customer_return' then -d.total else d.total end), 0)::text as s
      from documents d
      where d.workspace_id = ${workspaceId}
        and d.status = 'posted'
        and d.type in ('realization', 'act', 'customer_return')
        and d.date >= ${q.from} and d.date <= ${q.to}
        ${orgCond}
      group by 1
    `),
    db.execute(sql`
      select to_char(d.date, 'YYYY-MM') as m,
             coalesce(sum(-sm.qty * sm.cost), 0)::text as s
      from stock_moves sm
      join documents d on d.id = sm.document_id and d.workspace_id = sm.workspace_id
      where sm.workspace_id = ${workspaceId}
        and d.status = 'posted'
        and d.type in ('realization', 'customer_return')
        and d.date >= ${q.from} and d.date <= ${q.to}
        ${orgCond}
      group by 1
    `),
    db.execute(sql`
      select to_char(d.date, 'YYYY-MM') as m,
             coalesce(sum(l.amount), 0)::text as s
      from other_cost_lines l
      join documents d on d.id = l.document_id and d.workspace_id = l.workspace_id
      where l.workspace_id = ${workspaceId}
        and d.status = 'posted'
        and d.type = 'other_costs'
        and d.date >= ${q.from} and d.date <= ${q.to}
        ${orgCond}
      group by 1
    `),
    db.execute(sql`
      select to_char(d.date, 'YYYY-MM') as m,
             coalesce(sum(d.total), 0)::text as s
      from documents d
      where d.workspace_id = ${workspaceId}
        and d.status = 'posted'
        and d.type = 'payroll'
        and d.date >= ${q.from} and d.date <= ${q.to}
        ${orgCond}
      group by 1
    `),
  ]);

  const toMap = (rows: unknown) => {
    const map = new Map<string, bigint>();
    for (const r of (rows as { m: string; s: string }[])) map.set(r.m, dec(r.s));
    return map;
  };
  const revMap = toMap(revRows);
  const cogsMap = toMap(cogsRows);
  const otherMap = toMap(otherRows);
  const payMap = toMap(payrollRows);

  const monthKeys = buildMonths(q.from, q.to);
  let tRev = 0n;
  let tCogs = 0n;
  let tOther = 0n;
  let tPay = 0n;

  const months: PnlMonthRow[] = monthKeys.map(m => {
    const rev = revMap.get(m) ?? 0n;
    const cogs = cogsMap.get(m) ?? 0n;
    const gross = rev - cogs;
    const other = otherMap.get(m) ?? 0n;
    const pay = payMap.get(m) ?? 0n;
    const net = gross - other - pay;
    tRev += rev;
    tCogs += cogs;
    tOther += other;
    tPay += pay;
    return {
      month: m,
      revenue: fmt(rev, 2),
      cogs: fmt(cogs, 2),
      grossProfit: fmt(gross, 2),
      grossMarginPct: pct(gross, rev),
      otherCosts: fmt(other, 2),
      payroll: fmt(pay, 2),
      netProfit: fmt(net, 2),
      netMarginPct: pct(net, rev),
    };
  });

  const tGross = tRev - tCogs;
  const tNet = tGross - tOther - tPay;
  return {
    from: q.from,
    to: q.to,
    organizationId: q.organizationId ?? null,
    months,
    totals: {
      revenue: fmt(tRev, 2),
      cogs: fmt(tCogs, 2),
      grossProfit: fmt(tGross, 2),
      grossMarginPct: pct(tGross, tRev),
      otherCosts: fmt(tOther, 2),
      payroll: fmt(tPay, 2),
      netProfit: fmt(tNet, 2),
      netMarginPct: pct(tNet, tRev),
    },
  };
}

export async function managementBalanceReport(db: Db, workspaceId: string, asOf: string): Promise<ManagementBalanceReport> {
  const [cash, accList, custDebt, suppDebt, payrollMap, invRows] = await Promise.all([
    cashBalances(db, workspaceId, asOf),
    accountableBalances(db, workspaceId, asOf),
    debtReport(db, workspaceId, 'customer', asOf),
    debtReport(db, workspaceId, 'supplier', asOf),
    payrollBalances(db, workspaceId, asOf),
    db.execute(sql`
      select coalesce(sum(sm.qty * sm.cost), 0)::text as s
      from stock_moves sm
      where sm.workspace_id = ${workspaceId}
        and sm.moved_at <= ${asOf}
    `),
  ]);

  const cashAmt = dec(cash.totals.all);
  let accAsset = 0n;
  let accDebt = 0n;
  for (const a of accList) {
    const v = dec(a.balance);
    if (v > 0n) accAsset += v;
    else if (v < 0n) accDebt += -v;
  }
  const invAmt = dec(((invRows as unknown as { s: string }[])[0]?.s) ?? '0');
  const recAmt = dec(custDebt.totals.debt);
  const suppAdvAmt = dec(suppDebt.totals.advance);

  const payAmt = dec(suppDebt.totals.debt);
  const custAdvAmt = dec(custDebt.totals.advance);
  let payrollDebt = 0n;
  for (const v of payrollMap.values()) {
    if (v > 0n) payrollDebt += v;
  }

  const totalAssets = cashAmt + accAsset + invAmt + recAmt + suppAdvAmt;
  const totalLiabilities = payAmt + custAdvAmt + payrollDebt + accDebt;
  const equityAmt = totalAssets - totalLiabilities;

  return {
    asOf,
    assets: [
      { key: 'cash', amount: fmt(cashAmt, 2) },
      { key: 'accountable_asset', amount: fmt(accAsset, 2) },
      { key: 'inventory', amount: fmt(invAmt, 2) },
      { key: 'receivables', amount: fmt(recAmt, 2) },
      { key: 'supplier_advances', amount: fmt(suppAdvAmt, 2) },
    ],
    liabilities: [
      { key: 'payables', amount: fmt(payAmt, 2) },
      { key: 'customer_advances', amount: fmt(custAdvAmt, 2) },
      { key: 'payroll_debt', amount: fmt(payrollDebt, 2) },
      { key: 'accountable_debt', amount: fmt(accDebt, 2) },
    ],
    equity: { key: 'equity', amount: fmt(equityAmt, 2) },
    totals: {
      assets: fmt(totalAssets, 2),
      liabilities: fmt(totalLiabilities, 2),
      equity: fmt(equityAmt, 2),
      liabilitiesAndEquity: fmt(totalLiabilities + equityAmt, 2),
    },
  };
}
