/* Складские задания WMS (задача 1219): список, назначение, старт, выполнение и отмена с пересчётом ордера и волны. */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { WmsTaskAssignInput, WmsTaskCompleteInput, WmsTaskCreateInput, WmsTaskQuery } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { members, notifications, products, warehouseBins, wmsOrders, wmsTasks, wmsWaves } from './schema';
import {
  assertBinsInWarehouse,
  assertProductsInWorkspace,
  assertWmsWarehouse,
  recalcOrderLineFact,
  recalcOrderStatus,
  recalcWaveStatus,
} from './wms-orders-helpers';

export async function listWmsTasks(db: Db, workspaceId: string, query: WmsTaskQuery = {}) {
  const rows = await db.select({
    task: wmsTasks,
    productName: products.name,
    sku: products.sku,
    unitCode: products.unitCode,
    orderNumber: wmsOrders.number,
    orderKind: wmsOrders.kind,
    waveCode: wmsWaves.code,
    assigneeName: members.name,
  }).from(wmsTasks)
    .innerJoin(products, and(eq(products.workspaceId, wmsTasks.workspaceId), eq(products.id, wmsTasks.productId)))
    .leftJoin(wmsOrders, and(eq(wmsOrders.workspaceId, wmsTasks.workspaceId), eq(wmsOrders.id, wmsTasks.orderId)))
    .leftJoin(wmsWaves, and(eq(wmsWaves.workspaceId, wmsTasks.workspaceId), eq(wmsWaves.id, wmsTasks.waveId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsTasks.workspaceId), eq(members.id, wmsTasks.assigneeId)))
    .where(and(
      eq(wmsTasks.workspaceId, workspaceId),
      query.warehouseId ? eq(wmsTasks.warehouseId, query.warehouseId) : undefined,
      query.kind ? eq(wmsTasks.kind, query.kind) : undefined,
      query.status ? eq(wmsTasks.status, query.status) : undefined,
      query.orderId ? eq(wmsTasks.orderId, query.orderId) : undefined,
      query.waveId ? eq(wmsTasks.waveId, query.waveId) : undefined,
      query.assigneeId ? eq(wmsTasks.assigneeId, query.assigneeId) : undefined,
    ))
    .orderBy(asc(wmsTasks.priority), asc(wmsTasks.createdAt));

  const binIds = [...new Set(rows.flatMap(r => [r.task.fromBinId, r.task.toBinId]).filter((x): x is string => Boolean(x)))];
  const binRows = binIds.length
    ? await db.select({ id: warehouseBins.id, code: warehouseBins.code }).from(warehouseBins)
        .where(and(eq(warehouseBins.workspaceId, workspaceId), inArray(warehouseBins.id, binIds)))
    : [];
  const binMap = new Map(binRows.map(b => [b.id, b.code]));

  return rows.map(r => ({
    ...r.task,
    productName: r.productName,
    sku: r.sku,
    unitCode: r.unitCode,
    orderNumber: r.orderNumber ?? null,
    orderKind: r.orderKind ?? null,
    waveCode: r.waveCode ?? null,
    assigneeName: r.assigneeName ?? null,
    fromBinCode: r.task.fromBinId ? (binMap.get(r.task.fromBinId) ?? null) : null,
    toBinCode: r.task.toBinId ? (binMap.get(r.task.toBinId) ?? null) : null,
  }));
}

export async function createWmsTask(db: Db, workspaceId: string, input: WmsTaskCreateInput, actorId: string) {
  await assertWmsWarehouse(db, workspaceId, input.warehouseId);
  await assertProductsInWorkspace(db, workspaceId, [input.productId]);
  await assertBinsInWarehouse(db, workspaceId, input.warehouseId, [input.fromBinId, input.toBinId]);
  if (input.orderId) {
    const [ord] = await db.select({ id: wmsOrders.id, warehouseId: wmsOrders.warehouseId, status: wmsOrders.status })
      .from(wmsOrders)
      .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, input.orderId)))
      .limit(1);
    if (!ord) throw new DomainError(422, 'invalid_reference', 'WMS order not found');
    if (ord.warehouseId !== input.warehouseId) throw new DomainError(422, 'invalid_reference', 'Order belongs to another warehouse');
    if (ord.status === 'completed' || ord.status === 'cancelled') {
      throw new DomainError(409, 'wms_order_not_editable', 'Cannot add tasks to completed or cancelled order');
    }
  }
  if (input.assigneeId) {
    const [m] = await db.select({ id: members.id }).from(members)
      .where(and(eq(members.workspaceId, workspaceId), eq(members.id, input.assigneeId)))
      .limit(1);
    if (!m) throw new DomainError(422, 'invalid_reference', 'Assignee not found');
  }
  const [created] = await db.insert(wmsTasks).values({
    workspaceId,
    warehouseId: input.warehouseId,
    kind: input.kind,
    status: input.assigneeId ? 'assigned' : 'pending',
    priority: input.priority,
    orderId: input.orderId ?? null,
    productId: input.productId,
    fromBinId: input.fromBinId ?? null,
    toBinId: input.toBinId ?? null,
    plannedQty: Number(input.plannedQty).toFixed(3),
    batchNumber: input.batchNumber ?? null,
    serialNumber: input.serialNumber ?? null,
    assigneeId: input.assigneeId ?? null,
    note: input.note,
    createdBy: actorId,
  }).returning();
  await recordEvent(db, { workspaceId, type: 'wms_task.created', entity: 'wms_task', recordId: created!.id, actorId, payload: { warehouseId: input.warehouseId } });
  return created!;
}

