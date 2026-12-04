/* Волновой отбор WMS (задача 1219): группировка расходных ордеров в волны (by_order / batch / zone), запуск и завершение. */
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { WmsWaveCreateInput, WmsWaveQuery, WmsWaveStrategy, WmsWaveUpdateInput } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { members, products, warehouseBins, warehouses, wmsOrders, wmsTasks, wmsWaves } from './schema';
import { generateWaveTasks } from './wms-orders-gen';
import { assertWmsWarehouse, nextWaveCode } from './wms-orders-helpers';

async function attachOrdersToWave(db: Db, workspaceId: string, waveId: string, warehouseId: string, orderIds: string[]) {
  const uniqueIds = [...new Set(orderIds)];
  if (!uniqueIds.length) return;

  const orders = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), inArray(wmsOrders.id, uniqueIds)));
  if (orders.length !== uniqueIds.length) {
    throw new DomainError(422, 'invalid_reference', 'One or more orders not found');
  }
  for (const o of orders) {
    if (o.warehouseId !== warehouseId) {
      throw new DomainError(422, 'invalid_reference', 'Order belongs to another warehouse');
    }
    if (o.kind !== 'outbound') {
      throw new DomainError(422, 'wms_wave_outbound_only', 'Only outbound orders can be included in a picking wave');
    }
    if (o.status === 'completed' || o.status === 'cancelled') {
      throw new DomainError(409, 'wms_order_invalid_status', 'Completed or cancelled order cannot be added to a wave');
    }
    if (o.waveId && o.waveId !== waveId) {
      throw new DomainError(409, 'wms_order_already_in_wave', 'Order is already assigned to another wave');
    }
  }

  const existingTasks = await db.select({ orderId: wmsTasks.orderId }).from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), inArray(wmsTasks.orderId, uniqueIds), ne(wmsTasks.status, 'cancelled')))
    .limit(1);
  if (existingTasks.length) {
    throw new DomainError(409, 'wms_tasks_already_generated', 'Order already has active tasks');
  }

  await db.update(wmsOrders).set({ waveId, updatedAt: new Date() })
    .where(and(eq(wmsOrders.workspaceId, workspaceId), inArray(wmsOrders.id, uniqueIds)));
}

export async function listWmsWaves(db: Db, workspaceId: string, query: WmsWaveQuery = {}) {
  const rows = await db.select({
    wave: wmsWaves,
    warehouseName: warehouses.name,
    createdByName: members.name,
  }).from(wmsWaves)
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, wmsWaves.workspaceId), eq(warehouses.id, wmsWaves.warehouseId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsWaves.workspaceId), eq(members.id, wmsWaves.createdBy)))
    .where(and(
      eq(wmsWaves.workspaceId, workspaceId),
      query.warehouseId ? eq(wmsWaves.warehouseId, query.warehouseId) : undefined,
      query.status ? eq(wmsWaves.status, query.status) : undefined,
    ))
    .orderBy(desc(wmsWaves.createdAt));

  const waveIds = rows.map(r => r.wave.id);
  const orderAgg = waveIds.length
    ? await db.select({
        waveId: wmsOrders.waveId,
        orderCount: sql<number>`count(*)::int`,
      }).from(wmsOrders)
        .where(and(eq(wmsOrders.workspaceId, workspaceId), inArray(wmsOrders.waveId, waveIds)))
        .groupBy(wmsOrders.waveId)
    : [];
  const taskAgg = waveIds.length
    ? await db.select({
        waveId: wmsTasks.waveId,
        taskCount: sql<number>`count(*)::int`,
        doneTaskCount: sql<number>`count(*) filter (where ${wmsTasks.status} = 'done')::int`,
      }).from(wmsTasks)
        .where(and(eq(wmsTasks.workspaceId, workspaceId), inArray(wmsTasks.waveId, waveIds), ne(wmsTasks.status, 'cancelled')))
        .groupBy(wmsTasks.waveId)
    : [];

  const orderMap = new Map(orderAgg.filter(a => a.waveId).map(a => [a.waveId!, a.orderCount]));
  const taskMap = new Map(taskAgg.filter(a => a.waveId).map(a => [a.waveId!, a]));

  return rows.map(r => {
    const ta = taskMap.get(r.wave.id);
    return {
      ...r.wave,
      warehouseName: r.warehouseName,
      createdByName: r.createdByName ?? null,
      orderCount: orderMap.get(r.wave.id) ?? 0,
      taskCount: ta?.taskCount ?? 0,
      doneTaskCount: ta?.doneTaskCount ?? 0,
    };
  });
}

