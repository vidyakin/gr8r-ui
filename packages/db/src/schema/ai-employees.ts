import { check, foreignKey, index, integer, numeric, pgTable, primaryKey, text, unique, uuid, uniqueIndex, boolean, jsonb, type PgTableExtraConfigValue } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { AI_ADAPTER_PROVIDERS, AI_EMPLOYEE_OUTPUTS, AI_EMPLOYEE_SAMPLE_KINDS, AI_EMPLOYEE_ARTIFACT_KINDS, type AiEmployeeArtifactResult, type AiEmployeeFlowResult, AI_EMPLOYEE_TEMPLATE_KEYS } from '@erp/shared';
import { archivedAt, createdAt, pk, ts, updatedAt } from './columns';
import { flowRuns } from './automations';
import { companies } from './crm';
import { projects } from './work';
import { aiAgentSessions } from './ai-agent';
import { kbFolders, kbItems } from './kb';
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
  companyId: uuid('company_id'),
  departmentId: uuid('department_id'),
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
  foreignKey({ columns: [t.workspaceId, t.employeeId, t.versionId], foreignColumns: [aiEmployeeVersions.workspaceId, aiEmployeeVersions.employeeId, aiEmployeeVersions.id], name: 'ai_employee_runs_employee_version_fk' }),
  foreignKey({ columns: [t.workspaceId, t.sessionId], foreignColumns: [aiAgentSessions.workspaceId, aiAgentSessions.id], name: 'ai_employee_runs_session_fk' }).onDelete('set null'),
  index('ai_employee_runs_period_idx').on(t.workspaceId, t.createdAt),
  index('ai_employee_runs_profile_month_idx').on(t.workspaceId, t.modelProfileId, t.createdAt),
  check('ai_employee_runs_status_check', sql`${t.status} in ('succeeded','failed')`),
  check('ai_employee_runs_prompt_tokens_check', sql`${t.promptTokens} >= 0`),
  check('ai_employee_runs_completion_tokens_check', sql`${t.completionTokens} >= 0`),
  check('ai_employee_runs_cost_usd_check', sql`${t.costUsd} >= 0`),
  check('ai_employee_runs_latency_ms_check', sql`${t.latencyMs} >= 0`),
]);

export const aiEmployees = pgTable('ai_employees', {
  id: pk(),
  workspaceId: wsCol(),
  name: text('name').notNull(),
  roleTitle: text('role_title').notNull(),
  avatar: text('avatar').notNull().default(''),
  modelProfileId: uuid('model_profile_id').notNull(),
  companyId: uuid('company_id'),
  projectId: uuid('project_id'),
  departmentIds: uuid('department_ids').array().notNull().default(sql`'{}'::uuid[]`),
  kbFolderIds: uuid('kb_folder_ids').array().notNull().default(sql`'{}'::uuid[]`),
  allowedTools: text('allowed_tools').array().notNull().default(sql`'{}'::text[]`),
  currentVersionId: uuid('current_version_id'),
  clientTeamId: uuid('client_team_id'),
  templateKey: text('template_key', { enum: AI_EMPLOYEE_TEMPLATE_KEYS }),
  isActive: boolean('is_active').notNull().default(true),
  archivedAt: archivedAt(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t): PgTableExtraConfigValue[] => [
  uniqueIndex('ai_employees_client_team_role_uq').on(t.workspaceId, t.clientTeamId, t.templateKey).where(sql`${t.archivedAt} is null`),
  foreignKey({ columns: [t.workspaceId, t.clientTeamId], foreignColumns: [aiEmployeeClientTeams.workspaceId, aiEmployeeClientTeams.id], name: 'ai_employees_client_team_fk' }),
  unique('ai_employees_workspace_id_id_key').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.modelProfileId], foreignColumns: [aiModelProfiles.workspaceId, aiModelProfiles.id], name: 'ai_employees_workspace_id_model_profile_id_fkey' }),
  foreignKey({ columns: [t.workspaceId, t.companyId], foreignColumns: [companies.workspaceId, companies.id], name: 'ai_employees_workspace_id_company_id_fkey' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id], name: 'ai_employees_workspace_id_project_id_fkey' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.id, t.currentVersionId], foreignColumns: [aiEmployeeVersions.workspaceId, aiEmployeeVersions.employeeId, aiEmployeeVersions.id], name: 'ai_employees_current_version_fk' }),
]);

