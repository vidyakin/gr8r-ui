/* OLAP-куб «Финансы и ДДС» поверх регистра движений денег `cash_moves`.
   Ленивые JOIN: справочники (статьи ДДС/затрат, контрагенты, счета/кассы, объекты, инвестпроекты) подключаются только при выборе. */
import { sql, type SQL } from 'drizzle-orm';
import type { OlapCubeMeta, OlapDataRow, OlapQueryInput, OlapQueryResult } from '@erp/shared';
import type { Db } from '../client';

export const FINANCE_CUBE_META: OlapCubeMeta = {
  id: 'finance',
  dimensions: [
    { key: 'period_month', group: 'time' },
    { key: 'period_quarter', group: 'time' },
    { key: 'period_year', group: 'time' },
    { key: 'period_day', group: 'time' },
    { key: 'flow_group', group: 'entity' },
    { key: 'cash_flow_item', group: 'entity' },
    { key: 'cost_item', group: 'entity' },
    { key: 'direction', group: 'doc' },
    { key: 'account_kind', group: 'doc' },
    { key: 'account', group: 'entity' },
    { key: 'company', group: 'entity' },
    { key: 'organization', group: 'entity' },
    { key: 'head_organization', group: 'entity' },
    { key: 'department', group: 'entity' },
    { key: 'object', group: 'entity' },
    { key: 'investment_project', group: 'entity' },
  ],
  measures: [
    { key: 'inflow', format: 'currency' },
    { key: 'outflow', format: 'currency' },
    { key: 'net_flow', format: 'currency' },
    { key: 'ops_count', format: 'number' },
  ],
  defaultRows: ['flow_group', 'cash_flow_item'],
  defaultCols: ['period_month'],
  defaultMeasures: ['net_flow'],
};

interface DimSpec {
  idExpr: SQL;
  labelExpr: SQL;
  joins: readonly string[];
}

const FIN_DIMS: Record<string, DimSpec> = {
  period_month: { idExpr: sql`to_char(cm.date, 'YYYY-MM')`, labelExpr: sql`to_char(cm.date, 'YYYY-MM')`, joins: [] },
  period_quarter: { idExpr: sql`to_char(cm.date, 'YYYY-"Q"Q')`, labelExpr: sql`to_char(cm.date, 'YYYY-"Q"Q')`, joins: [] },
  period_year: { idExpr: sql`to_char(cm.date, 'YYYY')`, labelExpr: sql`to_char(cm.date, 'YYYY')`, joins: [] },
  period_day: { idExpr: sql`to_char(cm.date, 'YYYY-MM-DD')`, labelExpr: sql`to_char(cm.date, 'YYYY-MM-DD')`, joins: [] },
  flow_group: { idExpr: sql`cfi.flow_group::text`, labelExpr: sql`cfi.flow_group::text`, joins: ['cfi'] },
  cash_flow_item: { idExpr: sql`cm.cash_flow_item_id::text`, labelExpr: sql`coalesce(cfi.name, '')`, joins: ['cfi'] },
  cost_item: { idExpr: sql`coalesce(cm.cost_item_id::text, 'unassigned')`, labelExpr: sql`coalesce(ci.name, '')`, joins: ['ci'] },
  direction: { idExpr: sql`cm.direction::text`, labelExpr: sql`cm.direction::text`, joins: [] },
  account_kind: { idExpr: sql`cm.account_kind::text`, labelExpr: sql`cm.account_kind::text`, joins: [] },
  account: {
    idExpr: sql`coalesce(cm.bank_account_id::text, cm.cash_register_id::text, cm.member_id::text, 'unassigned')`,
    labelExpr: sql`coalesce(nullif(trim(ba.bank_name || ' · ' || right(ba.account, 4)), '·'), cr.name, mb.name, '')`,
    joins: ['accounts'],
  },
  company: {
    idExpr: sql`coalesce(pl.counterparty_id::text, d.counterparty_id::text, 'unassigned')`,
    labelExpr: sql`coalesce(c.name, '')`,
    joins: ['doc', 'pl', 'company'],
  },
  organization: { idExpr: sql`coalesce(d.organization_id::text, 'unassigned')`, labelExpr: sql`coalesce(o.name, '')`, joins: ['doc', 'org'] },
  head_organization: { idExpr: sql`coalesce(o.parent_organization_id::text, o.id::text, 'unassigned')`, labelExpr: sql`coalesce(ho.name, o.name, '')`, joins: ['doc', 'org', 'head_org'] },
  department: { idExpr: sql`coalesce(cm.department_id::text, 'unassigned')`, labelExpr: sql`coalesce(dep.name, '')`, joins: ['dep'] },
  object: { idExpr: sql`coalesce(pl.object_id::text, 'unassigned')`, labelExpr: sql`coalesce(obj.name, '')`, joins: ['pl', 'obj'] },
  investment_project: { idExpr: sql`coalesce(cm.investment_project_id::text, 'unassigned')`, labelExpr: sql`coalesce(ip.name, '')`, joins: ['ip'] },
};

