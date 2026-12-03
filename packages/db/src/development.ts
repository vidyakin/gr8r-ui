/* Модуль «Девелопмент» (задача 1534): сервис реестра квартир/помещений (object_units) и массового импорта. */
import { and, asc, count, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { assertObjectRef } from './objects';
import { objectUnits } from './schema';

export type ObjectUnitRow = typeof objectUnits.$inferSelect;

export interface ObjectUnitInput {
  id?: string | undefined;
  entrance?: string | undefined;
  floor?: number | undefined;
  number: string;
  sortOrder?: number | undefined;
  unitKind?: ObjectUnitRow['unitKind'] | undefined;
  layoutCode?: string | undefined;
  finishPackageId?: string | null | undefined;
  totalArea?: string | undefined;
  floorArea?: string | undefined;
  wallArea?: string | undefined;
  ceilingArea?: string | undefined;
  wetZoneArea?: string | undefined;
  roomsCount?: number | undefined;
  status?: ObjectUnitRow['status'] | undefined;
  note?: string | undefined;
}

export interface ObjectUnitListParams {
  entrance?: string | undefined;
  floor?: number | undefined;
  unitKind?: ObjectUnitRow['unitKind'] | undefined;
  status?: ObjectUnitRow['status'] | undefined;
  layoutCode?: string | undefined;
  q?: string | undefined;
  limit: number;
  offset: number;
}

export interface ObjectUnitSummary {
  totalArea: string;
  floorArea: string;
  wallArea: string;
  ceilingArea: string;
  wetZoneArea: string;
  entrances: string[];
}

export async function listObjectUnits(
  db: Db,
  workspaceId: string,
  objectId: string,
  p: ObjectUnitListParams,
): Promise<{ items: ObjectUnitRow[]; total: number; summary: ObjectUnitSummary }> {
  await assertObjectRef(db, objectId);
  const conds: (SQL | undefined)[] = [eq(objectUnits.workspaceId, workspaceId), eq(objectUnits.objectId, objectId)];
  if (p.entrance !== undefined) conds.push(eq(objectUnits.entrance, p.entrance));
  if (p.floor !== undefined) conds.push(eq(objectUnits.floor, p.floor));
  if (p.unitKind) conds.push(eq(objectUnits.unitKind, p.unitKind));
  if (p.status) conds.push(eq(objectUnits.status, p.status));
  if (p.layoutCode) conds.push(eq(objectUnits.layoutCode, p.layoutCode));
  if (p.q) conds.push(or(ilike(objectUnits.number, `%${p.q}%`), ilike(objectUnits.layoutCode, `%${p.q}%`), ilike(objectUnits.note, `%${p.q}%`)));
  const where = and(...conds);

  const [items, [{ n }], [agg], entRows] = await Promise.all([
    db
      .select()
      .from(objectUnits)
      .where(where)
      .orderBy(asc(objectUnits.entrance), asc(objectUnits.floor), asc(objectUnits.sortOrder), asc(objectUnits.number))
      .limit(p.limit)
      .offset(p.offset),
    db.select({ n: count() }).from(objectUnits).where(where),
    db
      .select({
        totalArea: sql<string>`coalesce(sum(${objectUnits.totalArea}), 0)::numeric(12,2)::text`,
        floorArea: sql<string>`coalesce(sum(${objectUnits.floorArea}), 0)::numeric(12,2)::text`,
        wallArea: sql<string>`coalesce(sum(${objectUnits.wallArea}), 0)::numeric(12,2)::text`,
        ceilingArea: sql<string>`coalesce(sum(${objectUnits.ceilingArea}), 0)::numeric(12,2)::text`,
        wetZoneArea: sql<string>`coalesce(sum(${objectUnits.wetZoneArea}), 0)::numeric(12,2)::text`,
      })
      .from(objectUnits)
      .where(where),
    db
      .selectDistinct({ entrance: objectUnits.entrance })
      .from(objectUnits)
      .where(and(eq(objectUnits.workspaceId, workspaceId), eq(objectUnits.objectId, objectId)))
      .orderBy(asc(objectUnits.entrance)),
  ]);

  return {
    items,
    total: n,
    summary: {
      totalArea: agg?.totalArea ?? '0.00',
      floorArea: agg?.floorArea ?? '0.00',
      wallArea: agg?.wallArea ?? '0.00',
      ceilingArea: agg?.ceilingArea ?? '0.00',
      wetZoneArea: agg?.wetZoneArea ?? '0.00',
      entrances: entRows.map(r => r.entrance),
    },
  };
}

export async function getObjectUnit(db: Db, objectId: string, unitId: string): Promise<ObjectUnitRow> {
  const [row] = await db.select().from(objectUnits).where(and(eq(objectUnits.objectId, objectId), eq(objectUnits.id, unitId))).limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'Object unit not found');
  return row;
}

export async function createObjectUnit(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  objectId: string,
  input: ObjectUnitInput,
): Promise<ObjectUnitRow> {
  await assertObjectRef(db, objectId);
  const [row] = await db
    .insert(objectUnits)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ctx.workspaceId,
      objectId,
      entrance: (input.entrance ?? '').trim(),
      floor: input.floor ?? 1,
      number: input.number.trim(),
      sortOrder: input.sortOrder ?? 0,
      unitKind: input.unitKind ?? 'apartment',
      layoutCode: (input.layoutCode ?? '').trim(),
      finishPackageId: input.finishPackageId ?? null,
      totalArea: input.totalArea ?? '0',
      floorArea: input.floorArea ?? '0',
      wallArea: input.wallArea ?? '0',
      ceilingArea: input.ceilingArea ?? '0',
      wetZoneArea: input.wetZoneArea ?? '0',
      roomsCount: input.roomsCount ?? 1,
      status: input.status ?? 'pending',
      note: input.note ?? '',
    })
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'object_unit.created', entity: 'object_unit', recordId: row!.id, actorId: ctx.memberId, payload: { objectId, number: row!.number } });
  return row!;
}

