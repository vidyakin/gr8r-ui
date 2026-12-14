/* Заказы кодов маркировки и печать этикеток (п. 7–8 плана docs/plans/2026-11-07-marking.md, задача 1378).

   Жизненный цикл: черновик → отправлен в СУЗ → опрос готовности → коды в реестре (`received`).
   — Коды платные: заказ отправляет только admin (маршрут), сервис проверяет доступность настроек и доступов СУЗ.
   — СУЗ выдаёт коды блоками: воркер забирает их по 1000 и пишет в `marking_codes` идемпотентно (уникальный короткий код),
     поэтому повторный опрос после сбоя не дублирует реестр.
   — Статусы кодов меняются под блокировкой организации — тот же порядок блокировок, что в Волне 1 (`marking.ts`).

   Реестр кодов (`marking_codes.order_id`) ссылается на заказ кодов: составной FK заменин миграцией 0171. */
import { and, asc, count, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  isValidGtin, MARKING_EXPORT_MAX_CODES, MARKING_ORDER_EDITABLE_STATUSES, MARKING_PRINT_MAX_CODES, markingOrderQuantity, parseMarkingCode,
  type MarkingCodeExport, type MarkingCodePrint, type MarkingOrderCreate, type MarkingOrderStatus,
  type MarkingOrderSubmit, type MarkingOrdersQuery,
} from '@erp/shared';
import { toCsv } from '@erp/shared/spreadsheet-export';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent, recordEvents } from './events';
import { assertMarkableProduct, crptConnectionOf } from './marking';
import { buildEmissionOrderBody, CrptError } from './marking/crpt';
import { getLabelTemplate } from './label-templates';
import { renderMarkingLabels, renderMarkingLabelsWithTemplate, type MarkingLabelItem } from './marking/labels';
import {
  documents, jobs, manufacturedItems, markingCodes, markingEvents, markingOrders, markingSettings, organizations, productionItems, products, stockBatches,
} from './schema';
import { uuidv7 } from './uuid';

/** Тип задачи воркера: опрос готовности заказа и выдача кодов (каталог модулей — `@erp/shared` licensing) */
export const MARKING_POLL_ORDER_JOB = 'marking.poll_order';
/** Размер блока выдачи кодов: СУЗ не отдаёт заказ целиком, коды приходят страницами */
const CODE_BLOCK = 1_000;
/** Предохранитель от бесконечного цикла: 200 блоков = 200 000 кодов за один проход.
    Фактически блоков не больше, чем нужно для заказанного количества (см. maxBlocks ниже). */
const MAX_BLOCKS = 200;

type OrderRow = typeof markingOrders.$inferSelect;

const orderScope = (workspaceId: string, id: string) => and(eq(markingOrders.workspaceId, workspaceId), eq(markingOrders.id, id));
const codeScope = (workspaceId: string) => eq(markingCodes.workspaceId, workspaceId);

/** Строка списка заказов: сам заказ и подписи, которые нужны таблице без второго запроса */
const ORDER_SELECT = {
  order: markingOrders,
  productName: products.name,
  productSku: products.sku,
  organizationName: organizations.name,
  productionOrderNumber: documents.number,
};

function orderQuery(db: Db) {
  return db.select(ORDER_SELECT).from(markingOrders)
    .innerJoin(products, and(eq(products.workspaceId, markingOrders.workspaceId), eq(products.id, markingOrders.productId)))
    .innerJoin(organizations, and(eq(organizations.workspaceId, markingOrders.workspaceId), eq(organizations.id, markingOrders.organizationId)))
    .leftJoin(documents, and(eq(documents.workspaceId, markingOrders.workspaceId), eq(documents.id, markingOrders.productionOrderId)));
}

type OrderView = OrderRow & {
  productName: string;
  productSku: string;
  organizationName: string;
  productionOrderNumber: string | null;
};

function orderView({ order, ...labels }: { order: OrderRow } & Omit<OrderView, keyof OrderRow>): OrderView {
  return { ...order, ...labels };
}

async function orderDetail(db: Db, workspaceId: string, id: string): Promise<OrderView> {
  const [row] = await orderQuery(db).where(orderScope(workspaceId, id)).limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'Marking order not found');
  return orderView(row);
}

