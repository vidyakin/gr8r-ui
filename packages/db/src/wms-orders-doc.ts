/* Связь ордерной схемы WMS с учётными документами: создание ордера по документу и черновика документа по ордеру. */
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { WmsOrderFromDocumentInput, WmsOrderKind, WmsOrderToDocumentInput } from '@erp/shared';
import type { Db } from './client';
import { createDocument, type DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { documentLines, documents, products, wmsOrderLines, wmsOrders } from './schema';
import { assertWmsWarehouse, nextOrderNumber } from './wms-orders-helpers';
import { getWmsOrder } from './wms-orders';
import { generateWmsOrderTasks } from './wms-orders-gen';

const INBOUND_DOC_TYPES = new Set(['receipt', 'supplier_order', 'stock_posting', 'opening_stock', 'customer_return', 'production']);
const OUTBOUND_DOC_TYPES = new Set(['realization', 'customer_order', 'write_off', 'supplier_return']);

function resolveOrderKind(doc: { type: string; targetWarehouseId: string | null }, warehouseId: string, requested?: WmsOrderKind): WmsOrderKind {
  if (requested) return requested;
  if (INBOUND_DOC_TYPES.has(doc.type)) return 'inbound';
  if (OUTBOUND_DOC_TYPES.has(doc.type)) return 'outbound';
  if (doc.type === 'stock_transfer') return doc.targetWarehouseId === warehouseId ? 'inbound' : 'outbound';
  throw new DomainError(422, 'invalid_document_type', 'This document type cannot generate a WMS order');
}

export async function createWmsOrderFromDocument(
  db: Db,
  workspaceId: string,
  input: WmsOrderFromDocumentInput,
  actorId: string,
) {
  const [doc] = await db.select().from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, input.documentId)))
    .limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Document not found');

  const warehouseId = input.warehouseId ?? doc.warehouseId;
  if (!warehouseId) throw new DomainError(422, 'wms_warehouse_required', 'Specify warehouseId or select a warehouse on the document');
  await assertWmsWarehouse(db, workspaceId, warehouseId);

  const kind = resolveOrderKind(doc, warehouseId, input.kind);

  const docLines = await db.select({
    line: documentLines,
    productKind: products.kind,
  }).from(documentLines)
    .innerJoin(products, and(eq(products.workspaceId, documentLines.workspaceId), eq(products.id, documentLines.productId)))
    .where(and(eq(documentLines.workspaceId, workspaceId), eq(documentLines.documentId, doc.id)))
    .orderBy(asc(documentLines.sortOrder));

  const stockLines = docLines.filter(r => r.productKind === 'goods' && Number(r.line.qty) > 0);
  if (!stockLines.length) {
    throw new DomainError(422, 'wms_order_empty_lines', 'Document has no stockable goods lines');
  }

  const number = await nextOrderNumber(db, workspaceId, warehouseId, kind);
  const [order] = await db.insert(wmsOrders).values({
    workspaceId,
    warehouseId,
    kind,
    number,
    status: 'draft',
    documentId: doc.id,
    priority: input.priority,
    note: input.note || doc.comment || '',
    createdBy: actorId,
  }).returning();

  const isInboundTransfer = doc.type === 'stock_transfer' && doc.targetWarehouseId === warehouseId && kind === 'inbound';
  await db.insert(wmsOrderLines).values(stockLines.map((r, idx) => ({
    workspaceId,
    orderId: order!.id,
    sortOrder: idx,
    productId: r.line.productId,
    plannedQty: r.line.qty,
    binId: isInboundTransfer ? r.line.toBinId : r.line.binId,
    batchNumber: r.line.batchNumber ?? null,
    documentLineId: r.line.id,
  })));

  await recordEvent(db, {
    workspaceId,
    type: 'wms_order.created',
    entity: 'wms_order',
    recordId: order!.id,
    actorId,
    payload: { warehouseId, kind, documentId: doc.id },
  });

  if (input.autoGenerateTasks) {
    await generateWmsOrderTasks(db, workspaceId, order!.id, actorId);
  }
  return getWmsOrder(db, workspaceId, order!.id);
}

export async function createDocumentFromWmsOrder(
  db: Db,
  ctx: DocCtx,
  orderId: string,
  input: WmsOrderToDocumentInput = {},
) {
  const [order] = await db.select().from(wmsOrders)
    .where(and(eq(wmsOrders.workspaceId, ctx.workspaceId), eq(wmsOrders.id, orderId)))
    .limit(1);
  if (!order) throw new DomainError(404, 'not_found', 'WMS order not found');
  if (order.documentId) throw new DomainError(409, 'wms_order_already_has_document', 'WMS order is already linked to an accounting document');
  if (order.status === 'cancelled') throw new DomainError(409, 'wms_order_invalid_status', 'Cannot create document from a cancelled order');

  const lines = await db.select().from(wmsOrderLines)
    .where(and(eq(wmsOrderLines.workspaceId, ctx.workspaceId), eq(wmsOrderLines.orderId, orderId)))
    .orderBy(asc(wmsOrderLines.sortOrder));
  if (!lines.length) throw new DomainError(422, 'wms_order_empty_lines', 'Order has no lines');

  const docType = input.type ?? (order.kind === 'inbound' ? 'receipt' : 'realization');
  if (order.kind === 'inbound' && docType !== 'receipt' && docType !== 'stock_posting') {
    throw new DomainError(422, 'invalid_document_type', 'Inbound WMS order can create receipt or stock_posting');
  }
  if (order.kind === 'outbound' && docType !== 'realization' && docType !== 'write_off') {
    throw new DomainError(422, 'invalid_document_type', 'Outbound WMS order can create realization or write_off');
  }

  const productRows = await db.select({
    id: products.id,
    price: products.price,
    purchasePrice: products.purchasePrice,
  }).from(products)
    .where(and(eq(products.workspaceId, ctx.workspaceId), inArray(products.id, [...new Set(lines.map(l => l.productId))])));
  const prodMap = new Map(productRows.map(p => [p.id, p]));

  const docLines = lines
    .map(l => {
      const qtyNum = Number(l.factQty) > 0 ? Number(l.factQty) : Number(l.plannedQty);
      if (qtyNum <= 0) return null;
      const p = prodMap.get(l.productId);
      const price = docType === 'receipt' ? (p?.purchasePrice ?? '0') : docType === 'realization' ? (p?.price ?? '0') : '0';
      return {
        productId: l.productId,
        qty: qtyNum.toFixed(3),
        price,
        binId: l.binId,
        batchNumber: l.batchNumber,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (!docLines.length) throw new DomainError(422, 'wms_order_empty_lines', 'Order has no lines with positive quantity');

  const docId = await createDocument(db, ctx, {
    type: docType,
    organizationId: input.organizationId,
    counterpartyId: docType === 'receipt' || docType === 'realization' ? (input.counterpartyId ?? null) : null,
    warehouseId: order.warehouseId,
    date: input.date,
    comment: input.comment ?? `WMS ${order.number}${order.note ? `: ${order.note}` : ''}`,
    lines: docLines,
  });

  await db.update(wmsOrders).set({ documentId: docId, updatedAt: new Date() })
    .where(and(eq(wmsOrders.workspaceId, ctx.workspaceId), eq(wmsOrders.id, orderId)));

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'wms_order.updated',
    entity: 'wms_order',
    recordId: orderId,
    actorId: ctx.memberId,
    payload: { warehouseId: order.warehouseId, documentId: docId },
  });

  return { order: await getWmsOrder(db, ctx.workspaceId, orderId), documentId: docId };
}
