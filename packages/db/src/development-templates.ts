/* Модуль «Девелопмент» (задача 1536): этапы отделки, пакеты отделки (нормы/формулы) и автогенерация сметы корпуса. */
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { FinishCalcBasis, Role } from '@erp/shared';
import type { Db } from './client';
import { canSeeCost } from './cost';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { assertObjectRef } from './objects';
import { recalculateObjectLzk } from './development-lzk';
import {
  finishPackageItems,
  finishPackages,
  finishStages,
  objectEstimateItems,
  objectEstimates,
  objectEstimateSections,
  objectUnits,
} from './schema';

type ObjectUnitRow = typeof objectUnits.$inferSelect;

export type FinishStageRow = typeof finishStages.$inferSelect;
export type FinishPackageRow = typeof finishPackages.$inferSelect;
export type FinishPackageItemRow = typeof finishPackageItems.$inferSelect;

/* ---------------- этапы работ ---------------- */

export async function listFinishStages(db: Db, workspaceId: string): Promise<FinishStageRow[]> {
  return db.select().from(finishStages).where(eq(finishStages.workspaceId, workspaceId)).orderBy(asc(finishStages.sortOrder), asc(finishStages.name));
}

export async function createFinishStage(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  input: { id?: string; code: string; name: string; sortOrder?: number; color?: string; defaultChecklist?: { id: string; title: string }[] },
): Promise<FinishStageRow> {
  const [row] = await db
    .insert(finishStages)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ctx.workspaceId,
      code: input.code.trim(),
      name: input.name.trim(),
      sortOrder: input.sortOrder ?? 0,
      color: input.color ?? 'slate',
      defaultChecklist: input.defaultChecklist ?? [],
    })
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'finish_stage.created', entity: 'finish_stage', recordId: row!.id, actorId: ctx.memberId, payload: { name: row!.name } });
  return row!;
}

export async function updateFinishStage(
  db: Db,
  _ctx: { workspaceId: string; memberId: string | null },
  id: string,
  input: Partial<{ code: string; name: string; sortOrder: number; color: string; defaultChecklist: { id: string; title: string }[] }>,
): Promise<FinishStageRow> {
  const [prev] = await db.select().from(finishStages).where(eq(finishStages.id, id)).limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Finish stage not found');
  const set: Partial<typeof finishStages.$inferInsert> = { updatedAt: new Date() };
  if (input.code !== undefined) set.code = input.code.trim();
  if (input.name !== undefined) set.name = input.name.trim();
  if (input.sortOrder !== undefined) set.sortOrder = input.sortOrder;
  if (input.color !== undefined) set.color = input.color;
  if (input.defaultChecklist !== undefined) set.defaultChecklist = input.defaultChecklist;
  const [row] = await db.update(finishStages).set(set).where(eq(finishStages.id, id)).returning();
  return row!;
}

export async function deleteFinishStage(db: Db, id: string): Promise<void> {
  const [prev] = await db.select({ id: finishStages.id }).from(finishStages).where(eq(finishStages.id, id)).limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Finish stage not found');
  await db.delete(finishStages).where(eq(finishStages.id, id));
}

/* ---------------- пакеты отделки ---------------- */

export async function listFinishPackages(db: Db, workspaceId: string): Promise<FinishPackageRow[]> {
  return db
    .select()
    .from(finishPackages)
    .where(and(eq(finishPackages.workspaceId, workspaceId), isNull(finishPackages.archivedAt)))
    .orderBy(asc(finishPackages.name));
}

export async function getFinishPackage(db: Db, id: string, role: Role): Promise<FinishPackageRow & { items: (Omit<FinishPackageItemRow, 'costPrice'> & { costPrice: string | null })[] }> {
  const [pkg] = await db.select().from(finishPackages).where(and(eq(finishPackages.id, id), isNull(finishPackages.archivedAt))).limit(1);
  if (!pkg) throw new DomainError(404, 'not_found', 'Finish package not found');
  const items = await db.select().from(finishPackageItems).where(eq(finishPackageItems.packageId, id)).orderBy(asc(finishPackageItems.sortOrder), asc(finishPackageItems.id));
  const showCost = canSeeCost(role);
  return { ...pkg, items: items.map(it => ({ ...it, costPrice: showCost ? it.costPrice : null })) };
}