/** Заказ блокируется на время смены статуса: отправка, опрос и отмена не идут одновременно */
async function lockOrder(db: Db, workspaceId: string, id: string): Promise<OrderRow> {
  const [row] = await db.select().from(markingOrders).where(orderScope(workspaceId, id)).for('update');
  if (!row) throw new DomainError(404, 'not_found', 'Marking order not found');
  return row;
}

/** Список заказов: фильтры по организации, товару и статусу, новые сверху */
export async function listMarkingOrders(db: Db, workspaceId: string, query: MarkingOrdersQuery) {
  const { organizationId, productId, status, limit, offset } = query;
  const where = and(
    eq(markingOrders.workspaceId, workspaceId),
    organizationId ? eq(markingOrders.organizationId, organizationId) : undefined,
    productId ? eq(markingOrders.productId, productId) : undefined,
    status ? eq(markingOrders.status, status) : undefined,
  );
  const [{ total }] = await db.select({ total: count() }).from(markingOrders).where(where);
  const items = await orderQuery(db).where(where)
    .orderBy(desc(markingOrders.createdAt), desc(markingOrders.id)).limit(limit).offset(offset);
  return { items: items.map(orderView), total, limit, offset };
}

/** Количество выпуска по заказу на производство: сумма позиций продукции этого товара в базовых единицах.
    Позиции заказа — `production_items` (выпускаемая продукция), а не строки документа: состав (материалы) в них не входит.
    Маркируемая продукция учитывается целыми единицами (Волна 1), поэтому дробное количество — ошибка данных. */
async function productionOrderBasis(db: Db, workspaceId: string, productionOrderId: string, productId: string, organizationId: string) {
  const [doc] = await db.select({ id: documents.id, number: documents.number, organizationId: documents.organizationId, status: documents.status })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, productionOrderId), eq(documents.type, 'production_order')))
    .limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Production order not found');
  if (doc.status === 'cancelled') throw new DomainError(422, 'marking_order_basis_cancelled', 'The production order is cancelled');
  if (doc.organizationId !== organizationId) throw new DomainError(422, 'marking_order_basis_organization', 'The production order belongs to another organization');
  const [sum] = await db.select({ qty: sql<string>`coalesce(sum(${productionItems.qty}), 0)::text` }).from(productionItems)
    .innerJoin(manufacturedItems, and(eq(manufacturedItems.workspaceId, productionItems.workspaceId), eq(manufacturedItems.id, productionItems.itemId)))
    .where(and(
      eq(productionItems.workspaceId, workspaceId),
      eq(productionItems.documentId, productionOrderId),
      eq(manufacturedItems.productId, productId),
    ));
  const qty = Number(sum?.qty ?? '0');
  if (!Number.isFinite(qty) || qty < 1) throw new DomainError(422, 'marking_order_basis_empty', 'The production order has no quantity of this product');
  if (!Number.isInteger(qty)) throw new DomainError(422, 'marking_order_basis_fractional', 'The production order quantity must be a whole number');
  return { documentId: doc.id, number: doc.number, qty };
}

/** Количество кодов «на основании» заказа на производство: выпуск по заказу плюс запас из настроек организации.
    Форма показывает это число до создания заказа — чтобы предупреждение о платных кодах было точным. */
export async function markingOrderBasis(db: Db, workspaceId: string, input: { organizationId: string; productId: string; productionOrderId: string }) {
  const [org] = await db.select({ id: organizations.id }).from(organizations)
    .where(and(eq(organizations.workspaceId, workspaceId), eq(organizations.id, input.organizationId), isNull(organizations.archivedAt)));
  if (!org) throw new DomainError(404, 'not_found', 'Organization not found');
  const [settings] = await db.select({ reservePct: markingSettings.orderReservePct }).from(markingSettings)
    .where(and(eq(markingSettings.workspaceId, workspaceId), eq(markingSettings.organizationId, org.id)));
  if (!settings) throw new DomainError(422, 'marking_settings_required', 'Save marking settings first');
  const basis = await productionOrderBasis(db, workspaceId, input.productionOrderId, input.productId, org.id);
  return {
    baseQty: basis.qty,
    reservePct: settings.reservePct,
    quantity: markingOrderQuantity(basis.qty, settings.reservePct),
    productionOrderNumber: basis.number,
  };
}

/** Создание заказа кодов. Заказ «на основании» заказа на производство считает количество сам:
    выпуск плюс запас (настройка), с округлением вверх. Переданное клиентом количество должно совпасть —
    иначе интерфейс показал бы одну сумму, а списалось бы другое количество кодов. */
