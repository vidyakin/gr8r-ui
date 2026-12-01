/* Вспомогательные функции ордерной схемы WMS: проверки, автонумерация, подбор ячеек отбора и пересчёт статусов. */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { WmsOrderKind, WmsZoneKind } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import {
  products,
  stockBinBalances,
  warehouseBins,
  warehouses,
  wmsOrderLines,
  wmsOrders,
  wmsTasks,
  wmsWaves,
  wmsZones,
} from './schema';

export async function assertWmsWarehouse(db: Db, workspaceId: string, warehouseId: string) {
  const [wh] = await db.select({ id: warehouses.id, useBins: warehouses.useBins })
    .from(warehouses)
    .where(and(eq(warehouses.workspaceId, workspaceId), eq(warehouses.id, warehouseId), isNull(warehouses.archivedAt)))
    .limit(1);
  if (!wh) throw new DomainError(404, 'not_found', 'Warehouse not found');
  return wh;
}

export async function assertBinsInWarehouse(db: Db, workspaceId: string, warehouseId: string, binIds: (string | null | undefined)[]) {
  const ids = [...new Set(binIds.filter((x): x is string => Boolean(x)))];
  if (!ids.length) return;
  const rows = await db.select({ id: warehouseBins.id }).from(warehouseBins)
    .where(and(eq(warehouseBins.workspaceId, workspaceId), eq(warehouseBins.warehouseId, warehouseId), inArray(warehouseBins.id, ids)));
  if (rows.length !== ids.length) throw new DomainError(422, 'invalid_reference', 'Bin does not belong to this warehouse');
}

export async function assertProductsInWorkspace(db: Db, workspaceId: string, productIds: string[]) {
  const ids = [...new Set(productIds)];
  if (!ids.length) return;
  const rows = await db.select({ id: products.id }).from(products)
    .where(and(eq(products.workspaceId, workspaceId), inArray(products.id, ids)));
  if (rows.length !== ids.length) throw new DomainError(422, 'invalid_reference', 'Product not found');
}

export async function nextOrderNumber(db: Db, workspaceId: string, warehouseId: string, kind: WmsOrderKind): Promise<string> {
  const prefix = kind === 'inbound' ? 'IN' : 'OUT';
  const [row] = await db.select({ cnt: sql<number>`count(*)::int` }).from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.warehouseId, warehouseId), eq(wmsOrders.kind, kind)));
  let seq = (row?.cnt ?? 0) + 1;
  for (let i = 0; i < 20; i++, seq++) {
    const candidate = `WO-${prefix}-${String(seq).padStart(4, '0')}`;
    const [exists] = await db.select({ id: wmsOrders.id }).from(wmsOrders)
      .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.warehouseId, warehouseId), sql`lower(${wmsOrders.number}) = lower(${candidate})`))
      .limit(1);
    if (!exists) return candidate;
  }
  return `WO-${prefix}-${Date.now().toString(36).toUpperCase()}`;
}

export async function nextWaveCode(db: Db, workspaceId: string, warehouseId: string): Promise<string> {
  const [row] = await db.select({ cnt: sql<number>`count(*)::int` }).from(wmsWaves)
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.warehouseId, warehouseId)));
  let seq = (row?.cnt ?? 0) + 1;
  for (let i = 0; i < 20; i++, seq++) {
    const candidate = `WV-${String(seq).padStart(4, '0')}`;
    const [exists] = await db.select({ id: wmsWaves.id }).from(wmsWaves)
      .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.warehouseId, warehouseId), sql`lower(${wmsWaves.code}) = lower(${candidate})`))
      .limit(1);
    if (!exists) return candidate;
  }
  return `WV-${Date.now().toString(36).toUpperCase()}`;
}

export async function findZoneBin(db: Db, workspaceId: string, warehouseId: string, kind: WmsZoneKind): Promise<string | null> {
  const [row] = await db.select({ id: warehouseBins.id })
    .from(warehouseBins)
    .innerJoin(wmsZones, and(eq(wmsZones.workspaceId, warehouseBins.workspaceId), eq(wmsZones.id, warehouseBins.zoneId)))
    .where(and(
      eq(warehouseBins.workspaceId, workspaceId),
      eq(warehouseBins.warehouseId, warehouseId),
      eq(warehouseBins.active, true),
      eq(wmsZones.active, true),
      eq(wmsZones.kind, kind),
    ))
    .orderBy(asc(wmsZones.priority), asc(warehouseBins.sortOrder), asc(warehouseBins.code))
    .limit(1);
  return row?.id ?? null;
}

export interface PickCandidate {
  binId: string;
  binCode: string;
  productId: string;
  availableQty: number;
  zoneKind: string | null;
  zonePriority: number;
  sortOrder: number;
}

