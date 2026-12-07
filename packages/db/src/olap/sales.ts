/* OLAP-куб «Продажи и маржа» поверх проведённых реализаций и возвратов покупателей.
   Ленивые JOIN: справочные таблицы и CTE себестоимости подключаются только при выборе соответствующих разрезов/метрик. */
import { sql, type SQL } from 'drizzle-orm';
import type { OlapCubeMeta, OlapDataRow, OlapQueryInput, OlapQueryResult } from '@erp/shared';
import type { Db } from '../client';

export const SALES_CUBE_META: OlapCubeMeta = {
  id: 'sales',
  dimensions: [
    { key: 'period_month', group: 'time' },
    { key: 'period_quarter', group: 'time' },
    { key: 'period_year', group: 'time' },
    { key: 'period_day', group: 'time' },
    { key: 'category', group: 'entity' },
    { key: 'product', group: 'entity' },
    { key: 'company', group: 'entity' },
    { key: 'responsible', group: 'entity' },
    { key: 'warehouse', group: 'entity' },
    { key: 'organization', group: 'entity' },
    { key: 'head_organization', group: 'entity' },
    { key: 'department', group: 'entity' },
    { key: 'doc_type', group: 'doc' },
  ],
  measures: [
    { key: 'revenue', format: 'currency' },
    { key: 'qty', format: 'number' },
    { key: 'discount', format: 'currency' },
    { key: 'doc_count', format: 'number' },
    { key: 'avg_check', format: 'currency' },
    { key: 'cogs', format: 'currency', costOnly: true },
    { key: 'gross_profit', format: 'currency', costOnly: true },
    { key: 'margin_pct', format: 'percent', costOnly: true },
  ],
  defaultRows: ['category', 'product'],
  defaultCols: ['period_month'],
  defaultMeasures: ['revenue', 'gross_profit'],
};

interface DimSpec {
  idExpr: SQL;
  labelExpr: SQL;
  joins: readonly string[];
}

const SALES_DIMS: Record<string, DimSpec> = {
  period_month: { idExpr: sql`to_char(d.date, 'YYYY-MM')`, labelExpr: sql`to_char(d.date, 'YYYY-MM')`, joins: [] },
  period_quarter: { idExpr: sql`to_char(d.date, 'YYYY-"Q"Q')`, labelExpr: sql`to_char(d.date, 'YYYY-"Q"Q')`, joins: [] },
  period_year: { idExpr: sql`to_char(d.date, 'YYYY')`, labelExpr: sql`to_char(d.date, 'YYYY')`, joins: [] },
  period_day: { idExpr: sql`to_char(d.date, 'YYYY-MM-DD')`, labelExpr: sql`to_char(d.date, 'YYYY-MM-DD')`, joins: [] },
  product: { idExpr: sql`l.product_id::text`, labelExpr: sql`coalesce(p.name, '')`, joins: ['products'] },
  category: { idExpr: sql`coalesce(p.category_id::text, 'uncategorized')`, labelExpr: sql`coalesce(pc.name, '')`, joins: ['products', 'categories'] },
  company: { idExpr: sql`coalesce(d.counterparty_id::text, 'unassigned')`, labelExpr: sql`coalesce(c.name, '')`, joins: ['companies'] },
  responsible: { idExpr: sql`coalesce(d.responsible_id::text, 'unassigned')`, labelExpr: sql`coalesce(mb.name, '')`, joins: ['members'] },
  warehouse: { idExpr: sql`coalesce(d.warehouse_id::text, 'unassigned')`, labelExpr: sql`coalesce(w.name, '')`, joins: ['warehouses'] },
  organization: { idExpr: sql`d.organization_id::text`, labelExpr: sql`coalesce(o.name, '')`, joins: ['organizations'] },
  head_organization: { idExpr: sql`coalesce(o.parent_organization_id, o.id)::text`, labelExpr: sql`coalesce(ho.name, o.name, '')`, joins: ['organizations', 'head_organizations'] },
  department: { idExpr: sql`coalesce(d.department_id::text, 'unassigned')`, labelExpr: sql`coalesce(dep.name, '')`, joins: ['departments'] },
  doc_type: { idExpr: sql`d.type::text`, labelExpr: sql`d.type::text`, joins: [] },
};