export async function createMarkingOrder(db: Db, ctx: DocCtx, input: MarkingOrderCreate) {
  const [org] = await db.select({ id: organizations.id, inn: organizations.inn }).from(organizations)
    .where(and(eq(organizations.workspaceId, ctx.workspaceId), eq(organizations.id, input.organizationId), isNull(organizations.archivedAt)))
    .for('no key update');
  if (!org) throw new DomainError(404, 'not_found', 'Organization not found');
  const [settings] = await db.select().from(markingSettings)
    .where(and(eq(markingSettings.workspaceId, ctx.workspaceId), eq(markingSettings.organizationId, org.id)));
  const [product] = await db.select().from(products)
    .where(and(eq(products.workspaceId, ctx.workspaceId), eq(products.id, input.productId), isNull(products.archivedAt)));
  if (!product) throw new DomainError(404, 'not_found', 'Product not found');
  assertMarkableProduct(product.kind, product.isKit);
  if (!product.markingEnabled || !product.markingGroup) throw new DomainError(422, 'marking_product_not_marked', 'The product is not marked');
  if (!settings?.enabledGroups.includes(product.markingGroup)) throw new DomainError(422, 'marking_group_disabled', 'Select an enabled marking group');
  if (!product.gtin || !isValidGtin(product.gtin)) throw new DomainError(422, 'marking_gtin_required', 'The product has no GTIN');

  const basis = input.productionOrderId ? await productionOrderBasis(db, ctx.workspaceId, input.productionOrderId, product.id, org.id) : null;
  const suggested = basis ? markingOrderQuantity(basis.qty, settings.orderReservePct) : null;
  if (suggested !== null && input.quantity !== undefined && input.quantity !== suggested) {
    throw new DomainError(422, 'marking_order_quantity_mismatch', 'The quantity does not match the production order and reserve', { suggested, quantity: input.quantity });
  }
  const quantity = suggested ?? input.quantity;
  if (!quantity) throw new DomainError(422, 'marking_order_quantity_required', 'Enter the number of codes or pick a production order');

  const [order] = await db.insert(markingOrders).values({
    workspaceId: ctx.workspaceId,
    organizationId: org.id,
    productId: product.id,
    markingGroup: product.markingGroup,
    gtin: product.gtin,
    quantity,
    serialMethod: input.serialMethod ?? 'operator',
    productionOrderId: basis?.documentId ?? null,
    createdBy: ctx.memberId,
  }).returning();
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_order.created', entity: 'marking_order', recordId: order!.id,
    payload: { organizationId: org.id, productId: product.id, quantity },
  });
  return orderDetail(db, ctx.workspaceId, order!.id);
}

function crptOrderErrorDetails(error: unknown, step: 'oms_order' | 'oms_order_status' | 'oms_codes') {
  const details: Record<string, unknown> = { step };
  if (error instanceof CrptError) {
    details.reasonCode = error.reasonCode;
    if (error.httpStatus) details.httpStatus = error.httpStatus;
    if (error.detail) details.remoteMessage = error.detail;
  }
  if (process.env.NODE_ENV !== 'test') {
    console.warn('[marking] CRPT order request failed', {
      ...details,
      message: error instanceof Error ? error.message : String(error),
    });
  }
  return details;
}

/** Подготовка тела заказа на эмиссию для подписи УКЭП в браузере (заголовок X-Signature в СУЗ 3.0). */
export async function prepareMarkingOrderSubmit(db: Db, ctx: DocCtx, id: string) {
  const order = await lockOrder(db, ctx.workspaceId, id);
  if (!MARKING_ORDER_EDITABLE_STATUSES.some(status => status === order.status)) {
    throw new DomainError(422, 'marking_order_not_sendable', 'Only a draft or failed order can be sent');
  }
  const { client, connection, org } = await crptConnectionOf(db, ctx, order.organizationId);
  const [product] = await db.select({ markingKind: products.markingKind }).from(products)
    .where(and(eq(products.workspaceId, ctx.workspaceId), eq(products.id, order.productId))).limit(1);
  const body = buildEmissionOrderBody({
    gtin: order.gtin,
    quantity: order.quantity,
    serialMethod: order.serialMethod,
    markingGroup: order.markingGroup,
    markingKind: product?.markingKind ?? 'unit',
    contactPerson: org.name,
  });
  return {
    orderId: order.id,
    env: connection.env,
    body,
    dataBase64: Buffer.from(body, 'utf8').toString('base64'),
    simulated: !!client.simulated,
  };
}