export async function createFinishPackage(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  input: { id?: string; code: string; name: string; description?: string },
): Promise<FinishPackageRow> {
  const [row] = await db
    .insert(finishPackages)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ctx.workspaceId,
      code: input.code.trim(),
      name: input.name.trim(),
      description: input.description ?? '',
    })
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'finish_package.created', entity: 'finish_package', recordId: row!.id, actorId: ctx.memberId, payload: { name: row!.name } });
  return row!;
}

export async function updateFinishPackage(
  db: Db,
  id: string,
  input: Partial<{ code: string; name: string; description: string }>,
): Promise<FinishPackageRow> {
  const [prev] = await db.select().from(finishPackages).where(and(eq(finishPackages.id, id), isNull(finishPackages.archivedAt))).limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Finish package not found');
  const set: Partial<typeof finishPackages.$inferInsert> = { updatedAt: new Date() };
  if (input.code !== undefined) set.code = input.code.trim();
  if (input.name !== undefined) set.name = input.name.trim();
  if (input.description !== undefined) set.description = input.description;
  const [row] = await db.update(finishPackages).set(set).where(eq(finishPackages.id, id)).returning();
  return row!;
}

export async function archiveFinishPackage(db: Db, id: string): Promise<void> {
  const [prev] = await db.select({ id: finishPackages.id }).from(finishPackages).where(eq(finishPackages.id, id)).limit(1);
  if (!prev) throw new DomainError(404, 'not_found', 'Finish package not found');
  await db.update(finishPackages).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(finishPackages.id, id));
}

export async function replaceFinishPackageItems(
  db: Db,
  workspaceId: string,
  packageId: string,
  items: {
    stageId?: string | null;
    sortOrder?: number;
    kind?: FinishPackageItemRow['kind'];
    name: string;
    productId?: string | null;
    unitCode?: string;
    calcBasis?: FinishCalcBasis;
    normQty?: string;
    wastePct?: string;
    price?: string;
    costPrice?: string;
    laborHours?: string;
    note?: string;
  }[],
): Promise<FinishPackageItemRow[]> {
  const [pkg] = await db.select({ id: finishPackages.id }).from(finishPackages).where(and(eq(finishPackages.id, packageId), isNull(finishPackages.archivedAt))).limit(1);
  if (!pkg) throw new DomainError(404, 'not_found', 'Finish package not found');
  await db.delete(finishPackageItems).where(eq(finishPackageItems.packageId, packageId));
  if (!items.length) return [];
  return db
    .insert(finishPackageItems)
    .values(
      items.map((it, idx) => ({
        workspaceId,
        packageId,
        stageId: it.stageId ?? null,
        sortOrder: it.sortOrder ?? idx,
        kind: it.kind ?? 'work',
        name: it.name.trim(),
        productId: it.productId ?? null,
        unitCode: it.unitCode ?? '796',
        calcBasis: it.calcBasis ?? 'per_total_m2',
        normQty: it.normQty ?? '1',
        wastePct: it.wastePct ?? '0',
        price: it.price ?? '0',
        costPrice: it.costPrice ?? '0',
        laborHours: it.laborHours ?? '0',
        note: it.note ?? '',
      })),
    )
    .returning();
}

/* ---------------- автогенерация сметы корпуса из квартир ---------------- */

