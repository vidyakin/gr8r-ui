/* Калькулятор сроков производства и графика закупок: раскладывает партию по дням по заданному темпу (шт/день),
   определяет день обнуления каждого материала с учётом текущих остатков, отматывает срок поставки (leadDays + буфер)
   и минимальную партию/кратность (MOQ), при опоздании сдвигает реальную дату старта и выпуска. */
import { inArray } from 'drizzle-orm';
import {
  addDays,
  applyLotSizing,
  dec,
  explodeBom,
  fmt,
  orderDateWithBuffer,
  type ScheduleCalcInput,
  type ScheduleCalcMaterialRow,
  type ScheduleCalcResult,
} from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { loadProductionGraph } from './production';
import { companies, products, stockBalances, stockLevels } from './schema';

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

function nextWorkDay(date: string, skipWeekends: boolean): string {
  let d = date;
  while (skipWeekends && isWeekend(d)) d = addDays(d, 1);
  return d;
}

function buildScheduleDays(start: string, totalQty: number, dailyRate: number, skipWeekends: boolean): { date: string; qty: number }[] {
  const out: { date: string; qty: number }[] = [];
  let rem = totalQty;
  let d = nextWorkDay(start, skipWeekends);
  for (let i = 0; i < 730 && rem > 1e-9; i++) {
    const dayQty = Math.min(rem, dailyRate);
    out.push({ date: d, qty: dayQty });
    rem -= dayQty;
    d = nextWorkDay(addDays(d, 1), skipWeekends);
  }
  return out;
}

function diffDays(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  return Math.round((ta - tb) / 86_400_000);
}

