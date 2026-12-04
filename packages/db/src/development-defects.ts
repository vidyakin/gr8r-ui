/* Модуль «Девелопмент» (задача 1539): технадзор и дефектовка с фото, фильтрами и фиксацией сроков. */
import { and, count, desc, eq, ilike, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import type { DefectSeverity, DefectStatus } from '@erp/shared';
import type { Db } from './client';
import { archiveAttachmentsOf } from './attachments';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { assertObjectRef } from './objects';
import { attachments, brigades, companies, finishStages, members, objectUnits, unitDefects } from './schema';

export type UnitDefectRow = typeof unitDefects.$inferSelect;

export interface UnitDefectView extends UnitDefectRow {
  unitNumber: string;
  unitEntrance: string;
  unitFloor: number;
  stageName: string | null;
  brigadeName: string | null;
  subcontractorName: string | null;
  createdByName: string | null;
  verifiedByName: string | null;
  photoCount: number;
}

export interface UnitDefectListParams {
  objectId?: string | undefined;
  unitId?: string | undefined;
  stageId?: string | undefined;
  status?: DefectStatus | undefined;
  severity?: DefectSeverity | undefined;
  brigadeId?: string | undefined;
  subcontractorId?: string | undefined;
  overdue?: boolean | undefined;
  q?: string | undefined;
  limit: number;
  offset: number;
}

const OPEN_DEFECT_STATUSES: readonly DefectStatus[] = ['open', 'in_work', 'fixed'];

async function hydrateDefects(db: Db, workspaceId: string, rows: UnitDefectRow[]): Promise<UnitDefectView[]> {
  if (!rows.length) return [];
  const unitIds = [...new Set(rows.map(r => r.unitId))];
  const stageIds = [...new Set(rows.map(r => r.stageId).filter((x): x is string => !!x))];
  const brigadeIds = [...new Set(rows.map(r => r.assignedBrigadeId).filter((x): x is string => !!x))];
  const subIds = [...new Set(rows.map(r => r.assignedSubcontractorId).filter((x): x is string => !!x))];
  const memberIds = [...new Set(rows.flatMap(r => [r.createdBy, r.verifiedBy]).filter((x): x is string => !!x))];
  const defectIds = rows.map(r => r.id);

  const [unitRows, stageRows, brigadeRows, subRows, memberRows, photoCounts] = await Promise.all([
    db.select({ id: objectUnits.id, number: objectUnits.number, entrance: objectUnits.entrance, floor: objectUnits.floor }).from(objectUnits).where(inArray(objectUnits.id, unitIds)),
    stageIds.length ? db.select({ id: finishStages.id, name: finishStages.name }).from(finishStages).where(inArray(finishStages.id, stageIds)) : [],
    brigadeIds.length ? db.select({ id: brigades.id, name: brigades.name }).from(brigades).where(inArray(brigades.id, brigadeIds)) : [],
    subIds.length ? db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, subIds)) : [],
    memberIds.length ? db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, memberIds)) : [],
    db
      .select({ entityId: attachments.entityId, n: count() })
      .from(attachments)
      .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.entityType, 'unit_defect'), inArray(attachments.entityId, defectIds), isNull(attachments.archivedAt)))
      .groupBy(attachments.entityId),
  ]);

  const unitMap = new Map(unitRows.map(u => [u.id, u]));
  const stageMap = new Map(stageRows.map(s => [s.id, s.name]));
  const brigadeMap = new Map(brigadeRows.map(b => [b.id, b.name]));
  const subMap = new Map(subRows.map(c => [c.id, c.name]));
  const memberMap = new Map(memberRows.map(m => [m.id, m.name]));
  const photoMap = new Map(photoCounts.map(p => [p.entityId, p.n]));

  return rows.map(r => {
    const u = unitMap.get(r.unitId);
    return {
      ...r,
      unitNumber: u?.number ?? '',
      unitEntrance: u?.entrance ?? '',
      unitFloor: u?.floor ?? 0,
      stageName: r.stageId ? (stageMap.get(r.stageId) ?? null) : null,
      brigadeName: r.assignedBrigadeId ? (brigadeMap.get(r.assignedBrigadeId) ?? null) : null,
      subcontractorName: r.assignedSubcontractorId ? (subMap.get(r.assignedSubcontractorId) ?? null) : null,
      createdByName: r.createdBy ? (memberMap.get(r.createdBy) ?? null) : null,
      verifiedByName: r.verifiedBy ? (memberMap.get(r.verifiedBy) ?? null) : null,
      photoCount: photoMap.get(r.id) ?? 0,
    };
  });
}

