/* Модуль «Девелопмент» (задача 1537): шахматка выполнения этапов, массовые операции и генерация актов по принятым квартирам. */
import { and, asc, count, eq, inArray, isNull } from 'drizzle-orm';
import type { FinishCalcBasis, UnitStageStatus } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { assertObjectRef } from './objects';
import {
  finishPackageItems,
  finishPackages,
  finishStages,
  objectActLines,
  objectActs,
  objectSubActLines,
  objectSubActs,
  objectUnits,
  unitDefects,
  unitStageProgress,
} from './schema';

export type UnitStageProgressRow = typeof unitStageProgress.$inferSelect;

export interface GridUnit {
  id: string;
  entrance: string;
  floor: number;
  number: string;
  unitKind: string;
  layoutCode: string;
  finishPackageId: string | null;
  totalArea: string;
  roomsCount: number;
  status: string;
  progressPct: number;
  openDefects: number;
  stages: Record<string, UnitStageProgressRow>;
}

export interface ObjectGridResponse {
  stages: (typeof finishStages.$inferSelect)[];
  packages: (typeof finishPackages.$inferSelect)[];
  entrances: {
    entrance: string;
    floors: { floor: number; units: GridUnit[] }[];
  }[];
  totalUnits: number;
}

export async function getObjectUnitGrid(db: Db, workspaceId: string, objectId: string): Promise<ObjectGridResponse> {
  await assertObjectRef(db, objectId);
  const [stages, packages, units] = await Promise.all([
    db.select().from(finishStages).where(eq(finishStages.workspaceId, workspaceId)).orderBy(asc(finishStages.sortOrder), asc(finishStages.name)),
    db.select().from(finishPackages).where(and(eq(finishPackages.workspaceId, workspaceId), isNull(finishPackages.archivedAt))).orderBy(asc(finishPackages.name)),
    db
      .select()
      .from(objectUnits)
      .where(and(eq(objectUnits.workspaceId, workspaceId), eq(objectUnits.objectId, objectId)))
      .orderBy(asc(objectUnits.entrance), asc(objectUnits.floor), asc(objectUnits.sortOrder), asc(objectUnits.number)),
  ]);

  const unitIds = units.map(u => u.id);
  const [progressRows, defectCounts] = unitIds.length
    ? await Promise.all([
        db.select().from(unitStageProgress).where(and(eq(unitStageProgress.workspaceId, workspaceId), inArray(unitStageProgress.unitId, unitIds))),
        db
          .select({ unitId: unitDefects.unitId, n: count() })
          .from(unitDefects)
          .where(and(eq(unitDefects.workspaceId, workspaceId), inArray(unitDefects.unitId, unitIds), inArray(unitDefects.status, ['open', 'in_work', 'fixed'])))
          .groupBy(unitDefects.unitId),
      ])
    : [[], []];

  const defectMap = new Map(defectCounts.map(d => [d.unitId, d.n]));

  const byUnit = new Map<string, Record<string, UnitStageProgressRow>>();
  for (const p of progressRows) {
    const rec = byUnit.get(p.unitId) ?? {};
    rec[p.stageId] = p;
    byUnit.set(p.unitId, rec);
  }

  const stageCount = stages.length;
  const entranceMap = new Map<string, Map<number, GridUnit[]>>();
  for (const u of units) {
    const stMap = byUnit.get(u.id) ?? {};
    const acceptedCount = Object.values(stMap).filter(x => x.status === 'accepted').length;
    const progressPct = stageCount > 0 ? Math.round((acceptedCount / stageCount) * 100) : u.status === 'accepted' || u.status === 'handed_over' ? 100 : 0;
    const gu: GridUnit = {
      id: u.id,
      entrance: u.entrance,
      floor: u.floor,
      number: u.number,
      unitKind: u.unitKind,
      layoutCode: u.layoutCode,
      finishPackageId: u.finishPackageId,
      totalArea: u.totalArea,
      roomsCount: u.roomsCount,
      status: u.status,
      progressPct,
      openDefects: defectMap.get(u.id) ?? 0,
      stages: stMap,
    };
    const floorsMap = entranceMap.get(u.entrance) ?? new Map<number, GridUnit[]>();
    const list = floorsMap.get(u.floor) ?? [];
    list.push(gu);
    floorsMap.set(u.floor, list);
    entranceMap.set(u.entrance, floorsMap);
  }

  const entrances = [...entranceMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([entrance, fMap]) => ({
      entrance,
      floors: [...fMap.entries()]
        .sort((a, b) => b[0] - a[0]) // этажи сверху вниз
        .map(([floor, list]) => ({ floor, units: list })),
    }));

  return { stages, packages, entrances, totalUnits: units.length };
}

