/* Адресное хранение WMS (задача 1218): зоны, стеллажи, генерация ячеек и расширенные остатки. */
import { and, asc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { dec, fmt, type GenerateBinsInput, type WmsBalanceQuery, type WmsRackInput, type WmsRackPatch, type WmsZoneInput, type WmsZonePatch } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { products, stockBinBalances, warehouseBins, warehouses, wmsProductClasses, wmsRacks, wmsZones } from './schema';

const escapeLike = (s: string) => s.replace(/[%_\\]/g, '\\$&');
const pad2 = (n: number) => String(n).padStart(2, '0');

async function assertWarehouse(db: Db, workspaceId: string, warehouseId: string) {
  const [wh] = await db.select({ id: warehouses.id, useBins: warehouses.useBins }).from(warehouses)
    .where(and(eq(warehouses.workspaceId, workspaceId), eq(warehouses.id, warehouseId), isNull(warehouses.archivedAt)))
    .limit(1);
  if (!wh) throw new DomainError(404, 'not_found', 'Warehouse not found');
  return wh;
}

async function assertZoneInWarehouse(db: Db, workspaceId: string, warehouseId: string, zoneId: string) {
  const [zone] = await db.select({ id: wmsZones.id, code: wmsZones.code, name: wmsZones.name }).from(wmsZones)
    .where(and(eq(wmsZones.workspaceId, workspaceId), eq(wmsZones.warehouseId, warehouseId), eq(wmsZones.id, zoneId)))
    .limit(1);
  if (!zone) throw new DomainError(422, 'invalid_reference', 'Zone does not belong to this warehouse');
  return zone;
}

async function assertNoStockInBins(db: Db, workspaceId: string, warehouseId: string, binIds: string[]) {
  if (!binIds.length) return;
  const [row] = await db.select({ binId: stockBinBalances.binId }).from(stockBinBalances)
    .where(and(eq(stockBinBalances.workspaceId, workspaceId), eq(stockBinBalances.warehouseId, warehouseId), inArray(stockBinBalances.binId, binIds), sql`${stockBinBalances.qty} <> 0`))
    .limit(1);
  if (row) throw new DomainError(422, 'warehouse_bin_not_empty', 'Move the remaining stock out of the bins first');
}

/* ---------------- зоны ---------------- */

export async function listWmsZones(db: Db, workspaceId: string, warehouseId?: string) {
  const rows = await db.select({
    zone: wmsZones,
    warehouseName: warehouses.name,
  }).from(wmsZones)
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, wmsZones.workspaceId), eq(warehouses.id, wmsZones.warehouseId)))
    .where(and(eq(wmsZones.workspaceId, workspaceId), warehouseId ? eq(wmsZones.warehouseId, warehouseId) : undefined))
    .orderBy(asc(wmsZones.priority), asc(wmsZones.code));

  const rackRows = await db.select({
    zoneId: wmsRacks.zoneId,
    cnt: sql<number>`count(*)::int`,
  }).from(wmsRacks)
    .where(and(eq(wmsRacks.workspaceId, workspaceId), warehouseId ? eq(wmsRacks.warehouseId, warehouseId) : undefined))
    .groupBy(wmsRacks.zoneId);

  const binRows = await db.select({
    zoneId: warehouseBins.zoneId,
    cnt: sql<number>`count(*)::int`,
  }).from(warehouseBins)
    .where(and(eq(warehouseBins.workspaceId, workspaceId), warehouseId ? eq(warehouseBins.warehouseId, warehouseId) : undefined))
    .groupBy(warehouseBins.zoneId);

  const racksByZone = new Map(rackRows.filter(r => r.zoneId).map(r => [r.zoneId!, r.cnt]));
  const binsByZone = new Map(binRows.filter(r => r.zoneId).map(r => [r.zoneId!, r.cnt]));
  return rows.map(r => ({
    ...r.zone,
    warehouseName: r.warehouseName,
    rackCount: racksByZone.get(r.zone.id) ?? 0,
    binCount: binsByZone.get(r.zone.id) ?? 0,
  }));
}

export async function createWmsZone(db: Db, workspaceId: string, input: WmsZoneInput, actorId: string) {
  await assertWarehouse(db, workspaceId, input.warehouseId);
  const [row] = await db.insert(wmsZones).values({ workspaceId, ...input }).returning();
  await recordEvent(db, { workspaceId, type: 'wms_zone.created', entity: 'wms_zone', recordId: row!.id, actorId, payload: { warehouseId: row!.warehouseId } });
  return row!;
}