export const aiEmployeeVersions = pgTable('ai_employee_versions', {
  id: pk(),
  workspaceId: wsCol(),
  employeeId: uuid('employee_id').notNull(),
  versionNum: integer('version_num').notNull(),
  systemPrompt: text('system_prompt').notNull(),
  outputSchemaKind: text('output_schema_kind', { enum: AI_EMPLOYEE_OUTPUTS }).notNull(),
  styleProfileJson: jsonb('style_profile_json'),
  createdBy: uuid('created_by').notNull(),
  createdAt: createdAt(),
}, (t): PgTableExtraConfigValue[] => [
  unique('ai_employee_versions_workspace_id_employee_id_id_key').on(t.workspaceId, t.employeeId, t.id),
  unique('ai_employee_versions_workspace_id_employee_id_version_num_key').on(t.workspaceId, t.employeeId, t.versionNum),
  foreignKey({ columns: [t.workspaceId, t.employeeId], foreignColumns: [aiEmployees.workspaceId, aiEmployees.id], name: 'ai_employee_versions_workspace_id_employee_id_fkey' }).onDelete('cascade'),
  check('ai_employee_versions_version_num_check', sql`${t.versionNum} > 0`),
  check('ai_employee_versions_output_schema_kind_check', sql`${t.outputSchemaKind} in ('answer','tz','protocol','tasks_proposal','client_reply','analysis')`),
]);

export const aiEmployeeSamples = pgTable('ai_employee_samples', {
  id: pk(),
  workspaceId: wsCol(),
  employeeId: uuid('employee_id').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  kind: text('kind', { enum: AI_EMPLOYEE_SAMPLE_KINDS }).notNull(),
  sourceItemId: uuid('source_item_id'),
  createdAt: createdAt(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.employeeId], foreignColumns: [aiEmployees.workspaceId, aiEmployees.id], name: 'ai_employee_samples_workspace_id_employee_id_fkey' }).onDelete('cascade'),
  index('ai_employee_samples_employee_idx').on(t.workspaceId, t.employeeId, t.createdAt.desc()),
  check('ai_employee_samples_kind_check', sql`${t.kind} in ('tz','reply','protocol','spec')`),
]);

