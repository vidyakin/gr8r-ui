/* Спрос по материалам из активных объектов строительства (недельные/дневные планы и согласованные сметы)
   для общего расчёта потребностей в запасах (Stock needs). */
import { and, eq, inArray, isNotNull, isNull, or } from 'drizzle-orm';
import { dec, fmt, type Dec } from '@erp/shared';
import type { Db } from './client';
import type { ProductFlow } from './replenishment';
import {
  objectDailyPlans,
  objectEstimateItems,
  objectEstimates,
  objectShiftMaterials,
  objectShifts,
  objects,
} from './schema';

const todayIso = (): string => new Date().toISOString().slice(0, 10);

/** Загрузить потребность в материалах по неархивным активным/планируемым объектам:
    1) из object_daily_plans (kind = 'material', остаток planned_qty - actual_qty по подтверждённым сменам);
    2) из согласованных смет (object_estimate_items вида material с product_id) для пар (объект, материал),
       по которым нет плана в object_daily_plans, остаток qty - done_qty. */
export async function loadObjectDemandFlows(db: Db, productId?: string): Promise<ProductFlow[]> {
  const activeObjs = await db
    .select({
      id: objects.id,
      number: objects.number,
      name: objects.name,
      warehouseId: objects.warehouseId,
      startDate: objects.startDate,
    })
    .from(objects)
    .where(and(isNull(objects.archivedAt), inArray(objects.status, ['planning', 'active'])));

  if (!activeObjs.length) return [];

  const objById = new Map(activeObjs.map(o => [o.id, o]));
  const objectIds = activeObjs.map(o => o.id);
  const out: ProductFlow[] = [];

  // 1. Планы объектов (недельные / дневные) по материалам
  const planRows = await db
    .select({
      id: objectDailyPlans.id,
      objectId: objectDailyPlans.objectId,
      planDate: objectDailyPlans.planDate,
      planEndDate: objectDailyPlans.planEndDate,
      brigadeId: objectDailyPlans.brigadeId,
      productId: objectDailyPlans.productId,
      plannedQty: objectDailyPlans.plannedQty,
    })
    .from(objectDailyPlans)
    .where(
      and(
        inArray(objectDailyPlans.objectId, objectIds),
        eq(objectDailyPlans.kind, 'material'),
        isNotNull(objectDailyPlans.productId),
        productId ? eq(objectDailyPlans.productId, productId) : undefined,
      ),
    );

  // Пары (objectId:productId), для которых уже есть план (чтобы не дублировать спросом из сметы)
  const plannedPairs = new Set<string>();

  if (planRows.length) {
    const planObjIds = [...new Set(planRows.map(r => r.objectId))];
    const confirmedShifts = await db
      .select({
        id: objectShifts.id,
        objectId: objectShifts.objectId,
        workDate: objectShifts.workDate,
        brigadeId: objectShifts.brigadeId,
      })
      .from(objectShifts)
      .where(and(inArray(objectShifts.objectId, planObjIds), eq(objectShifts.status, 'confirmed')));

    const shiftIds = confirmedShifts.map(s => s.id);
    const shiftById = new Map(confirmedShifts.map(s => [s.id, s]));
    const matFacts = shiftIds.length
      ? await db
          .select({
            shiftId: objectShiftMaterials.shiftId,
            productId: objectShiftMaterials.productId,
            qty: objectShiftMaterials.qty,
          })
          .from(objectShiftMaterials)
          .where(
            and(
              inArray(objectShiftMaterials.shiftId, shiftIds),
              productId ? eq(objectShiftMaterials.productId, productId) : undefined,
            ),
          )
      : [];

    for (const r of planRows) {
      if (!r.productId) continue;
      plannedPairs.add(`${r.objectId}:${r.productId}`);
      const obj = objById.get(r.objectId);
      if (!obj) continue;

      let actual: Dec = 0n;
      for (const m of matFacts) {
        if (m.productId !== r.productId) continue;
        const s = shiftById.get(m.shiftId);
        if (!s || s.objectId !== r.objectId) continue;
        if (s.workDate < r.planDate || s.workDate > r.planEndDate) continue;
        if (r.brigadeId && s.brigadeId !== r.brigadeId) continue;
        actual += dec(m.qty);
      }

      const left = dec(r.plannedQty) - actual;
      if (left <= 0n) continue;

      out.push({
        productId: r.productId,
        warehouseId: obj.warehouseId,
        date: r.planDate,
        qty: fmt(left, 3),
        source: 'object_plan',
        documentId: null,
        label: `${obj.number} · ${obj.name}`,
        objectId: obj.id,
        objectNumber: obj.number,
      });
    }
  }

  // 2. Согласованные сметы (основная и согласованные допработы) для материалов без плана
  const approvedEstimates = await db
    .select({ id: objectEstimates.id, objectId: objectEstimates.objectId })
    .from(objectEstimates)
    .where(
      and(
        inArray(objectEstimates.objectId, objectIds),
        or(
          and(eq(objectEstimates.kind, 'main'), eq(objectEstimates.status, 'approved')),
          and(eq(objectEstimates.kind, 'change'), eq(objectEstimates.changeStatus, 'approved')),
        ),
      ),
    );

  if (approvedEstimates.length) {
    const estObjById = new Map(approvedEstimates.map(e => [e.id, e.objectId]));
    const estIds = approvedEstimates.map(e => e.id);
    const items = await db
      .select({
        estimateId: objectEstimateItems.estimateId,
        productId: objectEstimateItems.productId,
        qty: objectEstimateItems.qty,
        doneQty: objectEstimateItems.doneQty,
      })
      .from(objectEstimateItems)
      .where(
        and(
          inArray(objectEstimateItems.estimateId, estIds),
          eq(objectEstimateItems.kind, 'material'),
          isNotNull(objectEstimateItems.productId),
          productId ? eq(objectEstimateItems.productId, productId) : undefined,
        ),
      );

    const fallbackDate = todayIso();
    for (const item of items) {
      if (!item.productId) continue;
      const objectId = estObjById.get(item.estimateId);
      if (!objectId) continue;
      if (plannedPairs.has(`${objectId}:${item.productId}`)) continue;
      const obj = objById.get(objectId);
      if (!obj) continue;

      const left = dec(item.qty) - dec(item.doneQty);
      if (left <= 0n) continue;

      out.push({
        productId: item.productId,
        warehouseId: obj.warehouseId,
        date: obj.startDate ?? fallbackDate,
        qty: fmt(left, 3),
        source: 'object_estimate',
        documentId: null,
        label: `${obj.number} · ${obj.name}`,
        objectId: obj.id,
        objectNumber: obj.number,
      });
    }
  }

  return out;
}