async function zoneBinIds(db: Db, workspaceId: string, warehouseId: string, zoneId: string) {
  const racks = await db.select({ id: wmsRacks.id }).from(wmsRacks)
    .where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.warehouseId, warehouseId), eq(wmsRacks.zoneId, zoneId)));
  const rackIds = racks.map(r => r.id);
  const bins = await db.select({ id: warehouseBins.id }).from(warehouseBins)
    .where(and(
      eq(warehouseBins.workspaceId, workspaceId),
      eq(warehouseBins.warehouseId, warehouseId),
      rackIds.length ? or(eq(warehouseBins.zoneId, zoneId), inArray(warehouseBins.rackId, rackIds)) : eq(warehouseBins.zoneId, zoneId),
    ));
  return bins.map(b => b.id);
}

export async function updateWmsZone(db: Db, workspaceId: string, id: string, patch: WmsZonePatch, actorId: string) {
  const [current] = await db.select().from(wmsZones).where(and(eq(wmsZones.workspaceId, workspaceId), eq(wmsZones.id, id))).limit(1);
  if (!current) throw new DomainError(404, 'not_found', 'Zone not found');
  if (!Object.keys(patch).length) return current;
  if (patch.active === false && current.active) {
    await assertNoStockInBins(db, workspaceId, current.warehouseId, await zoneBinIds(db, workspaceId, current.warehouseId, id));
  }
  const [row] = await db.update(wmsZones).set({ ...patch, updatedAt: new Date() })
    .where(and(eq(wmsZones.workspaceId, workspaceId), eq(wmsZones.id, id)))
    .returning();
  await recordEvent(db, { workspaceId, type: 'wms_zone.updated', entity: 'wms_zone', recordId: id, actorId, payload: { warehouseId: current.warehouseId } });
  return row!;
}

export async function deleteWmsZone(db: Db, workspaceId: string, id: string, actorId: string) {
  const [current] = await db.select().from(wmsZones).where(and(eq(wmsZones.workspaceId, workspaceId), eq(wmsZones.id, id))).limit(1);
  if (!current) throw new DomainError(404, 'not_found', 'Zone not found');
  await assertNoStockInBins(db, workspaceId, current.warehouseId, await zoneBinIds(db, workspaceId, current.warehouseId, id));
  await db.delete(wmsZones).where(and(eq(wmsZones.workspaceId, workspaceId), eq(wmsZones.id, id)));
  await recordEvent(db, { workspaceId, type: 'wms_zone.deleted', entity: 'wms_zone', recordId: id, actorId, payload: { warehouseId: current.warehouseId } });
}

/* ---------------- стеллажи и генератор ячеек ---------------- */

export async function listWmsRacks(db: Db, workspaceId: string, filter: { warehouseId?: string; zoneId?: string } = {}) {
  const rows = await db.select({
    rack: wmsRacks,
    zoneCode: wmsZones.code,
    zoneName: wmsZones.name,
    zoneKind: wmsZones.kind,
  }).from(wmsRacks)
    .leftJoin(wmsZones, and(eq(wmsZones.workspaceId, wmsRacks.workspaceId), eq(wmsZones.id, wmsRacks.zoneId)))
    .where(and(
      eq(wmsRacks.workspaceId, workspaceId),
      filter.warehouseId ? eq(wmsRacks.warehouseId, filter.warehouseId) : undefined,
      filter.zoneId ? eq(wmsRacks.zoneId, filter.zoneId) : undefined,
    ))
    .orderBy(asc(wmsRacks.sortOrder), asc(wmsRacks.code));

  const binRows = await db.select({
    rackId: warehouseBins.rackId,
    cnt: sql<number>`count(*)::int`,
  }).from(warehouseBins)
    .where(and(eq(warehouseBins.workspaceId, workspaceId), filter.warehouseId ? eq(warehouseBins.warehouseId, filter.warehouseId) : undefined))
    .groupBy(warehouseBins.rackId);
  const binsByRack = new Map(binRows.filter(r => r.rackId).map(r => [r.rackId!, r.cnt]));

  return rows.map(r => ({
    ...r.rack,
    zoneCode: r.zoneCode ?? null,
    zoneName: r.zoneName ?? null,
    zoneKind: r.zoneKind ?? null,
    binCount: binsByRack.get(r.rack.id) ?? 0,
  }));
}

export async function createWmsRack(db: Db, workspaceId: string, input: WmsRackInput, actorId: string) {
  await assertWarehouse(db, workspaceId, input.warehouseId);
  if (input.zoneId) await assertZoneInWarehouse(db, workspaceId, input.warehouseId, input.zoneId);
  const [row] = await db.insert(wmsRacks).values({ workspaceId, ...input }).returning();
  await recordEvent(db, { workspaceId, type: 'wms_rack.created', entity: 'wms_rack', recordId: row!.id, actorId, payload: { warehouseId: row!.warehouseId } });
  return row!;
}

