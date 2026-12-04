/* Пооперационный учёт заказа на производство (Job Card, задача 1388), раздел docs/architecture/production-stages.md.

   На каждой операции заказа (production_operations) можно:
   - списать материалы, закреплённые за этапом операции (production_operation_materials);
   - зафиксировать выпуск полуфабриката или продукции прямо на операции (production_operation_outputs);
   - передать операцию на сторону: создать заказ переработчику (заказ поставщику с видом операции
     «Переработка») и запомнить его в production_operations.subcontract_order_id.

   Материалы операции берутся из состава заказа того же этапа и той же позиции. Склад двигает проведение
   выпуска (как и раньше), здесь фиксируется факт расхода — из него считается НЗП по этапам и операциям:
   списанные материалы минус себестоимость выпущенного полуфабриката. Суммы видны ролям с доступом
   к себестоимости (maskOperationJobs). */
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { dec, div, fmt, mul } from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { createDocument } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { FINAL_STAGE, loadStageDefs } from './production-stages';
import { documents, manufacturedItems, members, operationRates, productionComponents, productionOperationMaterials, productionOperationOutputs, productionOperations, products } from './schema';
import { loadAvgCosts } from './stock';

/** Материал операции: норма состава, списано и осталось */
export interface JobMaterialRow {
  componentId: string;
  productId: string;
  productName: string;
  unitCode: string;
  /** По составу заказа */
  plannedQty: string;
  /** Уже списано на операцию */
  issuedQty: string;
  /** Стоимость списанного (null — нет доступа к себестоимости) */
  issuedCost: string | null;
  /** Осталось списать */
  leftQty: string;
}

/** Выпуск операции: что и сколько уже сделано */
export interface JobOutputRow {
  itemId: string;
  itemName: string;
  productId: string | null;
  qty: string;
  cost: string | null;
}

/** Операция заказа с пооперационным учётом */
export interface OperationJob {
  operationId: string;
  /** Название операции: операция каталога или строка работ */
  operationName: string;
  itemId: string;
  itemName: string;
  stageId: string | null;
  stageName: string;
  memberId: string;
  memberName: string;
  workCenterId: string | null;
  /** Назначено и выполнено по нарядам */
  plannedQty: string;
  doneQty: string;
  /** Стоимость списанных материалов */
  issuedCost: string | null;
  /** Выпущено на операции (всего единиц и себестоимость) */
  outputQty: string;
  outputCost: string | null;
  /** НЗП операции: материалы минус выпуск */
  wipCost: string | null;
  materials: JobMaterialRow[];
  outputs: JobOutputRow[];
  /** Заказ переработчику, созданный из операции */
  subcontractOrderId: string | null;
  subcontractNumber: string | null;
}

/** НЗП этапа: списанные материалы, выпуск и остаток */
export interface OperationStageWip {
  stageId: string | null;
  stageName: string;
  sortOrder: number;
  issuedCost: string | null;
  outputQty: string;
  outputCost: string | null;
  wipCost: string | null;
  operations: { operationId: string; operationName: string; issuedCost: string | null; wipCost: string | null }[];
}

/** Пооперационный учёт заказа: операции, НЗП по этапам и итоги */
export interface OperationJobs {
  orderId: string;
  orderNumber: string | null;
  operations: OperationJob[];
  stages: OperationStageWip[];
  total: { issuedCost: string | null; outputQty: string; outputCost: string | null; wipCost: string | null };
}

/** Состав заказа — основа пооперационного учёта */
async function loadOrderComponents(db: Db, orderId: string) {
  return db.select().from(productionComponents).where(eq(productionComponents.documentId, orderId)).orderBy(asc(productionComponents.sortOrder));
}

/** Материалы операции: строки состава той же позиции и того же этапа */
function materialsOf(components: (typeof productionComponents.$inferSelect)[], op: typeof productionOperations.$inferSelect) {
  return components.filter(c => (c.kind === 'material' || c.kind === 'semi') && c.productId && c.itemId === op.itemId && c.stageId === op.stageId);
}

/** Заказ на производство и его операция: чужая операция — 404 */
async function loadOperation(db: Db, orderId: string, operationId: string) {
  const [order] = await db.select({ id: documents.id, workspaceId: documents.workspaceId, type: documents.type, status: documents.status, number: documents.number }).from(documents).where(eq(documents.id, orderId)).limit(1);
  if (!order || order.type !== 'production_order') throw new DomainError(404, 'not_found', 'The production order does not exist');
  const [op] = await db.select().from(productionOperations).where(and(eq(productionOperations.workspaceId, order.workspaceId), eq(productionOperations.id, operationId), eq(productionOperations.documentId, orderId))).limit(1);
  if (!op) throw new DomainError(404, 'not_found', 'The operation of the production order does not exist');
  return { order, op };
}

