/* Генерация складских заданий WMS для ордеров (receive → putaway, pick → pack) и волн отбора (by_order / batch / zone). */
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { WmsWaveStrategy } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { wmsOrderLines, wmsOrders, wmsTasks } from './schema';
import { findZoneBin, loadPickCandidates, type PickCandidate } from './wms-orders-helpers';
import { suggestPutaway } from './wms-putaway';

interface LineRow {
  id: string;
  orderId: string;
  orderNumber: string;
  orderPriority: number;
  productId: string;
  plannedQty: string;
  binId: string | null;
  batchNumber: string | null;
  serialNumber: string | null;
}

function allocatePickBins(
  line: LineRow,
  candidates: PickCandidate[],
): { fromBinId: string | null; qty: string; zonePriority: number }[] {
  const needed = Number(line.plannedQty);
  if (line.binId) {
    const match = candidates.find(c => c.binId === line.binId && c.productId === line.productId);
    if (match) match.availableQty = Math.max(0, match.availableQty - needed);
    return [{ fromBinId: line.binId, qty: needed.toFixed(3), zonePriority: match?.zonePriority ?? 100 }];
  }
  let rem = needed;
  const picks: { fromBinId: string | null; qty: string; zonePriority: number }[] = [];
  for (const c of candidates) {
    if (c.productId !== line.productId || c.availableQty <= 0) continue;
    const take = Math.min(rem, c.availableQty);
    c.availableQty -= take;
    rem -= take;
    picks.push({ fromBinId: c.binId, qty: take.toFixed(3), zonePriority: c.zonePriority });
    if (rem <= 1e-9) break;
  }
  if (rem > 1e-9) {
    picks.push({ fromBinId: null, qty: rem.toFixed(3), zonePriority: 999 });
  }
  return picks;
}

export async function generateWmsOrderTasks(db: Db, workspaceId: string, orderId: string, actorId: string) {
  const [order] = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, orderId)))
    .limit(1);
  if (!order) throw new DomainError(404, 'not_found', 'WMS order not found');
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new DomainError(409, 'wms_order_not_editable', 'Cannot generate tasks for completed or cancelled order');
  }

  const existing = await db.select({ id: wmsTasks.id }).from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderId, orderId), ne(wmsTasks.status, 'cancelled')))
    .limit(1);
  if (existing.length) throw new DomainError(409, 'wms_tasks_already_generated', 'Tasks already generated for this order');

  const lines = await db.select().from(wmsOrderLines)
    .where(and(eq(wmsOrderLines.workspaceId, workspaceId), eq(wmsOrderLines.orderId, orderId)))
    .orderBy(asc(wmsOrderLines.sortOrder), asc(wmsOrderLines.createdAt));
  if (!lines.length) throw new DomainError(422, 'wms_order_empty_lines', 'Order has no lines');

  const toInsert: (typeof wmsTasks.$inferInsert)[] = [];

  if (order.kind === 'inbound') {
    const receivingBinId = await findZoneBin(db, workspaceId, order.warehouseId, 'receiving');
    const suggestions = await suggestPutaway(
      db,
      { workspaceId, warehouseId: order.warehouseId },
      lines.map(l => ({ productId: l.productId, qty: l.plannedQty })),
    );

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const suggestedBinId = suggestions[i]?.recommendedBinId ?? null;
      const targetBinId = line.binId ?? suggestedBinId;
      if (!line.binId && targetBinId) {
        await db.update(wmsOrderLines).set({ binId: targetBinId, updatedAt: new Date() })
          .where(and(eq(wmsOrderLines.workspaceId, workspaceId), eq(wmsOrderLines.id, line.id)));
      }
      toInsert.push({
        workspaceId,
        warehouseId: order.warehouseId,
        kind: 'receive',
        status: 'pending',
        priority: order.priority,
        orderId: order.id,
        orderLineId: line.id,
        productId: line.productId,
        fromBinId: null,
        toBinId: receivingBinId,
        plannedQty: line.plannedQty,
        batchNumber: line.batchNumber,
        serialNumber: line.serialNumber,
        createdBy: actorId,
      });
      toInsert.push({
        workspaceId,
        warehouseId: order.warehouseId,
        kind: 'putaway',
        status: 'pending',
        priority: order.priority + 10,
        orderId: order.id,
        orderLineId: line.id,
        productId: line.productId,
        fromBinId: receivingBinId,
        toBinId: targetBinId,
        plannedQty: line.plannedQty,
        batchNumber: line.batchNumber,
        serialNumber: line.serialNumber,
        createdBy: actorId,
      });
    }
  } else {
    const shippingBinId = await findZoneBin(db, workspaceId, order.warehouseId, 'shipping');
    const candidates = await loadPickCandidates(db, workspaceId, order.warehouseId, lines.map(l => l.productId));
    for (const line of lines) {
      const picks = allocatePickBins(
        { ...line, orderNumber: order.number, orderPriority: order.priority },
        candidates,
      );
      for (const p of picks) {
        toInsert.push({
          workspaceId,
          warehouseId: order.warehouseId,
          kind: 'pick',
          status: 'pending',
          priority: order.priority,
          orderId: order.id,
          orderLineId: line.id,
          waveId: order.waveId,
          productId: line.productId,
          fromBinId: p.fromBinId,
          toBinId: shippingBinId,
          plannedQty: p.qty,
          batchNumber: line.batchNumber,
          serialNumber: line.serialNumber,
          createdBy: actorId,
        });
      }
      toInsert.push({
        workspaceId,
        warehouseId: order.warehouseId,
        kind: 'pack',
        status: 'pending',
        priority: order.priority + 10,
        orderId: order.id,
        orderLineId: line.id,
        waveId: order.waveId,
        productId: line.productId,
        fromBinId: shippingBinId,
        toBinId: shippingBinId,
        plannedQty: line.plannedQty,
        batchNumber: line.batchNumber,
        serialNumber: line.serialNumber,
        createdBy: actorId,
      });
    }
  }

  const created: (typeof wmsTasks.$inferSelect)[] = [];
  for (let i = 0; i < toInsert.length; i += 1000) {
    created.push(...(await db.insert(wmsTasks).values(toInsert.slice(i, i + 1000)).returning()));
  }
  await db.update(wmsOrders).set({ status: 'in_progress', updatedAt: new Date() })
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, orderId)));
  await recordEvent(db, { workspaceId, type: 'wms_order.tasks_generated', entity: 'wms_order', recordId: orderId, actorId, payload: { count: created.length } });
  return created;
}