export async function getWmsWave(db: Db, workspaceId: string, id: string) {
  const [row] = await db.select({
    wave: wmsWaves,
    warehouseName: warehouses.name,
    createdByName: members.name,
  }).from(wmsWaves)
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, wmsWaves.workspaceId), eq(warehouses.id, wmsWaves.warehouseId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsWaves.workspaceId), eq(members.id, wmsWaves.createdBy)))
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)))
    .limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'WMS wave not found');

  const orders = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.waveId, id)))
    .orderBy(asc(wmsOrders.priority), asc(wmsOrders.createdAt));

  const tasks = await db.select({
    task: wmsTasks,
    productName: products.name,
    sku: products.sku,
    unitCode: products.unitCode,
    orderNumber: wmsOrders.number,
    assigneeName: members.name,
  }).from(wmsTasks)
    .innerJoin(products, and(eq(products.workspaceId, wmsTasks.workspaceId), eq(products.id, wmsTasks.productId)))
    .leftJoin(wmsOrders, and(eq(wmsOrders.workspaceId, wmsTasks.workspaceId), eq(wmsOrders.id, wmsTasks.orderId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsTasks.workspaceId), eq(members.id, wmsTasks.assigneeId)))
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.waveId, id)))
    .orderBy(asc(wmsTasks.priority), asc(wmsTasks.createdAt));

  const binIds = [...new Set(tasks.flatMap(t => [t.task.fromBinId, t.task.toBinId]).filter((x): x is string => Boolean(x)))];
  const binRows = binIds.length
    ? await db.select({ id: warehouseBins.id, code: warehouseBins.code }).from(warehouseBins)
        .where(and(eq(warehouseBins.workspaceId, workspaceId), inArray(warehouseBins.id, binIds)))
    : [];
  const binMap = new Map(binRows.map(b => [b.id, b.code]));

  return {
    ...row.wave,
    warehouseName: row.warehouseName,
    createdByName: row.createdByName ?? null,
    orders,
    tasks: tasks.map(t => ({
      ...t.task,
      productName: t.productName,
      sku: t.sku,
      unitCode: t.unitCode,
      orderNumber: t.orderNumber ?? null,
      assigneeName: t.assigneeName ?? null,
      fromBinCode: t.task.fromBinId ? (binMap.get(t.task.fromBinId) ?? null) : null,
      toBinCode: t.task.toBinId ? (binMap.get(t.task.toBinId) ?? null) : null,
    })),
  };
}

export async function createWmsWave(db: Db, workspaceId: string, input: WmsWaveCreateInput, actorId: string) {
  await assertWmsWarehouse(db, workspaceId, input.warehouseId);
  const code = input.code?.trim() || await nextWaveCode(db, workspaceId, input.warehouseId);
  const [wave] = await db.insert(wmsWaves).values({
    workspaceId,
    warehouseId: input.warehouseId,
    code,
    name: input.name || code,
    strategy: input.strategy,
    priority: input.priority,
    note: input.note,
    createdBy: actorId,
  }).returning();

  if (input.orderIds.length) {
    await attachOrdersToWave(db, workspaceId, wave!.id, input.warehouseId, input.orderIds);
  }

  await recordEvent(db, {
    workspaceId,
    type: 'wms_wave.created',
    entity: 'wms_wave',
    recordId: wave!.id,
    actorId,
    payload: { warehouseId: input.warehouseId },
  });
  return getWmsWave(db, workspaceId, wave!.id);
}

export async function updateWmsWave(db: Db, workspaceId: string, id: string, patch: WmsWaveUpdateInput, actorId: string) {
  const [wave] = await db.select().from(wmsWaves)
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)))
    .limit(1);
  if (!wave) throw new DomainError(404, 'not_found', 'WMS wave not found');
  if (wave.status === 'completed' || wave.status === 'cancelled') {
    throw new DomainError(409, 'wms_wave_not_editable', 'Completed or cancelled wave cannot be edited');
  }
  if ((patch.orderIds !== undefined || patch.strategy !== undefined || patch.code !== undefined) && wave.status !== 'draft') {
    throw new DomainError(409, 'wms_wave_not_editable', 'Orders, strategy and code can only be changed in draft status');
  }

  if (patch.orderIds !== undefined) {
    await db.update(wmsOrders).set({ waveId: null, updatedAt: new Date() })
      .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.waveId, id)));
    await attachOrdersToWave(db, workspaceId, id, wave.warehouseId, patch.orderIds);
  }

  const upd: Partial<typeof wmsWaves.$inferInsert> = { updatedAt: new Date() };
  if (patch.code !== undefined) upd.code = patch.code;
  if (patch.name !== undefined) upd.name = patch.name;
  if (patch.strategy !== undefined) upd.strategy = patch.strategy;
  if (patch.priority !== undefined) upd.priority = patch.priority;
  if (patch.note !== undefined) upd.note = patch.note;
  await db.update(wmsWaves).set(upd).where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)));

  await recordEvent(db, { workspaceId, type: 'wms_wave.updated', entity: 'wms_wave', recordId: id, actorId, payload: { warehouseId: wave.warehouseId } });
  return getWmsWave(db, workspaceId, id);
}