/** Автопересчёт статуса квартиры по статусам её этапов */
async function syncUnitStatus(db: Db, workspaceId: string, unitId: string): Promise<void> {
  const [stages, rows] = await Promise.all([
    db.select({ id: finishStages.id }).from(finishStages).where(eq(finishStages.workspaceId, workspaceId)),
    db.select({ status: unitStageProgress.status }).from(unitStageProgress).where(eq(unitStageProgress.unitId, unitId)),
  ]);
  if (!rows.length) return;
  const accepted = rows.filter(r => r.status === 'accepted').length;
  const nextStatus =
    stages.length > 0 && accepted >= stages.length
      ? 'accepted'
      : rows.some(r => r.status === 'ready_for_inspection' || r.status === 'rework')
        ? 'inspection'
        : rows.some(r => r.status !== 'not_started')
          ? 'in_progress'
          : 'pending';
  await db.update(objectUnits).set({ status: nextStatus, updatedAt: new Date() }).where(eq(objectUnits.id, unitId));
}

export async function upsertUnitStageProgress(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  unitId: string,
  stageId: string,
  input: {
    status?: UnitStageStatus;
    brigadeId?: string | null;
    subcontractorId?: string | null;
    foremanId?: string | null;
    plannedStart?: string | null;
    plannedEnd?: string | null;
    checklistState?: { itemId: string; passed: boolean; note?: string }[];
    note?: string;
  },
): Promise<UnitStageProgressRow> {
  const [unit] = await db.select({ id: objectUnits.id }).from(objectUnits).where(eq(objectUnits.id, unitId)).limit(1);
  if (!unit) throw new DomainError(404, 'not_found', 'Object unit not found');

  const [prev] = await db
    .select()
    .from(unitStageProgress)
    .where(and(eq(unitStageProgress.unitId, unitId), eq(unitStageProgress.stageId, stageId)))
    .limit(1);

  const now = new Date();
  const nextStatus = input.status ?? prev?.status ?? 'not_started';
  const startedAt = prev?.startedAt ?? (nextStatus !== 'not_started' ? now : null);
  const completedAt = nextStatus === 'ready_for_inspection' || nextStatus === 'accepted' ? (prev?.completedAt ?? now) : prev?.completedAt ?? null;
  const acceptedAt = nextStatus === 'accepted' ? (prev?.acceptedAt ?? now) : null;
  const acceptedBy = nextStatus === 'accepted' ? (prev?.acceptedBy ?? ctx.memberId) : null;

  let row: UnitStageProgressRow;
  if (prev) {
    const [updated] = await db
      .update(unitStageProgress)
      .set({
        status: nextStatus,
        ...(input.brigadeId !== undefined ? { brigadeId: input.brigadeId } : {}),
        ...(input.subcontractorId !== undefined ? { subcontractorId: input.subcontractorId } : {}),
        ...(input.foremanId !== undefined ? { foremanId: input.foremanId } : {}),
        ...(input.plannedStart !== undefined ? { plannedStart: input.plannedStart } : {}),
        ...(input.plannedEnd !== undefined ? { plannedEnd: input.plannedEnd } : {}),
        ...(input.checklistState !== undefined ? { checklistState: input.checklistState } : {}),
        ...(input.note !== undefined ? { note: input.note } : {}),
        startedAt,
        completedAt,
        acceptedAt,
        acceptedBy,
        updatedAt: now,
      })
      .where(eq(unitStageProgress.id, prev.id))
      .returning();
    row = updated!;
  } else {
    const [inserted] = await db
      .insert(unitStageProgress)
      .values({
        workspaceId: ctx.workspaceId,
        unitId,
        stageId,
        status: nextStatus,
        brigadeId: input.brigadeId ?? null,
        subcontractorId: input.subcontractorId ?? null,
        foremanId: input.foremanId ?? null,
        plannedStart: input.plannedStart ?? null,
        plannedEnd: input.plannedEnd ?? null,
        checklistState: input.checklistState ?? [],
        note: input.note ?? '',
        startedAt,
        completedAt,
        acceptedAt,
        acceptedBy,
      })
      .returning();
    row = inserted!;
  }

  await syncUnitStatus(db, ctx.workspaceId, unitId);
  return row;
}

