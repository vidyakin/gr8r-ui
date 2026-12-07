/* OLAP-куб «Производство и себестоимость» поверх проведённых выпусков `production_items`.
   Ленивые JOIN: справочники (изделия, участки, этапы, организации, склады, ответственные, stock_moves) подключаются по запросу. */
import { sql, type SQL } from 'drizzle-orm';
import type { OlapCubeMeta, OlapDataRow, OlapQueryInput, OlapQueryResult } from '@erp/shared';
import type { Db } from '../client';

export const PRODUCTION_CUBE_META: OlapCubeMeta = {
  id: 'production',
  dimensions: [
    { key: 'period_month', group: 'time' },
    { key: 'period_quarter', group: 'time' },
    { key: 'period_year', group: 'time' },
    { key: 'period_day', group: 'time' },
    { key: 'item', group: 'entity' },
    { key: 'work_center', group: 'entity' },
    { key: 'stage', group: 'entity' },
    { key: 'organization', group: 'entity' },
    { key: 'head_organization', group: 'entity' },
    { key: 'department', group: 'entity' },
    { key: 'warehouse', group: 'entity' },
    { key: 'responsible', group: 'entity' },
    { key: 'defect_mode', group: 'doc' },
  ],
  measures: [
    { key: 'good_qty', format: 'number' },
    { key: 'qty', format: 'number' },
    { key: 'defect_qty', format: 'number' },
    { key: 'defect_pct', format: 'percent' },
    { key: 'release_count', format: 'number' },
    { key: 'total_cost', format: 'currency', costOnly: true },
    { key: 'unit_cost', format: 'currency', costOnly: true },
    { key: 'planned_cost', format: 'currency', costOnly: true },
    { key: 'alloc_cost', format: 'currency', costOnly: true },
    { key: 'closing_cost', format: 'currency', costOnly: true },
    { key: 'defect_cost', format: 'currency', costOnly: true },
  ],
  defaultRows: ['work_center', 'item'],
  defaultCols: ['period_month'],
  defaultMeasures: ['good_qty', 'total_cost'],
};

interface DimSpec {
  idExpr: SQL;
  labelExpr: SQL;
  joins: readonly string[];
}

const PROD_DIMS: Record<string, DimSpec> = {
  period_month: { idExpr: sql`to_char(d.date, 'YYYY-MM')`, labelExpr: sql`to_char(d.date, 'YYYY-MM')`, joins: [] },
  period_quarter: { idExpr: sql`to_char(d.date, 'YYYY-"Q"Q')`, labelExpr: sql`to_char(d.date, 'YYYY-"Q"Q')`, joins: [] },
  period_year: { idExpr: sql`to_char(d.date, 'YYYY')`, labelExpr: sql`to_char(d.date, 'YYYY')`, joins: [] },
  period_day: { idExpr: sql`to_char(d.date, 'YYYY-MM-DD')`, labelExpr: sql`to_char(d.date, 'YYYY-MM-DD')`, joins: [] },
  item: { idExpr: sql`pi.item_id::text`, labelExpr: sql`coalesce(mi.name, '')`, joins: ['item'] },
  work_center: { idExpr: sql`coalesce(ph.work_center_id::text, 'unassigned')`, labelExpr: sql`coalesce(wc.name, '')`, joins: ['ph', 'wc'] },
  stage: { idExpr: sql`coalesce(ph.stage_id::text, 'final')`, labelExpr: sql`coalesce(ps.name, '')`, joins: ['ph', 'ps'] },
  organization: { idExpr: sql`d.organization_id::text`, labelExpr: sql`coalesce(o.name, '')`, joins: ['org'] },
  head_organization: { idExpr: sql`coalesce(o.parent_organization_id, o.id)::text`, labelExpr: sql`coalesce(ho.name, o.name, '')`, joins: ['org', 'head_org'] },
  department: { idExpr: sql`coalesce(d.department_id::text, 'unassigned')`, labelExpr: sql`coalesce(dep.name, '')`, joins: ['dep'] },
  warehouse: { idExpr: sql`coalesce(d.warehouse_id::text, 'unassigned')`, labelExpr: sql`coalesce(w.name, '')`, joins: ['wh'] },
  responsible: { idExpr: sql`coalesce(d.responsible_id::text, 'unassigned')`, labelExpr: sql`coalesce(mb.name, '')`, joins: ['mb'] },
  defect_mode: { idExpr: sql`coalesce(pi.defect_mode::text, 'none')`, labelExpr: sql`coalesce(pi.defect_mode::text, 'none')`, joins: [] },
};