async function getTaskOrThrow(db: Db, workspaceId: string, id: string) {
  const [task] = await db.select().from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.id, id)))
    .limit(1);
  if (!task) throw new DomainError(404, 'not_found', 'WMS task not found');
  return task;
}

export async function assignWmsTask(db: Db, workspaceId: string, id: string, input: WmsTaskAssignInput, actorId: string) {
  const task = await getTaskOrThrow(db, workspaceId, id);
  if (task.status === 'done' || task.status === 'cancelled') {
    throw new DomainError(409, 'wms_task_invalid_status', 'Cannot assign a completed or cancelled task');
  }
  if (input.assigneeId) {
    const [m] = await db.select({ id: members.id }).from(members)
      .where(and(eq(members.workspaceId, workspaceId), eq(members.id, input.assigneeId)))
      .limit(1);
    if (!m) throw new DomainError(422, 'invalid_reference', 'Assignee not found');
  }
  const nextStatus = input.assigneeId
    ? (task.status === 'pending' ? 'assigned' : task.status)
    : (task.status === 'assigned' ? 'pending' : task.status);
  const [updated] = await db.update(wmsTasks)
    .set({ assigneeId: input.assigneeId, status: nextStatus, updatedAt: new Date() })
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.id, id)))
    .returning();
  if (input.assigneeId && input.assigneeId !== task.assigneeId && input.assigneeId !== actorId) {
    await db.insert(notifications).values({
      workspaceId,
      recipientId: input.assigneeId,
      type: 'assign',
      actorId,
      text: `Назначено складское задание (${task.kind})`,
      snippet: task.note || `${task.plannedQty}`,
    });
  }
  await recordEvent(db, { workspaceId, type: 'wms_task.updated', entity: 'wms_task', recordId: id, actorId, payload: { warehouseId: task.warehouseId } });
  return updated!;
}

export async function startWmsTask(db: Db, workspaceId: string, id: string, actorId: string) {
  const task = await getTaskOrThrow(db, workspaceId, id);
  if (task.status !== 'pending' && task.status !== 'assigned') {
    throw new DomainError(409, 'wms_task_invalid_status', 'Only pending or assigned task can be started');
  }
  const [updated] = await db.update(wmsTasks)
    .set({
      status: 'in_progress',
      assigneeId: task.assigneeId ?? actorId,
      startedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.id, id)))
    .returning();
  if (task.orderId) await recalcOrderStatus(db, workspaceId, task.orderId);
  if (task.waveId) await recalcWaveStatus(db, workspaceId, task.waveId);
  await recordEvent(db, { workspaceId, type: 'wms_task.started', entity: 'wms_task', recordId: id, actorId, payload: { warehouseId: task.warehouseId } });
  return updated!;
}

export async function completeWmsTask(db: Db, workspaceId: string, id: string, input: WmsTaskCompleteInput, actorId: string) {
  const task = await getTaskOrThrow(db, workspaceId, id);
  if (task.status === 'done' || task.status === 'cancelled') {
    throw new DomainError(409, 'wms_task_invalid_status', 'Task is already completed or cancelled');
  }
  const nextFromBinId = input.fromBinId !== undefined ? input.fromBinId : task.fromBinId;
  const nextToBinId = input.toBinId !== undefined ? input.toBinId : task.toBinId;
  await assertBinsInWarehouse(db, workspaceId, task.warehouseId, [nextFromBinId, nextToBinId]);

  const factQty = input.factQty !== undefined ? Number(input.factQty).toFixed(3) : task.plannedQty;
  const now = new Date();
  const [updated] = await db.update(wmsTasks)
    .set({
      status: 'done',
      factQty,
      fromBinId: nextFromBinId,
      toBinId: nextToBinId,
      note: input.note !== undefined ? input.note : task.note,
      assigneeId: task.assigneeId ?? actorId,
      startedAt: task.startedAt ?? now,
      completedAt: now,
      updatedAt: now,
    })
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.id, id)))
    .returning();

  if (task.orderId && task.orderLineId) {
    const [ord] = await db.select({ kind: wmsOrders.kind }).from(wmsOrders)
      .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, task.orderId)))
      .limit(1);
    if (ord) {
      await recalcOrderLineFact(db, workspaceId, task.orderId, task.orderLineId, ord.kind, nextToBinId, task.kind);
    }
  } else if (task.orderId) {
    await recalcOrderStatus(db, workspaceId, task.orderId);
  }
  if (task.waveId) await recalcWaveStatus(db, workspaceId, task.waveId);

  await recordEvent(db, { workspaceId, type: 'wms_task.completed', entity: 'wms_task', recordId: id, actorId, payload: { warehouseId: task.warehouseId, factQty } });
  return updated!;
}

export async function cancelWmsTask(db: Db, workspaceId: string, id: string, actorId: string) {
  const task = await getTaskOrThrow(db, workspaceId, id);
  if (task.status === 'done' || task.status === 'cancelled') {
    throw new DomainError(409, 'wms_task_invalid_status', 'Cannot cancel a completed or already cancelled task');
  }
  const [updated] = await db.update(wmsTasks)
    .set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.id, id)))
    .returning();
  if (task.orderId) await recalcOrderStatus(db, workspaceId, task.orderId);
  if (task.waveId) await recalcWaveStatus(db, workspaceId, task.waveId);
  await recordEvent(db, { workspaceId, type: 'wms_task.cancelled', entity: 'wms_task', recordId: id, actorId, payload: { warehouseId: task.warehouseId } });
  return updated!;
}
