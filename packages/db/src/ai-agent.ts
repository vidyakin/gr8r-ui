/* Личные диалоги и расход токенов по воркспейсу за текущие сутки UTC. */
import type { AiEmployeeCitation } from '@erp/shared';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Db } from './client';
import { DomainError } from './errors';
import { aiAgentMessages, aiAgentSessions, documents, workspaces } from './schema';

type AgentCtx = { workspaceId: string; memberId: string };

export async function readAiAgentSettings(db: Db, workspaceId: string, lock?: 'share' | 'update') {
  const query = db.select({ value: sql<unknown>`${workspaces.settings}->'aiAgent'` }).from(workspaces).where(eq(workspaces.id, workspaceId));
  const [ws] = await (lock ? query.for(lock) : query);
  return ws?.value;
}

export async function saveAiAgentSettings(db: Db, workspaceId: string, settings: Record<string, unknown>) {
  await db.update(workspaces).set({
    settings: sql`${workspaces.settings} || ${JSON.stringify({ aiAgent: settings })}::jsonb`,
    updatedAt: new Date(),
  }).where(eq(workspaces.id, workspaceId));
}

export function listAiAgentSessions(db: Db, ctx: AgentCtx) {
  return db.select().from(aiAgentSessions)
    .where(and(eq(aiAgentSessions.workspaceId, ctx.workspaceId), eq(aiAgentSessions.memberId, ctx.memberId), isNull(aiAgentSessions.employeeId)))
    .orderBy(desc(aiAgentSessions.updatedAt), desc(aiAgentSessions.id)).limit(50);
}

export async function createAiAgentSession(db: Db, ctx: AgentCtx, employee?: { employeeId: string; employeeVersionId: string }) {
  const [session] = await db.insert(aiAgentSessions).values({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, ...employee }).returning();
  return session!;
}

export async function getAiAgentSession(db: Db, ctx: AgentCtx, id: string, lock = false, employeeId?: string) {
  const query = db.select().from(aiAgentSessions).where(and(
    eq(aiAgentSessions.workspaceId, ctx.workspaceId), eq(aiAgentSessions.memberId, ctx.memberId), eq(aiAgentSessions.id, id),
    employeeId ? eq(aiAgentSessions.employeeId, employeeId) : isNull(aiAgentSessions.employeeId),
  ));
  const [session] = await (lock ? query.for('update') : query);
  if (!session) throw new DomainError(404, 'not_found', 'Chat not found');
  return session;
}

export async function listAiAgentMessages(db: Db, sessionId: string, limit = 100) {
  const rows = await db.select().from(aiAgentMessages).where(eq(aiAgentMessages.sessionId, sessionId)).orderBy(desc(aiAgentMessages.seq)).limit(limit);
  return rows.reverse();
}

export async function getAiAgentMessage(db: Db, sessionId: string, id: string) {
  const [message] = await db.select().from(aiAgentMessages).where(and(eq(aiAgentMessages.sessionId, sessionId), eq(aiAgentMessages.id, id)));
  if (!message) throw new DomainError(404, 'not_found', 'Message not found');
  return message;
}

export async function appendAiAgentTurn(db: Db, session: typeof aiAgentSessions.$inferSelect, prompt: string, reply: {
  content: string; plan?: unknown; employeeSources?: AiEmployeeCitation[]; employeeSourceItemIds?: string[]; errorCode?: string; promptTokens: number; completionTokens: number;
}) {
  await db.update(aiAgentMessages).set({ discardedAt: new Date() }).where(and(
    eq(aiAgentMessages.sessionId, session.id), isNotNull(aiAgentMessages.plan), isNull(aiAgentMessages.confirmedAt), isNull(aiAgentMessages.discardedAt),
  ));
  const scope = { workspaceId: session.workspaceId, sessionId: session.id };
  await db.insert(aiAgentMessages).values({ ...scope, role: 'user', content: prompt });
  const [message] = await db.insert(aiAgentMessages).values({ ...scope, role: 'assistant', ...reply }).returning();
  await db.update(aiAgentSessions).set({ title: session.title || Array.from(prompt).slice(0, 100).join(''), updatedAt: new Date() })
    .where(eq(aiAgentSessions.id, session.id));
  return message!;
}

export async function confirmAiAgentMessage(db: Db, sessionId: string, id: string) {
  const [message] = await db.update(aiAgentMessages).set({ confirmedAt: new Date() })
    .where(and(eq(aiAgentMessages.sessionId, sessionId), eq(aiAgentMessages.id, id))).returning();
  return message!;
}

export async function aiAgentDailyUsage(db: Db, ctx: AgentCtx) {
  const [row] = await db.select({
    promptTokens: sql<number>`coalesce(sum(${aiAgentMessages.promptTokens}), 0)`.mapWith(Number),
    completionTokens: sql<number>`coalesce(sum(${aiAgentMessages.completionTokens}), 0)`.mapWith(Number),
    userPromptTokens: sql<number>`coalesce(sum(${aiAgentMessages.promptTokens}) filter (where ${aiAgentSessions.memberId} = ${ctx.memberId}), 0)`.mapWith(Number),
    userCompletionTokens: sql<number>`coalesce(sum(${aiAgentMessages.completionTokens}) filter (where ${aiAgentSessions.memberId} = ${ctx.memberId}), 0)`.mapWith(Number),
  }).from(aiAgentMessages).innerJoin(aiAgentSessions, and(
    eq(aiAgentMessages.workspaceId, aiAgentSessions.workspaceId), eq(aiAgentMessages.sessionId, aiAgentSessions.id),
  )).where(and(
    eq(aiAgentMessages.workspaceId, ctx.workspaceId), eq(aiAgentMessages.role, 'assistant'), isNull(aiAgentSessions.employeeId),
    sql`${aiAgentMessages.createdAt} >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'`,
  ));
  return {
    workspace: { promptTokens: row!.promptTokens, completionTokens: row!.completionTokens },
    user: { promptTokens: row!.userPromptTokens, completionTokens: row!.userCompletionTokens },
  };
}

/** Блокировки совпадают с блокировками правки и проведения документа. */
export async function lockAiAgentDocuments(db: Db, ids: string[]) {
  if (!ids.length) return;
  await db.select({ id: documents.id }).from(documents).where(inArray(documents.id, ids)).orderBy(documents.id).for('update');
}