const FIN_MEASURES: Record<string, SQL> = {
  inflow: sql`round(coalesce(sum(case when cm.direction = 'in' then cm.amount else 0 end), 0), 2)::double precision`,
  outflow: sql`round(coalesce(sum(case when cm.direction = 'out' then cm.amount else 0 end), 0), 2)::double precision`,
  net_flow: sql`round(coalesce(sum(case when cm.direction = 'in' then cm.amount else -cm.amount end), 0), 2)::double precision`,
  ops_count: sql`count(*)::double precision`,
};

function buildJoins(needed: Set<string>): SQL {
  const parts: SQL[] = [];
  if (needed.has('cfi')) parts.push(sql`join cash_flow_items cfi on cfi.workspace_id = cm.workspace_id and cfi.id = cm.cash_flow_item_id`);
  if (needed.has('ci')) parts.push(sql`left join cost_items ci on ci.workspace_id = cm.workspace_id and ci.id = cm.cost_item_id`);
  if (needed.has('doc')) parts.push(sql`join documents d on d.workspace_id = cm.workspace_id and d.id = cm.document_id`);
  if (needed.has('pl')) parts.push(sql`left join payment_lines pl on pl.workspace_id = cm.workspace_id and pl.id = cm.line_id`);
  if (needed.has('company')) parts.push(sql`left join companies c on c.workspace_id = cm.workspace_id and c.id = coalesce(pl.counterparty_id, d.counterparty_id)`);
  if (needed.has('org')) parts.push(sql`left join organizations o on o.workspace_id = d.workspace_id and o.id = d.organization_id`);
  if (needed.has('head_org')) parts.push(sql`left join organizations ho on ho.workspace_id = o.workspace_id and ho.id = coalesce(o.parent_organization_id, o.id)`);
  if (needed.has('dep')) parts.push(sql`left join departments dep on dep.workspace_id = cm.workspace_id and dep.id = cm.department_id`);
  if (needed.has('obj')) parts.push(sql`left join objects obj on obj.workspace_id = cm.workspace_id and obj.id = pl.object_id`);
  if (needed.has('ip')) parts.push(sql`left join investment_projects ip on ip.workspace_id = cm.workspace_id and ip.id = cm.investment_project_id`);
  if (needed.has('accounts')) {
    parts.push(sql`left join bank_accounts ba on ba.workspace_id = cm.workspace_id and ba.id = cm.bank_account_id`);
    parts.push(sql`left join cash_registers cr on cr.workspace_id = cm.workspace_id and cr.id = cm.cash_register_id`);
    parts.push(sql`left join members mb on mb.workspace_id = cm.workspace_id and mb.id = cm.member_id`);
  }
  return parts.length ? sql.join(parts, sql` `) : sql``;
}

