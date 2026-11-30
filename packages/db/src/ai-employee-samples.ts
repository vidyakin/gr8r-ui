import { and, desc, eq, inArray } from 'drizzle-orm';
import { analyzeContentSamples, composeAgentInstruction, type AiEmployeeSampleInput } from '@erp/shared';
import { aiEmployeeKbDocuments, aiEmployeeKbItems, getAiEmployee, getAiEmployeeVersion, runAiEmployee, type AiEmployeeMemberCtx } from './ai-employees';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { aiEmployeeSamples } from './schema';

const sampleScope = (ctx: DocCtx, employeeId: string) =>
  and(eq(aiEmployeeSamples.workspaceId, ctx.workspaceId), eq(aiEmployeeSamples.employeeId, employeeId));

export async function listAiEmployeeSamples(db: Db, ctx: DocCtx, employeeId: string) {
  const employee = await getAiEmployee(db, ctx, employeeId, { manage: true });
  const rows = await db.select({
    id: aiEmployeeSamples.id, kind: aiEmployeeSamples.kind, title: aiEmployeeSamples.title, sourceItemId: aiEmployeeSamples.sourceItemId,
  }).from(aiEmployeeSamples).where(sampleScope(ctx, employeeId)).orderBy(desc(aiEmployeeSamples.createdAt), desc(aiEmployeeSamples.id));
  const kbItems = await aiEmployeeKbDocuments(db, employee);
  const allowed = new Set(kbItems.map(item => item.id));
  return {
    samples: rows.filter(sample => !sample.sourceItemId || allowed.has(sample.sourceItemId)),
    documents: kbItems.filter(item => item.hasText).map(item => ({ id: item.id, title: item.title })),
  };
}

export async function addAiEmployeeSample(db: Db, ctx: DocCtx, employeeId: string, input: AiEmployeeSampleInput) {
  const employee = await getAiEmployee(db, ctx, employeeId, { manage: true, lock: true });
  let text: { title: string; content: string; sourceItemId?: string };
  if ('itemId' in input) {
    const [item] = await aiEmployeeKbItems(db, employee, [input.itemId]);
    if (!item || item.indexStatus !== 'ready' || !item.plainText.trim()) throw new DomainError(422, 'ai_employee_sample_source', 'The sample document is unavailable');
    text = { title: item.title, content: item.plainText.trim().slice(0, 40_000), sourceItemId: item.id };
  } else {
    text = { title: input.title, content: input.content };
  }
  const [sample] = await db.insert(aiEmployeeSamples).values({
    ...text, workspaceId: ctx.workspaceId, employeeId, kind: input.kind,
  }).returning({ id: aiEmployeeSamples.id, title: aiEmployeeSamples.title, kind: aiEmployeeSamples.kind });
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_employee', type: 'ai_employee.sample_added', recordId: employeeId });
  return sample!;
}

export async function draftAiEmployeeInstruction(db: Db, ctx: DocCtx, employeeId: string, sampleIds: string[]) {
  const employee = await getAiEmployee(db, ctx, employeeId, { manage: true });
  const samples = await db.select().from(aiEmployeeSamples).where(and(sampleScope(ctx, employeeId), inArray(aiEmployeeSamples.id, sampleIds)));
  const itemIds = samples.flatMap(sample => sample.sourceItemId ? [sample.sourceItemId] : []);
  const allowed = new Set((await aiEmployeeKbItems(db, employee, itemIds)).map(item => item.id));
  if (samples.length !== sampleIds.length || itemIds.some(id => !allowed.has(id))) {
    throw new DomainError(422, 'ai_employee_sample_source', 'Some selected samples are unavailable');
  }
  const styleProfileJson = analyzeContentSamples(samples);
  const current = await getAiEmployeeVersion(db, employee);
  return {
    baseVersionId: current.id, previousPrompt: current.systemPrompt, outputSchemaKind: current.outputSchemaKind,
    systemPrompt: composeAgentInstruction(current.systemPrompt, styleProfileJson), styleProfileJson,
  };
}

export async function testAiEmployee(db: Db, ctx: AiEmployeeMemberCtx, employeeId: string, question: string) {
  const employee = await getAiEmployee(db, ctx, employeeId, { manage: true });
  const version = await getAiEmployeeVersion(db, employee);
  const result = await runAiEmployee(db, employee, version, question, { memberId: ctx.memberId });
  const { id, promptTokens, completionTokens, costUsd, latencyMs, errorCode, status } = result.run;
  return {
    run: { id, promptTokens, completionTokens, costUsd, latencyMs, errorCode, status },
    answer: result.content, citations: result.citations, chunks: result.chunks.map(chunk => ({ ...chunk, content: chunk.content.slice(0, 2500) })),
  };
}
