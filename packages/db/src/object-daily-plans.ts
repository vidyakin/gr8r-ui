/* Планирование работ, материалов и техники по объекту (по неделям или по дням) на основании сметы.
   Позволяет распределить объёмы сметы, материалы и моточасы техники на весь срок объекта по неделям/дням,
   считать факт как % выполнения от недельной нормы и давать бригадиру в «Смене прораба» остаток нормы в 1 клик. */
import { and, asc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import {
  dateRange,
  dec,
  fmt,
  mul,
  type DailyPlanGenerate,
  type DailyPlanRowCreate,
  type DailyPlanRowUpdate,
} from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  brigades,
  fleetVehicles,
  objectDailyPlans,
  objectEstimateItems,
  objectEstimates,
  objectShiftEquipment,
  objectShiftMaterials,
  objectShifts,
  objectShiftVolumes,
  objects,
  products,
  units,
} from './schema';

export interface DailyPlanCtx {
  workspaceId: string;
  memberId: string;
}

export interface DailyPlanRowView {
  id: string;
  objectId: string;
  planDate: string;
  planEndDate: string;
  brigadeId: string | null;
  brigadeName: string | null;
  kind: 'volume' | 'material' | 'equipment';
  estimateItemId: string | null;
  estimateItemName: string | null;
  productId: string | null;
  productName: string | null;
  vehicleId: string | null;
  vehiclePlate: string | null;
  equipmentName: string;
  unitSymbol: string;
  plannedQty: string;
  plannedHours: string;
  hoursNorm: string | null;
  /** Факт из подтверждённых смен за период planDate..planEndDate */
  actualQty: string;
  actualHours: string;
  /** Процент выполнения нормы периода (напр. '62.5'), null если норма 0 */
  completionPct: string | null;
  note: string;
}

export interface ShiftDayPlan {
  periodStart: string | null;
  periodEnd: string | null;
  isWeekly: boolean;
  volumes: {
    planId: string;
    estimateItemId: string;
    estimateItemName: string;
    unitSymbol: string;
    plannedQty: string;
    actualQty: string;
    remainingQty: string;
    completionPct: string | null;
    note: string;
  }[];
  materials: {
    planId: string;
    productId: string;
    productName: string;
    unitSymbol: string;
    plannedQty: string;
    actualQty: string;
    remainingQty: string;
    completionPct: string | null;
    note: string;
  }[];
  equipment: {
    planId: string;
    vehicleId: string | null;
    equipmentName: string;
    estimateItemId: string | null;
    estimateItemName: string | null;
    volumeQty: string | null;
    hoursNorm: string | null;
    plannedHours: string;
    actualHours: string;
    remainingHours: string;
    completionPct: string | null;
    note: string;
  }[];
}

/** Равномерно разбить десятичное число total на n периодов с точностью scale; остаток — в последний период */
function splitEvenly(total: bigint, count: number, scale: number): string[] {
  const factor = BigInt(10 ** (6 - scale));
  const unitsTotal = total / factor;
  const n = BigInt(count);
  const base = unitsTotal / n;
  const rem = unitsTotal - base * n;
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const u = i === count - 1 ? base + rem : base;
    out.push(fmt(u * factor, scale));
  }
  return out;
}

/** Процент выполнения: actual / planned × 100 с округлением до 0.1%; при planned <= 0 — null */
function calcPct(actual: bigint, planned: bigint): string | null {
  if (planned <= 0n) return null;
  const tenths = (actual * 1000n + planned / 2n) / planned;
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return `${whole}.${frac}`;
}

/** Разбить период from..to на календарные недели (пн–вс, обрезанные границами from..to) */
function splitIntoWeeks(from: string, to: string): { start: string; end: string }[] {
  const days = dateRange(from, to);
  if (!days.length) return [];
  const weeks: { start: string; end: string }[] = [];
  let start = days[0]!;
  for (let i = 0; i < days.length; i++) {
    const d = days[i]!;
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay(); // 0 = Sun
    const isLast = i === days.length - 1;
    if (dow === 0 || isLast) {
      weeks.push({ start, end: d });
      if (!isLast) start = days[i + 1]!;
    }
  }
  return weeks;
}