/** Списание и выпуск ведутся по действующему заказу: черновик сначала проводится */
function assertOrderActive(status: string) {
  if (status !== 'posted') throw new DomainError(422, 'order_not_posted', 'Post the production order first: materials and output are recorded on an active order');
}

/** Пооперационный учёт заказа: операции, НЗП по этапам, итоги */
export async function operationJobs(db: Db, orderId: string): Promise<OperationJobs> {
  const [order] = await db.select({ id: documents.id, number: documents.number, type: documents.type, status: documents.status }).from(documents).where(eq(documents.id, orderId)).limit(1);
  if (!order || order.type !== 'production_order') throw new DomainError(404, 'not_found', 'The production order does not exist');
  const ops = await db.select().from(productionOperations).where(eq(productionOperations.documentId, orderId)).orderBy(asc(productionOperations.sortOrder), asc(productionOperations.createdAt));
  const components = await loadOrderComponents(db, orderId);
  const mats = await db.select().from(productionOperationMaterials).where(eq(productionOperationMaterials.documentId, orderId));
  const outs = await db.select().from(productionOperationOutputs).where(eq(productionOperationOutputs.documentId, orderId));
  const stageDefs = await loadStageDefs(db);
  const stageName = (id: string | null) => (id ? (stageDefs.get(id)?.name ?? '') : FINAL_STAGE.name);
  const stageSort = (id: string | null) => (id ? (stageDefs.get(id)?.sortOrder ?? 0) : FINAL_STAGE.sortOrder);

  const productIds = [...new Set([...components.map(c => c.productId).filter((x): x is string => !!x), ...ops.map(o => o.operationId).filter((x): x is string => !!x), ...outs.map(o => o.productId).filter((x): x is string => !!x)])];
  const prodRows = productIds.length ? await db.select({ id: products.id, name: products.name, unitCode: products.unitCode }).from(products).where(inArray(products.id, productIds)) : [];
  const prod = new Map(prodRows.map(p => [p.id, p]));
  const itemIds = [...new Set([...ops.map(o => o.itemId), ...outs.map(o => o.itemId)])];
  const itemRows = itemIds.length ? await db.select({ id: manufacturedItems.id, name: manufacturedItems.name, productId: manufacturedItems.productId }).from(manufacturedItems).where(inArray(manufacturedItems.id, itemIds)) : [];
  const item = new Map(itemRows.map(i => [i.id, i]));
  const memberIds = [...new Set(ops.map(o => o.memberId))];
  const memberRows = memberIds.length ? await db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, memberIds)) : [];
  const memberName = new Map(memberRows.map(m => [m.id, m.name]));
  const subcontractIds = ops.map(o => o.subcontractOrderId).filter((x): x is string => !!x);
  const subcontractRows = subcontractIds.length ? await db.select({ id: documents.id, number: documents.number }).from(documents).where(inArray(documents.id, subcontractIds)) : [];
  const subcontractNumber = new Map(subcontractRows.map(d => [d.id, d.number]));

  const operations: OperationJob[] = ops.map(op => {
    const own = materialsOf(components, op).map(c => {
      const issued = mats.find(m => m.operationId === op.id && m.componentId === c.id);
      const planned = dec(c.qty);
      const done = dec(issued?.qty);
      return {
        componentId: c.id,
        productId: c.productId!,
        productName: prod.get(c.productId!)?.name ?? '',
        unitCode: prod.get(c.productId!)?.unitCode ?? '796',
        plannedQty: fmt(planned, 3),
        issuedQty: fmt(done, 3),
        issuedCost: fmt(dec(issued?.cost), 4),
        leftQty: fmt(planned > done ? planned - done : 0n, 3),
      };
    });
    const ownOuts = outs.filter(o => o.operationId === op.id);
    const issuedCost = own.reduce((s, m) => s + dec(m.issuedCost), 0n);
    const outputQty = ownOuts.reduce((s, o) => s + dec(o.qty), 0n);
    const outputCost = ownOuts.reduce((s, o) => s + dec(o.cost), 0n);
    return {
      operationId: op.id,
      operationName: op.operationId ? (prod.get(op.operationId)?.name ?? '') : (components.find(c => c.id === op.componentId)?.operation ?? ''),
      itemId: op.itemId,
      itemName: item.get(op.itemId)?.name ?? '',
      stageId: op.stageId,
      stageName: stageName(op.stageId),
      memberId: op.memberId,
      memberName: memberName.get(op.memberId) ?? '',
      workCenterId: op.workCenterId,
      plannedQty: fmt(dec(op.plannedQty), 3),
      doneQty: fmt(dec(op.doneQty), 3),
      issuedCost: fmt(issuedCost, 4),
      outputQty: fmt(outputQty, 3),
      outputCost: fmt(outputCost, 4),
      wipCost: fmt(issuedCost - outputCost, 4),
      materials: own,
      outputs: ownOuts.map(o => ({
        itemId: o.itemId,
        itemName: item.get(o.itemId)?.name ?? '',
        productId: o.productId,
        qty: fmt(dec(o.qty), 3),
        cost: fmt(dec(o.cost), 4),
      })),
      subcontractOrderId: op.subcontractOrderId,
      subcontractNumber: op.subcontractOrderId ? (subcontractNumber.get(op.subcontractOrderId) ?? null) : null,
    };
  });

  // НЗП по этапам: материалы и выпуск всех операций этапа
  const byStage = new Map<string, OperationStageWip>();
  for (const op of operations) {
    const key = op.stageId ?? '';
    const row = byStage.get(key) ?? { stageId: op.stageId, stageName: op.stageName, sortOrder: stageSort(op.stageId), issuedCost: '0.0000', outputQty: '0.000', outputCost: '0.0000', wipCost: '0.0000', operations: [] };
    row.issuedCost = fmt(dec(row.issuedCost) + dec(op.issuedCost), 4);
    row.outputQty = fmt(dec(row.outputQty) + dec(op.outputQty), 3);
    row.outputCost = fmt(dec(row.outputCost) + dec(op.outputCost), 4);
    row.wipCost = fmt(dec(row.issuedCost) - dec(row.outputCost), 4);
    row.operations.push({ operationId: op.operationId, operationName: op.operationName, issuedCost: op.issuedCost, wipCost: op.wipCost });
    byStage.set(key, row);
  }
  const stages = [...byStage.values()].sort((a, b) => a.sortOrder - b.sortOrder);
  const total = { issuedCost: fmt(operations.reduce((s, o) => s + dec(o.issuedCost), 0n), 4), outputQty: fmt(operations.reduce((s, o) => s + dec(o.outputQty), 0n), 3), outputCost: fmt(operations.reduce((s, o) => s + dec(o.outputCost), 0n), 4), wipCost: '0.0000' };
  total.wipCost = fmt(dec(total.issuedCost) - dec(total.outputCost), 4);
  return { orderId, orderNumber: order.number, operations, stages, total };
}

