/* Ордерная схема WMS (задача 1219): приходный и расходный ордера (отдельно от учётных документов). */
import { and, asc, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { WmsOrderCreateInput, WmsOrderQuery, WmsOrderUpdateInput } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  documents,
  members,
  products,
  warehouseBins,
  warehouses,
  wmsOrderLines,
  wmsOrders,
  wmsTasks,
  wmsWaves,
} from './schema';
import {
  assertBinsInWarehouse,
  assertProductsInWorkspace,
  assertWmsWarehouse,
  nextOrderNumber,
  recalcWaveStatus,
} from './wms-orders-helpers';

const escapeLike = (s: string) => s.replace(/[%_\\]/g, '\\$&');

export async function listWmsOrders(db: Db, workspaceId: string, query: WmsOrderQuery = {}) {
  const term = query.q ? `%${escapeLike(query.q)}%` : null;
  const rows = await db.select({
    order: wmsOrders,
    warehouseName: warehouses.name,
    documentNumber: documents.number,
    documentType: documents.type,
    documentStatus: documents.status,
    waveCode: wmsWaves.code,
    createdByName: members.name,
  }).from(wmsOrders)
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, wmsOrders.workspaceId), eq(warehouses.id, wmsOrders.warehouseId)))
    .leftJoin(documents, and(eq(documents.workspaceId, wmsOrders.workspaceId), eq(documents.id, wmsOrders.documentId)))
    .leftJoin(wmsWaves, and(eq(wmsWaves.workspaceId, wmsOrders.workspaceId), eq(wmsWaves.id, wmsOrders.waveId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsOrders.workspaceId), eq(members.id, wmsOrders.createdBy)))
    .where(and(
      eq(wmsOrders.workspaceId, workspaceId),
      query.warehouseId ? eq(wmsOrders.warehouseId, query.warehouseId) : undefined,
      query.kind ? eq(wmsOrders.kind, query.kind) : undefined,
      query.status ? eq(wmsOrders.status, query.status) : undefined,
      query.waveId ? eq(wmsOrders.waveId, query.waveId) : undefined,
      query.documentId ? eq(wmsOrders.documentId, query.documentId) : undefined,
      term ? or(ilike(wmsOrders.number, term), ilike(wmsOrders.note, term), ilike(documents.number, term)) : undefined,
    ))
    .orderBy(desc(wmsOrders.createdAt));

  const orderIds = rows.map(r => r.order.id);
  const lineAgg = orderIds.length
    ? await db.select({
        orderId: wmsOrderLines.orderId,
        lineCount: sql<number>`count(*)::int`,
        plannedQty: sql<string>`coalesce(sum(${wmsOrderLines.plannedQty}), 0)::numeric(18,3)::text`,
        factQty: sql<string>`coalesce(sum(${wmsOrderLines.factQty}), 0)::numeric(18,3)::text`,
      }).from(wmsOrderLines)
        .where(and(eq(wmsOrderLines.workspaceId, workspaceId), inArray(wmsOrderLines.orderId, orderIds)))
        .groupBy(wmsOrderLines.orderId)
    : [];
  const taskAgg = orderIds.length
    ? await db.select({
        orderId: wmsTasks.orderId,
        taskCount: sql<number>`count(*)::int`,
        doneTaskCount: sql<number>`count(*) filter (where ${wmsTasks.status} = 'done')::int`,
      }).from(wmsTasks)
        .where(and(eq(wmsTasks.workspaceId, workspaceId), inArray(wmsTasks.orderId, orderIds), ne(wmsTasks.status, 'cancelled')))
        .groupBy(wmsTasks.orderId)
    : [];

  const lineMap = new Map(lineAgg.map(a => [a.orderId, a]));
  const taskMap = new Map(taskAgg.filter(a => a.orderId).map(a => [a.orderId!, a]));

  return rows.map(r => {
    const la = lineMap.get(r.order.id);
    const ta = taskMap.get(r.order.id);
    return {
      ...r.order,
      warehouseName: r.warehouseName,
      documentNumber: r.documentNumber ?? null,
      documentType: r.documentType ?? null,
      documentStatus: r.documentStatus ?? null,
      waveCode: r.waveCode ?? null,
      createdByName: r.createdByName ?? null,
      lineCount: la?.lineCount ?? 0,
      totalPlannedQty: la?.plannedQty ?? '0.000',
      totalFactQty: la?.factQty ?? '0.000',
      taskCount: ta?.taskCount ?? 0,
      doneTaskCount: ta?.doneTaskCount ?? 0,
    };
  });
}