export async function loadPickCandidates(db: Db, workspaceId: string, warehouseId: string, productIds: string[]): Promise<PickCandidate[]> {
  const ids = [...new Set(productIds)];
  if (!ids.length) return [];
  const rows = await db.select({
    binId: stockBinBalances.binId,
    binCode: warehouseBins.code,
    productId: stockBinBalances.productId,
    qty: stockBinBalances.qty,
    zoneKind: wmsZones.kind,
    zonePriority: wmsZones.priority,
    sortOrder: warehouseBins.sortOrder,
  }).from(stockBinBalances)
    .innerJoin(warehouseBins, and(eq(warehouseBins.workspaceId, stockBinBalances.workspaceId), eq(warehouseBins.id, stockBinBalances.binId)))
    .leftJoin(wmsZones, and(eq(wmsZones.workspaceId, warehouseBins.workspaceId), eq(wmsZones.id, warehouseBins.zoneId)))
    .where(and(
      eq(stockBinBalances.workspaceId, workspaceId),
      eq(stockBinBalances.warehouseId, warehouseId),
      inArray(stockBinBalances.productId, ids),
      eq(warehouseBins.active, true),
      sql`${stockBinBalances.qty} > 0`,
    ));

  const kindRank = (k: string | null) => (k === 'picking' ? 0 : k === 'storage' ? 1 : k === 'bulk' ? 2 : 3);
  return rows
    .map(r => ({
      binId: r.binId,
      binCode: r.binCode,
      productId: r.productId,
      availableQty: Number(r.qty),
      zoneKind: r.zoneKind ?? null,
      zonePriority: r.zonePriority ?? 100,
      sortOrder: r.sortOrder,
    }))
    .sort((a, b) => kindRank(a.zoneKind) - kindRank(b.zoneKind) || a.zonePriority - b.zonePriority || a.sortOrder - b.sortOrder || a.binCode.localeCompare(b.binCode));
}

export async function recalcOrderLineFact(db: Db, workspaceId: string, orderId: string, orderLineId: string, orderKind: WmsOrderKind, completedToBinId?: string | null, taskKind?: string) {
  const tasks = await db.select({ kind: wmsTasks.kind, status: wmsTasks.status, factQty: wmsTasks.factQty })
    .from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderLineId, orderLineId), ne(wmsTasks.status, 'cancelled')));

  const finalKind = orderKind === 'inbound' ? 'putaway' : 'pack';
  const fallbackKind = orderKind === 'inbound' ? 'receive' : 'pick';
  const hasFinal = tasks.some(t => t.kind === finalKind);
  const relevant = tasks.filter(t => t.kind === (hasFinal ? finalKind : fallbackKind) && t.status === 'done');
  const sum = relevant.reduce((acc, t) => acc + Number(t.factQty), 0);

  const patch: Partial<typeof wmsOrderLines.$inferInsert> = { factQty: sum.toFixed(3), updatedAt: new Date() };
  if (orderKind === 'inbound' && taskKind === 'putaway' && completedToBinId) patch.binId = completedToBinId;

  await db.update(wmsOrderLines).set(patch)
    .where(and(eq(wmsOrderLines.workspaceId, workspaceId), eq(wmsOrderLines.id, orderLineId)));

  await recalcOrderStatus(db, workspaceId, orderId);
}

export async function recalcOrderStatus(db: Db, workspaceId: string, orderId: string) {
  const [order] = await db.select({ id: wmsOrders.id, status: wmsOrders.status, waveId: wmsOrders.waveId })
    .from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, orderId)))
    .limit(1);
  if (!order || order.status === 'cancelled') return;

  const tasks = await db.select({ status: wmsTasks.status }).from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderId, orderId), ne(wmsTasks.status, 'cancelled')));
  if (!tasks.length) return;

  const allDone = tasks.every(t => t.status === 'done');
  const anyStarted = tasks.some(t => t.status === 'in_progress' || t.status === 'done');
  const nextStatus = allDone ? 'completed' : anyStarted ? 'in_progress' : order.status;
  if (nextStatus !== order.status) {
    await db.update(wmsOrders).set({
      status: nextStatus,
      completedAt: nextStatus === 'completed' ? new Date() : null,
      updatedAt: new Date(),
    }).where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, orderId)));
  }
  if (order.waveId) await recalcWaveStatus(db, workspaceId, order.waveId);
}

export async function recalcWaveStatus(db: Db, workspaceId: string, waveId: string) {
  const [wave] = await db.select({ id: wmsWaves.id, status: wmsWaves.status })
    .from(wmsWaves)
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, waveId)))
    .limit(1);
  if (!wave || wave.status === 'cancelled' || wave.status === 'draft') return;

  const tasks = await db.select({ status: wmsTasks.status }).from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.waveId, waveId), ne(wmsTasks.status, 'cancelled')));
  if (!tasks.length) return;

  const allDone = tasks.every(t => t.status === 'done');
  const anyStarted = tasks.some(t => t.status === 'in_progress' || t.status === 'done');
  const nextStatus = allDone ? 'completed' : anyStarted ? 'in_progress' : wave.status;
  if (nextStatus !== wave.status) {
    await db.update(wmsWaves).set({
      status: nextStatus,
      completedAt: nextStatus === 'completed' ? new Date() : null,
      updatedAt: new Date(),
    }).where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, waveId)));
  }
}
