import { appendAiAgentTurn, createAiAgentSession, getAiAgentSession, listAiAgentMessages } from './ai-agent';
import { createAiEmployeeArtifact, previousAiEmployeeArtifact } from './ai-employee-artifacts';
import { aiEmployeeKbItems, citedSources, getAiEmployee, getAiEmployeeVersion, runAiEmployee, type AiEmployeeMemberCtx } from './ai-employees';
import type { aiAgentMessages, aiEmployees } from './schema';
import type { Db } from './client';
import { DomainError } from './errors';

const sourceIds = (message: typeof aiAgentMessages.$inferSelect) =>
  message.employeeSourceItemIds ?? message.employeeSources?.map(source => source.itemId) ?? [];

async function readableEmployeeMessages(db: Db, employee: typeof aiEmployees.$inferSelect, sessionId: string, limit: number) {
  const messages = await listAiAgentMessages(db, sessionId, limit);
  const ids = [...new Set(messages.flatMap(sourceIds))];
  const allowed = new Set((await aiEmployeeKbItems(db, employee, ids)).map(item => item.id));
  return messages.filter(message => message.role === 'user' || sourceIds(message).every(id => allowed.has(id)));
}

export async function getAiEmployeeChat(db: Db, ctx: AiEmployeeMemberCtx, employeeId: string, sessionId: string) {
  const employee = await getAiEmployee(db, ctx, employeeId);
  const session = await getAiAgentSession(db, ctx, sessionId, false, employee.id);
  const messages = await readableEmployeeMessages(db, employee, session.id, 50);
  return messages.map(message => ({
    id: message.id, role: message.role, content: message.content, errorCode: message.errorCode,
    citations: citedSources(message.content, message.employeeSources ?? []),
  }));
}

export async function chatWithAiEmployee(db: Db, ctx: AiEmployeeMemberCtx, employeeId: string, input: { question: string; sessionId?: string; artifactId?: string }, fetchImpl?: typeof fetch) {
  const employee = await getAiEmployee(db, ctx, employeeId);
  const session = input.sessionId
    ? await getAiAgentSession(db, ctx, input.sessionId, true, employee.id)
    : await createAiAgentSession(db, ctx, { employeeId: employee.id, employeeVersionId: (await getAiEmployeeVersion(db, employee)).id });
  const version = await getAiEmployeeVersion(db, employee, session.employeeVersionId);
  const messages = await readableEmployeeMessages(db, employee, session.id, 10);
  const history = messages.filter(message => !message.errorCode).map(({ role, content }) => ({ role, content: content.slice(0, 4000) }));
  const previous = input.artifactId ? await previousAiEmployeeArtifact(db, ctx, employee, input.artifactId) : undefined;
  const kind = version.outputSchemaKind;
  if (previous && previous.kind !== kind) throw new DomainError(409, 'ai_artifact_outdated', 'The instruction output kind has changed');
  const result = await runAiEmployee(db, employee, version, input.question, { sessionId: session.id, memberId: ctx.memberId, history, fetchImpl, previousDraft: previous?.contentMd });
  const employeeSourceItemIds = [...new Set([
    ...result.sources.map(source => source.itemId), ...messages.flatMap(sourceIds), ...(previous?.sourceItemIds ?? []),
  ])];
  const artifact = result.artifact && kind !== 'answer'
    ? await createAiEmployeeArtifact(db, ctx, employee, result.run.id, kind, result.artifact, employeeSourceItemIds, previous)
    : null;
  await appendAiAgentTurn(db, session, input.question, {
    content: result.content ?? '', employeeSources: result.sources, employeeSourceItemIds,
    errorCode: result.run.errorCode ?? undefined, promptTokens: result.run.promptTokens, completionTokens: result.run.completionTokens,
  });
  return { sessionId: session.id, answer: result.content, citations: result.citations, artifactId: artifact?.id ?? null, errorCode: result.run.errorCode };
}
