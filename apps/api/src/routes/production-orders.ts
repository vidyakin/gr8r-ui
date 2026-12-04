/* Заказы на производство и выпуск продукции: журнал заказов, карточка, снимок спецификации, создание выпуска
   (по заказу на производство или прямо из заказа покупателя) и состояние заказа. Чтение — любой участник,
   заказы и выпуски — member и выше. Правила — packages/db/src/production.ts. */
import { zValidator } from '@hono/zod-validator';
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  canSeeCost,
  changeDocumentState,
  createOperationSubcontract,
  createProductionFromCustomerOrder,
  createProductionFromOrder,
  createProductionOrder,
  createProductionOrderFromCustomerOrder,
  createSemiOrders,
  createTransferFromOrder,
  createSupplierOrdersForOrder,
  deleteDocument,
  documentDetail,
  fillOrderFromBom,
  issueOperationMaterials,
  listProductionOrders,
  maskOperationJobs,
  maskProductionDetail,
  manufacturedItems,
  materialRows,
  operationJobs,
  produceOperationOutput,
  productManufacturing,
  productionDetail,
  scheduleProductionOrder,
  setMaterialReservation,
  updateProductionAccounting,
  updateProductionOrder,
} from '@erp/db';
import {
  documentStateChange,
  idParam,
  materialReservationUpdate,
  operationMaterialIssue,
  operationOutputIssue,
  operationSubcontractCreate,
  productionAccountingUpdate,
  productionCreate,
  productionFromCustomerOrder,
  productionOrderCreate,
  productionOrderFromCustomerOrder,
  productionOrderQuery,
  productionOrderUpdate,
  productManufacturingSet,
  scheduleOrderInput,
  semiOrdersCreate,
  supplierOrdersCreate,
} from '@erp/shared';
import { ctxOf, validationHook, type Ctx } from '../crud';
import { AppError } from '../errors';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');
const docCtx = (ctx: Ctx) => ({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role });
/** Параметры строки материала заказа: заказ и строка состава */
const materialParam = z.object({ id: idParam.shape.id, componentId: idParam.shape.id });
/** Параметры операции заказа: заказ и назначение операции */
const operationParam = z.object({ id: idParam.shape.id, opId: idParam.shape.id });

/** Карточка заказа или выпуска: документ + производственные данные */
async function detail(ctx: Ctx, id: string) {
  const doc = await documentDetail(ctx.db, id);
  const prod = maskProductionDetail(await productionDetail(ctx.db, id), ctx.role);
  return {
    ...doc,
    workCenter: prod.workCenter,
    finalWorkCenter: prod.finalWorkCenter,
    plannedStart: prod.plannedStart,
    plannedEnd: prod.plannedEnd,
    parentDocumentId: prod.parentDocumentId,
    processingOrderId: prod.processingOrderId,
    wasteValuation: prod.wasteValuation,
    materialMode: prod.materialMode,
    wasteWarehouseId: prod.wasteWarehouseId,
    defectWarehouseId: prod.defectWarehouseId,
    items: prod.items,
    components: prod.components,
    outputs: prod.outputs,
  };
}