export async function updateWmsRack(db: Db, workspaceId: string, id: string, patch: WmsRackPatch, actorId: string) {
  const [current] = await db.select().from(wmsRacks).where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.id, id))).limit(1);
  if (!current) throw new DomainError(404, 'not_found', 'Rack not found');
  if (!Object.keys(patch).length) return current;
  if (patch.zoneId) await assertZoneInWarehouse(db, workspaceId, current.warehouseId, patch.zoneId);
  if (patch.active === false && current.active) {
    const bins = await db.select({ id: warehouseBins.id }).from(warehouseBins)
      .where(and(eq(warehouseBins.workspaceId, workspaceId), eq(warehouseBins.rackId, id)));
    await assertNoStockInBins(db, workspaceId, current.warehouseId, bins.map(b => b.id));
  }
  const [row] = await db.update(wmsRacks).set({ ...patch, updatedAt: new Date() })
    .where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.id, id)))
    .returning();
  await recordEvent(db, { workspaceId, type: 'wms_rack.updated', entity: 'wms_rack', recordId: id, actorId, payload: { warehouseId: current.warehouseId } });
  return row!;
}

export async function deleteWmsRack(db: Db, workspaceId: string, id: string, actorId: string) {
  const [current] = await db.select().from(wmsRacks).where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.id, id))).limit(1);
  if (!current) throw new DomainError(404, 'not_found', 'Rack not found');
  const bins = await db.select({ id: warehouseBins.id }).from(warehouseBins)
    .where(and(eq(warehouseBins.workspaceId, workspaceId), eq(warehouseBins.rackId, id)));
  await assertNoStockInBins(db, workspaceId, current.warehouseId, bins.map(b => b.id));
  await db.delete(wmsRacks).where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.id, id)));
  await recordEvent(db, { workspaceId, type: 'wms_rack.deleted', entity: 'wms_rack', recordId: id, actorId, payload: { warehouseId: current.warehouseId } });
}

export async function generateRackBins(db: Db, workspaceId: string, rackId: string, input: GenerateBinsInput, actorId: string) {
  const [rack] = await db.select().from(wmsRacks).where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.id, rackId))).limit(1);
  if (!rack) throw new DomainError(404, 'not_found', 'Rack not found');
  const zone = rack.zoneId ? await assertZoneInWarehouse(db, workspaceId, rack.warehouseId, rack.zoneId) : null;

  const prefix = (input.prefix?.trim() || rack.code).slice(0, 50);
  const values: (typeof warehouseBins.$inferInsert)[] = [];
  for (let level = 1; level <= input.levels; level++) {
    const shelf = `L${pad2(level)}`;
    for (let cellIdx = 1; cellIdx <= input.cellsPerLevel; cellIdx++) {
      const cell = `C${pad2(cellIdx)}`;
      const code = `${prefix}-${shelf}-${cell}`;
      values.push({
        workspaceId,
        warehouseId: rack.warehouseId,
        code,
        name: `${rack.name || rack.code} · ${shelf}-${cell}`,
        zone: zone?.code ?? '',
        rack: rack.code,
        shelf,
        cell,
        zoneId: rack.zoneId,
        rackId: rack.id,
        binType: input.binType,
        sortOrder: rack.sortOrder * 10000 + (level - 1) * input.cellsPerLevel + cellIdx,
        maxWeightKg: input.maxWeightKg ?? null,
        maxVolumeM3: input.maxVolumeM3 ?? null,
        active: true,
      });
    }
  }

  const inserted = values.length
    ? await db.insert(warehouseBins).values(values)
      .onConflictDoNothing({ target: [warehouseBins.workspaceId, warehouseBins.warehouseId, warehouseBins.code] })
      .returning()
    : [];

  await db.update(wmsRacks).set({ levels: input.levels, cellsPerLevel: input.cellsPerLevel, updatedAt: new Date() })
    .where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.id, rack.id)));

  await recordEvent(db, {
    workspaceId,
    type: 'warehouse_bin.created',
    entity: 'warehouse_bin',
    recordId: rack.id,
    actorId,
    payload: { warehouseId: rack.warehouseId, rackId: rack.id, created: inserted.length },
  });

  return {
    created: inserted.length,
    skipped: values.length - inserted.length,
    items: inserted,
  };
}

/* ---------------- расширенные остатки по ячейкам ---------------- */