/** Суммы пооперационного учёта видят только роли с доступом к себестоимости */
export function maskOperationJobs(jobs: OperationJobs, seeCost: boolean): OperationJobs {
  const amount = (v: string | null) => (seeCost ? v : null);
  return {
    ...jobs,
    operations: jobs.operations.map(o => ({
      ...o,
      issuedCost: amount(o.issuedCost),
      outputCost: amount(o.outputCost),
      wipCost: amount(o.wipCost),
      materials: o.materials.map(m => ({ ...m, issuedCost: amount(m.issuedCost) })),
      outputs: o.outputs.map(x => ({ ...x, cost: amount(x.cost) })),
    })),
    stages: jobs.stages.map(s => ({ ...s, issuedCost: amount(s.issuedCost), outputCost: amount(s.outputCost), wipCost: amount(s.wipCost), operations: s.operations.map(o => ({ ...o, issuedCost: amount(o.issuedCost), wipCost: amount(o.wipCost) })) })),
    total: { issuedCost: amount(jobs.total.issuedCost), outputCost: amount(jobs.total.outputCost), wipCost: amount(jobs.total.wipCost), outputQty: jobs.total.outputQty },
  };
}

export interface OperationIssueInput {
  date?: string;
  /** Списание по строкам состава */
  lines: { componentId: string; qty: string }[];
}

