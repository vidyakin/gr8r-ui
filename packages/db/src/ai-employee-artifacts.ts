import { and, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { aiArtifactNote, type AiEmployeeArtifactDecision, type AiEmployeeArtifactResult } from '@erp/shared';
import { aiEmployeeKbItems, getAiEmployee, type AiEmployeeMemberCtx } from './ai-employees';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { kbFolderScope } from './kb-search';
import { aiEmployeeArtifacts, aiEmployees, kbFolders, kbItems } from './schema';
import { uuidv7 } from './uuid';

type Employee = typeof aiEmployees.$inferSelect;
type Artifact = typeof aiEmployeeArtifacts.$inferSelect;
const administrator = (ctx: DocCtx) => ctx.role === 'admin' || ctx.role === 'owner';
const artifactScope = (employee: Employee) => and(
  eq(aiEmployeeArtifacts.workspaceId, employee.workspaceId), eq(aiEmployeeArtifacts.employeeId, employee.id),
);

function sameAssignment(employee: Employee, artifact: Artifact) {
  return employee.companyId === artifact.companyId && employee.projectId === artifact.projectId;
}

async function accessibleArtifact(db: Db, employee: Employee, artifact: Artifact) {
  return sameAssignment(employee, artifact) &&
    (await aiEmployeeKbItems(db, employee, artifact.sourceItemIds)).length === artifact.sourceItemIds.length;
}

function assertArtifactAvailable(access: boolean) {
  if (!access) throw new DomainError(404, 'not_found', 'AI artifact not found');
}

async function findArtifact(db: Db, ctx: AiEmployeeMemberCtx, employee: Employee, id: string) {
  const [row] = await db.select().from(aiEmployeeArtifacts).where(and(
    artifactScope(employee), eq(aiEmployeeArtifacts.id, id),
    administrator(ctx) ? undefined : eq(aiEmployeeArtifacts.createdBy, ctx.memberId),
  ));
  if (!row || !await accessibleArtifact(db, employee, row)) throw new DomainError(404, 'not_found', 'AI artifact not found');
  return row;
}

async function lockArtifactSeries(db: Db, artifact: Artifact) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${artifact.workspaceId + ':ai-artifact:' + artifact.rootId}, 0))`);
}

async function assertLatestArtifact(db: Db, employee: Employee, artifact: Artifact) {
  const [latest] = await db.select({ id: aiEmployeeArtifacts.id }).from(aiEmployeeArtifacts).where(and(
    artifactScope(employee), eq(aiEmployeeArtifacts.rootId, artifact.rootId),
  )).orderBy(desc(aiEmployeeArtifacts.versionNum)).limit(1);
  if (latest?.id !== artifact.id) throw new DomainError(409, 'ai_artifact_outdated', 'A newer artifact version exists');
}

async function artifactChanged(db: Db, ctx: DocCtx, artifact: Artifact, action: string) {
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'ai_employee_artifact',
    type: 'ai_employee_artifact.' + action, recordId: artifact.id,
  });
}

export async function listAiEmployeeArtifacts(db: Db, ctx: AiEmployeeMemberCtx, employeeId: string) {
  const employee = await getAiEmployee(db, ctx, employeeId, { manage: true });
  const rows = await db.select().from(aiEmployeeArtifacts).where(and(
    artifactScope(employee), administrator(ctx) ? undefined : eq(aiEmployeeArtifacts.createdBy, ctx.memberId),
  )).orderBy(desc(aiEmployeeArtifacts.createdAt), desc(aiEmployeeArtifacts.id)).limit(100);
  const itemIds = [...new Set(rows.flatMap(row => row.sourceItemIds))];
  const allowed = new Set((await aiEmployeeKbItems(db, employee, itemIds)).map(item => item.id));
  const items = rows.filter(row => sameAssignment(employee, row) && row.sourceItemIds.every(id => allowed.has(id)));
  const folders = administrator(ctx) && employee.kbFolderIds.length ? await db.select({
    id: kbFolders.id, name: kbFolders.name, parentId: kbFolders.parentId,
  }).from(kbFolders).where(and(
    eq(kbFolders.workspaceId, ctx.workspaceId), sql`${kbFolders.id} in (${kbFolderScope(ctx.workspaceId, employee.kbFolderIds, employee)})`,
  )).orderBy(kbFolders.name) : [];
  return { items, folders };
}

export async function previousAiEmployeeArtifact(db: Db, ctx: AiEmployeeMemberCtx, employee: Employee, id: string) {
  const previous = await findArtifact(db, ctx, employee, id);
  await lockArtifactSeries(db, previous);
  await assertLatestArtifact(db, employee, previous);
  return previous;
}

export async function createAiEmployeeArtifact(
  db: Db, ctx: AiEmployeeMemberCtx, employee: Employee, runId: string, kind: Artifact['kind'], artifact: AiEmployeeArtifactResult,
  sourceItemIds: string[], previous?: Artifact,
) {
  const id = uuidv7();
  const [row] = await db.insert(aiEmployeeArtifacts).values({
    id, workspaceId: employee.workspaceId, employeeId: employee.id, runId, rootId: previous?.rootId ?? id,
    title: artifact.title, kind, contentMd: artifact.contentMd, structuredJson: artifact,
    sourceItemIds: [...new Set([...sourceItemIds, ...(previous?.sourceItemIds ?? [])])],
    companyId: employee.companyId, projectId: employee.projectId, createdBy: previous?.createdBy ?? ctx.memberId,
    versionNum: (previous?.versionNum ?? 0) + 1, targetFolderId: previous?.targetFolderId,
  }).returning();
  await artifactChanged(db, ctx, row!, 'created');
  return row!;
}

type ArtifactWrites = {
  note: (itemId: string | null, body: { folderId: string; title: string; plainText: string; contentJson: ReturnType<typeof aiArtifactNote> }) => Promise<{ id: string; version: number }>;
  task: (body: { projectId: string; title: string; description: string }) => Promise<{ id: string }>;
};

export async function decideAiEmployeeArtifact(
  db: Db, ctx: AiEmployeeMemberCtx, employeeId: string, id: string, input: AiEmployeeArtifactDecision, write: ArtifactWrites,
) {
  const employee = await getAiEmployee(db, ctx, employeeId, { manage: true, lock: true });
  const candidate = await findArtifact(db, ctx, employee, id);
  await lockArtifactSeries(db, candidate);
  const artifact = await findArtifact(db, ctx, employee, id);
  const update = async (patch: Partial<typeof aiEmployeeArtifacts.$inferInsert>) => {
    const [row] = await db.update(aiEmployeeArtifacts).set(patch)
      .where(and(artifactScope(employee), eq(aiEmployeeArtifacts.id, id))).returning();
    await artifactChanged(db, ctx, row!, 'decision');
    return row!;
  };
  if (input.action === 'submit') {
    if (artifact.status !== 'draft') return artifact;
    await assertLatestArtifact(db, employee, artifact);
    return update({ status: 'pending_approval' });
  }
  assertArtifactAvailable(administrator(ctx));
  if (input.action === 'reject') {
    if (artifact.status === 'rejected') return artifact;
    if (artifact.status === 'approved') throw new DomainError(409, 'ai_artifact_outdated', 'An approved artifact cannot be rejected');
    return update({ status: 'rejected', decidedBy: ctx.memberId, decidedAt: new Date() });
  }
  if (artifact.status === 'rejected') throw new DomainError(409, 'ai_artifact_outdated', 'A rejected artifact cannot be approved');
  const decision = { status: 'approved' as const, decidedBy: ctx.memberId, decidedAt: new Date() };
  if (input.action === 'approve') {
    if (artifact.status === 'approved') return artifact;
    await assertLatestArtifact(db, employee, artifact);
    return update(decision);
  }
  if (input.action === 'create_tasks') {
    if (artifact.createdTaskIds.length) return artifact;
    await assertLatestArtifact(db, employee, artifact);
    if (!artifact.projectId || !artifact.structuredJson.tasks.length) throw new DomainError(422, 'ai_artifact_target', 'The artifact has no project or proposed tasks');
    const ids: string[] = [];
    for (const task of artifact.structuredJson.tasks) ids.push((await write.task({ projectId: artifact.projectId, ...task })).id);
    return update({ ...decision, createdTaskIds: ids });
  }

  if (artifact.kbItemVersion !== null) return artifact;
  await assertLatestArtifact(db, employee, artifact);
  const [folder] = await db.select({ id: kbFolders.id }).from(kbFolders).where(and(
    eq(kbFolders.workspaceId, ctx.workspaceId), eq(kbFolders.id, input.folderId),
    sql`${kbFolders.id} in (${kbFolderScope(ctx.workspaceId, employee.kbFolderIds, employee)})`,
  )).for('share');
  if (!folder) throw new DomainError(422, 'ai_artifact_target', 'The destination folder is not in the employee knowledge scope');
  const [published] = await db.select().from(aiEmployeeArtifacts).where(and(
    artifactScope(employee), eq(aiEmployeeArtifacts.rootId, artifact.rootId), isNotNull(aiEmployeeArtifacts.kbItemVersion),
  )).orderBy(desc(aiEmployeeArtifacts.versionNum)).limit(1);
  if (published) {
    const [item] = published.kbItemId ? await db.select().from(kbItems).where(and(
      eq(kbItems.workspaceId, ctx.workspaceId), eq(kbItems.id, published.kbItemId), isNull(kbItems.archivedAt),
    )).for('update') : [];
    if (!item || item.kind !== 'note' || item.folderId !== folder.id || item.version !== published.kbItemVersion) {
      throw new DomainError(409, 'ai_artifact_document_changed', 'The published knowledge document has changed');
    }
  }
  const item = await write.note(published?.kbItemId ?? null, {
    folderId: folder.id, title: artifact.title, plainText: artifact.contentMd, contentJson: aiArtifactNote(artifact.contentMd),
  });
  return update({ ...decision, targetFolderId: folder.id, kbItemId: item.id, kbItemVersion: item.version });
}