async function assertObject(db: Db, objectId: string) {
  const [obj] = await db.select().from(objects).where(and(eq(objects.id, objectId), isNull(objects.archivedAt))).limit(1);
  if (!obj) throw new DomainError(404, 'not_found', 'Object not found');
  return obj;
}

/** Собрать факты подтверждённых смен по диапазону дат [minDate..maxDate] */
async function loadShiftFacts(db: Db, objectId: string, minDate: string, maxDate: string) {
  const confirmedShifts = await db
    .select({ id: objectShifts.id, workDate: objectShifts.workDate, brigadeId: objectShifts.brigadeId })
    .from(objectShifts)
    .where(and(eq(objectShifts.objectId, objectId), eq(objectShifts.status, 'confirmed'), gte(objectShifts.workDate, minDate), lte(objectShifts.workDate, maxDate)));
  const shiftIds = confirmedShifts.map(s => s.id);
  const shiftMeta = new Map(confirmedShifts.map(s => [s.id, s]));
  const [volFacts, matFacts, eqFacts] = shiftIds.length
    ? await Promise.all([
        db.select().from(objectShiftVolumes).where(inArray(objectShiftVolumes.shiftId, shiftIds)),
        db.select().from(objectShiftMaterials).where(inArray(objectShiftMaterials.shiftId, shiftIds)),
        db.select().from(objectShiftEquipment).where(inArray(objectShiftEquipment.shiftId, shiftIds)),
      ])
    : [[], [], []];
  return { shiftMeta, volFacts, matFacts, eqFacts };
}

function sumFactForRow(
  row: typeof objectDailyPlans.$inferSelect,
  facts: Awaited<ReturnType<typeof loadShiftFacts>>,
): { actualQty: bigint; actualHours: bigint } {
  let actualQty = 0n;
  let actualHours = 0n;
  const matches = (shiftId: string) => {
    const s = facts.shiftMeta.get(shiftId);
    if (!s) return false;
    if (s.workDate < row.planDate || s.workDate > row.planEndDate) return false;
    if (row.brigadeId && s.brigadeId !== row.brigadeId) return false;
    return true;
  };
  if (row.kind === 'volume' && row.estimateItemId) {
    for (const v of facts.volFacts) {
      if (v.estimateItemId === row.estimateItemId && matches(v.shiftId)) actualQty += dec(v.qty);
    }
  } else if (row.kind === 'material' && row.productId) {
    for (const m of facts.matFacts) {
      if (m.productId === row.productId && matches(m.shiftId)) actualQty += dec(m.qty);
    }
  } else if (row.kind === 'equipment') {
    const key = row.estimateItemId ?? row.vehicleId ?? row.equipmentName;
    for (const e of facts.eqFacts) {
      const eKey = e.estimateItemId ?? e.vehicleId ?? e.equipmentName;
      if (eKey === key && matches(e.shiftId)) actualHours += dec(e.hours);
    }
  }
  return { actualQty, actualHours };
}