const COST_MEASURES = new Set(['cogs', 'gross_profit', 'margin_pct']);
const SIGN = sql`(case when d.type = 'customer_return' then -1 else 1 end)`;
const REV_EXPR = sql`coalesce(sum(l.net * ${SIGN}), 0)`;
const COGS_EXPR = sql`coalesce(sum(coalesce(lc.cogs, 0) * ${SIGN}), 0)`;

const SALES_MEASURES: Record<string, SQL> = {
  revenue: sql`round(${REV_EXPR}, 2)::double precision`,
  qty: sql`round(coalesce(sum(l.qty * ${SIGN}), 0), 3)::double precision`,
  discount: sql`round(coalesce(sum((l.qty / nullif(l.unit_factor, 0)) * l.price * (l.discount_pct / 100.0) * ${SIGN}), 0), 2)::double precision`,
  doc_count: sql`count(distinct d.id)::double precision`,
  avg_check: sql`case when count(distinct d.id) = 0 then null else round(${REV_EXPR} / count(distinct d.id), 2)::double precision end`,
  cogs: sql`round(${COGS_EXPR}, 2)::double precision`,
  gross_profit: sql`round(${REV_EXPR} - ${COGS_EXPR}, 2)::double precision`,
  margin_pct: sql`case when ${REV_EXPR} = 0 then null else round((${REV_EXPR} - ${COGS_EXPR}) / ${REV_EXPR} * 100.0, 2)::double precision end`,
};

function buildJoins(needed: Set<string>): SQL {
  const parts: SQL[] = [];
  if (needed.has('products')) parts.push(sql`join products p on p.workspace_id = l.workspace_id and p.id = l.product_id`);
  if (needed.has('categories')) parts.push(sql`left join product_categories pc on pc.workspace_id = p.workspace_id and pc.id = p.category_id`);
  if (needed.has('companies')) parts.push(sql`left join companies c on c.workspace_id = d.workspace_id and c.id = d.counterparty_id`);
  if (needed.has('members')) parts.push(sql`left join members mb on mb.workspace_id = d.workspace_id and mb.id = d.responsible_id`);
  if (needed.has('warehouses')) parts.push(sql`left join warehouses w on w.workspace_id = d.workspace_id and w.id = d.warehouse_id`);
  if (needed.has('organizations')) parts.push(sql`join organizations o on o.workspace_id = d.workspace_id and o.id = d.organization_id`);
  if (needed.has('head_organizations')) parts.push(sql`left join organizations ho on ho.workspace_id = o.workspace_id and ho.id = coalesce(o.parent_organization_id, o.id)`);
  if (needed.has('departments')) parts.push(sql`left join departments dep on dep.workspace_id = d.workspace_id and dep.id = d.department_id`);
  if (needed.has('cogs')) parts.push(sql`left join line_cogs lc on lc.document_line_id = l.id`);
  return parts.length ? sql.join(parts, sql` `) : sql``;
}