export async function listUnitDefects(
  db: Db,
  workspaceId: string,
  p: UnitDefectListParams,
): Promise<{ items: UnitDefectView[]; total: number; openCount: number }> {
  const conds: (SQL | undefined)[] = [eq(unitDefects.workspaceId, workspaceId)];
  if (p.objectId) conds.push(eq(unitDefects.objectId, p.objectId));
  if (p.unitId) conds.push(eq(unitDefects.unitId, p.unitId));
  if (p.stageId) conds.push(eq(unitDefects.stageId, p.stageId));
  if (p.status) conds.push(eq(unitDefects.status, p.status));
  if (p.severity) conds.push(eq(unitDefects.severity, p.severity));
  if (p.brigadeId) conds.push(eq(unitDefects.assignedBrigadeId, p.brigadeId));
  if (p.subcontractorId) conds.push(eq(unitDefects.assignedSubcontractorId, p.subcontractorId));
  if (p.overdue) {
    const today = new Date().toISOString().slice(0, 10);
    conds.push(lt(unitDefects.dueDate, today));
    conds.push(inArray(unitDefects.status, [...OPEN_DEFECT_STATUSES]));
  }
  if (p.q) {
    conds.push(or(ilike(unitDefects.title, `%${p.q}%`), ilike(unitDefects.description, `%${p.q}%`), ilike(unitDefects.roomLabel, `%${p.q}%`)));
  }
  const where = and(...conds);

  const openConds: SQL[] = [eq(unitDefects.workspaceId, workspaceId), inArray(unitDefects.status, [...OPEN_DEFECT_STATUSES])];
  if (p.objectId) openConds.push(eq(unitDefects.objectId, p.objectId));
  if (p.unitId) openConds.push(eq(unitDefects.unitId, p.unitId));

  const [rows, [{ n }], [{ openN }]] = await Promise.all([
    db
      .select()
      .from(unitDefects)
      .where(where)
      .orderBy(
        sql`case when ${unitDefects.status} in ('open', 'in_work', 'fixed') then 0 else 1 end`,
        desc(unitDefects.createdAt),
      )
      .limit(p.limit)
      .offset(p.offset),
    db.select({ n: count() }).from(unitDefects).where(where),
    db.select({ openN: count() }).from(unitDefects).where(and(...openConds)),
  ]);

  return {
    items: await hydrateDefects(db, workspaceId, rows),
    total: n,
    openCount: openN,
  };
}

export async function createUnitDefect(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  input: {
    id?: string | undefined;
    objectId: string;
    unitId: string;
    stageId?: string | null | undefined;
    title: string;
    description?: string | undefined;
    roomLabel?: string | undefined;
    severity?: DefectSeverity | undefined;
    status?: DefectStatus | undefined;
    assignedBrigadeId?: string | null | undefined;
    assignedSubcontractorId?: string | null | undefined;
    dueDate?: string | null | undefined;
  },
): Promise<UnitDefectView> {
  await assertObjectRef(db, input.objectId);
  const [unit] = await db
    .select({ id: objectUnits.id })
    .from(objectUnits)
    .where(and(eq(objectUnits.workspaceId, ctx.workspaceId), eq(objectUnits.objectId, input.objectId), eq(objectUnits.id, input.unitId)))
    .limit(1);
  if (!unit) throw new DomainError(404, 'not_found', 'Object unit not found');

  const status: DefectStatus = input.status ?? 'open';
  const now = new Date();
  const fixedAt = status === 'fixed' || status === 'verified' ? now : null;
  const verifiedAt = status === 'verified' ? now : null;
  const verifiedBy = status === 'verified' ? ctx.memberId : null;

  const [row] = await db
    .insert(unitDefects)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ctx.workspaceId,
      objectId: input.objectId,
      unitId: input.unitId,
      stageId: input.stageId ?? null,
      title: input.title.trim(),
      description: input.description ?? '',
      roomLabel: input.roomLabel?.trim() ?? '',
      severity: input.severity ?? 'major',
      status,
      assignedBrigadeId: input.assignedBrigadeId ?? null,
      assignedSubcontractorId: input.assignedSubcontractorId ?? null,
      createdBy: ctx.memberId,
      verifiedBy,
      dueDate: input.dueDate ?? null,
      fixedAt,
      verifiedAt,
    })
    .returning();

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'unit_defect.created',
    entity: 'unit_defect',
    recordId: row!.id,
    actorId: ctx.memberId,
    payload: { objectId: input.objectId, unitId: input.unitId, severity: row!.severity, title: row!.title },
  });

  const [view] = await hydrateDefects(db, ctx.workspaceId, [row!]);
  return view!;
}