/** План объекта за период с фактом из подтверждённых смен и % выполнения нормы */
export async function listObjectDailyPlans(
  db: Db,
  objectId: string,
  q: { from?: string | undefined; to?: string | undefined; brigadeId?: string | undefined } = {},
): Promise<DailyPlanRowView[]> {
  await assertObject(db, objectId);
  const conds = [
    eq(objectDailyPlans.objectId, objectId),
    q.from ? gte(objectDailyPlans.planEndDate, q.from) : undefined,
    q.to ? lte(objectDailyPlans.planDate, q.to) : undefined,
    q.brigadeId ? eq(objectDailyPlans.brigadeId, q.brigadeId) : undefined,
  ];
  const rows = await db
    .select()
    .from(objectDailyPlans)
    .where(and(...conds))
    .orderBy(asc(objectDailyPlans.planDate), asc(objectDailyPlans.kind), asc(objectDailyPlans.createdAt))
    .limit(2000);
  if (!rows.length) return [];

  const minDate = rows.reduce((m, r) => (r.planDate < m ? r.planDate : m), rows[0]!.planDate);
  const maxDate = rows.reduce((m, r) => (r.planEndDate > m ? r.planEndDate : m), rows[0]!.planEndDate);
  const itemIds = [...new Set(rows.map(r => r.estimateItemId).filter((x): x is string => !!x))];
  const prodIds = [...new Set(rows.map(r => r.productId).filter((x): x is string => !!x))];
  const vehIds = [...new Set(rows.map(r => r.vehicleId).filter((x): x is string => !!x))];
  const brigadeIds = [...new Set(rows.map(r => r.brigadeId).filter((x): x is string => !!x))];

  const [itemRows, prodRows, vehRows, brigadeRows, unitRows, facts] = await Promise.all([
    itemIds.length ? db.select({ id: objectEstimateItems.id, name: objectEstimateItems.name, unitCode: objectEstimateItems.unitCode }).from(objectEstimateItems).where(inArray(objectEstimateItems.id, itemIds)) : [],
    prodIds.length ? db.select({ id: products.id, name: products.name, unitCode: products.unitCode }).from(products).where(inArray(products.id, prodIds)) : [],
    vehIds.length ? db.select({ id: fleetVehicles.id, plate: fleetVehicles.plate, name: fleetVehicles.name }).from(fleetVehicles).where(inArray(fleetVehicles.id, vehIds)) : [],
    brigadeIds.length ? db.select({ id: brigades.id, name: brigades.name }).from(brigades).where(inArray(brigades.id, brigadeIds)) : [],
    db.select({ code: units.code, symbol: units.symbol }).from(units),
    loadShiftFacts(db, objectId, minDate, maxDate),
  ]);

  const itemById = new Map(itemRows.map(i => [i.id, i]));
  const prodById = new Map(prodRows.map(p => [p.id, p]));
  const vehById = new Map(vehRows.map(v => [v.id, v]));
  const brigadeById = new Map(brigadeRows.map(b => [b.id, b.name]));
  const unitSym = new Map(unitRows.map(u => [u.code, u.symbol]));

  return rows.map(r => {
    const item = r.estimateItemId ? itemById.get(r.estimateItemId) : undefined;
    const prod = r.productId ? prodById.get(r.productId) : undefined;
    const veh = r.vehicleId ? vehById.get(r.vehicleId) : undefined;
    const { actualQty, actualHours } = sumFactForRow(r, facts);
    const completionPct =
      r.kind === 'equipment' ? calcPct(actualHours, dec(r.plannedHours)) : calcPct(actualQty, dec(r.plannedQty));
    const unitCode = r.kind === 'material' ? (prod?.unitCode ?? '796') : (item?.unitCode ?? '796');
    return {
      id: r.id,
      objectId: r.objectId,
      planDate: r.planDate,
      planEndDate: r.planEndDate,
      brigadeId: r.brigadeId,
      brigadeName: r.brigadeId ? (brigadeById.get(r.brigadeId) ?? null) : null,
      kind: r.kind,
      estimateItemId: r.estimateItemId,
      estimateItemName: item?.name ?? null,
      productId: r.productId,
      productName: prod?.name ?? null,
      vehicleId: r.vehicleId,
      vehiclePlate: veh?.plate ?? null,
      equipmentName: r.equipmentName || (veh ? [veh.name, veh.plate].filter(Boolean).join(' · ') : ''),
      unitSymbol: unitSym.get(unitCode) ?? unitCode,
      plannedQty: r.plannedQty,
      plannedHours: r.plannedHours,
      hoursNorm: r.hoursNorm,
      actualQty: fmt(actualQty, 3),
      actualHours: fmt(actualHours, 2),
      completionPct,
      note: r.note,
    };
  });
}