export async function releaseWmsWave(db: Db, workspaceId: string, id: string, actorId: string) {
  const [wave] = await db.select().from(wmsWaves)
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)))
    .limit(1);
  if (!wave) throw new DomainError(404, 'not_found', 'WMS wave not found');
  if (wave.status !== 'draft') {
    throw new DomainError(409, 'wms_wave_invalid_status', 'Only draft wave can be released');
  }

  const orders = await db.select({ id: wmsOrders.id, number: wmsOrders.number, priority: wmsOrders.priority, status: wmsOrders.status })
    .from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.waveId, id)))
    .orderBy(asc(wmsOrders.priority), asc(wmsOrders.createdAt));
  if (!orders.length) throw new DomainError(422, 'wms_wave_empty', 'Attach at least one outbound order to the wave');

  const existingTasks = await db.select({ id: wmsTasks.id }).from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), inArray(wmsTasks.orderId, orders.map(o => o.id)), ne(wmsTasks.status, 'cancelled')))
    .limit(1);
  if (existingTasks.length) {
    throw new DomainError(409, 'wms_tasks_already_generated', 'One or more orders in the wave already have tasks');
  }

  await generateWaveTasks(
    db,
    workspaceId,
    { id: wave.id, warehouseId: wave.warehouseId, strategy: wave.strategy as WmsWaveStrategy, priority: wave.priority },
    orders,
    actorId,
  );

  await db.update(wmsOrders).set({ status: 'in_progress', updatedAt: new Date() })
    .where(and(eq(wmsOrders.workspaceId, workspaceId), inArray(wmsOrders.id, orders.map(o => o.id)), eq(wmsOrders.status, 'draft')));

  await db.update(wmsWaves).set({ status: 'released', releasedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)));

  await recordEvent(db, {
    workspaceId,
    type: 'wms_wave.released',
    entity: 'wms_wave',
    recordId: id,
    actorId,
    payload: { warehouseId: wave.warehouseId, orderCount: orders.length },
  });
  return getWmsWave(db, workspaceId, id);
}

export async function completeWmsWave(db: Db, workspaceId: string, id: string, actorId: string) {
  const [wave] = await db.select().from(wmsWaves)
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)))
    .limit(1);
  if (!wave) throw new DomainError(404, 'not_found', 'WMS wave not found');
  if (wave.status === 'cancelled' || wave.status === 'draft') {
    throw new DomainError(409, 'wms_wave_invalid_status', 'Release the wave before completing');
  }
  if (wave.status === 'completed') return getWmsWave(db, workspaceId, id);

  const openTasks = await db.select({ id: wmsTasks.id }).from(wmsTasks)
    .where(and(
      eq(wmsTasks.workspaceId, workspaceId),
      eq(wmsTasks.waveId, id),
      inArray(wmsTasks.status, ['pending', 'assigned', 'in_progress']),
    ))
    .limit(1);
  if (openTasks.length) {
    throw new DomainError(409, 'wms_wave_has_open_tasks', 'Complete or cancel all wave tasks first');
  }

  const now = new Date();
  await db.update(wmsWaves).set({ status: 'completed', completedAt: now, updatedAt: now })
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)));
  await db.update(wmsOrders).set({ status: 'completed', completedAt: now, updatedAt: now })
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.waveId, id), eq(wmsOrders.status, 'in_progress')));

  await recordEvent(db, { workspaceId, type: 'wms_wave.completed', entity: 'wms_wave', recordId: id, actorId, payload: { warehouseId: wave.warehouseId } });
  return getWmsWave(db, workspaceId, id);
}

export async function cancelWmsWave(db: Db, workspaceId: string, id: string, actorId: string) {
  const [wave] = await db.select().from(wmsWaves)
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)))
    .limit(1);
  if (!wave) throw new DomainError(404, 'not_found', 'WMS wave not found');
  if (wave.status === 'completed' || wave.status === 'cancelled') {
    throw new DomainError(409, 'wms_wave_invalid_status', 'Cannot cancel completed or already cancelled wave');
  }

  await db.update(wmsTasks).set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.waveId, id), inArray(wmsTasks.status, ['pending', 'assigned', 'in_progress'])));

  const attached = await db.select({ id: wmsOrders.id, status: wmsOrders.status }).from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.waveId, id)));
  if (attached.length) {
    for (const o of attached) {
      const hasDone = await db.select({ id: wmsTasks.id }).from(wmsTasks)
        .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderId, o.id), eq(wmsTasks.status, 'done')))
        .limit(1);
      await db.update(wmsOrders).set({
        waveId: null,
        status: o.status === 'in_progress' && !hasDone.length ? 'draft' : o.status,
        updatedAt: new Date(),
      }).where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, o.id)));
    }
  }

  await db.update(wmsWaves).set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(wmsWaves.workspaceId, workspaceId), eq(wmsWaves.id, id)));

  await recordEvent(db, { workspaceId, type: 'wms_wave.cancelled', entity: 'wms_wave', recordId: id, actorId, payload: { warehouseId: wave.warehouseId } });
  return getWmsWave(db, workspaceId, id);
}