export const aiEmployeeArtifacts = pgTable('ai_employee_artifacts', {
  id: pk(),
  workspaceId: wsCol(),
  employeeId: uuid('employee_id').notNull(),
  runId: uuid('run_id').notNull(),
  rootId: uuid('root_id').notNull(),
  title: text('title').notNull(),
  kind: text('kind', { enum: AI_EMPLOYEE_ARTIFACT_KINDS }).notNull(),
  contentMd: text('content_md').notNull(),
  structuredJson: jsonb('structured_json').$type<AiEmployeeArtifactResult>().notNull(),
  sourceItemIds: uuid('source_item_ids').array().notNull().default(sql`'{}'::uuid[]`),
  companyId: uuid('company_id'),
  projectId: uuid('project_id'),
  targetFolderId: uuid('target_folder_id'),
  kbItemId: uuid('kb_item_id'),
  kbItemVersion: integer('kb_item_version'),
  versionNum: integer('version_num').notNull(),
  status: text('status', { enum: ['draft', 'pending_approval', 'approved', 'rejected'] }).notNull().default('draft'),
  approvalProcessId: uuid('approval_process_id'),
  createdTaskIds: uuid('created_task_ids').array().notNull().default(sql`'{}'::uuid[]`),
  createdBy: uuid('created_by').notNull(),
  decidedBy: uuid('decided_by'),
  decidedAt: ts('decided_at'),
  createdAt: createdAt(),
}, t => [
  unique('ai_employee_artifacts_workspace_id_id_key').on(t.workspaceId, t.id),
  unique('ai_employee_artifacts_workspace_id_run_id_key').on(t.workspaceId, t.runId),
  unique('ai_employee_artifacts_workspace_id_root_id_version_num_key').on(t.workspaceId, t.rootId, t.versionNum),
  foreignKey({ columns: [t.workspaceId, t.employeeId], foreignColumns: [aiEmployees.workspaceId, aiEmployees.id], name: 'ai_employee_artifacts_workspace_id_employee_id_fkey' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.runId], foreignColumns: [aiEmployeeRuns.workspaceId, aiEmployeeRuns.id], name: 'ai_employee_artifacts_workspace_id_run_id_fkey' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.rootId], foreignColumns: [t.workspaceId, t.id], name: 'ai_employee_artifacts_workspace_id_root_id_fkey' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.targetFolderId], foreignColumns: [kbFolders.workspaceId, kbFolders.id], name: 'ai_employee_artifacts_workspace_id_target_folder_id_fkey' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.kbItemId], foreignColumns: [kbItems.workspaceId, kbItems.id], name: 'ai_employee_artifacts_workspace_id_kb_item_id_fkey' }).onDelete('set null'),
  index('ai_employee_artifacts_employee_idx').on(t.workspaceId, t.employeeId, t.createdAt.desc()),
  check('ai_employee_artifacts_kind_check', sql`${t.kind} in ('tz','protocol','tasks_proposal','client_reply','analysis')`),
  check('ai_employee_artifacts_version_num_check', sql`${t.versionNum} > 0`),
  check('ai_employee_artifacts_status_check', sql`${t.status} in ('draft','pending_approval','approved','rejected')`),
]);

export const aiEmployeeClientTeams = pgTable('ai_employee_client_teams', {
  id: pk(),
  workspaceId: wsCol(),
  companyId: uuid('company_id').notNull(),
  projectId: uuid('project_id'),
  folderId: uuid('folder_id').notNull(),
  createdAt: createdAt(),
}, t => [
  unique('ai_employee_client_teams_workspace_id_id_key').on(t.workspaceId, t.id),
  unique('ai_employee_client_teams_workspace_id_company_id_project_id_key').on(t.workspaceId, t.companyId, t.projectId).nullsNotDistinct(),
  unique('ai_employee_client_teams_workspace_id_folder_id_key').on(t.workspaceId, t.folderId),
  foreignKey({ columns: [t.workspaceId, t.companyId], foreignColumns: [companies.workspaceId, companies.id], name: 'ai_employee_client_teams_workspace_id_company_id_fkey' }),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [projects.workspaceId, projects.id], name: 'ai_employee_client_teams_workspace_id_project_id_fkey' }),
  foreignKey({ columns: [t.workspaceId, t.folderId], foreignColumns: [kbFolders.workspaceId, kbFolders.id], name: 'ai_employee_client_teams_workspace_id_folder_id_fkey' }),
]);

export const aiEmployeeFlowInvocations = pgTable('ai_employee_flow_invocations', {
  workspaceId: wsCol(),
  flowRunId: uuid('flow_run_id').notNull(),
  nodeId: text('node_id').notNull(),
  output: jsonb('output').$type<AiEmployeeFlowResult>(),
  createdAt: createdAt(),
}, t => [
  primaryKey({ columns: [t.workspaceId, t.flowRunId, t.nodeId] }),
  foreignKey({ columns: [t.workspaceId, t.flowRunId], foreignColumns: [flowRuns.workspaceId, flowRuns.id], name: 'ai_employee_flow_invocations_workspace_id_flow_run_id_fkey' }).onDelete('cascade'),
]);
