/* Drill-down (расшифровка ячейки OLAP до первичных документов/строк) для кубов sales, finance, production. */
import { sql, type SQL } from 'drizzle-orm';
import type { OlapDrilldownInput, OlapDrilldownItem, OlapDrilldownResult } from '@erp/shared';
import type { Db } from '../client';

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

function pushPeriodFilter(where: SQL[], col: SQL, dims: Record<string, string>) {
  if (dims.period_month) where.push(sql`to_char(${col}, 'YYYY-MM') = ${dims.period_month}`);
  if (dims.period_quarter) where.push(sql`to_char(${col}, 'YYYY-"Q"Q') = ${dims.period_quarter}`);
  if (dims.period_year) where.push(sql`to_char(${col}, 'YYYY') = ${dims.period_year}`);
  if (dims.period_day) where.push(sql`to_char(${col}, 'YYYY-MM-DD') = ${dims.period_day}`);
}

function pushNullableUuid(where: SQL[], col: SQL, val: string | undefined, emptyToken: string) {
  if (!val) return;
  if (val === emptyToken) where.push(sql`${col} is null`);
  else if (isUuid(val)) where.push(sql`${col} = ${val}::uuid`);
}

async function drillSales(db: Db, ws: string, input: OlapDrilldownInput, seeCost: boolean, allowedDepartmentIds?: string[]): Promise<OlapDrilldownResult> {
  const d = input.dims;
  const where: SQL[] = [
    sql`doc.workspace_id = ${ws}::uuid`,
    sql`doc.status = 'posted'`,
    sql`doc.type in ('realization', 'customer_return')`,
  ];
  if (input.dateFrom) where.push(sql`doc.date >= ${input.dateFrom}::date`);
  if (input.dateTo) where.push(sql`doc.date <= ${input.dateTo}::date`);
  pushPeriodFilter(where, sql`doc.date`, d);
  if (d.product && isUuid(d.product)) where.push(sql`l.product_id = ${d.product}::uuid`);
  pushNullableUuid(where, sql`p.category_id`, d.category, 'uncategorized');
  pushNullableUuid(where, sql`doc.counterparty_id`, d.company, 'unassigned');
  pushNullableUuid(where, sql`doc.responsible_id`, d.responsible, 'unassigned');
  pushNullableUuid(where, sql`doc.warehouse_id`, d.warehouse, 'unassigned');
  if (d.organization && isUuid(d.organization)) where.push(sql`doc.organization_id = ${d.organization}::uuid`);
  if (d.head_organization && isUuid(d.head_organization)) {
    where.push(sql`exists (select 1 from organizations o where o.workspace_id = doc.workspace_id and o.id = doc.organization_id and coalesce(o.parent_organization_id, o.id) = ${d.head_organization}::uuid)`);
  }
  pushNullableUuid(where, sql`doc.department_id`, d.department, 'unassigned');
  if (allowedDepartmentIds) {
    where.push(allowedDepartmentIds.length ? sql`doc.department_id in (${sql.join(allowedDepartmentIds.map(id => sql`${id}::uuid`), sql`, `)})` : sql`false`);
  }
  if (d.doc_type) where.push(sql`doc.type = ${d.doc_type}`);

  const cogsCte = seeCost
    ? sql`with line_cogs as (
        select m.document_line_id, round(sum(abs(m.qty) * m.cost), 2)::numeric(18,2) as cogs
        from stock_moves m where m.workspace_id = ${ws}::uuid and m.document_line_id is not null group by m.document_line_id
      )`
    : sql``;
  const cogsJoin = seeCost ? sql`left join line_cogs lc on lc.document_line_id = l.id` : sql``;
  const cogsSel = seeCost
    ? sql`round(coalesce(lc.cogs, 0) * (case when doc.type = 'customer_return' then -1 else 1 end), 2)::double precision as cost`
    : sql`null::double precision as cost`;

  const rows = (await db.execute(sql`
    ${cogsCte}
    select doc.id::text as document_id, coalesce(doc.number, '') as number, to_char(doc.date, 'YYYY-MM-DD') as date,
           doc.type::text as doc_type, coalesce(p.name, '') as title, coalesce(c.name, '') as subtitle,
           round(l.qty * (case when doc.type = 'customer_return' then -1 else 1 end), 3)::double precision as qty,
           round(l.net * (case when doc.type = 'customer_return' then -1 else 1 end), 2)::double precision as amount,
           ${cogsSel}
    from documents doc
    join document_lines l on l.workspace_id = doc.workspace_id and l.document_id = doc.id
    join products p on p.workspace_id = l.workspace_id and p.id = l.product_id
    left join companies c on c.workspace_id = doc.workspace_id and c.id = doc.counterparty_id
    ${cogsJoin}
    where ${sql.join(where, sql` and `)}
    order by doc.date desc, doc.number desc
    limit ${input.limit + 1}
  `)) as unknown as Record<string, unknown>[];

  return mapResult('sales', rows, input.limit);
}

