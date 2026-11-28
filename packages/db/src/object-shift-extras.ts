/* Материалы и техника смены объекта (docs/architecture/construction.md):
   - replaceMaterials / replaceEquipment: валидация и замена строк черновика (с авторасчётом часов техники по норме);
   - postShiftWriteOff / cancelShiftWriteOff: списание материалов со склада объекта при подтверждении и откат при отмене;
   - applyShiftEquipment: снимок ставки/стоимости техники и начисление/откат моточасов в Автопарке. */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { dec, fmt, laborCostAmount, mul, type Role } from '@erp/shared';
import type { Db } from './client';
import { cancelDocument, createDocument, postDocument, unpostDocument } from './documents';
import { DomainError } from './errors';
import {
  costItems,
  documents,
  fleetVehicles,
  objectEstimateItems,
  objectEstimates,
  objectShiftEquipment,
  objectShiftMaterials,
  objects,
  objectShifts,
  products,
} from './schema';

export type ShiftMaterialRow = typeof objectShiftMaterials.$inferSelect;
export type ShiftEquipmentRow = typeof objectShiftEquipment.$inferSelect;

export interface ShiftMaterialInput {
  productId: string;
  qty: string;
  note?: string | undefined;
}

export interface ShiftEquipmentInput {
  vehicleId?: string | null | undefined;
  equipmentName?: string | undefined;
  estimateItemId?: string | null | undefined;
  volumeQty?: string | null | undefined;
  hoursNorm?: string | null | undefined;
  hours?: string | undefined;
  hourlyRate?: string | null | undefined;
  note?: string | undefined;
}

interface ExtraCtx {
  workspaceId: string;
  memberId: string;
  role?: Role;
}

/** Статья затрат «Материалы смены» (создаётся при первом списании) */
async function shiftMaterialCostItem(db: Db, ctx: ExtraCtx): Promise<string> {
  const [found] = await db.select({ id: costItems.id }).from(costItems).where(and(eq(costItems.systemKey, 'shift_materials'), isNull(costItems.archivedAt))).limit(1);
  if (found) return found.id;
  const [created] = await db
    .insert(costItems)
    .values({ workspaceId: ctx.workspaceId, systemKey: 'shift_materials', name: 'Материалы смены', kind: 'expense' })
    .returning({ id: costItems.id });
  return created!.id;
}

/** Замена строк материалов смены: суммирует дубли по товару, проверяет принадлежность каталогу */
export async function replaceShiftMaterials(
  db: Db,
  shift: typeof objectShifts.$inferSelect,
  input: ShiftMaterialInput[],
): Promise<void> {
  const byProduct = new Map<string, { qty: string; note: string }>();
  for (const m of input) {
    const prev = byProduct.get(m.productId);
    byProduct.set(m.productId, {
      qty: fmt(dec(m.qty) + dec(prev?.qty ?? '0'), 3),
      note: prev?.note || m.note || '',
    });
  }
  if (byProduct.size) {
    const ids = [...byProduct.keys()];
    const found = await db.select({ id: products.id }).from(products).where(inArray(products.id, ids));
    if (found.length !== ids.length) throw new DomainError(422, 'invalid_reference', 'One or more materials do not exist in the catalog');
  }
  await db.delete(objectShiftMaterials).where(eq(objectShiftMaterials.shiftId, shift.id));
  if (!byProduct.size) return;
  await db.insert(objectShiftMaterials).values(
    [...byProduct].map(([productId, v]) => ({
      workspaceId: shift.workspaceId,
      shiftId: shift.id,
      productId,
      qty: v.qty,
      note: v.note,
    })),
  );
}