/** Массовое обновление квартир: смена пакета отделки, назначение бригады/субподрядчика и смена статуса этапа */
export async function bulkUpdateObjectUnits(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  objectId: string,
  body: {
    unitIds: string[];
    finishPackageId?: string | null;
    stageId?: string;
    status?: UnitStageStatus;
    brigadeId?: string | null;
    subcontractorId?: string | null;
    foremanId?: string | null;
  },
): Promise<{ updated: number }> {
  await assertObjectRef(db, objectId);
  const validUnits = await db
    .select({ id: objectUnits.id })
    .from(objectUnits)
    .where(and(eq(objectUnits.workspaceId, ctx.workspaceId), eq(objectUnits.objectId, objectId), inArray(objectUnits.id, body.unitIds)));
  const ids = validUnits.map(u => u.id);
  if (!ids.length) return { updated: 0 };

  if (body.finishPackageId !== undefined) {
    await db
      .update(objectUnits)
      .set({ finishPackageId: body.finishPackageId, updatedAt: new Date() })
      .where(inArray(objectUnits.id, ids));
  }

  if (body.stageId && (body.status !== undefined || body.brigadeId !== undefined || body.subcontractorId !== undefined || body.foremanId !== undefined)) {
    for (const unitId of ids) {
      await upsertUnitStageProgress(db, ctx, unitId, body.stageId, {
        status: body.status,
        brigadeId: body.brigadeId,
        subcontractorId: body.subcontractorId,
        foremanId: body.foremanId,
      });
    }
  }

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'object_unit.bulk_updated',
    entity: 'object',
    recordId: objectId,
    actorId: ctx.memberId,
    payload: { count: ids.length, stageId: body.stageId ?? null },
  });
  return { updated: ids.length };
}

function unitBasisValue(unit: typeof objectUnits.$inferSelect, basis: FinishCalcBasis): number {
  switch (basis) {
    case 'per_total_m2': return Number(unit.totalArea);
    case 'per_floor_m2': return Number(unit.floorArea);
    case 'per_wall_m2': return Number(unit.wallArea);
    case 'per_ceiling_m2': return Number(unit.ceilingArea);
    case 'per_wet_m2': return Number(unit.wetZoneArea);
    case 'per_room': return unit.roomsCount;
    case 'fixed_per_unit': return 1;
  }
}