/** План, покрывающий дату смены (недельный или дневной): с фактом с начала недели, остатком и % выполнения */
export async function dayPlanForShift(db: Db, objectId: string, workDate: string, brigadeId: string | null): Promise<ShiftDayPlan> {
  const cond = brigadeId
    ? and(
        eq(objectDailyPlans.objectId, objectId),
        lte(objectDailyPlans.planDate, workDate),
        gte(objectDailyPlans.planEndDate, workDate),
        or(eq(objectDailyPlans.brigadeId, brigadeId), isNull(objectDailyPlans.brigadeId)),
      )
    : and(eq(objectDailyPlans.objectId, objectId), lte(objectDailyPlans.planDate, workDate), gte(objectDailyPlans.planEndDate, workDate));
  const rows = await db.select().from(objectDailyPlans).where(cond).orderBy(asc(objectDailyPlans.createdAt));
  if (!rows.length) return { periodStart: null, periodEnd: null, isWeekly: false, volumes: [], materials: [], equipment: [] };

  const minDate = rows.reduce((m, r) => (r.planDate < m ? r.planDate : m), rows[0]!.planDate);
  const maxDate = rows.reduce((m, r) => (r.planEndDate > m ? r.planEndDate : m), rows[0]!.planEndDate);
  const itemIds = [...new Set(rows.map(r => r.estimateItemId).filter((x): x is string => !!x))];
  const prodIds = [...new Set(rows.map(r => r.productId).filter((x): x is string => !!x))];
  const vehIds = [...new Set(rows.map(r => r.vehicleId).filter((x): x is string => !!x))];

  const [itemRows, prodRows, vehRows, unitRows, facts] = await Promise.all([
    itemIds.length ? db.select({ id: objectEstimateItems.id, name: objectEstimateItems.name, unitCode: objectEstimateItems.unitCode }).from(objectEstimateItems).where(inArray(objectEstimateItems.id, itemIds)) : [],
    prodIds.length ? db.select({ id: products.id, name: products.name, unitCode: products.unitCode }).from(products).where(inArray(products.id, prodIds)) : [],
    vehIds.length ? db.select({ id: fleetVehicles.id, plate: fleetVehicles.plate, name: fleetVehicles.name }).from(fleetVehicles).where(inArray(fleetVehicles.id, vehIds)) : [],
    db.select({ code: units.code, symbol: units.symbol }).from(units),
    loadShiftFacts(db, objectId, minDate, maxDate),
  ]);
  const itemById = new Map(itemRows.map(i => [i.id, i]));
  const prodById = new Map(prodRows.map(p => [p.id, p]));
  const vehById = new Map(vehRows.map(v => [v.id, v]));
  const unitSym = new Map(unitRows.map(u => [u.code, u.symbol]));

  const volumes: ShiftDayPlan['volumes'] = [];
  const materials: ShiftDayPlan['materials'] = [];
  const equipment: ShiftDayPlan['equipment'] = [];

  for (const r of rows) {
    const { actualQty, actualHours } = sumFactForRow(r, facts);
    if (r.kind === 'volume' && r.estimateItemId && dec(r.plannedQty) > 0n) {
      const it = itemById.get(r.estimateItemId);
      const planned = dec(r.plannedQty);
      const rem = planned > actualQty ? planned - actualQty : 0n;
      volumes.push({
        planId: r.id,
        estimateItemId: r.estimateItemId,
        estimateItemName: it?.name ?? '',
        unitSymbol: unitSym.get(it?.unitCode ?? '796') ?? it?.unitCode ?? '',
        plannedQty: r.plannedQty,
        actualQty: fmt(actualQty, 3),
        remainingQty: fmt(rem, 3),
        completionPct: calcPct(actualQty, planned),
        note: r.note,
      });
    } else if (r.kind === 'material' && r.productId && dec(r.plannedQty) > 0n) {
      const p = prodById.get(r.productId);
      const planned = dec(r.plannedQty);
      const rem = planned > actualQty ? planned - actualQty : 0n;
      materials.push({
        planId: r.id,
        productId: r.productId,
        productName: p?.name ?? '',
        unitSymbol: unitSym.get(p?.unitCode ?? '796') ?? p?.unitCode ?? '',
        plannedQty: r.plannedQty,
        actualQty: fmt(actualQty, 3),
        remainingQty: fmt(rem, 3),
        completionPct: calcPct(actualQty, planned),
        note: r.note,
      });
    } else if (r.kind === 'equipment' && dec(r.plannedHours) > 0n) {
      const veh = r.vehicleId ? vehById.get(r.vehicleId) : undefined;
      const it = r.estimateItemId ? itemById.get(r.estimateItemId) : undefined;
      const planned = dec(r.plannedHours);
      const rem = planned > actualHours ? planned - actualHours : 0n;
      equipment.push({
        planId: r.id,
        vehicleId: r.vehicleId,
        equipmentName: r.equipmentName || (veh ? [veh.name, veh.plate].filter(Boolean).join(' · ') : it?.name ?? ''),
        estimateItemId: r.estimateItemId,
        estimateItemName: it?.name ?? null,
        volumeQty: dec(r.plannedQty) > 0n ? r.plannedQty : null,
        hoursNorm: r.hoursNorm,
        plannedHours: r.plannedHours,
        actualHours: fmt(actualHours, 2),
        remainingHours: fmt(rem, 2),
        completionPct: calcPct(actualHours, planned),
        note: r.note,
      });
    }
  }
  return {
    periodStart: minDate,
    periodEnd: maxDate,
    isWeekly: maxDate > minDate,
    volumes,
    materials,
    equipment,
  };
}