export async function getWmsOrder(db: Db, workspaceId: string, id: string) {
  const [row] = await db.select({
    order: wmsOrders,
    warehouseName: warehouses.name,
    documentNumber: documents.number,
    documentType: documents.type,
    documentStatus: documents.status,
    waveCode: wmsWaves.code,
    createdByName: members.name,
  }).from(wmsOrders)
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, wmsOrders.workspaceId), eq(warehouses.id, wmsOrders.warehouseId)))
    .leftJoin(documents, and(eq(documents.workspaceId, wmsOrders.workspaceId), eq(documents.id, wmsOrders.documentId)))
    .leftJoin(wmsWaves, and(eq(wmsWaves.workspaceId, wmsOrders.workspaceId), eq(wmsWaves.id, wmsOrders.waveId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsOrders.workspaceId), eq(members.id, wmsOrders.createdBy)))
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)))
    .limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'WMS order not found');

  const lines = await db.select({
    line: wmsOrderLines,
    productName: products.name,
    sku: products.sku,
    unitCode: products.unitCode,
    binCode: warehouseBins.code,
  }).from(wmsOrderLines)
    .innerJoin(products, and(eq(products.workspaceId, wmsOrderLines.workspaceId), eq(products.id, wmsOrderLines.productId)))
    .leftJoin(warehouseBins, and(eq(warehouseBins.workspaceId, wmsOrderLines.workspaceId), eq(warehouseBins.id, wmsOrderLines.binId)))
    .where(and(eq(wmsOrderLines.workspaceId, workspaceId), eq(wmsOrderLines.orderId, id)))
    .orderBy(asc(wmsOrderLines.sortOrder), asc(wmsOrderLines.createdAt));

  const tasks = await db.select({
    task: wmsTasks,
    productName: products.name,
    sku: products.sku,
    unitCode: products.unitCode,
    assigneeName: members.name,
  }).from(wmsTasks)
    .innerJoin(products, and(eq(products.workspaceId, wmsTasks.workspaceId), eq(products.id, wmsTasks.productId)))
    .leftJoin(members, and(eq(members.workspaceId, wmsTasks.workspaceId), eq(members.id, wmsTasks.assigneeId)))
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderId, id)))
    .orderBy(asc(wmsTasks.priority), asc(wmsTasks.createdAt));

  const binIds = [...new Set(tasks.flatMap(t => [t.task.fromBinId, t.task.toBinId]).filter((x): x is string => Boolean(x)))];
  const binRows = binIds.length
    ? await db.select({ id: warehouseBins.id, code: warehouseBins.code }).from(warehouseBins)
        .where(and(eq(warehouseBins.workspaceId, workspaceId), inArray(warehouseBins.id, binIds)))
    : [];
  const binMap = new Map(binRows.map(b => [b.id, b.code]));

  return {
    ...row.order,
    warehouseName: row.warehouseName,
    documentNumber: row.documentNumber ?? null,
    documentType: row.documentType ?? null,
    documentStatus: row.documentStatus ?? null,
    waveCode: row.waveCode ?? null,
    createdByName: row.createdByName ?? null,
    lines: lines.map(l => ({
      ...l.line,
      productName: l.productName,
      sku: l.sku,
      unitCode: l.unitCode,
      binCode: l.binCode ?? null,
    })),
    tasks: tasks.map(t => ({
      ...t.task,
      productName: t.productName,
      sku: t.sku,
      unitCode: t.unitCode,
      assigneeName: t.assigneeName ?? null,
      fromBinCode: t.task.fromBinId ? (binMap.get(t.task.fromBinId) ?? null) : null,
      toBinCode: t.task.toBinId ? (binMap.get(t.task.toBinId) ?? null) : null,
    })),
  };
}

export async function createWmsOrder(db: Db, workspaceId: string, input: WmsOrderCreateInput, actorId: string) {
  await assertWmsWarehouse(db, workspaceId, input.warehouseId);
  await assertProductsInWorkspace(db, workspaceId, input.lines.map(l => l.productId));
  await assertBinsInWarehouse(db, workspaceId, input.warehouseId, input.lines.map(l => l.binId));

  if (input.documentId) {
    const [doc] = await db.select({ id: documents.id }).from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, input.documentId)))
      .limit(1);
    if (!doc) throw new DomainError(422, 'invalid_reference', 'Document not found');
  }

  const number = input.number?.trim() || await nextOrderNumber(db, workspaceId, input.warehouseId, input.kind);
  const [order] = await db.insert(wmsOrders).values({
    workspaceId,
    warehouseId: input.warehouseId,
    kind: input.kind,
    number,
    status: 'draft',
    documentId: input.documentId ?? null,
    priority: input.priority,
    note: input.note,
    createdBy: actorId,
  }).returning();

  await db.insert(wmsOrderLines).values(input.lines.map((l, idx) => ({
    workspaceId,
    orderId: order!.id,
    sortOrder: idx,
    productId: l.productId,
    plannedQty: Number(l.plannedQty).toFixed(3),
    binId: l.binId ?? null,
    batchNumber: l.batchNumber ?? null,
    serialNumber: l.serialNumber ?? null,
    documentLineId: l.documentLineId ?? null,
  })));

  await recordEvent(db, {
    workspaceId,
    type: 'wms_order.created',
    entity: 'wms_order',
    recordId: order!.id,
    actorId,
    payload: { warehouseId: order!.warehouseId, kind: order!.kind },
  });
  return getWmsOrder(db, workspaceId, order!.id);
}