export async function updateObjectUnit(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  objectId: string,
  unitId: string,
  input: Partial<ObjectUnitInput>,
): Promise<ObjectUnitRow> {
  await getObjectUnit(db, objectId, unitId);
  const set: Partial<typeof objectUnits.$inferInsert> = { updatedAt: new Date() };
  if (input.entrance !== undefined) set.entrance = input.entrance.trim();
  if (input.floor !== undefined) set.floor = input.floor;
  if (input.number !== undefined) set.number = input.number.trim();
  if (input.sortOrder !== undefined) set.sortOrder = input.sortOrder;
  if (input.unitKind !== undefined) set.unitKind = input.unitKind;
  if (input.layoutCode !== undefined) set.layoutCode = input.layoutCode.trim();
  if (input.finishPackageId !== undefined) set.finishPackageId = input.finishPackageId;
  if (input.totalArea !== undefined) set.totalArea = input.totalArea;
  if (input.floorArea !== undefined) set.floorArea = input.floorArea;
  if (input.wallArea !== undefined) set.wallArea = input.wallArea;
  if (input.ceilingArea !== undefined) set.ceilingArea = input.ceilingArea;
  if (input.wetZoneArea !== undefined) set.wetZoneArea = input.wetZoneArea;
  if (input.roomsCount !== undefined) set.roomsCount = input.roomsCount;
  if (input.status !== undefined) set.status = input.status;
  if (input.note !== undefined) set.note = input.note;
  const [row] = await db.update(objectUnits).set(set).where(and(eq(objectUnits.objectId, objectId), eq(objectUnits.id, unitId))).returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'object_unit.updated', entity: 'object_unit', recordId: unitId, actorId: ctx.memberId, payload: { objectId } });
  return row!;
}

export async function deleteObjectUnit(db: Db, ctx: { workspaceId: string; memberId: string | null }, objectId: string, unitId: string): Promise<void> {
  await getObjectUnit(db, objectId, unitId);
  await db.delete(objectUnits).where(and(eq(objectUnits.objectId, objectId), eq(objectUnits.id, unitId)));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'object_unit.deleted', entity: 'object_unit', recordId: unitId, actorId: ctx.memberId, payload: { objectId } });
}

/** Пакетный импорт квартир (создание новых и опциональное обновление существующих по подъезду + номеру) */
export async function bulkUpsertObjectUnits(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  objectId: string,
  rows: ObjectUnitInput[],
  updateExisting: boolean,
): Promise<{ created: number; updated: number; skipped: number; total: number }> {
  await assertObjectRef(db, objectId);
  const existing = await db.select().from(objectUnits).where(and(eq(objectUnits.workspaceId, ctx.workspaceId), eq(objectUnits.objectId, objectId)));
  const byKey = new Map(existing.map(r => [`${r.entrance.toLowerCase()}::${r.number.toLowerCase()}`, r]));

  let created = 0;
  let updated = 0;
  let skipped = 0;
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const item = rows[i]!;
    const entrance = (item.entrance ?? '').trim();
    const number = item.number.trim();
    if (!number) {
      skipped++;
      continue;
    }
    const key = `${entrance.toLowerCase()}::${number.toLowerCase()}`;
    if (seen.has(key)) {
      skipped++;
      continue;
    }
    seen.add(key);

    const prev = byKey.get(key);
    if (prev) {
      if (!updateExisting) {
        skipped++;
        continue;
      }
      await db
        .update(objectUnits)
        .set({
          floor: item.floor ?? prev.floor,
          unitKind: item.unitKind ?? prev.unitKind,
          layoutCode: item.layoutCode !== undefined ? item.layoutCode.trim() : prev.layoutCode,
          totalArea: item.totalArea ?? prev.totalArea,
          floorArea: item.floorArea ?? prev.floorArea,
          wallArea: item.wallArea ?? prev.wallArea,
          ceilingArea: item.ceilingArea ?? prev.ceilingArea,
          wetZoneArea: item.wetZoneArea ?? prev.wetZoneArea,
          roomsCount: item.roomsCount ?? prev.roomsCount,
          note: item.note !== undefined ? item.note : prev.note,
          updatedAt: new Date(),
        })
        .where(eq(objectUnits.id, prev.id));
      updated++;
    } else {
      await db.insert(objectUnits).values({
        workspaceId: ctx.workspaceId,
        objectId,
        entrance,
        floor: item.floor ?? 1,
        number,
        sortOrder: item.sortOrder ?? i,
        unitKind: item.unitKind ?? 'apartment',
        layoutCode: (item.layoutCode ?? '').trim(),
        finishPackageId: item.finishPackageId ?? null,
        totalArea: item.totalArea ?? '0',
        floorArea: item.floorArea ?? '0',
        wallArea: item.wallArea ?? '0',
        ceilingArea: item.ceilingArea ?? '0',
        wetZoneArea: item.wetZoneArea ?? '0',
        roomsCount: item.roomsCount ?? 1,
        status: item.status ?? 'pending',
        note: item.note ?? '',
      });
      created++;
    }
  }

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'object_unit.imported',
    entity: 'object',
    recordId: objectId,
    actorId: ctx.memberId,
    payload: { created, updated, skipped },
  });
  return { created, updated, skipped, total: rows.length };
}