/** Списание материалов на операцию: количество и стоимость по средней склада */
export async function issueOperationMaterials(db: Db, ctx: DocCtx, orderId: string, operationId: string, input: OperationIssueInput): Promise<OperationJobs> {
  const { order, op } = await loadOperation(db, orderId, operationId);
  assertOrderActive(order.status);
  if (!input.lines.length) throw new DomainError(422, 'no_lines', 'Add at least one material line to issue');
  const components = await loadOrderComponents(db, orderId);
  const allowed = new Map(materialsOf(components, op).map(c => [c.id, c]));
  const existing = await db.select().from(productionOperationMaterials).where(and(eq(productionOperationMaterials.documentId, orderId), eq(productionOperationMaterials.operationId, operationId)));
  const issuedOf = new Map(existing.map(m => [m.componentId, m]));
  const productIds = [...new Set(input.lines.map(l => allowed.get(l.componentId)?.productId).filter((x): x is string => !!x))];
  const avg = await loadAvgCosts(db, productIds);
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  for (const line of input.lines) {
    const comp = allowed.get(line.componentId);
    if (!comp) throw new DomainError(422, 'operation_material_mismatch', 'The material does not belong to the stage of this operation');
    const qty = dec(line.qty);
    if (qty <= 0n) throw new DomainError(422, 'invalid_quantity', 'The quantity must be greater than zero');
    const done = dec(issuedOf.get(line.componentId)?.qty);
    if (done + qty > dec(comp.qty)) throw new DomainError(422, 'operation_material_excess', 'The issued quantity exceeds the composition norm of the operation');
    const cost = mul(qty, dec(avg.get(comp.productId!) ?? '0'));
    const nextQty = done + qty;
    const nextCost = dec(issuedOf.get(line.componentId)?.cost) + cost;
    await db
      .insert(productionOperationMaterials)
      .values({ workspaceId: ctx.workspaceId, documentId: orderId, operationId, componentId: comp.id, productId: comp.productId!, qty: fmt(nextQty, 3), cost: fmt(nextCost, 4), date, createdBy: ctx.memberId })
      .onConflictDoUpdate({
        target: [productionOperationMaterials.workspaceId, productionOperationMaterials.operationId, productionOperationMaterials.componentId],
        set: { qty: fmt(nextQty, 3), cost: fmt(nextCost, 4), date, updatedAt: new Date() },
      });
  }
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'production_operation.materials_issued', entity: 'production_operation', recordId: operationId, actorId: ctx.memberId, payload: { orderId, lines: input.lines.length } });
  return operationJobs(db, orderId);
}

export interface OperationOutputInput {
  /** Что выпустили: полуфабрикат состава или продукция заказа */
  itemId: string;
  qty: string;
  date?: string;
}

/** Выпуск полуфабриката (или продукции на финальной операции) на операции */
export async function produceOperationOutput(db: Db, ctx: DocCtx, orderId: string, operationId: string, input: OperationOutputInput): Promise<OperationJobs> {
  const { order, op } = await loadOperation(db, orderId, operationId);
  assertOrderActive(order.status);
  const [item] = await db.select({ id: manufacturedItems.id, name: manufacturedItems.name, productId: manufacturedItems.productId, kind: manufacturedItems.kind }).from(manufacturedItems).where(eq(manufacturedItems.id, input.itemId)).limit(1);
  if (!item) throw new DomainError(422, 'invalid_reference', 'The product does not exist');
  // выпускать на операции можно продукцию самого заказа или полуфабрикат
  if (item.id !== op.itemId && item.kind !== 'semi') throw new DomainError(422, 'operation_output_item_invalid', 'The operation can produce the goods of the order or a semi-finished product');
  const qty = dec(input.qty);
  if (qty <= 0n) throw new DomainError(422, 'invalid_quantity', 'The quantity must be greater than zero');
  const existing = await db.select().from(productionOperationOutputs).where(and(eq(productionOperationOutputs.documentId, orderId), eq(productionOperationOutputs.operationId, operationId)));
  const done = existing.reduce((s, o) => s + dec(o.qty), 0n);
  if (done + qty > dec(op.plannedQty)) throw new DomainError(422, 'operation_output_excess', 'The output exceeds the quantity assigned to the operation');
  // себестоимость выпуска: материалы операции в расчёте на единицу назначенного количества
  const mats = await db.select().from(productionOperationMaterials).where(and(eq(productionOperationMaterials.documentId, orderId), eq(productionOperationMaterials.operationId, operationId)));
  const issuedCost = mats.reduce((s, m) => s + dec(m.cost), 0n);
  const unit = dec(op.plannedQty) > 0n ? div(issuedCost, dec(op.plannedQty)) : 0n;
  const cost = mul(qty, unit);
  const same = existing.find(o => o.itemId === item.id);
  const nextQty = dec(same?.qty) + qty;
  const nextCost = dec(same?.cost) + cost;
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  await db
    .insert(productionOperationOutputs)
    .values({ workspaceId: ctx.workspaceId, documentId: orderId, operationId, itemId: item.id, productId: item.productId, qty: fmt(nextQty, 3), cost: fmt(nextCost, 4), date, createdBy: ctx.memberId })
    .onConflictDoUpdate({ target: [productionOperationOutputs.workspaceId, productionOperationOutputs.operationId, productionOperationOutputs.itemId], set: { qty: fmt(nextQty, 3), cost: fmt(nextCost, 4), date, updatedAt: new Date() } });
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'production_operation.output', entity: 'production_operation', recordId: operationId, actorId: ctx.memberId, payload: { orderId, itemId: item.id, qty: fmt(qty, 3) } });
  return operationJobs(db, orderId);
}