const COST_MEASURES = new Set(['total_cost', 'unit_cost', 'planned_cost', 'alloc_cost', 'closing_cost', 'defect_cost']);
const GOOD_EXPR = sql`coalesce(sum(greatest(pi.qty - pi.defect_qty, 0)), 0)`;
const TOTAL_COST_EXPR = sql`coalesce(sum(coalesce(lc.cost, pi.stage_cost, 0) + pi.closing_cost), 0)`;

const PROD_MEASURES: Record<string, SQL> = {
  good_qty: sql`round(${GOOD_EXPR}, 3)::double precision`,
  qty: sql`round(coalesce(sum(pi.qty), 0), 3)::double precision`,
  defect_qty: sql`round(coalesce(sum(pi.defect_qty), 0), 3)::double precision`,
  defect_pct: sql`case when coalesce(sum(pi.qty), 0) = 0 then null else round(coalesce(sum(pi.defect_qty), 0) / sum(pi.qty) * 100.0, 2)::double precision end`,
  release_count: sql`count(distinct d.id)::double precision`,
  total_cost: sql`round(${TOTAL_COST_EXPR}, 2)::double precision`,
  unit_cost: sql`case when ${GOOD_EXPR} = 0 then null else round(${TOTAL_COST_EXPR} / ${GOOD_EXPR}, 2)::double precision end`,
  planned_cost: sql`round(coalesce(sum(pi.qty * coalesce(pi.planned_unit_cost, 0)), 0), 2)::double precision`,
  alloc_cost: sql`round(coalesce(sum(pi.alloc_cost), 0), 2)::double precision`,
  closing_cost: sql`round(coalesce(sum(pi.closing_cost), 0), 2)::double precision`,
  defect_cost: sql`round(coalesce(sum(pi.defect_qty * coalesce(pi.defect_unit_cost, 0)), 0), 2)::double precision`,
};

function buildJoins(needed: Set<string>): SQL {
  const parts: SQL[] = [];
  if (needed.has('item')) parts.push(sql`join manufactured_items mi on mi.workspace_id = pi.workspace_id and mi.id = pi.item_id`);
  if (needed.has('ph')) parts.push(sql`left join production_headers ph on ph.workspace_id = d.workspace_id and ph.document_id = d.id`);
  if (needed.has('wc')) parts.push(sql`left join work_centers wc on wc.workspace_id = ph.workspace_id and wc.id = ph.work_center_id`);
  if (needed.has('ps')) parts.push(sql`left join production_stages ps on ps.workspace_id = ph.workspace_id and ps.id = ph.stage_id`);
  if (needed.has('org')) parts.push(sql`join organizations o on o.workspace_id = d.workspace_id and o.id = d.organization_id`);
  if (needed.has('head_org')) parts.push(sql`left join organizations ho on ho.workspace_id = o.workspace_id and ho.id = coalesce(o.parent_organization_id, o.id)`);
  if (needed.has('dep')) parts.push(sql`left join departments dep on dep.workspace_id = d.workspace_id and dep.id = d.department_id`);
  if (needed.has('wh')) parts.push(sql`left join warehouses w on w.workspace_id = d.workspace_id and w.id = d.warehouse_id`);
  if (needed.has('mb')) parts.push(sql`left join members mb on mb.workspace_id = d.workspace_id and mb.id = d.responsible_id`);
  if (needed.has('cost')) parts.push(sql`left join line_cost lc on lc.document_line_id = pi.document_line_id`);
  return parts.length ? sql.join(parts, sql` `) : sql``;
}