/** Замена строк техники смены: если часы не указаны, считает volumeQty × hoursNorm (или берёт норму позиции сметы) */
export async function replaceShiftEquipment(
  db: Db,
  shift: typeof objectShifts.$inferSelect,
  input: ShiftEquipmentInput[],
): Promise<void> {
  const vehicleIds = [...new Set(input.map(e => e.vehicleId).filter((x): x is string => !!x))];
  const itemIds = [...new Set(input.map(e => e.estimateItemId).filter((x): x is string => !!x))];
  const [vehRows, itemRows] = await Promise.all([
    vehicleIds.length
      ? db.select({ id: fleetVehicles.id, plate: fleetVehicles.plate, name: fleetVehicles.name, hourlyRate: fleetVehicles.hourlyRate }).from(fleetVehicles).where(inArray(fleetVehicles.id, vehicleIds))
      : [],
    itemIds.length
      ? db
          .select({ id: objectEstimateItems.id, equipmentHoursNorm: objectEstimateItems.equipmentHoursNorm })
          .from(objectEstimateItems)
          .innerJoin(objectEstimates, and(eq(objectEstimates.workspaceId, objectEstimateItems.workspaceId), eq(objectEstimates.id, objectEstimateItems.estimateId)))
          .where(and(eq(objectEstimates.objectId, shift.objectId), inArray(objectEstimateItems.id, itemIds)))
      : [],
  ]);
  const vehById = new Map(vehRows.map(v => [v.id, v]));
  const itemById = new Map(itemRows.map(i => [i.id, i]));
  const rows: (typeof objectShiftEquipment.$inferInsert)[] = [];
  for (const e of input) {
    if (e.vehicleId && !vehById.has(e.vehicleId)) throw new DomainError(422, 'invalid_reference', 'The vehicle does not exist');
    if (e.estimateItemId && !itemById.has(e.estimateItemId)) throw new DomainError(422, 'invalid_reference', 'The estimate item does not belong to the object');
    const veh = e.vehicleId ? vehById.get(e.vehicleId) : undefined;
    const item = e.estimateItemId ? itemById.get(e.estimateItemId) : undefined;
    const name = e.equipmentName?.trim() || (veh ? [veh.name, veh.plate].filter(Boolean).join(' · ') : '');
    if (!name) throw new DomainError(422, 'invalid_value', 'Select a vehicle or enter equipment name');
    const norm = e.hoursNorm ?? (item && dec(item.equipmentHoursNorm) > 0n ? item.equipmentHoursNorm : null);
    let hours = e.hours;
    if (!hours && e.volumeQty && norm && dec(e.volumeQty) > 0n && dec(norm) > 0n) {
      hours = fmt(mul(dec(e.volumeQty), dec(norm)), 2);
    }
    if (!hours || dec(hours) <= 0n) throw new DomainError(422, 'invalid_value', 'Equipment hours must be greater than zero');
    if (dec(hours) > dec('240')) throw new DomainError(422, 'invalid_value', 'Equipment hours cannot exceed 240 per shift');
    rows.push({
      workspaceId: shift.workspaceId,
      shiftId: shift.id,
      vehicleId: e.vehicleId ?? null,
      equipmentName: name,
      estimateItemId: e.estimateItemId ?? null,
      volumeQty: e.volumeQty ?? null,
      hoursNorm: norm ?? null,
      hours,
      hourlyRate: e.hourlyRate ?? veh?.hourlyRate ?? null,
      costAmount: null,
      note: e.note ?? '',
    });
  }
  await db.delete(objectShiftEquipment).where(eq(objectShiftEquipment.shiftId, shift.id));
  if (rows.length) await db.insert(objectShiftEquipment).values(rows);
}

