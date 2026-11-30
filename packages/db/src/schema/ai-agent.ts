import type { AiEmployeeCitation } from '@erp/shared';
import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './columns';
import { members } from './people';
import { aiEmployeeVersions } from './ai-employees';
import { wsCol } from './tenant';

export const aiAgentSessions = pgTable('ai_agent_sessions', {
  id: pk(),
  workspaceId: wsCol(),
  memberId: uuid('member_id').notNull(),
  employeeId: uuid('employee_id'),
  employeeVersionId: uuid('employee_version_id'),
  title: text('title').notNull().default(''),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('ai_agent_sessions_ws_id_uq').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.memberId], foreignColumns: [members.workspaceId, members.id], name: 'ai_agent_sessions_member_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.employeeId, t.employeeVersionId], foreignColumns: [aiEmployeeVersions.workspaceId, aiEmployeeVersions.employeeId, aiEmployeeVersions.id], name: 'ai_agent_sessions_employee_version_fk' }),
  check('ai_agent_sessions_employee_version_check', sql`(${t.employeeId} is null) = (${t.employeeVersionId} is null)`),
  index('ai_agent_sessions_member_idx').on(t.workspaceId, t.memberId, t.updatedAt.desc()),
]);

export const aiAgentMessages = pgTable('ai_agent_messages', {
  id: pk(),
  workspaceId: wsCol(),
  sessionId: uuid('session_id').notNull(),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
  role: text('role', { enum: ['user', 'assistant'] }).notNull(),
  content: text('content').notNull(),
  plan: jsonb('plan'),
  employeeSourceItemIds: uuid('employee_source_item_ids').array(),
  employeeSources: jsonb('employee_sources').$type<AiEmployeeCitation[]>(),
  confirmedAt: ts('confirmed_at'),
  discardedAt: ts('discarded_at'),
  errorCode: text('error_code'),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  createdAt: createdAt(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.sessionId], foreignColumns: [aiAgentSessions.workspaceId, aiAgentSessions.id], name: 'ai_agent_messages_session_fk' }).onDelete('cascade'),
  check('ai_agent_messages_role_chk', sql`${t.role} in ('user', 'assistant')`),
  check('ai_agent_messages_usage_chk', sql`${t.promptTokens} >= 0 and ${t.completionTokens} >= 0`),
  index('ai_agent_messages_session_idx').on(t.workspaceId, t.sessionId, t.seq),
  index('ai_agent_messages_usage_idx').on(t.workspaceId, t.createdAt).where(sql`${t.role} = 'assistant'`),
]);