export interface OperationSubcontractInput {
  date?: string;
  /** Переработчик (поставщик услуг) */
  supplierId?: string | null;
  comment?: string;
}

/** Передача операции на сторону: заказ переработчику на её материалы и работу */
export async function createOperationSubcontract(db: Db, ctx: DocCtx, orderId: string, operationId: string, input: OperationSubcontractInput = {}): Promise<{ id: string; number: string | null }> {
  const { order, op } = await loadOperation(db, orderId, operationId);
  if (op.subcontractOrderId) throw new DomainError(409, 'operation_already_subcontracted', 'The operation is already sent to a subcontractor');
  const [doc] = await db.select({ warehouseId: documents.warehouseId, organizationId: documents.organizationId }).from(documents).where(eq(documents.id, orderId)).limit(1);
  const date = input.date ?? new Date().toISOString().slice(0, 10);
  const components = await loadOrderComponents(db, orderId);
  const mats = await db.select().from(productionOperationMaterials).where(and(eq(productionOperationMaterials.documentId, orderId), eq(productionOperationMaterials.operationId, operationId)));
  const issuedOf = new Map(mats.map(m => [m.componentId, dec(m.qty)]));
  const prodIds = materialsOf(components, op).map(c => c.productId!).filter(Boolean);
  const prodRows = prodIds.length ? await db.select({ id: products.id, name: products.name, unitCode: products.unitCode }).from(products).where(inArray(products.id, prodIds)) : [];
  const byProduct = new Map(prodRows.map(p => [p.id, p]));
  const lines: { productId: string; name: string; unitCode: string; qty: string; price: string; discountPct: string; vatRate: 'none' }[] = [];
  for (const c of materialsOf(components, op)) {
    const left = dec(c.qty) - (issuedOf.get(c.id) ?? 0n);
    if (left <= 0n) continue;
    const p = byProduct.get(c.productId!);
    lines.push({ productId: c.productId!, name: p?.name ?? '', unitCode: p?.unitCode ?? '796', qty: fmt(left, 3), price: '0', discountPct: '0', vatRate: 'none' });
  }
  // работа операции: её товар-операция с последней действующей расценкой
  if (op.operationId) {
    const [opProduct] = await db.select({ id: products.id, name: products.name, unitCode: products.unitCode }).from(products).where(eq(products.id, op.operationId)).limit(1);
    const [rate] = await db.select({ rate: operationRates.rate }).from(operationRates).where(and(eq(operationRates.productId, op.operationId), eq(operationRates.workspaceId, ctx.workspaceId))).orderBy(desc(operationRates.validFrom)).limit(1);
    if (opProduct) lines.push({ productId: opProduct.id, name: opProduct.name, unitCode: opProduct.unitCode, qty: fmt(dec(op.plannedQty), 3), price: rate?.rate ?? '0', discountPct: '0', vatRate: 'none' });
  }
  if (!lines.length) throw new DomainError(422, 'nothing_to_create', 'The operation has no materials left and no work to subcontract');
  const id = await createDocument(db, ctx, {
    type: 'supplier_order',
    operation: 'processing',
    counterpartyId: input.supplierId ?? null,
    organizationId: doc?.organizationId ?? null,
    warehouseId: doc?.warehouseId ?? null,
    date,
    comment: input.comment?.trim() || `Subcontract: ${order.number ?? ''} · ${op.plannedQty}`.trim(),
    basedOnId: orderId,
    lines,
  });
  await db.update(productionOperations).set({ subcontractOrderId: id }).where(eq(productionOperations.id, operationId));
  const [created] = await db.select({ id: documents.id, number: documents.number }).from(documents).where(eq(documents.id, id)).limit(1);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'production_operation.subcontracted', entity: 'production_operation', recordId: operationId, actorId: ctx.memberId, payload: { orderId, documentId: id } });
  return { id, number: created?.number ?? null };
}