export const productionOrderRoutes = new Hono<AppEnv>()
  // способ пополнения товара и спецификация по умолчанию (путь конкретный — раньше /:id)
  .get('/product-settings', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await ctx.db.select().from(productManufacturing) });
  })
  .post('/product-settings', write, zValidator('json', productManufacturingSet, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    // спецификация по умолчанию — сборка этого же товара: спецификация разборки товар не выпускает, а чужая — выпускает другой товар
    if (body.defaultItemId) {
      const [item] = await ctx.db.select({ mode: manufacturedItems.mode, productId: manufacturedItems.productId }).from(manufacturedItems).where(eq(manufacturedItems.id, body.defaultItemId)).limit(1);
      if (!item) throw new AppError(422, 'invalid_reference', 'The specification does not exist');
      if (item.mode !== 'assembly') throw new AppError(422, 'not_assembly', 'A disassembly specification does not produce the product: choose an assembly specification');
      if (item.productId !== body.productId) throw new AppError(422, 'invalid_reference', 'The specification produces another product');
    }
    const [row] = await ctx.db
      .insert(productManufacturing)
      .values({ workspaceId: ctx.workspaceId, productId: body.productId, replenishment: body.replenishment, defaultItemId: body.defaultItemId ?? null })
      .onConflictDoUpdate({ target: [productManufacturing.workspaceId, productManufacturing.productId], set: { replenishment: body.replenishment, defaultItemId: body.defaultItemId ?? null, updatedAt: new Date() } })
      .returning();
    return c.json(row!, 201);
  })
  // журнал заказов на производство: состояние и плановые сроки
  .get('/', zValidator('query', productionOrderQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const q = c.req.valid('query');
    const list = await listProductionOrders(ctx.db, ctx.workspaceId, { state: q.state, from: q.from, to: q.to, q: q.q, limit: q.limit, offset: q.offset });
    return c.json({ ...list, limit: q.limit, offset: q.offset });
  })
  // карточка заказа или выпуска
  .get('/:id', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await detail(ctx, c.req.valid('param').id));
  })
  .post('/', write, zValidator('json', productionOrderCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const id = await createProductionOrder(ctx.db, docCtx(ctx), {
      ...(body.id ? { id: body.id } : {}),
      operation: body.operation,
      workCenterId: body.workCenterId,
      finalWorkCenterId: body.finalWorkCenterId,
      warehouseId: body.warehouseId,
      targetWarehouseId: body.targetWarehouseId,
      date: body.date,
      plannedStart: body.plannedStart,
      plannedEnd: body.plannedEnd,
      comment: body.comment,
      parentDocumentId: body.parentDocumentId,
      processingOrderId: body.processingOrderId ?? null,
      wasteValuation: body.wasteValuation,
      wasteWarehouseId: body.wasteWarehouseId,
      defectWarehouseId: body.defectWarehouseId,
      items: body.items.map(i => ({ itemId: i.itemId, qty: i.qty, customerOrderLineId: i.customerOrderLineId, params: i.params })),
    });
    return c.json(await detail(ctx, id), 201);
  })
  .patch('/:id', write, zValidator('param', idParam, validationHook), zValidator('json', productionOrderUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    await updateProductionOrder(ctx.db, docCtx(ctx), c.req.valid('param').id, {
      operation: body.operation,
      workCenterId: body.workCenterId,
      finalWorkCenterId: body.finalWorkCenterId,
      warehouseId: body.warehouseId,
      targetWarehouseId: body.targetWarehouseId,
      date: body.date,
      plannedStart: body.plannedStart,
      plannedEnd: body.plannedEnd,
      comment: body.comment,
      parentDocumentId: body.parentDocumentId,
      wasteValuation: body.wasteValuation,
      wasteWarehouseId: body.wasteWarehouseId,
      defectWarehouseId: body.defectWarehouseId,
      items: body.items?.map(i => ({ itemId: i.itemId, qty: i.qty, customerOrderLineId: i.customerOrderLineId, params: i.params })),
    });
    return c.json(await detail(ctx, c.req.valid('param').id));
  })
  .delete('/:id', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const doc = await documentDetail(ctx.db, id);
    if (doc.type !== 'production_order') throw new AppError(422, 'invalid_type', 'This is not a production order');
    await deleteDocument(ctx.db, docCtx(ctx), id);
    return c.json({ id, deleted: true as const });
  })
  // снимок спецификации в заказ
  .post('/:id/fill-from-bom', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    await fillOrderFromBom(ctx.db, docCtx(ctx), c.req.valid('param').id);
    return c.json(await detail(ctx, c.req.valid('param').id));
  })
  // отходы и брак черновика: оценка и склады в шапке, вкладка «Отходы», брак по позициям выпуска
  .patch('/:id/accounting', write, zValidator('param', idParam, validationHook), zValidator('json', productionAccountingUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const body = c.req.valid('json');
    await updateProductionAccounting(ctx.db, docCtx(ctx), id, { ...body, defects: body.defects?.map(d => ({ ...d, defectMode: d.defectMode ?? null })), waste: body.waste?.map(w => ({ ...w, price: w.price ?? null })) }, { canSetPrice: canSeeCost(ctx.role) });
    return c.json(await detail(ctx, id));
  })
  // обеспечение материалов заказа: покрытие по строкам состава и расшифровки (резервы, размещение, к поступлению)
  .get('/:id/materials', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await documentDetail(ctx.db, id); // чужой заказ — 404
    const items = await materialRows(ctx.db, id);
    return c.json({ items });
  })
  // правка резерва строки материала: сколько в резерв и на каком складе
  .patch('/:id/materials/:componentId/reservation', write, zValidator('param', materialParam, validationHook), zValidator('json', materialReservationUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, componentId } = c.req.valid('param');
    const body = c.req.valid('json');
    await documentDetail(ctx.db, id); // чужой заказ — 404
    await setMaterialReservation(ctx.db, ctx.workspaceId, id, componentId, { qty: body.qty, warehouseId: body.warehouseId });
    return c.json({ items: await materialRows(ctx.db, id) });
  })
  // пооперационный учёт заказа (Job Card, задача 1388): операции, списанные материалы, выпуск и НЗП по этапам
  .get('/:id/operation-jobs', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(maskOperationJobs(await operationJobs(ctx.db, c.req.valid('param').id), canSeeCost(ctx.role)));
  })
  // списание материалов на операцию: строки состава её этапа
  .post('/:id/operations/:opId/materials', write, zValidator('param', operationParam, validationHook), zValidator('json', operationMaterialIssue, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, opId } = c.req.valid('param');
    const body = c.req.valid('json');
    const jobs = await issueOperationMaterials(ctx.db, docCtx(ctx), id, opId, { date: body.date, lines: body.lines });
    return c.json(maskOperationJobs(jobs, canSeeCost(ctx.role)));
  })
  // выпуск полуфабриката (или продукции) прямо на операции
  .post('/:id/operations/:opId/output', write, zValidator('param', operationParam, validationHook), zValidator('json', operationOutputIssue, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, opId } = c.req.valid('param');
    const body = c.req.valid('json');
    const jobs = await produceOperationOutput(ctx.db, docCtx(ctx), id, opId, { itemId: body.itemId, qty: body.qty, date: body.date });
    return c.json(maskOperationJobs(jobs, canSeeCost(ctx.role)));
  })
  // передача операции на сторону: заказ переработчику на её материалы и работу
  .post('/:id/operations/:opId/subcontract', write, zValidator('param', operationParam, validationHook), zValidator('json', operationSubcontractCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, opId } = c.req.valid('param');
    const body = c.req.valid('json');
    const created = await createOperationSubcontract(ctx.db, docCtx(ctx), id, opId, { date: body.date, supplierId: body.supplierId ?? null, comment: body.comment });
    return c.json({ ...created, jobs: maskOperationJobs(await operationJobs(ctx.db, id), canSeeCost(ctx.role)) }, 201);
  })
  // дочерние заказы на полуфабрикаты по дефициту
  .post('/:id/semi-orders', write, zValidator('param', idParam, validationHook), zValidator('json', semiOrdersCreate, validationHook), async c => {    const ctx = ctxOf(c);
    const res = await createSemiOrders(ctx.db, docCtx(ctx), c.req.valid('param').id, { date: c.req.valid('json').date });
    return c.json(res, 201);
  })
  // перемещение материалов на склад-цех участка: недостающие материалы состава, строки ссылаются на строки состава
  .post('/:id/transfer', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = await createTransferFromOrder(ctx.db, docCtx(ctx), c.req.valid('param').id);
    return c.json({ id }, 201);
  })
  // заказы поставщику по не обеспеченным материалам (размещение)
  .post('/:id/supplier-orders', write, zValidator('param', idParam, validationHook), zValidator('json', supplierOrdersCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const res = await createSupplierOrdersForOrder(ctx.db, docCtx(ctx), c.req.valid('param').id, { date: body.date, supplierId: body.supplierId ?? null, comment: body.comment });
    return c.json(res, 201);
  })
  // выпуск по заказу на производство
  .post('/:id/production', write, zValidator('param', idParam, validationHook), zValidator('json', productionCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const id = await createProductionFromOrder(ctx.db, docCtx(ctx), c.req.valid('param').id, {
      date: body.date,
      workCenterId: body.workCenterId,
      finalWorkCenterId: body.finalWorkCenterId,
      warehouseId: body.warehouseId,
      targetWarehouseId: body.targetWarehouseId,
      wasteValuation: body.wasteValuation ?? null,
      wasteWarehouseId: body.wasteWarehouseId ?? null,
      defectWarehouseId: body.defectWarehouseId ?? null,
      lines: body.lines.map(l => ({ orderItemId: l.orderItemId, stageId: l.stageId ?? null, qty: l.qty, defectQty: l.defectQty ?? null, defectMode: l.defectMode ?? null })),
    });
    return c.json(await detail(ctx, id), 201);
  })
  // автопланирование: операции расставляются от даты старта (forward) или от срока сдачи (backward) в пределах свободной мощности
  .post('/:id/schedule', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const raw = await c.req.text();
    let json: unknown = {};
    if (raw.trim()) {
      try {
        json = JSON.parse(raw);
      } catch {
        throw new AppError(400, 'invalid_json', 'Invalid JSON body');
      }
    }
    const parsed = scheduleOrderInput.safeParse(json);
    if (!parsed.success) throw new AppError(400, 'validation_error', 'Invalid schedule options', { issues: parsed.error.issues });
    const res = await scheduleProductionOrder(ctx.db, docCtx(ctx), c.req.valid('param').id, parsed.data);
    return c.json(res);
  })
  // состояние заказа (отдельно от проведения)
  .post('/:id/state', write, zValidator('param', idParam, validationHook), zValidator('json', documentStateChange, validationHook), async c => {
    const ctx = ctxOf(c);
    await changeDocumentState(ctx.db, docCtx(ctx), c.req.valid('param').id, c.req.valid('json').state);
    return c.json(await detail(ctx, c.req.valid('param').id));
  })
  // выпуск прямо из заказа покупателя
  .post('/production', write, zValidator('json', productionFromCustomerOrder, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const id = await createProductionFromCustomerOrder(ctx.db, docCtx(ctx), {
      customerOrderId: body.customerOrderId,
      date: body.date,
      workCenterId: body.workCenterId,
      finalWorkCenterId: body.finalWorkCenterId,
      warehouseId: body.warehouseId,
      targetWarehouseId: body.targetWarehouseId,
      wasteValuation: body.wasteValuation ?? null,
      wasteWarehouseId: body.wasteWarehouseId ?? null,
      defectWarehouseId: body.defectWarehouseId ?? null,
      lines: body.lines.map(l => ({ customerOrderLineId: l.customerOrderLineId, stageId: l.stageId ?? null, qty: l.qty, defectQty: l.defectQty ?? null, defectMode: l.defectMode ?? null })),
    });
    return c.json(await detail(ctx, id), 201);
  })
  // заказ на производство по заказу покупателя: строки, у которых товар производится
  .post('/from-customer-order', write, zValidator('json', productionOrderFromCustomerOrder, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const id = await createProductionOrderFromCustomerOrder(ctx.db, docCtx(ctx), {
      customerOrderId: body.customerOrderId,
      date: body.date,
      workCenterId: body.workCenterId,
      finalWorkCenterId: body.finalWorkCenterId,
      warehouseId: body.warehouseId,
      targetWarehouseId: body.targetWarehouseId,
    });
    return c.json(await detail(ctx, id), 201);
  });