/** Отправка заказа в СУЗ. Коды платные — маршрут требует admin; повторная отправка допустима после ошибки. */
export async function submitMarkingOrder(db: Db, ctx: DocCtx, id: string, signed?: MarkingOrderSubmit) {
  const order = await lockOrder(db, ctx.workspaceId, id);
  if (!MARKING_ORDER_EDITABLE_STATUSES.some(status => status === order.status)) {
    throw new DomainError(422, 'marking_order_not_sendable', 'Only a draft or failed order can be sent');
  }
  const { client, connection, org } = await crptConnectionOf(db, ctx, order.organizationId);
  const [product] = await db.select({ markingKind: products.markingKind }).from(products)
    .where(and(eq(products.workspaceId, ctx.workspaceId), eq(products.id, order.productId))).limit(1);
  let external: { orderId: string; bufferStatus?: string };
  try {
    external = await client.createEmissionOrder(connection, {
      gtin: order.gtin,
      quantity: order.quantity,
      serialMethod: order.serialMethod,
      inn: org.inn,
      markingGroup: order.markingGroup,
      markingKind: product?.markingKind ?? 'unit',
      contactPerson: org.name,
      body: signed?.body,
      signature: signed?.signature,
    }, uuidv7());
  } catch (error) {
    throw new DomainError(
      422,
      'marking_order_submit_failed',
      'The CRPT order station did not accept the order',
      crptOrderErrorDetails(error, 'oms_order'),
    );
  }
  await db.update(markingOrders).set({
    externalOrderId: external.orderId,
    bufferStatus: external.bufferStatus ?? null,
    status: 'sent',
    errorMessage: null,
    updatedAt: new Date(),
  }).where(orderScope(ctx.workspaceId, id));
  // Коды приходят не сразу: готовность опрашивает воркер, кнопка «Опросить» делает то же вручную
  await db.insert(jobs).values({ workspaceId: ctx.workspaceId, type: MARKING_POLL_ORDER_JOB, payload: { orderId: id }, maxAttempts: 5 });
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_order.updated', entity: 'marking_order', recordId: id, payload: { status: 'sent' } });
  return orderDetail(db, ctx.workspaceId, id);
}

export interface MarkingPollResult {
  status: MarkingOrderStatus;
  /** Сколько кодов заказа уже в реестре */
  receivedCount: number;
  /** Сколько кодов пришло в этом опросе (включая ранее известные) */
  fetched: number;
  /** Сколько новых кодов записано в реестр */
  inserted: number;
}

/** Коды блока → реестр. Идемпотентно: повторная выдача того же блока (или опрос после сбоя) не дублирует коды.
    Нераспознанный код и код чужого GTIN отбрасываются: в реестре должен быть только валидный код этого заказа. */
async function storeOrderCodes(db: Db, workspaceId: string, order: OrderRow, markingKind: string, codes: readonly string[]) {
  const rows = codes.flatMap(fullCode => {
    const parts = parseMarkingCode(fullCode);
    if (!parts || parts.gtin !== order.gtin) return [];
    return [{
      workspaceId,
      organizationId: order.organizationId,
      productId: order.productId,
      gtin: parts.gtin,
      fullCode,
      shortCode: parts.shortCode,
      markingGroup: order.markingGroup,
      markingKind: markingKind as 'unit' | 'set',
      orderId: order.id,
      status: 'received' as const,
    }];
  });
  if (!rows.length) return [] as string[];
  const inserted = await db.insert(markingCodes).values(rows)
    .onConflictDoNothing({ target: [markingCodes.workspaceId, markingCodes.shortCode] })
    .returning({ id: markingCodes.id });
  if (!inserted.length) return [] as string[];
  await db.insert(markingEvents).values(inserted.map(row => ({
    workspaceId, codeId: row.id, eventType: 'received', fromStatus: null, toStatus: 'received' as const, payload: { orderId: order.id },
  })));
  return inserted.map(row => row.id);
}

/** Опрос готовности заказа и выдача кодов. Вызывается воркером (задача `marking.poll_order`) и кнопкой «Опросить».
    Ошибка связи пробрасывается: воркер повторит задачу, заказ остаётся в `sent`/`polling`. */