async function drillFinance(db: Db, ws: string, input: OlapDrilldownInput, allowedDepartmentIds?: string[]): Promise<OlapDrilldownResult> {
  const d = input.dims;
  const where: SQL[] = [sql`cm.workspace_id = ${ws}::uuid`];
  if (input.dateFrom) where.push(sql`cm.date >= ${input.dateFrom}::date`);
  if (input.dateTo) where.push(sql`cm.date <= ${input.dateTo}::date`);
  pushPeriodFilter(where, sql`cm.date`, d);
  if (d.flow_group) where.push(sql`cfi.flow_group = ${d.flow_group}`);
  if (d.cash_flow_item && isUuid(d.cash_flow_item)) where.push(sql`cm.cash_flow_item_id = ${d.cash_flow_item}::uuid`);
  pushNullableUuid(where, sql`cm.cost_item_id`, d.cost_item, 'unassigned');
  if (d.direction) where.push(sql`cm.direction = ${d.direction}`);
  if (d.account_kind) where.push(sql`cm.account_kind = ${d.account_kind}`);
  if (d.account && isUuid(d.account)) {
    where.push(sql`(cm.bank_account_id = ${d.account}::uuid or cm.cash_register_id = ${d.account}::uuid or cm.member_id = ${d.account}::uuid)`);
  }
  pushNullableUuid(where, sql`coalesce(pl.counterparty_id, doc.counterparty_id)`, d.company, 'unassigned');
  pushNullableUuid(where, sql`doc.organization_id`, d.organization, 'unassigned');
  if (d.head_organization && isUuid(d.head_organization)) {
    where.push(sql`exists (select 1 from organizations o where o.workspace_id = doc.workspace_id and o.id = doc.organization_id and coalesce(o.parent_organization_id, o.id) = ${d.head_organization}::uuid)`);
  }
  pushNullableUuid(where, sql`cm.department_id`, d.department, 'unassigned');
  if (allowedDepartmentIds) {
    where.push(allowedDepartmentIds.length ? sql`cm.department_id in (${sql.join(allowedDepartmentIds.map(id => sql`${id}::uuid`), sql`, `)})` : sql`false`);
  }
  pushNullableUuid(where, sql`pl.object_id`, d.object, 'unassigned');
  pushNullableUuid(where, sql`cm.investment_project_id`, d.investment_project, 'unassigned');

  const rows = (await db.execute(sql`
    select doc.id::text as document_id, coalesce(doc.number, '') as number, to_char(cm.date, 'YYYY-MM-DD') as date,
           cm.direction::text as doc_type, coalesce(cfi.name, '') as title,
           coalesce(c.name, nullif(trim(ba.bank_name || ' · ' || right(ba.account, 4)), '·'), cr.name, '') as subtitle,
           null::double precision as qty,
           round(case when cm.direction = 'in' then cm.amount else -cm.amount end, 2)::double precision as amount,
           null::double precision as cost
    from cash_moves cm
    join documents doc on doc.workspace_id = cm.workspace_id and doc.id = cm.document_id
    join cash_flow_items cfi on cfi.workspace_id = cm.workspace_id and cfi.id = cm.cash_flow_item_id
    left join payment_lines pl on pl.workspace_id = cm.workspace_id and pl.id = cm.line_id
    left join companies c on c.workspace_id = cm.workspace_id and c.id = coalesce(pl.counterparty_id, doc.counterparty_id)
    left join bank_accounts ba on ba.workspace_id = cm.workspace_id and ba.id = cm.bank_account_id
    left join cash_registers cr on cr.workspace_id = cm.workspace_id and cr.id = cm.cash_register_id
    where ${sql.join(where, sql` and `)}
    order by cm.date desc, doc.number desc
    limit ${input.limit + 1}
  `)) as unknown as Record<string, unknown>[];

  return mapResult('finance', rows, input.limit);
}