/** Создать и провести списание материалов смены со склада объекта; закрытый период → черновик + предупреждение */
export async function postShiftWriteOff(
  db: Db,
  ctx: ExtraCtx,
  shift: typeof objectShifts.$inferSelect,
  object: typeof objects.$inferSelect,
  materials: ShiftMaterialRow[],
): Promise<{ writeOffDocumentId: string | null; warnings: string[] }> {
  if (!materials.length) return { writeOffDocumentId: null, warnings: [] };
  if (!object.warehouseId) throw new DomainError(422, 'object_warehouse_required', 'Select the object warehouse to write off shift materials');
  const docCtx = { workspaceId: ctx.workspaceId, memberId: ctx.memberId, ...(ctx.role ? { role: ctx.role } : {}) };
  const docId = await createDocument(db, docCtx, {
    type: 'write_off',
    warehouseId: object.warehouseId,
    objectId: object.id,
    costItemId: await shiftMaterialCostItem(db, ctx),
    date: shift.workDate,
    comment: `Смена ${shift.workDate} (${object.number}): списание материалов`,
    lines: materials.map(m => ({ productId: m.productId, qty: m.qty, price: '0', discountPct: '0' })),
  });
  const warnings: string[] = [];
  await db.execute(sql`SAVEPOINT shift_write_off_post`);
  try {
    const res = await postDocument(db, docCtx, docId);
    warnings.push(...res);
    await db.execute(sql`RELEASE SAVEPOINT shift_write_off_post`);
  } catch (e) {
    await db.execute(sql`ROLLBACK TO SAVEPOINT shift_write_off_post`);
    if (e instanceof DomainError && e.code === 'period_closed') {
      warnings.push('period_closed');
    } else {
      throw e;
    }
  }
  return { writeOffDocumentId: docId, warnings };
}

/** Снять с проведения и отменить списание материалов смены */
export async function cancelShiftWriteOff(db: Db, ctx: ExtraCtx, writeOffDocumentId: string | null): Promise<void> {
  if (!writeOffDocumentId) return;
  const [doc] = await db.select({ id: documents.id, status: documents.status }).from(documents).where(eq(documents.id, writeOffDocumentId)).limit(1);
  if (!doc || doc.status === 'cancelled') return;
  const docCtx = { workspaceId: ctx.workspaceId, memberId: ctx.memberId, ...(ctx.role ? { role: ctx.role } : {}) };
  if (doc.status === 'posted') await unpostDocument(db, docCtx, doc.id);
  await cancelDocument(db, docCtx, doc.id, 'Отмена подтверждения смены');
}

/** Применить или откатить часы работы техники: снимок ставки/стоимости + наработка engine_hours в Автопарке */
export async function applyShiftEquipment(db: Db, equipment: ShiftEquipmentRow[], direction: 1 | -1): Promise<void> {
  if (!equipment.length) return;
  const vehicleIds = [...new Set(equipment.map(e => e.vehicleId).filter((x): x is string => !!x))];
  const vehRows = vehicleIds.length
    ? await db.select({ id: fleetVehicles.id, hourlyRate: fleetVehicles.hourlyRate }).from(fleetVehicles).where(inArray(fleetVehicles.id, vehicleIds))
    : [];
  const vehRate = new Map(vehRows.map(v => [v.id, v.hourlyRate]));
  for (const eqRow of equipment) {
    if (direction === 1) {
      const rate = eqRow.hourlyRate ?? (eqRow.vehicleId ? (vehRate.get(eqRow.vehicleId) ?? null) : null);
      const amount = laborCostAmount(eqRow.hours, rate);
      await db
        .update(objectShiftEquipment)
        .set({ hourlyRate: rate, costAmount: amount, updatedAt: new Date() })
        .where(eq(objectShiftEquipment.id, eqRow.id));
      if (eqRow.vehicleId) {
        await db
          .update(fleetVehicles)
          .set({ engineHours: sql`${fleetVehicles.engineHours} + ${eqRow.hours}::numeric`, updatedAt: new Date() })
          .where(eq(fleetVehicles.id, eqRow.vehicleId));
      }
    } else {
      await db
        .update(objectShiftEquipment)
        .set({ costAmount: null, updatedAt: new Date() })
        .where(eq(objectShiftEquipment.id, eqRow.id));
      if (eqRow.vehicleId) {
        await db
          .update(fleetVehicles)
          .set({ engineHours: sql`greatest(${fleetVehicles.engineHours} - ${eqRow.hours}::numeric, 0)`, updatedAt: new Date() })
          .where(eq(fleetVehicles.id, eqRow.vehicleId));
      }
    }
  }
}