export async function pollMarkingOrder(db: Db, workspaceId: string, orderId: string, actorId: string | null = null): Promise<MarkingPollResult> {
  const order = await lockOrder(db, workspaceId, orderId);
  const idle: MarkingPollResult = { status: order.status, receivedCount: order.receivedCount, fetched: 0, inserted: 0 };
  if (order.status !== 'sent' && order.status !== 'polling') return idle;
  if (!order.externalOrderId) throw new DomainError(422, 'marking_order_not_sent', 'The order has not been sent to CRPT yet');

  const ctx: DocCtx = { workspaceId, memberId: actorId };
  const { client, connection } = await crptConnectionOf(db, ctx, order.organizationId);
  let state;
  try {
    state = await client.getOrderStatus(connection, order.externalOrderId, order.gtin);
  } catch (error) {
    throw new DomainError(422, 'marking_connection_failed', 'The CRPT connection check failed', crptOrderErrorDetails(error, 'oms_order_status'));
  }

  if (state.status === 'processing') {
    await db.update(markingOrders).set({ status: 'polling', bufferStatus: state.bufferStatus ?? null, updatedAt: new Date() })
      .where(orderScope(workspaceId, orderId));
    return { ...idle, status: 'polling' };
  }
  if (state.status === 'failed') {
    const error = state.error?.slice(0, 500) || state.bufferStatus?.slice(0, 500) || null;
    await db.update(markingOrders).set({ status: 'failed', bufferStatus: state.bufferStatus ?? null, errorMessage: error, updatedAt: new Date() })
      .where(orderScope(workspaceId, orderId));
    await recordEvent(db, { workspaceId, actorId, type: 'marking_order.updated', entity: 'marking_order', recordId: orderId, payload: { status: 'failed' } });
    return { ...idle, status: 'failed' };
  }

  const [product] = await db.select({ markingKind: products.markingKind }).from(products)
    .where(and(eq(products.workspaceId, workspaceId), eq(products.id, order.productId))).limit(1);
  // Новые коды регистрируются под блокировкой организации — та же, что у смены статусов кодов и настроек (Волна 1):
  // выключение товарной группы не должно обогнать появление её активных кодов
  await lockOrganizations(db, workspaceId, [order.organizationId]);
  let from = 0;
  let fetched = 0;
  let inserted = 0;
  // СУЗ отдаёт коды страницами; блоков не больше, чем нужно для заказа, плюс один — на случай округления у ЦРПТ.
  // Опрос идёт внутри транзакции с блокировкой заказа: число внешних вызовов здесь ограничено, чтобы долгий СУЗ
  // не держал блокировку и соединение (при росте объёмов опрос выносят в отдельные короткие транзакции).
  const target = state.codesCount !== undefined ? Math.min(state.codesCount, order.quantity) : order.quantity;
  const maxBlocks = Math.min(MAX_BLOCKS, Math.ceil(target / CODE_BLOCK) + 1);
  for (let block = 0; block < maxBlocks; block++) {
    const remaining = target - fetched;
    if (remaining <= 0) break;
    const blockCount = Math.min(CODE_BLOCK, remaining);
    let codes: string[];
    try {
      codes = await client.fetchOrderCodes(connection, order.externalOrderId, { from, count: blockCount, gtin: order.gtin });
    } catch (error) {
      throw new DomainError(422, 'marking_connection_failed', 'The CRPT connection check failed', crptOrderErrorDetails(error, 'oms_codes'));
    }
    if (!codes.length) break;
    fetched += codes.length;
    inserted += (await storeOrderCodes(db, workspaceId, order, product?.markingKind ?? 'unit', codes)).length;
    from += codes.length;
    if (codes.length < blockCount) break;
  }

  const [{ total }] = await db.select({ total: count() }).from(markingCodes)
    .where(and(codeScope(workspaceId), eq(markingCodes.orderId, order.id)));
  // receivedCount — счётчик выдачи по заказу, не больше заказанного (CHECK в таблице)
  const receivedCount = Math.min(Number(total), order.quantity);
  await db.update(markingOrders).set({
    status: 'received', receivedCount, bufferStatus: state.bufferStatus ?? null, errorMessage: null, updatedAt: new Date(),
  }).where(orderScope(workspaceId, orderId));
  await recordEvent(db, {
    workspaceId, actorId, type: 'marking_order.updated', entity: 'marking_order', recordId: orderId,
    payload: { status: 'received', receivedCount, inserted },
  });
  return { status: 'received', receivedCount, fetched, inserted };
}