function basisValue(unit: ObjectUnitRow, basis: FinishCalcBasis): number {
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

export interface GeneratedEstimateLine {
  kind: FinishPackageItemRow['kind'];
  name: string;
  productId: string | null;
  unitCode: string;
  qty: string;
  price: string;
  costPrice: string | null;
  laborHours: string;
  amount: string;
  costAmount: string | null;
}

export interface GeneratedEstimateSection {
  stageId: string | null;
  name: string;
  sortOrder: number;
  items: GeneratedEstimateLine[];
}

export interface GeneratedEstimatePreview {
  unitCount: number;
  unitsWithPackage: number;
  sections: GeneratedEstimateSection[];
  totals: { revenue: string; cost: string | null; laborHours: string };
}

async function computeEstimatePlan(
  db: Db,
  workspaceId: string,
  objectId: string,
  defaultPackageId?: string | null,
) {
  const units = await db.select().from(objectUnits).where(and(eq(objectUnits.workspaceId, workspaceId), eq(objectUnits.objectId, objectId)));
  const pkgIds = [...new Set(units.map(u => u.finishPackageId ?? defaultPackageId).filter((x): x is string => !!x))];
  if (!pkgIds.length) return { unitCount: units.length, unitsWithPackage: 0, sections: [] as GeneratedEstimateSection[], rawTotals: { revenue: 0, cost: 0, laborHours: 0 }, rawSections: [] as { stageId: string | null; name: string; sortOrder: number; lines: (Omit<GeneratedEstimateLine, 'costPrice' | 'costAmount'> & { costPrice: string; costAmount: string })[] }[] };

  const [stages, pkgItems] = await Promise.all([
    db.select().from(finishStages).where(eq(finishStages.workspaceId, workspaceId)).orderBy(asc(finishStages.sortOrder)),
    db.select().from(finishPackageItems).where(and(eq(finishPackageItems.workspaceId, workspaceId), inArray(finishPackageItems.packageId, pkgIds))).orderBy(asc(finishPackageItems.sortOrder)),
  ]);
  const stageMap = new Map(stages.map(s => [s.id, s]));
  const itemsByPkg = new Map<string, FinishPackageItemRow[]>();
  for (const it of pkgItems) {
    const arr = itemsByPkg.get(it.packageId) ?? [];
    arr.push(it);
    itemsByPkg.set(it.packageId, arr);
  }

  type Acc = {
    stageId: string | null;
    kind: FinishPackageItemRow['kind'];
    name: string;
    productId: string | null;
    unitCode: string;
    qty: number;
    price: number;
    costPrice: number;
    laborHours: number;
  };
  const accMap = new Map<string, Acc>();
  let unitsWithPackage = 0;

  for (const u of units) {
    const pid = u.finishPackageId ?? defaultPackageId ?? null;
    if (!pid) continue;
    const list = itemsByPkg.get(pid);
    if (!list?.length) continue;
    unitsWithPackage++;
    for (const it of list) {
      const base = basisValue(u, it.calcBasis);
      const qty = base * Number(it.normQty) * (1 + Number(it.wastePct) / 100);
      if (qty <= 0) continue;
      const key = `${it.stageId ?? ''}::${it.kind}::${it.productId ?? ''}::${it.name.toLowerCase()}::${it.unitCode}::${it.price}`;
      const prev = accMap.get(key);
      if (prev) prev.qty += qty;
      else {
        accMap.set(key, {
          stageId: it.stageId,
          kind: it.kind,
          name: it.name,
          productId: it.productId,
          unitCode: it.unitCode,
          qty,
          price: Number(it.price),
          costPrice: Number(it.costPrice),
          laborHours: Number(it.laborHours),
        });
      }
    }
  }

  const byStage = new Map<string, Acc[]>();
  for (const a of accMap.values()) {
    const k = a.stageId ?? '__other__';
    const arr = byStage.get(k) ?? [];
    arr.push(a);
    byStage.set(k, arr);
  }

  let revenue = 0;
  let cost = 0;
  let laborHours = 0;
  const rawSections = [...byStage.entries()]
    .map(([key, list]) => {
      const st = key === '__other__' ? null : stageMap.get(key) ?? null;
      const lines = list.map(a => {
        const qtyR = Math.round(a.qty * 1000) / 1000;
        const amt = Math.round(qtyR * a.price * 100) / 100;
        const cAmt = Math.round(qtyR * a.costPrice * 100) / 100;
        revenue += amt;
        cost += cAmt;
        laborHours += qtyR * a.laborHours;
        return {
          kind: a.kind,
          name: a.name,
          productId: a.productId,
          unitCode: a.unitCode,
          qty: qtyR.toFixed(3),
          price: a.price.toFixed(2),
          costPrice: a.costPrice.toFixed(2),
          laborHours: a.laborHours.toFixed(3),
          amount: amt.toFixed(2),
          costAmount: cAmt.toFixed(2),
        };
      });
      return { stageId: st?.id ?? null, name: st?.name ?? 'Общие работы', sortOrder: st?.sortOrder ?? 9999, lines };
    })
    .sort((a, b) => a.sortOrder - b.sortOrder);

  return { unitCount: units.length, unitsWithPackage, rawSections, rawTotals: { revenue, cost, laborHours } };
}

export async function previewEstimateFromUnits(
  db: Db,
  workspaceId: string,
  objectId: string,
  role: Role,
  defaultPackageId?: string | null,
): Promise<GeneratedEstimatePreview> {
  await assertObjectRef(db, objectId);
  const showCost = canSeeCost(role);
  const plan = await computeEstimatePlan(db, workspaceId, objectId, defaultPackageId);
  return {
    unitCount: plan.unitCount,
    unitsWithPackage: plan.unitsWithPackage,
    sections: plan.rawSections.map(s => ({
      stageId: s.stageId,
      name: s.name,
      sortOrder: s.sortOrder,
      items: s.lines.map(l => ({ ...l, costPrice: showCost ? l.costPrice : null, costAmount: showCost ? l.costAmount : null })),
    })),
    totals: {
      revenue: plan.rawTotals.revenue.toFixed(2),
      cost: showCost ? plan.rawTotals.cost.toFixed(2) : null,
      laborHours: plan.rawTotals.laborHours.toFixed(3),
    },
  };
}

export async function generateEstimateFromUnits(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  objectId: string,
  opts: { defaultPackageId?: string | null; estimateName?: string },
): Promise<{ estimateId: string; sectionCount: number; itemCount: number }> {
  const obj = await assertObjectRef(db, objectId);
  const plan = await computeEstimatePlan(db, ctx.workspaceId, objectId, opts.defaultPackageId);
  if (!plan.rawSections.length) throw new DomainError(422, 'no_items', 'No units with finish packages to generate estimate');

  // Ищем существующую основную смету объекта
  const [existing] = await db
    .select()
    .from(objectEstimates)
    .where(and(eq(objectEstimates.workspaceId, ctx.workspaceId), eq(objectEstimates.objectId, objectId), eq(objectEstimates.kind, 'main')))
    .limit(1);

  if (existing?.status === 'approved') throw new DomainError(422, 'estimate_approved', 'The main estimate is already approved');

  let estimateId = existing?.id;
  if (!estimateId) {
    const [created] = await db
      .insert(objectEstimates)
      .values({
        workspaceId: ctx.workspaceId,
        objectId,
        number: `${obj.number}-1`,
        name: opts.estimateName?.trim() || obj.name,
        kind: 'main',
        status: 'draft',
      })
      .returning({ id: objectEstimates.id });
    estimateId = created!.id;
  } else {
    await db.delete(objectEstimateItems).where(eq(objectEstimateItems.estimateId, estimateId));
    await db.delete(objectEstimateSections).where(eq(objectEstimateSections.estimateId, estimateId));
  }

  let itemCount = 0;
  for (let si = 0; si < plan.rawSections.length; si++) {
    const sec = plan.rawSections[si]!;
    const [secRow] = await db
      .insert(objectEstimateSections)
      .values({ workspaceId: ctx.workspaceId, estimateId, name: sec.name, sortOrder: si })
      .returning({ id: objectEstimateSections.id });
    if (sec.lines.length) {
      const lineRows = sec.lines.map((l, li) => ({
        workspaceId: ctx.workspaceId,
        estimateId,
        sectionId: secRow!.id,
        sortOrder: li,
        kind: l.kind,
        name: l.name,
        productId: l.productId,
        unitCode: l.unitCode,
        qty: l.qty,
        price: l.price,
        costPrice: l.costPrice,
        laborHours: l.laborHours,
      }));
      for (let i = 0; i < lineRows.length; i += 500) {
        await db.insert(objectEstimateItems).values(lineRows.slice(i, i + 500));
      }
      itemCount += sec.lines.length;
    }
  }

  await recalculateObjectLzk(db, ctx.workspaceId, objectId, { defaultPackageId: opts.defaultPackageId });

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'object_estimate.imported',
    entity: 'object_estimate',
    recordId: estimateId,
    actorId: ctx.memberId,
    payload: { objectId, unitCount: plan.unitsWithPackage, itemCount },
  });
  return { estimateId, sectionCount: plan.rawSections.length, itemCount };
}