async function drillProduction(db: Db, ws: string, input: OlapDrilldownInput, seeCost: boolean, allowedDepartmentIds?: string[]): Promise<OlapDrilldownResult> {
  const d = input.dims;
  const where: SQL[] = [
    sql`pi.workspace_id = ${ws}::uuid`,
    sql`doc.type = 'production'`,
    sql`doc.status = 'posted'`,
  ];
  if (input.dateFrom) where.push(sql`doc.date >= ${input.dateFrom}::date`);
  if (input.dateTo) where.push(sql`doc.date <= ${input.dateTo}::date`);
  pushPeriodFilter(where, sql`doc.date`, d);
  if (d.item && isUuid(d.item)) where.push(sql`pi.item_id = ${d.item}::uuid`);
  pushNullableUuid(where, sql`ph.work_center_id`, d.work_center, 'unassigned');
  pushNullableUuid(where, sql`ph.stage_id`, d.stage, 'final');
  if (d.organization && isUuid(d.organization)) where.push(sql`doc.organization_id = ${d.organization}::uuid`);
  if (d.head_organization && isUuid(d.head_organization)) {
    where.push(sql`exists (select 1 from organizations o where o.workspace_id = doc.workspace_id and o.id = doc.organization_id and coalesce(o.parent_organization_id, o.id) = ${d.head_organization}::uuid)`);
  }
  pushNullableUuid(where, sql`doc.department_id`, d.department, 'unassigned');
  if (allowedDepartmentIds) {
    where.push(allowedDepartmentIds.length ? sql`doc.department_id in (${sql.join(allowedDepartmentIds.map(id => sql`${id}::uuid`), sql`, `)})` : sql`false`);
  }
  pushNullableUuid(where, sql`doc.warehouse_id`, d.warehouse, 'unassigned');
  pushNullableUuid(where, sql`doc.responsible_id`, d.responsible, 'unassigned');
  if (d.defect_mode === 'none') where.push(sql`pi.defect_mode is null`);
  else if (d.defect_mode) where.push(sql`pi.defect_mode = ${d.defect_mode}`);

  const costSel = seeCost
    ? sql`round(coalesce(pi.stage_cost, 0) + pi.closing_cost, 2)::double precision as amount`
    : sql`null::double precision as amount`;

  const rows = (await db.execute(sql`
    select doc.id::text as document_id, coalesce(doc.number, '') as number, to_char(doc.date, 'YYYY-MM-DD') as date,
           'production' as doc_type, coalesce(mi.name, '') as title, coalesce(wc.name, '') as subtitle,
           round(greatest(pi.qty - pi.defect_qty, 0), 3)::double precision as qty,
           ${costSel},
           null::double precision as cost
    from production_items pi
    join documents doc on doc.workspace_id = pi.workspace_id and doc.id = pi.document_id
    join manufactured_items mi on mi.workspace_id = pi.workspace_id and mi.id = pi.item_id
    left join production_headers ph on ph.workspace_id = doc.workspace_id and ph.document_id = doc.id
    left join work_centers wc on wc.workspace_id = ph.workspace_id and wc.id = ph.work_center_id
    where ${sql.join(where, sql` and `)}
    order by doc.date desc, doc.number desc
    limit ${input.limit + 1}
  `)) as unknown as Record<string, unknown>[];

  return mapResult('production', rows, input.limit);
}

function mapResult(cube: OlapDrilldownResult['cube'], rows: Record<string, unknown>[], limit: number): OlapDrilldownResult {
  const truncated = rows.length > limit;
  const sliced = truncated ? rows.slice(0, limit) : rows;
  const items: OlapDrilldownItem[] = sliced.map(r => ({
    documentId: String(r.document_id ?? ''),
    number: String(r.number ?? ''),
    date: String(r.date ?? ''),
    docType: String(r.doc_type ?? ''),
    title: String(r.title ?? ''),
    subtitle: String(r.subtitle ?? ''),
    qty: r.qty === null || r.qty === undefined ? null : Number(r.qty),
    amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
    cost: r.cost === null || r.cost === undefined ? null : Number(r.cost),
  }));
  return { cube, items, truncated };
}

export async function runOlapDrilldown(db: Db, ws: string, input: OlapDrilldownInput, seeCost: boolean, allowedDepartmentIds?: string[]): Promise<OlapDrilldownResult> {
  switch (input.cube) {
    case 'sales':
      return drillSales(db, ws, input, seeCost, allowedDepartmentIds);
    case 'finance':
      return drillFinance(db, ws, input, allowedDepartmentIds);
    case 'production':
      return drillProduction(db, ws, input, seeCost, allowedDepartmentIds);
  }
}