/** Отмена заказа до отправки: коды ещё не заказаны и не оплачены */
export async function cancelMarkingOrder(db: Db, ctx: DocCtx, id: string) {
  const order = await lockOrder(db, ctx.workspaceId, id);
  if (!MARKING_ORDER_EDITABLE_STATUSES.some(status => status === order.status)) {
    throw new DomainError(422, 'marking_order_not_cancellable', 'Only a draft or failed order can be cancelled');
  }
  await db.update(markingOrders).set({ status: 'cancelled', updatedAt: new Date() }).where(orderScope(ctx.workspaceId, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_order.updated', entity: 'marking_order', recordId: id, payload: { status: 'cancelled' } });
  return orderDetail(db, ctx.workspaceId, id);
}

/* ---------- печать этикеток и выгрузка кодов ---------- */

/** Статусы, в которых код можно печатать: только что полученный и уже напечатанный (перепечатка).
    Код в обороте или выведенный печатать нельзя — этикетка на нём уже была. */
const PRINTABLE_STATUSES = ['received', 'printed'] as const;

type CodeRow = {
  code: typeof markingCodes.$inferSelect;
  productName: string;
  sku: string;
  batchNumber: string | null;
  expiresAt: string | null;
};

/**
 * Отбор кодов: заказ целиком или выбранные строки реестра. Лимит — не дать печатной форме вырасти в мегабайты
 * (этикетка с DataMatrix ≈ 9 КБ HTML).
 * — batch (печать заказа): сначала только ещё не напечатанные коды. Заказ больше лимита печатается несколькими
 *   нажатиями, каждое забирает следующую партию; перепечатка (напечатанных больше нет) идёт с начала.
 * — strict (выгрузка): больше лимита — ошибка, иначе файл молча оказался бы неполным.
 * Выбранные вручную коды (codeIds) печатаются ровно те, что выбрал пользователь: это перепечатка конкретных этикеток.
 */
async function resolveCodes(
  db: Db, workspaceId: string, input: { orderId?: string; codeIds?: string[] }, limit: number, mode: 'batch' | 'strict',
): Promise<{ rows: CodeRow[]; truncated: boolean }> {
  const scope = and(
    codeScope(workspaceId),
    input.orderId ? eq(markingCodes.orderId, input.orderId) : inArray(markingCodes.id, input.codeIds ?? []),
  );
  const select = (where: ReturnType<typeof and>) => db.select({
    code: markingCodes,
    productName: products.name,
    sku: products.sku,
    batchNumber: stockBatches.number,
    expiresAt: stockBatches.expiresAt,
  }).from(markingCodes)
    .innerJoin(products, and(eq(products.workspaceId, markingCodes.workspaceId), eq(products.id, markingCodes.productId)))
    .leftJoin(stockBatches, and(eq(stockBatches.workspaceId, markingCodes.workspaceId), eq(stockBatches.id, markingCodes.batchId)))
    .where(where)
    .orderBy(asc(markingCodes.createdAt), asc(markingCodes.id))
    .limit(limit + 1);

  let rows = mode === 'batch' && input.orderId ? await select(and(scope, eq(markingCodes.status, 'received'))) : [];
  if (!rows.length) rows = await select(scope);
  if (!rows.length) throw new DomainError(404, 'marking_codes_not_found', 'No marking codes match the selection');
  // выбрали конкретные коды — печатаем ровно их: молча потерять часть выбора хуже, чем ошибка
  if (input.codeIds && rows.length < new Set(input.codeIds).size) {
    throw new DomainError(404, 'marking_codes_not_found', 'No marking codes match the selection', { missing: new Set(input.codeIds).size - rows.length });
  }
  const truncated = rows.length > limit;
  if (truncated && mode === 'strict') throw new DomainError(422, 'marking_codes_limit', `Print or export at most ${limit} code(s) at a time`, { limit });
  const selected = rows.slice(0, limit);
  const blocked = selected.filter(row => !PRINTABLE_STATUSES.some(status => status === row.code.status));
  if (blocked.length) {
    throw new DomainError(422, 'marking_code_not_printable', 'Only received or printed codes can be printed or exported', { count: blocked.length });
  }
  return { rows: selected, truncated };
}

/** Повтор блокировки Волны 1: статусы кодов меняются под блокировкой организации (порядок по id — против взаимных блокировок) */
async function lockOrganizations(db: Db, workspaceId: string, organizationIds: string[]) {
  const ids = [...new Set(organizationIds)].sort();
  if (!ids.length) return;
  await db.select({ id: organizations.id }).from(organizations)
    .where(and(eq(organizations.workspaceId, workspaceId), inArray(organizations.id, ids)))
    .orderBy(asc(organizations.id))
    .for('no key update');
}

/** Полученные коды → напечатанные, с событием журнала кода на каждый переход */
async function markCodesPrinted(db: Db, ctx: DocCtx, codes: CodeRow[], eventType: 'print' | 'export') {
  const received = codes.filter(row => row.code.status === 'received');
  if (!received.length) return 0;
  await lockOrganizations(db, ctx.workspaceId, received.map(row => row.code.organizationId));
  await db.update(markingCodes).set({ status: 'printed', updatedAt: new Date() })
    .where(and(codeScope(ctx.workspaceId), eq(markingCodes.status, 'received'), inArray(markingCodes.id, received.map(row => row.code.id))));
  await db.insert(markingEvents).values(received.map(row => ({
    workspaceId: ctx.workspaceId, codeId: row.code.id, eventType, fromStatus: 'received' as const, toStatus: 'printed' as const, actorId: ctx.memberId,
  })));
  await recordEvents(db, received.map(row => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: row.code.id,
  })));
  return received.length;
}