export async function listWmsBinBalances(db: Db, workspaceId: string, filter: WmsBalanceQuery = {}) {
  const term = filter.q ? `%${escapeLike(filter.q)}%` : null;
  const rows = await db.select({
    warehouseId: stockBinBalances.warehouseId,
    warehouseName: warehouses.name,
    binId: warehouseBins.id,
    binCode: warehouseBins.code,
    binName: warehouseBins.name,
    binType: warehouseBins.binType,
    zoneId: warehouseBins.zoneId,
    zoneCode: wmsZones.code,
    zoneName: wmsZones.name,
    zoneKind: wmsZones.kind,
    rackId: warehouseBins.rackId,
    rackCode: wmsRacks.code,
    rackName: wmsRacks.name,
    maxWeightKg: warehouseBins.maxWeightKg,
    maxVolumeM3: warehouseBins.maxVolumeM3,
    productId: products.id,
    productName: products.name,
    sku: products.sku,
    unitCode: products.unitCode,
    weightKg: products.weightKg,
    qty: stockBinBalances.qty,
    abcClass: wmsProductClasses.abcClass,
    xyzClass: wmsProductClasses.xyzClass,
  }).from(stockBinBalances)
    .innerJoin(warehouseBins, and(eq(warehouseBins.workspaceId, stockBinBalances.workspaceId), eq(warehouseBins.warehouseId, stockBinBalances.warehouseId), eq(warehouseBins.id, stockBinBalances.binId)))
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, stockBinBalances.workspaceId), eq(warehouses.id, stockBinBalances.warehouseId)))
    .innerJoin(products, and(eq(products.workspaceId, stockBinBalances.workspaceId), eq(products.id, stockBinBalances.productId)))
    .leftJoin(wmsZones, and(eq(wmsZones.workspaceId, warehouseBins.workspaceId), eq(wmsZones.id, warehouseBins.zoneId)))
    .leftJoin(wmsRacks, and(eq(wmsRacks.workspaceId, warehouseBins.workspaceId), eq(wmsRacks.id, warehouseBins.rackId)))
    .leftJoin(wmsProductClasses, and(eq(wmsProductClasses.workspaceId, stockBinBalances.workspaceId), eq(wmsProductClasses.warehouseId, stockBinBalances.warehouseId), eq(wmsProductClasses.productId, stockBinBalances.productId)))
    .where(and(
      eq(stockBinBalances.workspaceId, workspaceId),
      sql`${stockBinBalances.qty} <> 0`,
      filter.warehouseId ? eq(stockBinBalances.warehouseId, filter.warehouseId) : undefined,
      filter.zoneId ? eq(warehouseBins.zoneId, filter.zoneId) : undefined,
      filter.rackId ? eq(warehouseBins.rackId, filter.rackId) : undefined,
      filter.productId ? eq(stockBinBalances.productId, filter.productId) : undefined,
      filter.abcClass ? eq(wmsProductClasses.abcClass, filter.abcClass) : undefined,
      filter.xyzClass ? eq(wmsProductClasses.xyzClass, filter.xyzClass) : undefined,
      term ? or(ilike(products.name, term), ilike(products.sku, term), ilike(warehouseBins.code, term), ilike(warehouseBins.name, term)) : undefined,
    ))
    .orderBy(asc(warehouseBins.sortOrder), asc(warehouseBins.code), asc(products.name));

  // Общий вес каждой ячейки (ячейка может содержать несколько разных товаров)
  const binIds = [...new Set(rows.map(r => r.binId))];
  const binWeights = new Map<string, number>();
  if (binIds.length) {
    const totals = await db.select({
      binId: stockBinBalances.binId,
      weight: sql<string>`coalesce(sum(${stockBinBalances.qty} * coalesce(${products.weightKg}, 0)), 0)::numeric(18,3)::text`,
    }).from(stockBinBalances)
      .innerJoin(products, and(eq(products.workspaceId, stockBinBalances.workspaceId), eq(products.id, stockBinBalances.productId)))
      .where(and(eq(stockBinBalances.workspaceId, workspaceId), inArray(stockBinBalances.binId, binIds), sql`${stockBinBalances.qty} <> 0`))
      .groupBy(stockBinBalances.binId);
    for (const t of totals) binWeights.set(t.binId, Number(t.weight));
  }

  return rows.map(r => {
    const unitW = r.weightKg !== null ? Number(r.weightKg) : null;
    const itemWeightKg = unitW !== null ? fmt(dec((Number(r.qty) * unitW).toFixed(3)), 3) : null;
    const binWeightNum = binWeights.get(r.binId) ?? 0;
    const maxW = r.maxWeightKg !== null ? Number(r.maxWeightKg) : null;
    const loadPct = maxW !== null && maxW > 0 ? ((binWeightNum / maxW) * 100).toFixed(2) : null;
    return {
      ...r,
      itemWeightKg,
      binWeightKg: binWeightNum.toFixed(3),
      loadPct,
    };
  });
}

export * from './wms-putaway';
