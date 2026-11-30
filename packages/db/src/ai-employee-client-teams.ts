import { and, eq, isNull, sql } from 'drizzle-orm';
import { AI_EMPLOYEE_TEMPLATES, type AiEmployeeBootstrap } from '@erp/shared';
import { createAiEmployee, type AiEmployeeMemberCtx } from './ai-employees';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { createKbFolder } from './kb';
import { kbFolderScope } from './kb-search';
import { aiEmployeeClientTeams, aiEmployees, companies, kbFolders, kbItems, projects } from './schema';

export async function bootstrapAiClientTeam(db: Db, ctx: AiEmployeeMemberCtx, input: AiEmployeeBootstrap) {
  const { companyId, projectId, modelProfileId, locale, roles } = input;
  const ws = ctx.workspaceId;
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${[ws, 'ai-client-team', companyId, projectId].join(':')}, 0))`);
  const [company] = await db.select({ name: companies.name }).from(companies).where(and(
    eq(companies.workspaceId, ws), eq(companies.id, companyId), isNull(companies.archivedAt),
  ));
  const [project] = projectId ? await db.select({ name: projects.name }).from(projects).where(and(
    eq(projects.workspaceId, ws), eq(projects.id, projectId), isNull(projects.archivedAt),
  )) : [];
  if (!company || (projectId && !project)) throw new DomainError(422, 'ai_employee_scope', 'The client or project is unavailable');

  const [existing] = await db.select().from(aiEmployeeClientTeams).where(and(
    eq(aiEmployeeClientTeams.workspaceId, ws), eq(aiEmployeeClientTeams.companyId, companyId),
    projectId ? eq(aiEmployeeClientTeams.projectId, projectId) : isNull(aiEmployeeClientTeams.projectId),
  ));
  let team = existing;
  if (!team) {
    const folder = await createKbFolder(db, ws, {
      name: [company.name, project?.name].filter(Boolean).join(' · ').slice(0, 300),
      ownerId: ctx.memberId,
    });
    const [created] = await db.insert(aiEmployeeClientTeams).values({ workspaceId: ws, companyId, projectId, folderId: folder.id }).returning();
    team = created!;
    await recordEvent(db, {
      workspaceId: ws, type: 'kb_folder.created', entity: 'kb_folder', recordId: folder.id, actorId: ctx.memberId,
    });
  }
  const current = await db.select({ id: aiEmployees.id, template: aiEmployees.templateKey }).from(aiEmployees).where(and(
    eq(aiEmployees.workspaceId, ws), eq(aiEmployees.clientTeamId, team.id), isNull(aiEmployees.archivedAt),
  ));
  const employeeIds: string[] = [];
  for (const role of roles) {
    const already = current.find(employee => employee.template === role);
    if (already) {
      employeeIds.push(already.id);
      continue;
    }
    const template = AI_EMPLOYEE_TEMPLATES[role];
    const { title, instruction } = template[locale];
    const employee = await createAiEmployee(db, ctx, {
      name: title, roleTitle: title, avatar: '', modelProfileId, companyId, projectId,
      departmentIds: [], kbFolderIds: [team.folderId], isActive: true,
    }, { systemPrompt: instruction, outputSchemaKind: template.output }, { clientTeamId: team.id, templateKey: role });
    employeeIds.push(employee.id);
  }
  return { teamId: team.id, folderId: team.folderId, employeeIds };
}

export async function listAiClientKnowledge(db: Db, ctx: DocCtx, filter: { companyId?: string; projectId?: string }) {
  const ws = ctx.workspaceId;
  const folders = await db.select({ id: kbFolders.id, name: kbFolders.name }).from(aiEmployeeClientTeams).innerJoin(kbFolders, and(
    eq(aiEmployeeClientTeams.workspaceId, kbFolders.workspaceId), eq(aiEmployeeClientTeams.folderId, kbFolders.id), isNull(kbFolders.archivedAt),
  )).where(and(
    eq(aiEmployeeClientTeams.workspaceId, ws),
    filter.companyId ? eq(aiEmployeeClientTeams.companyId, filter.companyId) : undefined,
    filter.projectId ? eq(aiEmployeeClientTeams.projectId, filter.projectId) : undefined,
  )).orderBy(kbFolders.name);
  const docs = folders.length ? await db.select({ id: kbItems.id, title: kbItems.title, folderId: kbItems.folderId }).from(kbItems).where(and(
    eq(kbItems.workspaceId, ws), isNull(kbItems.archivedAt),
    sql`${kbItems.folderId} in (${kbFolderScope(ws, folders.map(folder => folder.id))})`,
  )).orderBy(kbItems.title).limit(100) : [];
  return { folders, docs };
}