export async function queryProductionCube(db: Db, workspaceId: string, input: OlapQueryInput, seeCost: boolean, allowedDepartmentIds?: string[]): Promise<OlapQueryResult> {
  const validRows = input.rows.filter(k => k in PROD_DIMS);
  const validCols = input.cols.filter(k => k in PROD_DIMS && !validRows.includes(k));
  const allDims = [...validRows, ...validCols];
  const validMeasures = input.measures.filter(k => k in PROD_MEASURES && (seeCost || !COST_MEASURES.has(k)));
  const measures = validMeasures.length ? validMeasures : ['good_qty'];

  const neededJoins = new Set<string>();
  for (const d of allDims) PROD_DIMS[d]!.joins.forEach(j => neededJoins.add(j));
  if (measures.includes('total_cost') || measures.includes('unit_cost')) neededJoins.add('cost');

  const cteParts: SQL[] = [
    sql`m.workspace_id = ${workspaceId}::uuid`,
    sql`m.document_line_id is not null`,
  ];
  if (input.dateFrom) cteParts.push(sql`m.date >= ${input.dateFrom}::date`);
  if (input.dateTo) cteParts.push(sql`m.date <= ${input.dateTo}::date`);

  const cte = neededJoins.has('cost')
    ? sql`with line_cost as (
        select m.document_line_id, round(sum(abs(m.qty) * m.cost), 2)::numeric(18,2) as cost
        from stock_moves m
        where ${sql.join(cteParts, sql` and `)}
        group by m.document_line_id
      )`
    : sql``;

  const whereParts: SQL[] = [
    sql`pi.workspace_id = ${workspaceId}::uuid`,
    sql`d.type = 'production'`,
    sql`d.status = 'posted'`,
  ];
  if (input.dateFrom) whereParts.push(sql`d.date >= ${input.dateFrom}::date`);
  if (input.dateTo) whereParts.push(sql`d.date <= ${input.dateTo}::date`);
  if (input.warehouseId) whereParts.push(sql`d.warehouse_id = ${input.warehouseId}::uuid`);
  if (input.organizationId) whereParts.push(sql`d.organization_id = ${input.organizationId}::uuid`);
  if (input.departmentId) whereParts.push(sql`d.department_id = ${input.departmentId}::uuid`);
  if (allowedDepartmentIds) {
    whereParts.push(allowedDepartmentIds.length ? sql`d.department_id in (${sql.join(allowedDepartmentIds.map(id => sql`${id}::uuid`), sql`, `)})` : sql`false`);
  }
  if (input.responsibleId) whereParts.push(sql`d.responsible_id = ${input.responsibleId}::uuid`);

  const joinsSql = buildJoins(neededJoins);
  const whereSql = sql.join(whereParts, sql` and `);
  const measureSelects = measures.map(m => sql`${PROD_MEASURES[m]!} as ${sql.identifier(`m_${m}`)}`);
  const dimSelects = allDims.flatMap(d => [
    sql`${PROD_DIMS[d]!.idExpr} as ${sql.identifier(`id_${d}`)}`,
    sql`${PROD_DIMS[d]!.labelExpr} as ${sql.identifier(`lbl_${d}`)}`,
  ]);
  const selectList = sql.join([...dimSelects, ...measureSelects], sql`, `);
  const groupBySql = allDims.length
    ? sql`group by ${sql.join(allDims.flatMap((_, i) => [sql.raw(String(i * 2 + 1)), sql.raw(String(i * 2 + 2))]), sql`, `)}`
    : sql``;
  const orderBySql = allDims.length ? sql`order by ${PROD_MEASURES[measures[0]!]!} desc nulls last` : sql``;

  const [rawRows, rawTotals] = await Promise.all([
    db.execute(sql`
      ${cte}
      select ${selectList}
      from production_items pi
      join documents d on d.workspace_id = pi.workspace_id and d.id = pi.document_id
      ${joinsSql}
      where ${whereSql}
      ${groupBySql}
      ${orderBySql}
      limit ${input.limit + 1}
    `) as unknown as Promise<Record<string, unknown>[]>,
    db.execute(sql`
      ${cte}
      select ${sql.join(measureSelects, sql`, `)}
      from production_items pi
      join documents d on d.workspace_id = pi.workspace_id and d.id = pi.document_id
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

  return { cube: 'production', rows: validRows, cols: validCols, measures, items, totals, truncated, rowCount: items.length };
}