export async function updateUnitDefect(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  id: string,
  input: Partial<{
    stageId: string | null;
    title: string;
    description: string;
    roomLabel: string;
    severity: DefectSeverity;
    status: DefectStatus;
    assignedBrigadeId: string | null;
    assignedSubcontractorId: string | null;
    dueDate: string | null;
  }>,
): Promise<UnitDefectView> {
  const [prev] = await db
    .select()
    .from(unitDefects)
    .where(and(eq(unitDefects.workspaceId, ctx.workspaceId), eq(unitDefects.id, id)))
    .limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Defect not found');

  const now = new Date();
  const set: Partial<typeof unitDefects.$inferInsert> = { updatedAt: now };
  if (input.stageId !== undefined) set.stageId = input.stageId;
  if (input.title !== undefined) set.title = input.title.trim();
  if (input.description !== undefined) set.description = input.description;
  if (input.roomLabel !== undefined) set.roomLabel = input.roomLabel.trim();
  if (input.severity !== undefined) set.severity = input.severity;
  if (input.assignedBrigadeId !== undefined) set.assignedBrigadeId = input.assignedBrigadeId;
  if (input.assignedSubcontractorId !== undefined) set.assignedSubcontractorId = input.assignedSubcontractorId;
  if (input.dueDate !== undefined) set.dueDate = input.dueDate;

  if (input.status !== undefined) {
    set.status = input.status;
    if (input.status === 'fixed') {
      set.fixedAt = prev.fixedAt ?? now;
      set.verifiedAt = null;
      set.verifiedBy = null;
    } else if (input.status === 'verified') {
      set.fixedAt = prev.fixedAt ?? now;
      set.verifiedAt = now;
      set.verifiedBy = ctx.memberId;
    } else if (input.status === 'open' || input.status === 'in_work') {
      set.fixedAt = null;
      set.verifiedAt = null;
      set.verifiedBy = null;
    } else if (input.status === 'rejected') {
      set.verifiedAt = null;
      set.verifiedBy = null;
    }
  }

  const [row] = await db.update(unitDefects).set(set).where(eq(unitDefects.id, id)).returning();
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'unit_defect.updated',
    entity: 'unit_defect',
    recordId: id,
    actorId: ctx.memberId,
    payload: { objectId: row!.objectId, unitId: row!.unitId, status: row!.status, severity: row!.severity },
  });

  const [view] = await hydrateDefects(db, ctx.workspaceId, [row!]);
  return view!;
}

export async function deleteUnitDefect(db: Db, ctx: { workspaceId: string; memberId: string | null }, id: string): Promise<void> {
  const [prev] = await db
    .select({ id: unitDefects.id, objectId: unitDefects.objectId, unitId: unitDefects.unitId })
    .from(unitDefects)
    .where(and(eq(unitDefects.workspaceId, ctx.workspaceId), eq(unitDefects.id, id)))
    .limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Defect not found');

  await archiveAttachmentsOf(db, ctx.workspaceId, 'unit_defect', id);
  await db.delete(unitDefects).where(eq(unitDefects.id, id));
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'unit_defect.deleted',
    entity: 'unit_defect',
    recordId: id,
    actorId: ctx.memberId,
    payload: { objectId: prev.objectId, unitId: prev.unitId },
  });
}