export async function generateWaveTasks(
  db: Db,
  workspaceId: string,
  wave: { id: string; warehouseId: string; strategy: WmsWaveStrategy; priority: number },
  orders: { id: string; number: string; priority: number }[],
  actorId: string,
) {
  const orderIds = orders.map(o => o.id);
  const orderMap = new Map(orders.map(o => [o.id, o]));
  const rawLines = await db.select().from(wmsOrderLines)
    .where(and(eq(wmsOrderLines.workspaceId, workspaceId), inArray(wmsOrderLines.orderId, orderIds)))
    .orderBy(asc(wmsOrderLines.orderId), asc(wmsOrderLines.sortOrder));

  const lines: LineRow[] = rawLines.map(l => ({
    ...l,
    orderNumber: orderMap.get(l.orderId)?.number ?? '',
    orderPriority: orderMap.get(l.orderId)?.priority ?? wave.priority,
  }));
  if (!lines.length) throw new DomainError(422, 'wms_wave_empty', 'Wave orders have no lines');

  const shippingBinId = await findZoneBin(db, workspaceId, wave.warehouseId, 'shipping');
  const candidates = await loadPickCandidates(db, workspaceId, wave.warehouseId, lines.map(l => l.productId));
  const toInsert: (typeof wmsTasks.$inferInsert)[] = [];

  if (wave.strategy === 'batch') {
    const grouped = new Map<string, { productId: string; fromBinId: string | null; qty: number; orders: Set<string>; zonePriority: number }>();
    for (const line of lines) {
      const picks = allocatePickBins(line, candidates);
      for (const p of picks) {
        const key = `${line.productId}::${p.fromBinId ?? 'none'}`;
        const cur = grouped.get(key) ?? { productId: line.productId, fromBinId: p.fromBinId, qty: 0, orders: new Set(), zonePriority: p.zonePriority };
        cur.qty += Number(p.qty);
        cur.orders.add(line.orderNumber);
        grouped.set(key, cur);
      }
      toInsert.push({
        workspaceId,
        warehouseId: wave.warehouseId,
        kind: 'pack',
        status: 'pending',
        priority: wave.priority + 20,
        orderId: line.orderId,
        orderLineId: line.id,
        waveId: wave.id,
        productId: line.productId,
        fromBinId: shippingBinId,
        toBinId: shippingBinId,
        plannedQty: line.plannedQty,
        batchNumber: line.batchNumber,
        serialNumber: line.serialNumber,
        createdBy: actorId,
      });
    }
    const batchPicks: (typeof wmsTasks.$inferInsert)[] = [...grouped.values()]
      .sort((a, b) => a.zonePriority - b.zonePriority)
      .map(g => ({
        workspaceId,
        warehouseId: wave.warehouseId,
        kind: 'pick',
        status: 'pending',
        priority: wave.priority,
        orderId: null,
        orderLineId: null,
        waveId: wave.id,
        productId: g.productId,
        fromBinId: g.fromBinId,
        toBinId: shippingBinId,
        plannedQty: g.qty.toFixed(3),
        note: [...g.orders].join(', '),
        createdBy: actorId,
      }));
    toInsert.unshift(...batchPicks);
  } else {
    for (const line of lines) {
      const picks = allocatePickBins(line, candidates);
      for (const p of picks) {
        toInsert.push({
          workspaceId,
          warehouseId: wave.warehouseId,
          kind: 'pick',
          status: 'pending',
          priority: wave.strategy === 'zone' ? p.zonePriority : Math.min(wave.priority, line.orderPriority),
          orderId: line.orderId,
          orderLineId: line.id,
          waveId: wave.id,
          productId: line.productId,
          fromBinId: p.fromBinId,
          toBinId: shippingBinId,
          plannedQty: p.qty,
          batchNumber: line.batchNumber,
          serialNumber: line.serialNumber,
          createdBy: actorId,
        });
      }
      toInsert.push({
        workspaceId,
        warehouseId: wave.warehouseId,
        kind: 'pack',
        status: 'pending',
        priority: wave.priority + 20,
        orderId: line.orderId,
        orderLineId: line.id,
        waveId: wave.id,
        productId: line.productId,
        fromBinId: shippingBinId,
        toBinId: shippingBinId,
        plannedQty: line.plannedQty,
        batchNumber: line.batchNumber,
        serialNumber: line.serialNumber,
        createdBy: actorId,
      });
    }
  }

  const created: (typeof wmsTasks.$inferSelect)[] = [];
  for (let i = 0; i < toInsert.length; i += 1000) {
    created.push(...(await db.insert(wmsTasks).values(toInsert.slice(i, i + 1000)).returning()));
  }
  return created;
}
