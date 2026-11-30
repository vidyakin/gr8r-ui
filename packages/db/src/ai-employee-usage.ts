import { sql } from 'drizzle-orm';
import { aiEmployeeUsageQuery, type AiBudgetLine, type AiExpenseLine, type AiEmployeeUsageQuery } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';

export async function aiEmployeeUsage(db: Db, ws: string, period: AiEmployeeUsageQuery) {
  const today = new Date().toISOString().slice(0, 10);
  const from = period.from ?? (period.to ?? today).slice(0, 7) + '-01';
  const to = period.to ?? today;
  if (from > to) throw new DomainError(422, 'ai_usage_period', 'The date range is invalid');
  const configured = aiEmployeeUsageQuery.safeParse({ usdRubRate: process.env.AI_EMPLOYEE_USD_RUB_RATE });
  const usdRubRate = period.usdRubRate ?? (configured.success ? configured.data.usdRubRate : undefined) ?? null;
  const [rows, budgets] = await Promise.all([
    db.execute<AiExpenseLine>(sql`
      select case
          when grouping(r.employee_id) = 0 then 'employee'
          when grouping(r.company_id) = 0 then 'company'
          when grouping(r.department_id) = 0 then 'department'
          else 'total'
        end as dimension,
        coalesce(r.employee_id, r.company_id, r.department_id) as id,
        coalesce(e.name, c.name, d.name) as name,
        count(*)::int as runs,
        coalesce(sum(r.prompt_tokens), 0)::text as "promptTokens",
        coalesce(sum(r.completion_tokens), 0)::text as "completionTokens",
        coalesce(sum(r.cost_usd), 0)::text as "costUsd",
        round(coalesce(sum(r.cost_usd), 0) * ${usdRubRate}::numeric, 2)::text as "costRub"
      from ai_employee_runs r
      left join ai_employees e on e.workspace_id = r.workspace_id and e.id = r.employee_id
      left join companies c on c.workspace_id = r.workspace_id and c.id = r.company_id
      left join departments d on d.workspace_id = r.workspace_id and d.id = r.department_id
      where r.workspace_id = ${ws}
        and r.created_at >= (${from}::date::timestamp at time zone 'UTC')
        and r.created_at < ((${to}::date + 1)::timestamp at time zone 'UTC')
      group by grouping sets ((), (r.employee_id, e.name), (r.company_id, c.name), (r.department_id, d.name))
      order by dimension, sum(r.cost_usd) desc nulls last, name
    `),
    db.execute<AiBudgetLine>(sql`
      select p.id, p.name,
        coalesce(sum(r.cost_usd), 0)::text as "spentUsd", p.monthly_budget_limit::text as "limitUsd",
        case
          when coalesce(sum(r.cost_usd), 0) >= p.monthly_budget_limit then 'reached'
          when coalesce(sum(r.cost_usd), 0) >= p.monthly_budget_limit * 0.8 then 'near'
          else 'ok'
        end as state
      from ai_model_profiles p
      left join ai_employee_runs r on r.workspace_id = p.workspace_id and r.model_profile_id = p.id
        and r.created_at >= date_trunc('month', statement_timestamp(), 'UTC')
      where p.workspace_id = ${ws} and p.archived_at is null and p.monthly_budget_limit is not null
      group by p.id
      order by p.name
    `),
  ]);
  return { from, to, usdRubRate, rows, budgets };
}