function labelItems(codes: CodeRow[]): MarkingLabelItem[] {
  return codes.map(row => ({
    fullCode: row.code.fullCode,
    shortCode: row.code.shortCode,
    productName: row.productName,
    sku: row.sku,
    batchNumber: row.batchNumber,
    expiresAt: row.expiresAt,
  }));
}

/** Печатная форма этикеток (HTML): DataMatrix рисуем сами, внешних ресурсов нет — форма годится и для PDF воркера.
    Печать переводит полученные коды в `printed` — дальше их подбирают в выпуске (п. 9 плана). */
export async function printMarkingCodes(db: Db, ctx: DocCtx, input: MarkingCodePrint) {
  const tpl = input.templateId ? await getLabelTemplate(db, ctx.workspaceId, input.templateId) : null;
  if (tpl && tpl.kind !== 'marking') throw new DomainError(400, 'validation_error', 'Template kind must be marking');
  const { rows, truncated } = await resolveCodes(db, ctx.workspaceId, input, MARKING_PRINT_MAX_CODES, 'batch');
  const printed = await markCodesPrinted(db, ctx, rows, 'print');
  const items = labelItems(rows);
  return {
    html: tpl
      ? renderMarkingLabelsWithTemplate(items, tpl.config, { startCell: input.startCell })
      : renderMarkingLabels(items, input.format),
    count: rows.length,
    printed,
    /** Заказ не влез в один лист: следующее нажатие печати заберёт оставшиеся коды */
    truncated,
  };
}

const CSV_HEADER = ['Код', 'GTIN', 'Серийный номер', 'Товар', 'Артикул', 'Партия', 'Годен до'];

/** Выгрузка кодов для принтеров этикеток и линий нанесения (BarTender и подобные).
    CSV — с заголовком и точкой с запятой (открывается в Excel), TXT — полные коды построчно, как их ждёт линия. */
export async function exportMarkingCodes(db: Db, ctx: DocCtx, input: MarkingCodeExport) {
  const { rows: codes } = await resolveCodes(db, ctx.workspaceId, input, MARKING_EXPORT_MAX_CODES, 'strict');
  const printed = input.markPrinted ? await markCodesPrinted(db, ctx, codes, 'export') : 0;
  const rows = codes.map(row => [row.code.fullCode, row.code.gtin, parseMarkingCode(row.code.fullCode)?.serial ?? '', row.productName,
    row.sku, row.batchNumber ?? '', row.expiresAt ?? '']);
  const body = input.format === 'txt' ? rows.map(row => row[0]).join('\r\n') + '\r\n' : toCsv([CSV_HEADER, ...rows]);
  const date = new Date().toISOString().slice(0, 10);
  return {
    filename: `marking-codes-${date}.${input.format}`,
    contentType: input.format === 'txt' ? 'text/plain; charset=utf-8' : 'text/csv; charset=utf-8',
    body,
    count: codes.length,
    printed,
  };
}
