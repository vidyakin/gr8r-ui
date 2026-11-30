import { and, eq } from 'drizzle-orm';
import {
  aiEmployeeArtifacts, aiEmployeeFlowInvocations, aiEmployeeKbItems, createAiEmployeeArtifact, DomainError,
  getAiEmployee, getAiEmployeeVersion, loadHiddenFields, members, readMyModules, runAiEmployee, withContext,
  type AiEmployeeMemberCtx, type Db, type Sql,
} from '@erp/db';
import { maskFields, resolveTemplates, type AiEmployeeFlowResult, type FlowContext, type FlowGraph } from '@erp/shared';
import { loadRecord } from './records';

const failed = (errorCode: string, runId: string | null = null): AiEmployeeFlowResult =>
  ({ status: 'failed', runId, errorCode, artifactId: null, result: null });

type Employee = Awaited<ReturnType<typeof getAiEmployee>>;

async function safeQuestion(db: Db, ctx: AiEmployeeMemberCtx, employee: Employee, flow: FlowContext, template: string) {
  const { kind, entity, recordId, event, firedAt, scheduledFor } = flow.trigger;
  let record: Record<string, unknown> | undefined;
  if (entity && recordId) {
    if (entity === 'kb_item') {
      const [item] = await aiEmployeeKbItems(db, employee, [recordId]);
      if (!item) throw new DomainError(422, 'ai_employee_scope', 'Trigger document is outside the AI employee knowledge scope');
      record = { id: item.id, title: item.title, folderId: item.folderId, description: item.description };
    } else {
      const source = await loadRecord(db, ctx.workspaceId, entity, recordId);
      if (!source || source.archivedAt) throw new DomainError(404, 'not_found', 'AI trigger record is unavailable');
      const companyId = entity === 'company' ? recordId : source.companyId;
      const projectId = entity === 'project' ? recordId : source.projectId;
      if ((employee.projectId && employee.projectId !== projectId) ||
          (employee.companyId && employee.companyId !== companyId && (companyId != null || !employee.projectId))) {
        throw new DomainError(422, 'ai_employee_scope', 'The trigger does not belong to the AI employee client or project');
      }
      const hidden = await loadHiddenFields(db, ctx.memberId, ctx.role, ctx.workspaceId);
      record = maskFields(entity, source, hidden);
    }
  }
  const question = (resolveTemplates(template, { ...flow, steps: {}, trigger: { kind, entity, recordId, event, firedAt, scheduledFor, record } }) as string).trim();
  if (!question || question.length > 4000) throw new DomainError(422, 'bad_request', 'The AI question must contain 1–4000 characters');
  return question;
}

/** Резервирование отдельно от шага flow. Если процесс оборвался после отправки запроса,
 * повтор не посылает потенциально уже оплаченный запрос ещё раз. */
export async function runAiEmployeeAction(
  sql: Sql, workspaceId: string, authorUserId: string | null, author: string | null, nodeId: string,
  flow: FlowContext, employeeId: string, template: string,
): Promise<AiEmployeeFlowResult> {
  if (!authorUserId || !author) return failed('ai_employee_scope');
  const key = { workspaceId, flowRunId: flow.run.id, nodeId };
  const where = and(
    eq(aiEmployeeFlowInvocations.workspaceId, workspaceId), eq(aiEmployeeFlowInvocations.flowRunId, key.flowRunId),
    eq(aiEmployeeFlowInvocations.nodeId, nodeId),
  );
  const context = { workspaceId, userId: authorUserId };
  const claim = await withContext(sql, context, async db => {
    const [row] = await db.insert(aiEmployeeFlowInvocations).values(key).onConflictDoNothing().returning({ nodeId: aiEmployeeFlowInvocations.nodeId });
    if (row) return { claimed: true as const };
    const [previous] = await db.select({ output: aiEmployeeFlowInvocations.output }).from(aiEmployeeFlowInvocations).where(where);
    return { claimed: false as const, output: previous?.output };
  });
  if (!claim.claimed) return claim.output ?? failed('ai_employee_invocation_uncertain');

  return withContext(sql, context, async db => {
    let output: AiEmployeeFlowResult;
    try {
      const [member] = await db.select({ role: members.role }).from(members).where(and(
        eq(members.workspaceId, workspaceId), eq(members.id, author), eq(members.userId, authorUserId), eq(members.status, 'active'),
      ));
      if (!member || member.role === 'guest') throw new DomainError(403, 'forbidden', 'The flow author has no access');
      const modules = await readMyModules(db);
      if (!modules.has('ai_employees') || !modules.has('automations')) throw new DomainError(403, 'module_disabled', 'The AI employee module is not active');
      const ctx = { workspaceId, memberId: author, role: member.role };
      const employee = await getAiEmployee(db, ctx, employeeId);
      const version = await getAiEmployeeVersion(db, employee);
      const question = await safeQuestion(db, ctx, employee, flow, template);
      const run = await runAiEmployee(db, employee, version, question, { memberId: author });
      if (run.run.errorCode || run.content === null) {
        output = failed(run.run.errorCode ?? 'ai_provider_failed', run.run.id);
      } else {
        const kind = version.outputSchemaKind === 'answer' ? 'analysis' : version.outputSchemaKind;
        const content = run.artifact ?? { title: employee.name, contentMd: run.content.slice(0, 40_000), tasks: [] };
        const artifact = await createAiEmployeeArtifact(db, ctx, employee, run.run.id, kind, content, run.sources.map(source => source.itemId));
        output = {
          status: 'pending_approval', runId: run.run.id, artifactId: artifact.id, errorCode: null,
          result: { title: artifact.title, kind, proposedTasks: content.tasks.length },
        };
      }
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      output = failed(error.code);
    }
    await db.update(aiEmployeeFlowInvocations).set({ output }).where(where);
    return output;
  });
}

export async function aiEmployeeApprovalGate(db: Db, ws: string, graph: FlowGraph, nodeId: string, steps: FlowContext['steps']) {
  const approvedSteps: FlowContext['steps'] = {};
  const edges = new Map(graph.edges.map(edge => [edge.target, edge.source]));
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  const pending = [nodeId];
  const seen = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const upstream = edges.get(id);
    if (upstream) pending.push(upstream);
    const node = byId.get(id);
    for (const match of JSON.stringify(node?.params ?? {}).matchAll(/\{\{\s*steps\.([^\s.}]+)/g)) {
      if (match[1]) pending.push(match[1]);
    }
    if (node?.type !== 'action.ai_employee_run') continue;
    const output = steps[id];
    if (typeof output?.artifactId !== 'string') continue;
    const [artifact] = await db.select().from(aiEmployeeArtifacts).where(and(
      eq(aiEmployeeArtifacts.workspaceId, ws), eq(aiEmployeeArtifacts.id, output.artifactId),
    ));
    if (!artifact || artifact.status === 'rejected') return { state: 'rejected' as const };
    if (artifact.status !== 'approved') return { state: 'waiting' as const };
    approvedSteps[id] = { ...output, status: 'approved', result: { ...artifact.structuredJson, kind: artifact.kind } };
  }
  return { state: 'ready' as const, steps: approvedSteps };
}