export async function queryFinanceCube(db: Db, workspaceId: string, input: OlapQueryInput, allowedDepartmentIds?: string[]): Promise<OlapQueryResult> {
  const validRows = input.rows.filter(k => k in FIN_DIMS);
  const validCols = input.cols.filter(k => k in FIN_DIMS && !validRows.includes(k));
  const allDims = [...validRows, ...validCols];
  const validMeasures = input.measures.filter(k => k in FIN_MEASURES);
  const measures = validMeasures.length ? validMeasures : ['net_flow'];

  const neededJoins = new Set<string>();
  for (const d of allDims) FIN_DIMS[d]!.joins.forEach(j => neededJoins.add(j));
  if (input.organizationId) neededJoins.add('doc');
  if (input.companyId) {
    neededJoins.add('doc');
    neededJoins.add('pl');
  }

  const whereParts: SQL[] = [sql`cm.workspace_id = ${workspaceId}::uuid`];
  if (input.dateFrom) whereParts.push(sql`cm.date >= ${input.dateFrom}::date`);
  if (input.dateTo) whereParts.push(sql`cm.date <= ${input.dateTo}::date`);
  if (input.organizationId) whereParts.push(sql`d.organization_id = ${input.organizationId}::uuid`);
  if (input.consolidate !== false && !input.organizationId) whereParts.push(sql`cm.is_intercompany = false`);
  if (input.departmentId) whereParts.push(sql`cm.department_id = ${input.departmentId}::uuid`);
  if (allowedDepartmentIds) {
    whereParts.push(allowedDepartmentIds.length ? sql`cm.department_id in (${sql.join(allowedDepartmentIds.map(id => sql`${id}::uuid`), sql`, `)})` : sql`false`);
  }
  if (input.companyId) whereParts.push(sql`coalesce(pl.counterparty_id, d.counterparty_id) = ${input.companyId}::uuid`);

  const joinsSql = buildJoins(neededJoins);
  const whereSql = sql.join(whereParts, sql` and `);
  const measureSelects = measures.map(m => sql`${FIN_MEASURES[m]!} as ${sql.identifier(`m_${m}`)}`);
  const dimSelects = allDims.flatMap(d => [
    sql`${FIN_DIMS[d]!.idExpr} as ${sql.identifier(`id_${d}`)}`,
    sql`${FIN_DIMS[d]!.labelExpr} as ${sql.identifier(`lbl_${d}`)}`,
  ]);
  const selectList = sql.join([...dimSelects, ...measureSelects], sql`, `);
  const groupBySql = allDims.length
    ? sql`group by ${sql.join(allDims.flatMap((_, i) => [sql.raw(String(i * 2 + 1)), sql.raw(String(i * 2 + 2))]), sql`, `)}`
    : sql``;
  const orderBySql = allDims.length ? sql`order by abs(${FIN_MEASURES[measures[0]!]!}) desc nulls last` : sql``;

  const [rawRows, rawTotals] = await Promise.all([
    db.execute(sql`
      select ${selectList}
      from cash_moves cm
      ${joinsSql}
      where ${whereSql}
      ${groupBySql}
      ${orderBySql}
      limit ${input.limit + 1}
    `) as unknown as Promise<Record<string, unknown>[]>,
    db.execute(sql`
      select ${sql.join(measureSelects, sql`, `)}
      from cash_moves cm
      ${joinsSql}
      where ${whereSql}
    `) as unknown as Promise<Record<string, unknown>[]>,
  ]);

  const truncated = rawRows.length > input.limit;
  const sliced = truncated ? rawRows.slice(0, input.limit) : rawRows;
  const items: OlapDataRow[] = sliced.map(r => {
    const dims: Record<string, string> = {};
    const dimIds: Record<string, string> = {};
    for (const d of allDims) {
      dimIds[d] = String(r[`id_${d}`] ?? '');
      dims[d] = String(r[`lbl_${d}`] ?? '');
    }
    const values: Record<string, number | null> = {};
    for (const m of measures) {
      const v = r[`m_${m}`];
      values[m] = v === null || v === undefined ? null : Number(v);
    }
    return { dims, dimIds, values };
  });

  const totRow = rawTotals[0] ?? {};
  const totals: Record<string, number | null> = {};
  for (const m of measures) {
    const v = totRow[`m_${m}`];
    totals[m] = v === null || v === undefined ? null : Number(v);
  }

  return { cube: 'finance', rows: validRows, cols: validCols, measures, items, totals, truncated, rowCount: items.length };
}