export async function updateWmsOrder(db: Db, workspaceId: string, id: string, patch: WmsOrderUpdateInput, actorId: string) {
  const [order] = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)))
    .limit(1);
  if (!order) throw new DomainError(404, 'not_found', 'WMS order not found');
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new DomainError(409, 'wms_order_not_editable', 'Completed or cancelled order cannot be edited');
  }
  if ((patch.lines !== undefined || patch.number !== undefined) && order.status !== 'draft') {
    throw new DomainError(409, 'wms_order_not_editable', 'Lines and number can only be edited in draft status');
  }

  if (patch.lines !== undefined) {
    await assertProductsInWorkspace(db, workspaceId, patch.lines.map(l => l.productId));
    await assertBinsInWarehouse(db, workspaceId, order.warehouseId, patch.lines.map(l => l.binId));
    await db.delete(wmsOrderLines).where(and(eq(wmsOrderLines.workspaceId, workspaceId), eq(wmsOrderLines.orderId, id)));
    await db.insert(wmsOrderLines).values(patch.lines.map((l, idx) => ({
      workspaceId,
      orderId: id,
      sortOrder: idx,
      productId: l.productId,
      plannedQty: Number(l.plannedQty).toFixed(3),
      binId: l.binId ?? null,
      batchNumber: l.batchNumber ?? null,
      serialNumber: l.serialNumber ?? null,
      documentLineId: l.documentLineId ?? null,
    })));
  }

  const upd: Partial<typeof wmsOrders.$inferInsert> = { updatedAt: new Date() };
  if (patch.number !== undefined) upd.number = patch.number;
  if (patch.priority !== undefined) upd.priority = patch.priority;
  if (patch.note !== undefined) upd.note = patch.note;
  await db.update(wmsOrders).set(upd).where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)));

  await recordEvent(db, { workspaceId, type: 'wms_order.updated', entity: 'wms_order', recordId: id, actorId, payload: { warehouseId: order.warehouseId } });
  return getWmsOrder(db, workspaceId, id);
}

export async function completeWmsOrder(db: Db, workspaceId: string, id: string, actorId: string) {
  const [order] = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)))
    .limit(1);
  if (!order) throw new DomainError(404, 'not_found', 'WMS order not found');
  if (order.status === 'cancelled') throw new DomainError(409, 'wms_order_invalid_status', 'Cancelled order cannot be completed');
  if (order.status === 'completed') return getWmsOrder(db, workspaceId, id);

  const tasks = await db.select({ id: wmsTasks.id, status: wmsTasks.status }).from(wmsTasks)
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderId, id), ne(wmsTasks.status, 'cancelled')));
  if (tasks.some(t => t.status !== 'done')) {
    throw new DomainError(409, 'wms_order_has_open_tasks', 'Complete or cancel all open tasks before completing the order');
  }
  if (!tasks.length) {
    // Прямое завершение ордера без генерации заданий: факт приравнивается к плану, если ещё 0
    await db.update(wmsOrderLines)
      .set({ factQty: sql`case when ${wmsOrderLines.factQty} = 0 then ${wmsOrderLines.plannedQty} else ${wmsOrderLines.factQty} end`, updatedAt: new Date() })
      .where(and(eq(wmsOrderLines.workspaceId, workspaceId), eq(wmsOrderLines.orderId, id)));
  }

  await db.update(wmsOrders).set({ status: 'completed', completedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)));
  if (order.waveId) await recalcWaveStatus(db, workspaceId, order.waveId);

  await recordEvent(db, { workspaceId, type: 'wms_order.completed', entity: 'wms_order', recordId: id, actorId, payload: { warehouseId: order.warehouseId } });
  return getWmsOrder(db, workspaceId, id);
}

export async function cancelWmsOrder(db: Db, workspaceId: string, id: string, actorId: string) {
  const [order] = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)))
    .limit(1);
  if (!order) throw new DomainError(404, 'not_found', 'WMS order not found');
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new DomainError(409, 'wms_order_invalid_status', 'Cannot cancel completed or already cancelled order');
  }

  await db.update(wmsTasks).set({ status: 'cancelled', updatedAt: new Date() })
    .where(and(eq(wmsTasks.workspaceId, workspaceId), eq(wmsTasks.orderId, id), inArray(wmsTasks.status, ['pending', 'assigned', 'in_progress'])));

  const prevWaveId = order.waveId;
  await db.update(wmsOrders).set({ status: 'cancelled', waveId: null, updatedAt: new Date() })
    .where(and(eq(wmsOrders.workspaceId, workspaceId), eq(wmsOrders.id, id)));
  if (prevWaveId) await recalcWaveStatus(db, workspaceId, prevWaveId);

  await recordEvent(db, { workspaceId, type: 'wms_order.cancelled', entity: 'wms_order', recordId: id, actorId, payload: { warehouseId: order.warehouseId } });
  return getWmsOrder(db, workspaceId, id);
}
