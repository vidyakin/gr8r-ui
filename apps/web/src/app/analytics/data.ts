import { useQuery } from '@tanstack/react-query';
import type { OlapCubeId, OlapCubeMeta, OlapDrilldownInput, OlapDrilldownResult, OlapQueryInput, OlapQueryResult } from '@erp/shared';
import { API_BASE, ok } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';

export const OLAP_CUBE_LABELS: Record<OlapCubeId, string> = {
  sales: 'Продажи и маржа',
  finance: 'Финансы и ДДС',
  production: 'Производство',
};

export const OLAP_DIM_LABELS: Record<string, string> = {
  period_month: 'Месяц',
  period_quarter: 'Квартал',
  period_year: 'Год',
  period_day: 'День',
  category: 'Категория товара',
  product: 'Товар',
  company: 'Контрагент',
  responsible: 'Менеджер',
  warehouse: 'Склад',
  organization: 'Организация',
  head_organization: 'Головная организация',
  department: 'Подразделение',
  doc_type: 'Вид документа',
  flow_group: 'Вид деятельности',
  cash_flow_item: 'Статья ДДС',
  cost_item: 'Статья затрат',
  direction: 'Направление',
  account_kind: 'Тип счёта',
  account: 'Счёт / Касса',
  object: 'Объект',
  investment_project: 'Инвестпроект',
  item: 'Изделие',
  work_center: 'Участок / Цех',
  stage: 'Этап',
  defect_mode: 'Режим брака',
};

export const OLAP_MEASURE_LABELS: Record<string, string> = {
  revenue: 'Выручка',
  qty: 'Количество',
  discount: 'Скидка',
  doc_count: 'Документов',
  avg_check: 'Средний чек',
  cogs: 'Себестоимость',
  gross_profit: 'Валовая прибыль',
  margin_pct: 'Маржа %',
  inflow: 'Поступления',
  outflow: 'Расход',
  net_flow: 'Чистый поток',
  ops_count: 'Операций',
  good_qty: 'Годное',
  defect_qty: 'Брак',
  defect_pct: 'Брак %',
  release_count: 'Выпусков',
  total_cost: 'Себестоимость',
  unit_cost: 'Себест. ед.',
  planned_cost: 'План себест.',
  alloc_cost: 'Затраты смены',
  closing_cost: 'Косвенные',
  defect_cost: 'Стоимость брака',
};

export const OLAP_ENUM_LABELS: Record<string, Record<string, string>> = {
  doc_type: { realization: 'Реализация', customer_return: 'Возврат покупателя' },
  flow_group: { operating: 'Операционная', investing: 'Инвестиционная', financing: 'Финансовая' },
  direction: { in: 'Приход', out: 'Расход' },
  account_kind: { bank: 'Банк', cash: 'Касса', accountable: 'Подотчёт' },
  defect_mode: { none: 'Без брака', waste: 'На склад отходов', cost: 'В себестоимость годного', expense: 'Списание брака' },
};

export interface OlapPreset {
  id: string;
  label: string;
  rows: string[];
  cols: string[];
  measures: string[];
}

export const CUBE_PRESETS: Record<OlapCubeId, OlapPreset[]> = {
  sales: [
    { id: 'cat-month', label: 'Категории × Месяцы', rows: ['category', 'product'], cols: ['period_month'], measures: ['revenue'] },
    { id: 'mgr-profit', label: 'Менеджеры × Прибыль', rows: ['responsible', 'company'], cols: [], measures: ['revenue', 'cogs', 'gross_profit', 'margin_pct'] },
    { id: 'client-quarter', label: 'Клиенты × Кварталы', rows: ['company'], cols: ['period_quarter'], measures: ['revenue', 'doc_count'] },
    { id: 'wh-cat', label: 'Склады × Категории', rows: ['warehouse', 'category'], cols: [], measures: ['revenue', 'qty', 'discount'] },
    { id: 'dept-month', label: 'Подразделения × Месяцы', rows: ['department', 'category'], cols: ['period_month'], measures: ['revenue'] },
  ],
  finance: [
    { id: 'dds-month', label: 'ДДС × Месяцы', rows: ['flow_group', 'cash_flow_item'], cols: ['period_month'], measures: ['net_flow'] },
    { id: 'dds-dept', label: 'ДДС по подразделениям', rows: ['department', 'flow_group'], cols: ['period_month'], measures: ['net_flow'] },
    { id: 'dds-in-out', label: 'Приход / Расход по статьям', rows: ['flow_group', 'cash_flow_item'], cols: [], measures: ['inflow', 'outflow', 'net_flow'] },
    { id: 'cost-month', label: 'Статьи затрат × Месяцы', rows: ['cost_item'], cols: ['period_month'], measures: ['outflow'] },
    { id: 'accounts', label: 'По кассам и счетам', rows: ['account_kind', 'account'], cols: [], measures: ['inflow', 'outflow', 'net_flow'] },
    { id: 'companies', label: 'По контрагентам', rows: ['company'], cols: [], measures: ['inflow', 'outflow', 'net_flow', 'ops_count'] },
  ],
  production: [
    { id: 'wc-item-month', label: 'Участки × Изделия × Месяцы', rows: ['work_center', 'item'], cols: ['period_month'], measures: ['good_qty'] },
    { id: 'item-cost', label: 'Себестоимость по изделиям', rows: ['item'], cols: [], measures: ['good_qty', 'total_cost', 'unit_cost', 'planned_cost'] },
    { id: 'defects', label: 'Брак по участкам и изделиям', rows: ['work_center', 'item'], cols: [], measures: ['qty', 'good_qty', 'defect_qty', 'defect_pct', 'defect_cost'] },
    { id: 'stages-month', label: 'Этапы × Месяцы', rows: ['stage', 'item'], cols: ['period_month'], measures: ['good_qty', 'total_cost'] },
  ],
};

export function useOlapCubes() {
  const ws = useWsId();
  const ready = useModuleReady('analytics');
  return useQuery({
    queryKey: ['ws', ws, 'analytics', 'cubes'],
    enabled: ready && !!ws,
    queryFn: () => call<{ items: OlapCubeMeta[] }>(ws, 'GET', '/analytics/cubes'),
    staleTime: 60_000,
  });
}

export function useOlapQuery(input: OlapQueryInput, enabled: boolean) {
  const ws = useWsId();
  const ready = useModuleReady('analytics');
  return useQuery({
    queryKey: ['ws', ws, 'analytics', 'query', input],
    enabled: ready && !!ws && enabled && input.measures.length > 0,
    queryFn: () => call<OlapQueryResult>(ws, 'POST', '/analytics/query', input),
    placeholderData: prev => prev,
  });
}

export function useOlapDrilldown(input: OlapDrilldownInput | null) {
  const ws = useWsId();
  const ready = useModuleReady('analytics');
  return useQuery({
    queryKey: ['ws', ws, 'analytics', 'drilldown', input],
    enabled: ready && !!ws && !!input,
    queryFn: () => call<OlapDrilldownResult>(ws, 'POST', '/analytics/drilldown', input!),
  });
}

export async function downloadOlapXlsx(ws: string, input: OlapQueryInput) {
  const res = await fetch(`${API_BASE()}/analytics/export`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', 'X-Workspace-Id': ws },
    body: JSON.stringify(input),
  });
  if (!res.ok) await ok(res);
  const stamp = input.dateTo || new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = `olap-${input.cube}-${stamp}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