/** Сформировать план из сметы объекта на период from..to (по неделям или по дням) */
export async function generateObjectDailyPlan(
  db: Db,
  ctx: DailyPlanCtx,
  objectId: string,
  input: DailyPlanGenerate,
): Promise<{ created: number; days: number; periods: number; granularity: 'week' | 'day' }> {
  await assertObject(db, objectId);
  if (input.from > input.to) throw new DomainError(422, 'invalid_period', 'Start date must be on or before end date');
  const allDays = dateRange(input.from, input.to);
  if (!allDays.length || allDays.length > 366) throw new DomainError(422, 'invalid_period', 'Period must be between 1 and 366 days');

  const granularity = input.granularity ?? 'week';
  let periods: { start: string; end: string }[];
  if (granularity === 'week') {
    periods = splitIntoWeeks(input.from, input.to);
  } else {
    const workDays = input.skipWeekends
      ? allDays.filter(d => {
          const w = new Date(`${d}T00:00:00Z`).getUTCDay();
          return w >= 1 && w <= 5;
        })
      : allDays;
    const days = workDays.length ? workDays : allDays;
    periods = days.map(d => ({ start: d, end: d }));
  }

  if (input.brigadeId) {
    const [b] = await db.select({ id: brigades.id }).from(brigades).where(eq(brigades.id, input.brigadeId)).limit(1);
    if (!b) throw new DomainError(422, 'invalid_reference', 'The brigade does not exist');
  }
  let defaultVeh: { id: string; plate: string; name: string } | undefined;
  if (input.defaultVehicleId) {
    const [v] = await db.select({ id: fleetVehicles.id, plate: fleetVehicles.plate, name: fleetVehicles.name }).from(fleetVehicles).where(eq(fleetVehicles.id, input.defaultVehicleId)).limit(1);
    if (!v) throw new DomainError(422, 'invalid_reference', 'The vehicle does not exist');
    defaultVeh = v;
  }

  const allItems = await db
    .select({
      id: objectEstimateItems.id,
      kind: objectEstimateItems.kind,
      name: objectEstimateItems.name,
      productId: objectEstimateItems.productId,
      qty: objectEstimateItems.qty,
      doneQty: objectEstimateItems.doneQty,
      equipmentHoursNorm: objectEstimateItems.equipmentHoursNorm,
    })
    .from(objectEstimateItems)
    .innerJoin(objectEstimates, and(eq(objectEstimates.workspaceId, objectEstimateItems.workspaceId), eq(objectEstimates.id, objectEstimateItems.estimateId)))
    .where(eq(objectEstimates.objectId, objectId))
    .orderBy(asc(objectEstimateItems.sortOrder));

  const filterSet = input.estimateItemIds?.length ? new Set(input.estimateItemIds) : null;
  const items = filterSet ? allItems.filter(i => filterSet.has(i.id)) : allItems;

  if (input.replaceExisting) {
    const delConds = [
      eq(objectDailyPlans.objectId, objectId),
      gte(objectDailyPlans.planEndDate, input.from),
      lte(objectDailyPlans.planDate, input.to),
      input.brigadeId ? eq(objectDailyPlans.brigadeId, input.brigadeId) : undefined,
    ];
    await db.delete(objectDailyPlans).where(and(...delConds));
  }

  const toInsert: (typeof objectDailyPlans.$inferInsert)[] = [];
  for (const item of items) {
    const target = input.onlyRemaining ? dec(item.qty) - dec(item.doneQty) : dec(item.qty);
    if (target <= 0n) continue;
    const chunks = splitEvenly(target, periods.length, 3);

    if (item.kind === 'work' || item.kind === 'subcontract') {
      const hasEqNorm = dec(item.equipmentHoursNorm) > 0n;
      for (let i = 0; i < periods.length; i++) {
        const qty = chunks[i]!;
        if (dec(qty) <= 0n) continue;
        toInsert.push({
          workspaceId: ctx.workspaceId,
          objectId,
          planDate: periods[i]!.start,
          planEndDate: periods[i]!.end,
          brigadeId: input.brigadeId ?? null,
          kind: 'volume',
          estimateItemId: item.id,
          plannedQty: qty,
          plannedHours: '0',
        });
        if (hasEqNorm) {
          const hrs = fmt(mul(dec(qty), dec(item.equipmentHoursNorm)), 2);
          if (dec(hrs) > 0n) {
            toInsert.push({
              workspaceId: ctx.workspaceId,
              objectId,
              planDate: periods[i]!.start,
              planEndDate: periods[i]!.end,
              brigadeId: input.brigadeId ?? null,
              kind: 'equipment',
              estimateItemId: item.id,
              vehicleId: defaultVeh?.id ?? null,
              equipmentName: defaultVeh ? [defaultVeh.name, defaultVeh.plate].filter(Boolean).join(' · ') : item.name,
              plannedQty: qty,
              plannedHours: hrs,
              hoursNorm: item.equipmentHoursNorm,
            });
          }
        }
      }
    } else if (item.kind === 'material' && item.productId) {
      for (let i = 0; i < periods.length; i++) {
        const qty = chunks[i]!;
        if (dec(qty) <= 0n) continue;
        toInsert.push({
          workspaceId: ctx.workspaceId,
          objectId,
          planDate: periods[i]!.start,
          planEndDate: periods[i]!.end,
          brigadeId: input.brigadeId ?? null,
          kind: 'material',
          estimateItemId: item.id,
          productId: item.productId,
          plannedQty: qty,
          plannedHours: '0',
        });
      }
    }
  }

  if (toInsert.length) await db.insert(objectDailyPlans).values(toInsert);
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'object_daily_plan.generated',
    entity: 'object_daily_plan',
    recordId: objectId,
    actorId: ctx.memberId,
    payload: { objectId, from: input.from, to: input.to, granularity, created: toInsert.length },
  });
  return { created: toInsert.length, days: periods.length, periods: periods.length, granularity };
}

