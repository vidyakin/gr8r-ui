import { check, foreignKey, index, integer, numeric, pgTable, text, unique, uuid, boolean } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { AI_ADAPTER_PROVIDERS } from '@erp/shared';
import { archivedAt, createdAt, pk, updatedAt } from './columns';
import { wsCol } from './tenant';

const aiMoney = (name: string) => numeric(name, { precision: 18, scale: 6 });

export const aiAdapters = pgTable('ai_adapters', {
  id: pk(),
  workspaceId: wsCol(),
  name: text('name').notNull(),
  provider: text('provider', { enum: AI_ADAPTER_PROVIDERS }).notNull(),
  baseUrl: text('base_url').notNull(),
  secretName: text('secret_name'),
  isActive: boolean('is_active').notNull().default(true),
  archivedAt: archivedAt(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('ai_adapters_workspace_id_id_key').on(t.workspaceId, t.id),
  check('ai_adapters_provider_check', sql`${t.provider} in ('openai','openrouter','vllm','ollama','custom')`),
]);

export const aiModelProfiles = pgTable('ai_model_profiles', {
  id: pk(),
  workspaceId: wsCol(),
  adapterId: uuid('adapter_id').notNull(),
  name: text('name').notNull(),
  modelId: text('model_id').notNull(),
  inputPricePer1m: aiMoney('input_price_per_1m').notNull(),
  outputPricePer1m: aiMoney('output_price_per_1m').notNull(),
  maxTokens: integer('max_tokens').notNull(),
  temperature: numeric('temperature', { precision: 4, scale: 3 }).notNull(),
  monthlyBudgetLimit: aiMoney('monthly_budget_limit'),
  archivedAt: archivedAt(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('ai_model_profiles_workspace_id_id_key').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.adapterId], foreignColumns: [aiAdapters.workspaceId, aiAdapters.id], name: 'ai_model_profiles_workspace_id_adapter_id_fkey' }),
  check('ai_model_profiles_input_price_per_1m_check', sql`${t.inputPricePer1m} >= 0`),
  check('ai_model_profiles_output_price_per_1m_check', sql`${t.outputPricePer1m} >= 0`),
  check('ai_model_profiles_max_tokens_check', sql`${t.maxTokens} between 1 and 65536`),
  check('ai_model_profiles_temperature_check', sql`${t.temperature} between 0 and 2`),
  check('ai_model_profiles_monthly_budget_limit_check', sql`${t.monthlyBudgetLimit} >= 0`),
]);

export const aiEmployeeRuns = pgTable('ai_employee_runs', {
  id: pk(),
  workspaceId: wsCol(),
  employeeId: uuid('employee_id'),
  versionId: uuid('version_id'),
  sessionId: uuid('session_id'),
  modelProfileId: uuid('model_profile_id').notNull(),
  status: text('status', { enum: ['succeeded', 'failed'] }).notNull(),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  costUsd: numeric('cost_usd', { precision: 25, scale: 12 }).notNull().default('0'),
  latencyMs: integer('latency_ms').notNull(),
  errorCode: text('error_code'),
  createdAt: createdAt(),
}, t => [
  unique('ai_employee_runs_workspace_id_id_key').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.modelProfileId], foreignColumns: [aiModelProfiles.workspaceId, aiModelProfiles.id], name: 'ai_employee_runs_workspace_id_model_profile_id_fkey' }),
  index('ai_employee_runs_profile_month_idx').on(t.workspaceId, t.modelProfileId, t.createdAt),
  check('ai_employee_runs_status_check', sql`${t.status} in ('succeeded','failed')`),
  check('ai_employee_runs_prompt_tokens_check', sql`${t.promptTokens} >= 0`),
  check('ai_employee_runs_completion_tokens_check', sql`${t.completionTokens} >= 0`),
  check('ai_employee_runs_cost_usd_check', sql`${t.costUsd} >= 0`),
  check('ai_employee_runs_latency_ms_check', sql`${t.latencyMs} >= 0`),
]);