export async function querySalesCube(db: Db, workspaceId: string, input: OlapQueryInput, seeCost: boolean, allowedDepartmentIds?: string[]): Promise<OlapQueryResult> {
  const validRows = input.rows.filter(k => k in SALES_DIMS);
  const validCols = input.cols.filter(k => k in SALES_DIMS && !validRows.includes(k));
  const allDims = [...validRows, ...validCols];
  const validMeasures = input.measures.filter(k => k in SALES_MEASURES && (seeCost || !COST_MEASURES.has(k)));
  const measures = validMeasures.length ? validMeasures : ['revenue'];

  const neededJoins = new Set<string>();
  for (const d of allDims) SALES_DIMS[d]!.joins.forEach(j => neededJoins.add(j));
  if (input.categoryId) neededJoins.add('products');
  if (measures.some(m => COST_MEASURES.has(m))) neededJoins.add('cogs');

  const cteParts: SQL[] = [
    sql`m.workspace_id = ${workspaceId}::uuid`,
    sql`m.document_line_id is not null`,
  ];
  if (input.dateFrom) cteParts.push(sql`m.date >= ${input.dateFrom}::date`);
  if (input.dateTo) cteParts.push(sql`m.date <= ${input.dateTo}::date`);

  const cte = neededJoins.has('cogs')
    ? sql`with line_cogs as (
        select m.document_line_id, round(sum(abs(m.qty) * m.cost), 2)::numeric(18,2) as cogs
        from stock_moves m
        where ${sql.join(cteParts, sql` and `)}
        group by m.document_line_id
      )`
    : sql``;

  const whereParts: SQL[] = [
    sql`d.workspace_id = ${workspaceId}::uuid`,
    sql`d.status = 'posted'`,
    sql`d.type in ('realization', 'customer_return')`,
  ];
  if (input.dateFrom) whereParts.push(sql`d.date >= ${input.dateFrom}::date`);
  if (input.dateTo) whereParts.push(sql`d.date <= ${input.dateTo}::date`);
  if (input.warehouseId) whereParts.push(sql`d.warehouse_id = ${input.warehouseId}::uuid`);
  if (input.organizationId) whereParts.push(sql`d.organization_id = ${input.organizationId}::uuid`);
  if (input.consolidate !== false && !input.organizationId) whereParts.push(sql`d.is_intercompany = false`);
  if (input.departmentId) whereParts.push(sql`d.department_id = ${input.departmentId}::uuid`);
  if (allowedDepartmentIds) {
    whereParts.push(allowedDepartmentIds.length ? sql`d.department_id in (${sql.join(allowedDepartmentIds.map(id => sql`${id}::uuid`), sql`, `)})` : sql`false`);
  }
  if (input.companyId) whereParts.push(sql`d.counterparty_id = ${input.companyId}::uuid`);
  if (input.responsibleId) whereParts.push(sql`d.responsible_id = ${input.responsibleId}::uuid`);
  if (input.categoryId) whereParts.push(sql`p.category_id = ${input.categoryId}::uuid`);

  const joinsSql = buildJoins(neededJoins);
  const whereSql = sql.join(whereParts, sql` and `);
  const measureSelects = measures.map(m => sql`${SALES_MEASURES[m]!} as ${sql.identifier(`m_${m}`)}`);

  const dimSelects = allDims.flatMap(d => [
    sql`${SALES_DIMS[d]!.idExpr} as ${sql.identifier(`id_${d}`)}`,
    sql`${SALES_DIMS[d]!.labelExpr} as ${sql.identifier(`lbl_${d}`)}`,
  ]);
  const selectList = sql.join([...dimSelects, ...measureSelects], sql`, `);
  const groupBySql = allDims.length
    ? sql`group by ${sql.join(allDims.flatMap((_, i) => [sql.raw(String(i * 2 + 1)), sql.raw(String(i * 2 + 2))]), sql`, `)}`
    : sql``;
  const orderBySql = allDims.length ? sql`order by ${sql.identifier(`m_${measures[0]!}`)} desc nulls last` : sql``;

  const [rawRows, rawTotals] = await Promise.all([
    db.execute(sql`
      ${cte}
      select ${selectList}
      from documents d
      join document_lines l on l.workspace_id = d.workspace_id and l.document_id = d.id
      ${joinsSql}
      where ${whereSql}
      ${groupBySql}
      ${orderBySql}
      limit ${input.limit + 1}
    `) as unknown as Promise<Record<string, unknown>[]>,
    db.execute(sql`
      ${cte}
      select ${sql.join(measureSelects, sql`, `)}
      from documents d
      join document_lines l on l.workspace_id = d.workspace_id and l.document_id = d.id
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

  return { cube: 'sales', rows: validRows, cols: validCols, measures, items, totals, truncated, rowCount: items.length };
}