export async function createDailyPlanRow(db: Db, ctx: DailyPlanCtx, objectId: string, input: DailyPlanRowCreate): Promise<string> {
  await assertObject(db, objectId);
  const endDate = input.planEndDate ?? input.planDate;
  if (endDate < input.planDate) throw new DomainError(422, 'invalid_period', 'End date must be on or after start date');
  const [row] = await db
    .insert(objectDailyPlans)
    .values({
      workspaceId: ctx.workspaceId,
      objectId,
      planDate: input.planDate,
      planEndDate: endDate,
      brigadeId: input.brigadeId ?? null,
      kind: input.kind,
      estimateItemId: input.estimateItemId ?? null,
      productId: input.productId ?? null,
      vehicleId: input.vehicleId ?? null,
      equipmentName: input.equipmentName ?? '',
      plannedQty: input.plannedQty ?? '0',
      plannedHours: input.plannedHours ?? '0',
      hoursNorm: input.hoursNorm ?? null,
      note: input.note ?? '',
    })
    .returning({ id: objectDailyPlans.id });
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'object_daily_plan.created', entity: 'object_daily_plan', recordId: row!.id, actorId: ctx.memberId, payload: { objectId } });
  return row!.id;
}

export async function updateDailyPlanRow(db: Db, ctx: DailyPlanCtx, id: string, input: DailyPlanRowUpdate): Promise<void> {
  const [cur] = await db.select().from(objectDailyPlans).where(eq(objectDailyPlans.id, id)).limit(1);
  if (!cur) throw new DomainError(404, 'not_found', 'Plan item not found');
  const nextStart = input.planDate ?? cur.planDate;
  const nextEnd = input.planEndDate ?? cur.planEndDate;
  if (nextEnd < nextStart) throw new DomainError(422, 'invalid_period', 'End date must be on or after start date');
  const set: Partial<typeof objectDailyPlans.$inferInsert> = { updatedAt: new Date() };
  if (input.planDate !== undefined) set.planDate = input.planDate;
  if (input.planEndDate !== undefined) set.planEndDate = input.planEndDate;
  if ('brigadeId' in input && input.brigadeId !== undefined) set.brigadeId = input.brigadeId;
  if (input.plannedQty !== undefined) set.plannedQty = input.plannedQty;
  if (input.plannedHours !== undefined) set.plannedHours = input.plannedHours;
  if ('hoursNorm' in input && input.hoursNorm !== undefined) set.hoursNorm = input.hoursNorm;
  if ('vehicleId' in input && input.vehicleId !== undefined) set.vehicleId = input.vehicleId;
  if (input.equipmentName !== undefined) set.equipmentName = input.equipmentName;
  if (input.note !== undefined) set.note = input.note;
  await db.update(objectDailyPlans).set(set).where(eq(objectDailyPlans.id, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'object_daily_plan.updated', entity: 'object_daily_plan', recordId: id, actorId: ctx.memberId, payload: { objectId: cur.objectId } });
}

export async function deleteDailyPlanRow(db: Db, ctx: DailyPlanCtx, id: string): Promise<void> {
  const [cur] = await db.select({ id: objectDailyPlans.id, objectId: objectDailyPlans.objectId }).from(objectDailyPlans).where(eq(objectDailyPlans.id, id)).limit(1);
  if (!cur) throw new DomainError(404, 'not_found', 'Plan item not found');
  await db.delete(objectDailyPlans).where(eq(objectDailyPlans.id, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'object_daily_plan.deleted', entity: 'object_daily_plan', recordId: id, actorId: ctx.memberId, payload: { objectId: cur.objectId } });
}