/** Генерация черновика КС-2 или акта субподрядчика по принятым и ещё не закрытым актом этапам квартир */
export async function createActFromAcceptedUnits(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  objectId: string,
  body: {
    target: 'customer_act' | 'sub_act';
    unitIds?: string[];
    stageId?: string;
    counterpartyId?: string;
    periodFrom?: string;
    periodTo?: string;
    actDate?: string;
    note?: string;
  },
): Promise<{ id: string; number: string; target: 'customer_act' | 'sub_act'; lineCount: number; stageRecordsClosed: number }> {
  const obj = await assertObjectRef(db, objectId);
  if (body.target === 'sub_act' && !body.counterpartyId) {
    throw new DomainError(422, 'invalid_reference', 'Subcontractor counterpartyId is required for sub_act');
  }

  const unitConds = [eq(objectUnits.workspaceId, ctx.workspaceId), eq(objectUnits.objectId, objectId)];
  if (body.unitIds?.length) unitConds.push(inArray(objectUnits.id, body.unitIds));
  const units = await db.select().from(objectUnits).where(and(...unitConds));
  if (!units.length) throw new DomainError(422, 'act_empty', 'No units found');

  const unitMap = new Map(units.map(u => [u.id, u]));
  const progConds = [
    eq(unitStageProgress.workspaceId, ctx.workspaceId),
    inArray(unitStageProgress.unitId, [...unitMap.keys()]),
    eq(unitStageProgress.status, 'accepted'),
    body.target === 'customer_act' ? isNull(unitStageProgress.actId) : isNull(unitStageProgress.subActId),
  ];
  if (body.stageId) progConds.push(eq(unitStageProgress.stageId, body.stageId));
  const acceptedRows = await db.select().from(unitStageProgress).where(and(...progConds));
  if (!acceptedRows.length) throw new DomainError(422, 'act_empty', 'No accepted unbilled unit stages found');

  const pkgIds = [...new Set(acceptedRows.map(r => unitMap.get(r.unitId)?.finishPackageId).filter((x): x is string => !!x))];
  const pkgItems = pkgIds.length
    ? await db.select().from(finishPackageItems).where(and(eq(finishPackageItems.workspaceId, ctx.workspaceId), inArray(finishPackageItems.packageId, pkgIds)))
    : [];

  type LineAcc = { name: string; unitCode: string; qty: number; price: number };
  const linesMap = new Map<string, LineAcc>();
  for (const prog of acceptedRows) {
    const u = unitMap.get(prog.unitId);
    if (!u?.finishPackageId) continue;
    const matching = pkgItems.filter(it => it.packageId === u.finishPackageId && it.stageId === prog.stageId && (body.target === 'customer_act' || it.kind !== 'material'));
    for (const it of matching) {
      const qty = unitBasisValue(u, it.calcBasis) * Number(it.normQty);
      if (qty <= 0) continue;
      const unitPrice = body.target === 'customer_act' ? Number(it.price) : Number(it.costPrice || it.price);
      const key = `${it.name.toLowerCase()}::${it.unitCode}::${unitPrice}`;
      const prev = linesMap.get(key);
      if (prev) prev.qty += qty;
      else linesMap.set(key, { name: it.name, unitCode: it.unitCode, qty, price: unitPrice });
    }
  }

  const lines = [...linesMap.values()].map(l => {
    const qtyR = Math.round(l.qty * 1000) / 1000;
    const amt = Math.round(qtyR * l.price * 100) / 100;
    return { name: l.name, unitCode: l.unitCode, qty: qtyR.toFixed(3), price: l.price.toFixed(2), amount: amt.toFixed(2) };
  });
  if (!lines.length) throw new DomainError(422, 'act_empty', 'No package items match the accepted stages');

  const today = new Date().toISOString().slice(0, 10);
  const actDate = body.actDate ?? today;
  const periodFrom = body.periodFrom ?? `${actDate.slice(0, 7)}-01`;
  const periodTo = body.periodTo ?? actDate;
  const suffix = String(Date.now()).slice(-5);

  if (body.target === 'customer_act') {
    const number = `КС-${obj.number}-${suffix}`;
    const [act] = await db
      .insert(objectActs)
      .values({ workspaceId: ctx.workspaceId, objectId, number, actDate, periodFrom, periodTo, kind: 'volumes', status: 'draft', note: body.note ?? '' })
      .returning({ id: objectActs.id, number: objectActs.number });
    const actLineRows = lines.map((l, idx) => ({
      workspaceId: ctx.workspaceId,
      actId: act!.id,
      sortOrder: idx,
      name: l.name,
      unitCode: l.unitCode,
      qty: l.qty,
      price: l.price,
      amount: l.amount,
    }));
    for (let i = 0; i < actLineRows.length; i += 500) {
      await db.insert(objectActLines).values(actLineRows.slice(i, i + 500));
    }
    const acceptedIds = acceptedRows.map(r => r.id);
    for (let i = 0; i < acceptedIds.length; i += 5000) {
      await db.update(unitStageProgress).set({ actId: act!.id, updatedAt: new Date() }).where(inArray(unitStageProgress.id, acceptedIds.slice(i, i + 5000)));
    }
    return { id: act!.id, number: act!.number, target: 'customer_act', lineCount: lines.length, stageRecordsClosed: acceptedRows.length };
  }

  const number = `СА-${obj.number}-${suffix}`;
  const [subAct] = await db
    .insert(objectSubActs)
    .values({
      workspaceId: ctx.workspaceId,
      objectId,
      counterpartyId: body.counterpartyId!,
      number,
      docNumber: number,
      docDate: actDate,
      periodFrom,
      periodTo,
      status: 'draft',
      note: body.note ?? '',
      createdBy: ctx.memberId,
    })
    .returning({ id: objectSubActs.id, number: objectSubActs.number });
  const subActLineRows = lines.map((l, idx) => ({
    workspaceId: ctx.workspaceId,
    actId: subAct!.id,
    sortOrder: idx,
    name: l.name,
    unitCode: l.unitCode,
    qty: l.qty,
    acceptedQty: l.qty,
    rejectedQty: '0',
    price: l.price,
    amount: l.amount,
  }));
  for (let i = 0; i < subActLineRows.length; i += 500) {
    await db.insert(objectSubActLines).values(subActLineRows.slice(i, i + 500));
  }
  const acceptedIds = acceptedRows.map(r => r.id);
  for (let i = 0; i < acceptedIds.length; i += 5000) {
    await db.update(unitStageProgress).set({ subActId: subAct!.id, updatedAt: new Date() }).where(inArray(unitStageProgress.id, acceptedIds.slice(i, i + 5000)));
  }
  return { id: subAct!.id, number: subAct!.number, target: 'sub_act', lineCount: lines.length, stageRecordsClosed: acceptedRows.length };
}