export async function calculateProductionSchedule(db: Db, workspaceId: string, input: ScheduleCalcInput): Promise<ScheduleCalcResult> {
  const graph = await loadProductionGraph(db);
  const item = graph.items.find(i => i.id === input.itemId);
  if (!item) throw new DomainError(404, 'item_not_found', 'Manufactured item not found');

  const today = new Date().toISOString().slice(0, 10);
  const totalQty = Number(input.qty);
  const dailyRate = Number(input.dailyRate);
  const explosion = explodeBom(graph.inputs, input.itemId, '1');
  const matEntries = explosion.materials.filter(m => Number(m.qty) > 0);
  const prodIds = [...new Set(matEntries.map(m => m.productId))];

  const [prodRows, balRows, lvlRows] = prodIds.length
    ? await Promise.all([
        db
          .select({
            id: products.id,
            name: products.name,
            sku: products.sku,
            unitCode: products.unitCode,
            leadDays: products.leadDays,
            defaultSupplierId: products.defaultSupplierId,
          })
          .from(products)
          .where(inArray(products.id, prodIds)),
        db
          .select({ productId: stockBalances.productId, warehouseId: stockBalances.warehouseId, qty: stockBalances.qty })
          .from(stockBalances)
          .where(inArray(stockBalances.productId, prodIds)),
        db
          .select({
            productId: stockLevels.productId,
            warehouseId: stockLevels.warehouseId,
            minOrderQty: stockLevels.minOrderQty,
            orderMultiple: stockLevels.orderMultiple,
            safetyLeadDays: stockLevels.safetyLeadDays,
          })
          .from(stockLevels)
          .where(inArray(stockLevels.productId, prodIds)),
      ])
    : [[], [], []];

  const supIds = [...new Set(prodRows.map(p => p.defaultSupplierId).filter((x): x is string => Boolean(x)))];
  const supRows = supIds.length ? await db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, supIds)) : [];
  const supMap = new Map(supRows.map(s => [s.id, s.name]));
  const prodMap = new Map(prodRows.map(p => [p.id, p]));

  const onHandMap = new Map<string, number>();
  for (const b of balRows) {
    if (input.warehouseId && b.warehouseId !== input.warehouseId) continue;
    onHandMap.set(b.productId, (onHandMap.get(b.productId) ?? 0) + Number(b.qty));
  }

  const lvlMap = new Map<string, { minOrderQty: string | null; orderMultiple: string | null; safetyLeadDays: number }>();
  for (const l of lvlRows) {
    if (input.warehouseId && l.warehouseId !== input.warehouseId) continue;
    const prev = lvlMap.get(l.productId);
    if (!prev || l.warehouseId === input.warehouseId) {
      lvlMap.set(l.productId, {
        minOrderQty: l.minOrderQty,
        orderMultiple: l.orderMultiple,
        safetyLeadDays: l.safetyLeadDays,
      });
    }
  }

  const desiredDays = buildScheduleDays(input.startDate, totalQty, dailyRate, input.skipWeekends);
  const desiredStartDate = desiredDays[0]?.date ?? input.startDate;
  const desiredFinishDate = desiredDays[desiredDays.length - 1]?.date ?? input.startDate;

  let maxShiftDays = 0;
  const materials: ScheduleCalcMaterialRow[] = matEntries.map(m => {
    const p = prodMap.get(m.productId);
    const lvl = lvlMap.get(m.productId);
    const perUnit = Number(m.qty);
    const totalNeed = perUnit * totalQty;
    const onHand = Math.max(0, onHandMap.get(m.productId) ?? 0);
    const shortage = Math.max(0, totalNeed - onHand);
    const leadDays = p?.leadDays ?? 0;
    const safetyLeadDays = lvl?.safetyLeadDays ?? 0;
    const totalLead = leadDays + safetyLeadDays;

    let depletionDate: string | null = null;
    let orderByDate: string | null = null;
    let earliestArrivalDate: string | null = null;
    let delayDays = 0;
    let status: 'ok' | 'order_soon' | 'late' = 'ok';
    let recommendedOrderQty = '0.000';

    if (shortage > 1e-9) {
      let used = 0;
      for (const d of desiredDays) {
        used += d.qty * perUnit;
        if (used > onHand + 1e-9) {
          depletionDate = d.date;
          break;
        }
      }
      if (!depletionDate) depletionDate = desiredFinishDate;
      orderByDate = orderDateWithBuffer(depletionDate, leadDays, safetyLeadDays);
      earliestArrivalDate = addDays(today, totalLead);
      if (orderByDate < today) {
        status = 'late';
        delayDays = Math.max(0, diffDays(earliestArrivalDate, depletionDate));
        if (delayDays > maxShiftDays) maxShiftDays = delayDays;
      } else {
        status = 'order_soon';
      }
      recommendedOrderQty = applyLotSizing(fmt(dec(shortage.toFixed(3)), 3), {
        minOrderQty: lvl?.minOrderQty ?? null,
        orderMultiple: lvl?.orderMultiple ?? null,
      });
    }

    return {
      productId: m.productId,
      productName: p?.name ?? m.productId,
      sku: p?.sku ?? null,
      unitCode: p?.unitCode ?? null,
      supplierId: p?.defaultSupplierId ?? null,
      supplierName: p?.defaultSupplierId ? (supMap.get(p.defaultSupplierId) ?? null) : null,
      perUnit: perUnit.toFixed(3),
      totalNeed: totalNeed.toFixed(3),
      onHand: onHand.toFixed(3),
      shortage: shortage.toFixed(3),
      recommendedOrderQty,
      minOrderQty: lvl?.minOrderQty ?? null,
      orderMultiple: lvl?.orderMultiple ?? null,
      leadDays,
      safetyLeadDays,
      depletionDate,
      orderByDate,
      earliestArrivalDate,
      delayDays,
      status,
    };
  });

  // Сортируем: сначала просроченные, затем по самой ранней дате «Заказать до», затем в наличии
  materials.sort((a, b) => {
    const rank = (s: ScheduleCalcMaterialRow['status']) => (s === 'late' ? 0 : s === 'order_soon' ? 1 : 2);
    if (rank(a.status) !== rank(b.status)) return rank(a.status) - rank(b.status);
    if (a.orderByDate && b.orderByDate && a.orderByDate !== b.orderByDate) return a.orderByDate.localeCompare(b.orderByDate);
    return a.productName.localeCompare(b.productName);
  });

  const shiftedStart = maxShiftDays > 0 ? nextWorkDay(addDays(desiredStartDate, maxShiftDays), input.skipWeekends) : desiredStartDate;
  const actualDays = buildScheduleDays(shiftedStart, totalQty, dailyRate, input.skipWeekends);
  const actualFinishDate = actualDays[actualDays.length - 1]?.date ?? shiftedStart;

  void workspaceId;
  return {
    itemId: item.id,
    itemName: item.name,
    qty: totalQty.toFixed(3),
    dailyRate: dailyRate.toFixed(3),
    productionDays: desiredDays.length,
    today,
    desiredStartDate,
    desiredFinishDate,
    actualStartDate: shiftedStart,
    actualFinishDate,
    delayDays: maxShiftDays,
    materials,
    summary: {
      totalMaterials: materials.length,
      toOrderCount: materials.filter(m => m.status !== 'ok').length,
      lateCount: materials.filter(m => m.status === 'late').length,
    },
  };
}
