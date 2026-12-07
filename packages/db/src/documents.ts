/* Документы продаж и закупок: создание и правка, «на основании», проведение и отмена проведения, нумерация, остаток к отгрузке.
   Все функции работают на переданной транзакции арендатора (Db под withContext): изоляцию дают политики RLS, поэтому в запросах нет ручных
   фильтров по workspace_id. Правила проведения и склада описаны в docs/architecture/documents.md и stock.md. */
import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { archiveAttachmentsOf } from './attachments';
import { organizationVatDefaults } from './organizations';
import {
  canChangeState,
  computeLine,
  computeTotals,
  getCountryPack,
  type CountryPack,
  DOCUMENT_META,
  DOCUMENT_OPERATION_CHOICES,
  FLEET_COST_ITEMS,
  dec,
  div,
  mul,
  fmt,
  roundDiv,
  formatDocumentNumber,
  addDays,
  basedOnTargets,
  lineRole,
  paramFields,
  stockPlan,
  FULFIL_TYPES,
  PRODUCTION_OPERATIONS,
  PROFIT_SPLIT_OVERRIDE_TYPES,
  TRANSFER_OPERATIONS,
  type DocumentLineInput,
  type DocumentType,
  type PrintBank,
  type PrintData,
  type PrintParty,
  type ProfitSplitOverride,
  type Role,
  type TollingRole,
  type VatRate,
  isInvestmentFactType,
  isCashDocType,
  hasQuoteVariants,
  baseQtyOf,
  unitQtyOf,
} from '@erp/shared';
import type { Db } from './client';
import { withContext } from './context';
import { NUMBERING_LOCK_TIMEOUT, separateNumberingSql } from './numbering';
import { DomainError } from './errors';
import { DOCUMENT_HOOKS, DOCUMENT_CREATED_HOOKS, STATE_HOOKS, STATE_PROVIDERS, type StatePayload } from './document-hooks';
import { recordEvent } from './events';
import { counterpartyCodeFor, partnerArticlesFor } from './partner-articles';
import { assertSameWarehouseTransfer, resolveWarehouseBins } from './warehouse-bins';
import { assertMarkingQuantities } from './marking';
import { assertShipmentMarkingReady, releaseShipmentCodes } from './marking-shipment';
import { assertDocumentNotSentToEdo } from './edo/outgoing';
import { applyStockMoves, defaultPostingCost, documentCosts, documentLineCosts, loadInventorySettings, revertStockMoves, sourceMoveCosts, sourceMoveProductCosts, syncReservations, type MoveRequest } from './stock';
import { expandKitProducts, loadDocumentKitItems, recordDocumentKitItems, sourceKitComponentsOf, type DocumentLineKitItemView, type ExpandedKitComponent } from './product-kits';
import { syncWorkOrderResources } from './planning';
import { assertPeriodOpen, assertServiceCostItems, clearPeriodCosts, syncPeriodCosts } from './cost-closing';
import { assertObjectRef } from './objects';
import { resolveDefaultDepartmentId } from './departments';
import { applyOrgStockDeltas, postIntercompanyTransfer, revertOrgStockMoves, unpostIntercompanyTransfer } from './intercompany';
import { documentBudgetWarnings } from './object-budget';
import { applyLzkOnPost, revertLzkOnUnpost } from './development-lzk';
import { bankAccounts, companies, deals, contracts, discountRules, loyaltyCards, paymentLinks, costItems, documentCounters, documentLineDiscounts, documentLineKitItems, documentLines, documentStates, documents, investmentProjects, landedCostLines, materialAllocationItems, members, objectUnits, organizations, products, promoCodes, stockMoves, tasks, units, warehouses, workCenters, workOrderAssignments, workOrderKinds, workOrderMaterials, objects } from './schema';
import { assertInvestmentTarget, investmentOpen } from './investments';
import { assertContractOfCompany, contractDocumentProducts, contractPlanProductIds, defaultContract } from './contracts';
import { ensureVariant, specParamsOfProduct } from './variants';
import { checkParamValues, loadCategoryAttributeDefs } from './specs';
import { uuidv7 } from './uuid';
import { productUnitsOf } from './product-units';
import { saveSerials, checkInventorySerials, lineSerialsView } from './serials';
import { recordStockBatchLinks, removeStockBatchLinks } from './traceability';
import { applySaleNextContact } from './repeat-sales';
import { applyAutoDiscountsOnSave, applyLoyaltyOnPost, applyLoyaltyOnReturn, applyLoyaltyRedemption, applyLoyaltyReturnRefund, reverseLoyaltyOnReturnUnpost, validPromoCode, DISCOUNT_DOCUMENT_TYPES, documentLoyaltyOf, LOYALTY_RETURN_TYPES, LOYALTY_SALE_TYPES, reverseLoyaltyOnUnpost, saveDocumentLoyalty, saveLineDiscountSources } from './loyalty';
import { inheritDelivery } from './delivery';
import { resolveAttribution } from './ad';
import { assertTransferComponents } from './material-transfer';
import { payableOf, postAccrual, removeSettlementMoves } from './settlements';
import { repairPrintData, syncWarrantyKind, workOrderKindType } from './repair';
import { loadSupplierRatingSettings, supplierRatingLevelOf } from './supplier-rating';
import { printVariants, variantsOf } from './quotes';

export interface DocCtx {
  workspaceId: string;
  /** members.id автора действия */
  memberId: string | null;
  /** Роль автора: стоимость видят только admin и owner */
  role?: Role;
  /** A migration can supply a zero cost for opening stock explicitly. */
  explicitOpeningStockCost?: boolean;
}

export type DocumentRow = typeof documents.$inferSelect;
export type DocumentLineRow = typeof documentLines.$inferSelect;

const today = () => new Date().toISOString().slice(0, 10);

/* ---------------- организация и склад по умолчанию ---------------- */

/** Новому воркспейсу — организация по умолчанию (по его названию) и основной склад, чтобы документы можно было создавать сразу */
export async function ensureDocumentDefaults(db: Db, workspaceId: string, name: string): Promise<void> {
  const [org] = await db.select({ id: organizations.id }).from(organizations).limit(1);
  if (!org) await db.insert(organizations).values({ workspaceId, name, fullName: name, isDefault: true });
  const [wh] = await db.select({ id: warehouses.id }).from(warehouses).limit(1);
  if (!wh) await db.insert(warehouses).values({ workspaceId, name: 'Основной склад', code: 'MAIN', isDefault: true });
}

/** Системные статьи затрат и доходов: без них не оформить списание и оприходование */
const SYSTEM_COST_ITEMS: { key: string; name: string; kind: 'expense' | 'income' }[] = [
  { key: 'brak', name: 'Брак', kind: 'expense' },
  { key: 'porcha', name: 'Порча', kind: 'expense' },
  { key: 'nedostacha', name: 'Недостача', kind: 'expense' },
  { key: 'othody', name: 'Отходы', kind: 'expense' },
  { key: 'v_expluaciatsiyu', name: 'Передача в эксплуатацию', kind: 'expense' },
  { key: 'izlishki', name: 'Излишки', kind: 'income' },
  { key: 'garantiynyy_remont', name: 'Гарантийный ремонт', kind: 'expense' },
  { key: 'dostavka', name: 'Доставка', kind: 'expense' },
  // материалы субподрядчику (задача 1274): списание со склада объекта при приёмке акта субподрядчика
  { key: 'subcontract_materials', name: 'Материалы субподрядчику', kind: 'expense' },
  ...FLEET_COST_ITEMS.map(i => ({ key: i.key, name: i.name, kind: 'expense' as const })),
];

/** Статьи затрат и доходов по умолчанию: добавляются один раз, свои статьи воркспейс заводит сам */
export async function ensureCostItems(db: Db, workspaceId: string): Promise<void> {
  const have = new Set((await db.select({ systemKey: costItems.systemKey }).from(costItems).where(eq(costItems.workspaceId, workspaceId))).map(r => r.systemKey).filter((x): x is string => !!x));
  const missing = SYSTEM_COST_ITEMS.filter(i => !have.has(i.key));
  if (missing.length) await db.insert(costItems).values(missing.map(i => ({ workspaceId, name: i.name, kind: i.kind, systemKey: i.key }))).onConflictDoNothing();
}

/* ---------------- загрузка ---------------- */

async function loadDoc(db: Db, id: string, lock = false): Promise<DocumentRow> {
  const q = db.select().from(documents).where(eq(documents.id, id)).limit(1);
  const [row] = await (lock ? q.for('update') : q);
  if (!row) throw new DomainError(404, 'not_found', 'document not found');
  return row;
}

const linesOf = (db: Db, documentId: string) => db.select().from(documentLines).where(eq(documentLines.documentId, documentId)).orderBy(asc(documentLines.sortOrder), asc(documentLines.createdAt));

async function assertRefs(db: Db, h: { organizationId?: string | null; counterpartyId?: string | null; warehouseId?: string | null; targetWarehouseId?: string | null; costItemId?: string | null; workCenterId?: string | null; responsibleId?: string | null }) {
  if (h.organizationId) {
    const [o] = await db.select({ id: organizations.id, archivedAt: organizations.archivedAt }).from(organizations).where(eq(organizations.id, h.organizationId)).limit(1);
    if (!o || o.archivedAt) throw new DomainError(422, 'invalid_reference', 'Organization does not exist or is archived');
  }
  if (h.counterpartyId) {
    const [c] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, h.counterpartyId)).limit(1);
    if (!c) throw new DomainError(422, 'invalid_reference', 'Counterparty does not exist');
  }
  if (h.warehouseId) {
    const [w] = await db.select({ id: warehouses.id, archivedAt: warehouses.archivedAt }).from(warehouses).where(eq(warehouses.id, h.warehouseId)).limit(1);
    if (!w || w.archivedAt) throw new DomainError(422, 'invalid_reference', 'Warehouse does not exist or is archived');
  }
  if (h.targetWarehouseId) {
    const [w] = await db.select({ id: warehouses.id, archivedAt: warehouses.archivedAt }).from(warehouses).where(eq(warehouses.id, h.targetWarehouseId)).limit(1);
    if (!w || w.archivedAt) throw new DomainError(422, 'invalid_reference', 'The target warehouse does not exist or is archived');
  }
  if (h.costItemId) {
    const [c] = await db.select({ id: costItems.id, kind: costItems.kind, archivedAt: costItems.archivedAt }).from(costItems).where(eq(costItems.id, h.costItemId)).limit(1);
    if (!c || c.archivedAt) throw new DomainError(422, 'invalid_reference', 'The cost item does not exist or is archived');
  }
  if (h.workCenterId) {
    const [w] = await db.select({ id: workCenters.id, archivedAt: workCenters.archivedAt }).from(workCenters).where(eq(workCenters.id, h.workCenterId)).limit(1);
    if (!w || w.archivedAt) throw new DomainError(422, 'invalid_reference', 'The work center does not exist or is archived');
  }
}

/* ---------------- строки и суммы ---------------- */

interface ResolvedLine {
  id: string;
  productId: string;
  name: string;
  unitCode: string;
  /** Базовых единиц в единице строки (упаковка), на момент ввода */
  unitFactor: string;
  /** Количество в базовых единицах */
  qty: string;
  /** Цена за единицу строки */
  price: string;
  discountPct: string;
  /** Скидка введена вручную в форме (задача 1179): такую строку автоскидка не трогает */
  discountManual: boolean;
  vatRate: string;
  /** Роль строки выпуска (производства): приход или расход */
  stockRole?: 'in' | 'out';
  /** Учётное количество по остаткам (инвентаризация) */
  bookQty: string;
  /** Принятое количество (перемещение «в пути») */
  receivedQty: string;
  /** Вкладка строки отчёта о переработке: продукция, использованное сырьё или отходы */
  tollingRole: TollingRole | null;
  /** Статья косвенных затрат строки-услуги поступления */
  costItemId: string | null;
  /** Участок строки-услуги поступления */
  workCenterId: string | null;
  /** Значения параметров спецификации изделия (замеры, цвет): по ним считается состав выпуска */
  params: Record<string, unknown>;
  /** Группа строки; undefined — оставить прежнюю */
  groupName?: string;
  /** Срок отгрузки строки: undefined — оставить прежний, null — очистить */
  shipBy?: string | null;
  /** Партия строки (задача 1187): номер партии прихода и даты */
  binId?: string | null;
  toBinId?: string | null;
  gtdNumber?: string | null;
  originCountry?: string | null;
  batchNumber?: string | null;
  batchProducedAt?: string | null;
  batchExpiresAt?: string | null;
  /** Идентификатор ВСД «Меркурия» строки выпуска молочной продукции (задача 1379) */
  vsdUuid?: string | null;
  /** Строка состава заказа на производство (перемещение под заказ); undefined — оставить прежнюю, null — снять */
  productionComponentId?: string | null;
}

/** Подставляет из товара название, единицу и ставку НДС, которых нет в строке; новые строки — только по действующим товарам.
    У инвентаризации количество строки — фактическое (нулевое значит «товара нет»), у остальных типов оно строго положительно */
async function resolveLines(db: Db, inputs: DocumentLineInput[], existing: Map<string, { unitCode: string; unitFactor: string; productId: string; vatRate: string }>, type: DocumentType, pack: CountryPack, defaultVatRate: string, keepHistoricalVat: boolean): Promise<ResolvedLine[]> {
  const ids = [...new Set(inputs.map(l => l.productId))];
  const rows = ids.length ? await db.select().from(products).where(inArray(products.id, ids)) : [];
  const by = new Map(rows.map(p => [p.id, p]));
  const packs = await productUnitsOf(db, ids);
  return inputs.map(l => {
    const p = by.get(l.productId);
    if (!p) throw new DomainError(422, 'invalid_reference', 'A line refers to a product that does not exist');
    const id = l.id ?? uuidv7();
    if (p.archivedAt && !existing.has(id)) throw new DomainError(422, 'invalid_reference', `Product "${p.name}" is archived`);
    // единица строки и её коэффициент (упаковки): явный коэффициент (копия строки) → прежний той же строки → базовая 1 → упаковка товара → 1
    const unitCode = l.unitCode ?? p.unitCode;
    const prev = existing.get(id);
    const unitFactor =
      l.unitFactor !== undefined
        ? fmt(dec(l.unitFactor), 6)
        : prev && prev.unitCode === unitCode && prev.productId === p.id
          ? prev.unitFactor
          : unitCode === p.unitCode
            ? '1.000000'
            : (packs.get(p.id)?.find(u => u.unitCode === unitCode)?.factor ?? '1.000000');
    // форма присылает количество в единице строки (unitQty) — в базовые единицы переводит сервер
    let qty = l.qty;
    if (l.unitQty !== undefined) {
      const base = baseQtyOf(l.unitQty, unitFactor);
      if (base === null) throw new DomainError(422, 'invalid_qty', `"${p.name}": the quantity in base units must have at most 3 decimal places`);
      qty = base;
    }
    if (type !== 'inventory_count' && dec(qty) <= 0n) throw new DomainError(422, 'invalid_qty', `"${p.name}": the quantity must be greater than zero`);
    const historicalVat = keepHistoricalVat && prev?.productId === p.id ? prev.vatRate : undefined;
    if (l.vatRate !== undefined && !pack.vatRates.includes(l.vatRate) && l.vatRate !== historicalVat) {
      throw new DomainError(422, 'invalid_vat_rate', 'VAT rate is unavailable for this organization');
    }
    const vatRate = l.vatRate ?? (pack.vatRates.includes(p.vatRate) ? p.vatRate : historicalVat ?? defaultVatRate);
    return {
      id,
      productId: p.id,
      name: l.name?.trim() || p.name,
      unitCode,
      unitFactor,
      qty,
      price: l.price,
      // discountManual: false — вернуть строку автоскидке: ручной процент сбрасывается
      discountPct: l.discountManual === false ? '0' : (l.discountPct ?? '0'),
      discountManual: l.discountManual ?? false,
      vatRate,
      stockRole: l.stockRole,
      bookQty: l.bookQty ?? '0',
      receivedQty: l.receivedQty ?? (type === 'stock_transfer' ? qty : '0'),
      costItemId: l.costItemId ?? null,
      workCenterId: l.workCenterId ?? null,
      tollingRole: l.tollingRole ?? null,
      params: l.params ?? {},
      groupName: l.groupName,
      shipBy: l.shipBy,
      binId: l.binId,
      toBinId: l.toBinId,
      gtdNumber: l.gtdNumber,
      originCountry: l.originCountry,
      batchNumber: l.batchNumber === undefined ? undefined : l.batchNumber?.trim() || null,
      batchProducedAt: l.batchProducedAt,
      batchExpiresAt: l.batchExpiresAt,
      vsdUuid: l.vsdUuid === undefined ? undefined : l.vsdUuid?.trim() || null,
      productionComponentId: l.productionComponentId,
    };
  });
}

/** Вариант товара для строки заказа: комбинация параметров с флажком «разрез склада» даёт отдельную складскую позицию.
    Значения проверяются по описанию параметров спецификации товара. Строка, уже ссылающаяся на вариант, при смене
    значений переходит на вариант той же основы; без значений «разреза склада» товар строки не меняется */
async function resolveLineVariants(db: Db, ctx: DocCtx, lines: ResolvedLine[]): Promise<void> {
  for (const l of lines) {
    if (!Object.keys(l.params).length) continue;
    const [row] = await db.select().from(products).where(eq(products.id, l.productId)).limit(1);
    if (!row) continue;
    // основа варианта: у варианта — его родитель
    const base = row.parentProductId ? ((await db.select().from(products).where(eq(products.id, row.parentProductId)).limit(1))[0] ?? row) : row;
    // параметры товара (по ним же строятся варианты) и характеристики его категории
    const params = await specParamsOfProduct(db, ctx.workspaceId, base.id);
    const attrs = (await loadCategoryAttributeDefs(db, [base.id])).get(base.id) ?? [];
    l.params = checkParamValues([...paramFields(params), ...attrs], l.params);
    const variant = await ensureVariant(db, ctx.workspaceId, base, params, l.params);
    if (!variant || variant.id === l.productId) continue;
    // название строки — от товара: у прежнего варианта оно было его названием
    if (!l.name || l.name === row.name) l.name = variant.name;
    l.productId = variant.id;
  }
}

const amounts = (l: { qty: string; price: string; discountPct: string; vatRate: string }, includesVat: boolean) => computeLine(l, includesVat);

/** Итоги документа по его строкам в БД (суммы строк уже посчитаны) */
async function writeTotals(db: Db, docId: string): Promise<void> {
  const lines = await linesOf(db, docId);
  const t = computeTotals(lines.map(l => ({ net: l.net, vatAmount: l.vatAmount, total: l.total, vatRate: l.vatRate })));
  await db.update(documents).set({ amountNet: t.net, vatTotal: t.vat, total: t.total, updatedAt: new Date() }).where(eq(documents.id, docId));
}

/** Пересчёт сумм всех строк (смена способа указания НДС или перед проведением) */
async function recalcLines(db: Db, doc: DocumentRow): Promise<DocumentLineRow[]> {
  const lines = await linesOf(db, doc.id);
  const out: DocumentLineRow[] = [];
  for (const l of lines) {
    const a = amounts(l, doc.priceIncludesVat);
    if (a.net !== l.net || a.vatAmount !== l.vatAmount || a.total !== l.total) {
      await db.update(documentLines).set({ net: a.net, vatAmount: a.vatAmount, total: a.total }).where(eq(documentLines.id, l.id));
      out.push({ ...l, net: a.net, vatAmount: a.vatAmount, total: a.total });
    } else out.push(l);
  }
  await writeTotals(db, doc.id);
  return out;
}

/** Заказ на переработку: заказ покупателя с видом операции «Переработка» — по нему хранится давальческое сырьё */
export async function assertProcessingOrder(db: Db, id: string): Promise<DocumentRow> {
  const [row] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!row || row.type !== 'customer_order' || row.operation !== 'processing') throw new DomainError(422, 'invalid_tolling_order', 'Select a customer order with the processing kind of operation');
  return row;
}

/** Строки документа заменяются списком: существующие (по id) обновляются, новые добавляются, отсутствующие удаляются.
    Ссылки «на основании» у потомков остаются на сохранённых строках */
async function saveLines(db: Db, ctx: DocCtx, doc: DocumentRow, inputs: DocumentLineInput[], includesVat: boolean, keepHistoricalVat = true): Promise<void> {
  const type = doc.type as DocumentType;
  const meta = DOCUMENT_META[type];
  const existing = await db
    .select({ binId: documentLines.binId, toBinId: documentLines.toBinId, id: documentLines.id, productId: documentLines.productId, vatRate: documentLines.vatRate, unitCode: documentLines.unitCode, unitFactor: documentLines.unitFactor, price: documentLines.price, discountPct: documentLines.discountPct, stockRole: documentLines.stockRole, costItemId: documentLines.costItemId, workCenterId: documentLines.workCenterId, groupName: documentLines.groupName, shipBy: documentLines.shipBy, batchNumber: documentLines.batchNumber, batchProducedAt: documentLines.batchProducedAt, batchExpiresAt: documentLines.batchExpiresAt, vsdUuid: documentLines.vsdUuid, productionComponentId: documentLines.productionComponentId })
    .from(documentLines)
    .where(eq(documentLines.documentId, doc.id));
  const existingIds = new Set(existing.map(e => e.id));
  const prevLine = new Map(existing.map(e => [e.id, e]));
  const prevPrice = new Map(existing.map(e => [e.id, e.price]));
  const prevDiscount = new Map(existing.map(e => [e.id, e.discountPct]));
  const prevRole = new Map(existing.map(e => [e.id, e.stockRole]));
  const prevCostItem = new Map(existing.map(e => [e.id, e.costItemId]));
  const prevCenter = new Map(existing.map(e => [e.id, e.workCenterId]));
  const prevGroup = new Map(existing.map(e => [e.id, e.groupName]));
  const prevShipBy = new Map(existing.map(e => [e.id, e.shipBy]));
  const prevBatch = new Map(existing.map(e => [e.id, e.batchNumber]));
  const prevBatchProduced = new Map(existing.map(e => [e.id, e.batchProducedAt]));
  const prevBatchExpires = new Map(existing.map(e => [e.id, e.batchExpiresAt]));
  const prevVsd = new Map(existing.map(e => [e.id, e.vsdUuid]));
  const prevComponent = new Map(existing.map(e => [e.id, e.productionComponentId]));
  const { pack, defaultVatRate } = await organizationVatDefaults(db, doc.organizationId);
  const resolved = await resolveLines(db, inputs, prevLine, type, pack, defaultVatRate, keepHistoricalVat);
  const selectedBins = resolved.flatMap(l => [
    ...(l.binId && doc.warehouseId ? [{ warehouseId: doc.warehouseId, binId: l.binId }] : []),
    ...(l.toBinId && doc.targetWarehouseId && type === 'stock_transfer' ? [{ warehouseId: doc.targetWarehouseId, binId: l.toBinId }] : []),
  ]);
  const { binIds: enabledBins } = await resolveWarehouseBins(db, ctx.workspaceId, selectedBins);
  // заказ покупателя: комбинация значений параметров с флажком «разрез склада» даёт вариант товара.
  // Вариант создаётся лениво (первый заказ комбинации) и заменяет товар в строке: склад, резервы и документы работают по нему
  if (type === 'customer_order') await resolveLineVariants(db, ctx, resolved);
  await assertMarkingQuantities(db, ctx.workspaceId, doc.organizationId, resolved.map(l => ({ productId: l.productId, qty: dec(l.qty) })));
  await assertRefs(db, { costItemId: resolved.find(l => l.costItemId)?.costItemId ?? null, workCenterId: resolved.find(l => l.workCenterId)?.workCenterId ?? null });
  if (type === 'stock_transfer') await assertTransferComponents(db, resolved.filter(l => l.productionComponentId));
  const keep = new Set(resolved.map(l => l.id));
  const drop = [...existingIds].filter(id => !keep.has(id));
  if (drop.length) await db.delete(documentLines).where(inArray(documentLines.id, drop));
  for (const [i, l] of resolved.entries()) {
    const a = amounts(l, includesVat);
    const values = {
      name: l.name,
      unitCode: l.unitCode,
      unitFactor: l.unitFactor,
      qty: l.qty,
      price: l.price,
      discountPct: l.discountPct,
      vatRate: l.vatRate,
      net: a.net,
      vatAmount: a.vatAmount,
      total: a.total,
      sortOrder: i,
      productId: l.productId,
      bookQty: l.bookQty,
      receivedQty: l.receivedQty,
      // статья и участок строки-услуги (поступление) клиент присылает сам; у прочих типов документов сохраняем прежние
      costItemId: l.costItemId ?? prevCostItem.get(l.id) ?? null,
      workCenterId: l.workCenterId ?? prevCenter.get(l.id) ?? null,
      // вкладка строки отчёта о переработке: продукция, использованное сырьё или отходы
      tollingRole: l.tollingRole ?? null,
      params: l.params ?? {},
      // группа строки (справочно): клиент, не знающий групп, её не сбрасывает
      groupName: l.groupName ?? prevGroup.get(l.id) ?? '',
      // срок отгрузки: undefined — прежний, null — очистить
      shipBy: l.shipBy === undefined ? prevShipBy.get(l.id) ?? null : l.shipBy,
      // партия строки (задача 1187): номер партии и даты — клиент не знающий партий, их не сбрасывает
      binId: l.binId === undefined ? prevLine.get(l.id)?.binId ?? null : l.binId && enabledBins.has(`${doc.warehouseId}:${l.binId}`) ? l.binId : null,
      toBinId: l.toBinId === undefined ? prevLine.get(l.id)?.toBinId ?? null : l.toBinId && enabledBins.has(`${doc.targetWarehouseId}:${l.toBinId}`) ? l.toBinId : null,
      gtdNumber: l.gtdNumber,
      originCountry: l.originCountry,
      batchNumber: l.batchNumber === undefined ? prevBatch.get(l.id) ?? null : l.batchNumber,
      batchProducedAt: l.batchProducedAt === undefined ? prevBatchProduced.get(l.id) ?? null : l.batchProducedAt,
      batchExpiresAt: l.batchExpiresAt === undefined ? prevBatchExpires.get(l.id) ?? null : l.batchExpiresAt,
      // ВСД строки выпуска (задача 1379): undefined — не трогаем, null — очищаем
      vsdUuid: l.vsdUuid === undefined ? prevVsd.get(l.id) ?? null : l.vsdUuid,
      // ссылка на строку состава заказа (только перемещение): undefined — не трогаем, null — снимаем
      productionComponentId: type !== 'stock_transfer' ? null : l.productionComponentId === undefined ? prevComponent.get(l.id) ?? null : l.productionComponentId,
    };
    // приём и возврат давальческого сырья ничего не продают: цена строки нулевая, НДС нет
    if (meta.noPrice) {
      const b = amounts({ ...l, price: '0', vatRate: 'none' }, includesVat);
      Object.assign(values, { price: '0', vatRate: 'none', net: b.net, vatAmount: b.vatAmount, total: b.total });
    }
    if (meta.party === null) {
      // внутренний документ: без НДС и продажной цены, роль строки проставляет сервер
      // у выпуска роль задаёт каждая строка (материал — расход, продукция — приход): её сохраняем при правке
      const role = type === 'production' ? (prevRole.get(l.id) ?? l.stockRole ?? 'out') : lineRole(type);
      const price = await internalPrice(db, ctx, doc, l, prevPrice.get(l.id));
      const b = amounts({ ...l, price, vatRate: 'none' }, includesVat);
      Object.assign(values, { price, vatRate: 'none', stockRole: role, net: b.net, vatAmount: b.vatAmount, total: b.total });
    }
    if (existingIds.has(l.id)) await db.update(documentLines).set(values).where(eq(documentLines.id, l.id));
    else await db.insert(documentLines).values({ ...values, id: l.id, workspaceId: ctx.workspaceId, documentId: doc.id });
  }
  // ручная скидка строки (задача 1179): явный флаг или процент, отличный от сохранённого. Источник записывается сразу, чтобы
  // автопересчёт ниже её не перезаписал. Клиент, не знающий флага, присылает прежний процент авто-строки — она остаётся автоматической
  const autoDiscountType = (DISCOUNT_DOCUMENT_TYPES as readonly string[]).includes(type);
  if (autoDiscountType) {
    const manual = resolved.filter((l, i) => {
      const input = inputs[i];
      if (input?.discountManual !== undefined) return input.discountManual;
      const prev = prevDiscount.get(l.id);
      return prev !== undefined && input?.discountPct !== undefined && dec(prev) !== dec(input.discountPct);
    });
    if (manual.length) await saveLineDiscountSources(db, ctx.workspaceId, manual.map(l => ({ lineId: l.id, source: 'manual' as const, ruleId: null })));
    const toAuto = resolved.filter((_, i) => inputs[i]?.discountManual === false).map(l => l.id);
    if (toAuto.length) await db.delete(documentLineDiscounts).where(inArray(documentLineDiscounts.lineId, toAuto));
  }
  // серийные номера строк (задача 1099): присланный список заменяет прежний
  for (const [i, l] of resolved.entries()) if (inputs[i]?.serials !== undefined) await saveSerials(db, ctx.workspaceId, doc.id, { lineId: l.id }, inputs[i]!.serials!);
  await writeTotals(db, doc.id);
  // автоскидки (задача 1179): автоматически при каждом сохранении черновика продажи (как и по кнопке «Пересчитать скидки»)
  // документ на основании наследует скидки строк: при сохранении не пересчитывается, только по кнопке
  if (autoDiscountType && doc.status === 'draft' && !doc.basedOnId) await applyDiscountsToDraft(db, ctx, doc, undefined);
}

/** Замена строк документа для вариантов КП (quotes.ts) */
export const saveDocumentLines = saveLines;

/** Автоскидки (задача 1179): подбирает правила для каждой строки черновика продажи (все 6 типов — DISCOUNT_DOCUMENT_TYPES) по дате,
    клиенту и виду цен, применяется промокод (если указан), записывает discountPct на строки и источники. Строки с ранее
    поставленной вручную скидкой не трогает (applyAutoDiscountsOnSave). Пересчёт цены/суммы строки и итогов — как при обычном
    сохранении строк. Вызывается и по кнопке «Пересчитать скидки», и автоматически при сохранении черновика (см. saveLines). */
export async function recalcDocumentDiscounts(db: Db, ctx: DocCtx, id: string, promoCode?: string | null): Promise<void> {
  const doc = await loadDoc(db, id, true);
  const type = doc.type as DocumentType;
  if (!(DISCOUNT_DOCUMENT_TYPES as readonly string[]).includes(type)) throw new DomainError(422, 'invalid_document_type', 'Automatic discounts apply only to quotes, orders, invoices, sales, acts and work orders');
  if (doc.status !== 'draft') throw new DomainError(409, 'not_draft', 'A posted or cancelled document cannot be recalculated: unpost it first');
  const applied = await applyDiscountsToDraft(db, ctx, doc, promoCode);
  // null — код снят, строка — код применён, undefined — остаётся сохранённый
  if (promoCode === null) await saveDocumentLoyalty(db, ctx.workspaceId, id, { promoCodeId: null });
  else if (promoCode !== undefined) await saveDocumentLoyaltyRule(db, ctx.workspaceId, id, applied, promoCode);
}

/** Общая реализация пересчёта скидок черновика (используется кнопкой «Пересчитать скидки» и автопересчётом при сохранении строк).
    promoCode === undefined — автопересчёт без явной правки промокода: берётся уже сохранённый на документе (document_loyalty), если есть.
    Не подтягивает промокод снова, чтобы не сбрасывать счётчик использования при каждом автопересчёте.
    promoCode === null — явный сброс промокода (кнопка пересчитает без него). Возвращает promoRuleId применённого промокода. */
async function applyDiscountsToDraft(db: Db, ctx: DocCtx, doc: DocumentRow, promoCode: string | null | undefined): Promise<string | null> {
  const rows = await db.select({ id: documentLines.id, productId: documentLines.productId, qty: documentLines.qty, discountPct: documentLines.discountPct }).from(documentLines).where(eq(documentLines.documentId, doc.id));
  if (!rows.length) return null;
  const dl = await documentLoyaltyOf(db, doc.id);
  let effectivePromoCode: string | null = promoCode ?? null;
  if (promoCode === undefined) {
    if (dl?.promoCodeId) {
      const [pc] = await db.select({ code: promoCodes.code }).from(promoCodes).where(eq(promoCodes.id, dl.promoCodeId)).limit(1);
      // истёкший или исчерпанный сохранённый код не мешает править черновик: скидка просто не действует, при проведении сработает лимит
      effectivePromoCode = pc && (await validPromoCode(db, ctx.workspaceId, pc.code, doc.date)) ? pc.code : null;
    }
  }
  const totals = computeTotals((await db.select({ net: documentLines.net, vatAmount: documentLines.vatAmount, total: documentLines.total, vatRate: documentLines.vatRate }).from(documentLines).where(eq(documentLines.documentId, doc.id))) as any);
  const r = await applyAutoDiscountsOnSave(db, ctx.workspaceId, {
    date: doc.date,
    customerId: doc.counterpartyId,
    documentNetTotal: totals.net,
    promoCode: effectivePromoCode,
    cardId: dl?.loyaltyCardId ?? null,
    lines: rows.map(l => ({ id: l.id, productId: l.productId, qty: l.qty, discountPct: l.discountPct, priceKindId: doc.priceKindId })),
  });
  if (!r.byLine.size) return r.promoRuleId;
  for (const [lineId, d] of r.byLine) await db.update(documentLines).set({ discountPct: d.pct }).where(eq(documentLines.id, lineId));
  // строка без подошедшего правила/карты (0 %, ни ruleId, ни cardId) — запись в document_line_discounts не нужна: следующий
  // автопересчёт должен снова рассматривать её как не прошедшую автоподстановку, а не как 'manual' (иначе промокод/правило,
  // добавленные позже, её больше не увидят). Старую запись (от прежнего правила/карты) всё равно нужно убрать.
  const withSource = [...r.byLine.entries()].filter(([, d]) => d.ruleId || d.cardId);
  const withoutSource = [...r.byLine.keys()].filter(lineId => !withSource.some(([id]) => id === lineId));
  if (withoutSource.length) await db.delete(documentLineDiscounts).where(inArray(documentLineDiscounts.lineId, withoutSource));
  await saveLineDiscountSources(
    db,
    ctx.workspaceId,
    withSource.map(([lineId, d]) => ({
      lineId,
      source: d.ruleId ? ('rule' as const) : ('card' as const),
      ruleId: d.ruleId,
      cardId: d.cardId,
    })),
  );
  await recalcLines(db, doc);
  return r.promoRuleId;
}

async function saveDocumentLoyaltyRule(db: Db, workspaceId: string, documentId: string, promoRuleId: string | null, promoCode: string | null): Promise<void> {
  if (!promoCode) return;
  if (!promoRuleId) return;
  const [row] = await db.select({ id: promoCodes.id }).from(promoCodes).where(and(eq(promoCodes.workspaceId, workspaceId), sql`lower(${promoCodes.code}) = lower(${promoCode})`)).limit(1);
  if (row) await saveDocumentLoyalty(db, workspaceId, documentId, { promoCodeId: row.id });
}

/** Цена строки внутреннего документа: у списания и перемещения — ноль, у оприходования — себестоимость прихода.
    Цену оприходования вправе задать admin и owner, остальным сервер подставляет текущую среднюю */
async function internalPrice(db: Db, ctx: DocCtx, doc: DocumentRow, l: ResolvedLine, prev?: string): Promise<string> {
  const type = doc.type as DocumentType;
  if (type !== 'stock_posting' && type !== 'opening_stock') return '0';
  const canSet = ctx.role === 'owner' || ctx.role === 'admin';
  if (canSet && (dec(l.price) > 0n || type === 'opening_stock' && ctx.explicitOpeningStockCost)) return l.price;
  if (prev !== undefined) return prev;
  const cost = await defaultPostingCost(db, doc.warehouseId, l.productId);
  // себестоимость — за базовую единицу, цена строки — за её единицу (упаковку)
  return dec(l.unitFactor) === 1_000_000n ? cost.cost : fmt(mul(dec(cost.cost), dec(l.unitFactor)), 2);
}

/* ---------------- создание, правка, удаление ---------------- */

/* ---------------- источник привлечения документа ---------------- */

/** Типы документов продаж, у которых есть источник привлечения: он идёт по цепочке КП → заказ → счёт → реализация / акт */
export const ATTRIBUTION_TYPES: readonly DocumentType[] = ['quote', 'customer_order', 'invoice', 'realization', 'act'];
const UTM_KEYS = ['utmSource', 'utmMedium', 'utmCampaign', 'utmContent'] as const;
type UtmKey = (typeof UTM_KEYS)[number];
const UTM_CUSTOM: Record<UtmKey, string> = { utmSource: 'utm_source', utmMedium: 'utm_medium', utmCampaign: 'utm_campaign', utmContent: 'utm_content' };

interface DocAttribution {
  sourceId: string | null;
  campaignId: string | null;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
}

const textOf = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 300) : '');

/** Источник привлечения нового документа продаж. Явно заданное (в том числе null) выигрывает; недостающее подставляется
    из сделки документа, затем из контрагента: источник и кампания — их колонки, метки utm — одноимённые ключи `custom`
    (`utm_source`… — их пишет вебхук формы в лид). Кампания задаёт источник (`resolveAttribution`, 422 `campaign_source_mismatch`). */
async function newDocAttribution(db: Db, ctx: DocCtx, input: Partial<Record<UtmKey, string>> & { sourceId?: string | null; campaignId?: string | null }, dealId: string | null, counterpartyId: string | null): Promise<DocAttribution> {
  const [deal] = dealId ? await db.select({ sourceId: deals.sourceId, campaignId: deals.campaignId, custom: deals.custom }).from(deals).where(eq(deals.id, dealId)).limit(1) : [];
  const [company] = counterpartyId ? await db.select({ sourceId: companies.sourceId, campaignId: companies.campaignId, custom: companies.custom }).from(companies).where(eq(companies.id, counterpartyId)).limit(1) : [];
  let sourceId = input.sourceId;
  let campaignId = input.campaignId;
  if (sourceId === undefined && campaignId === undefined) {
    // источник и кампания берутся парой из первой записи, где источник задан
    const from = [deal, company].find(r => r?.sourceId || r?.campaignId);
    sourceId = from?.sourceId ?? undefined;
    campaignId = from?.campaignId ?? undefined;
  }
  const attr = await resolveAttribution(db, ctx.workspaceId, { sourceId, campaignId });
  const utm = {} as Record<UtmKey, string>;
  for (const k of UTM_KEYS) utm[k] = input[k] !== undefined ? textOf(input[k]) : textOf(deal?.custom?.[UTM_CUSTOM[k]]) || textOf(company?.custom?.[UTM_CUSTOM[k]]);
  return { sourceId: attr.sourceId, campaignId: attr.campaignId, ...utm };
}


export interface DocumentCreateInput {
  id?: string;
  type: DocumentType;
  /** Вид заказ-наряда (только у work_order): пусто — вид по умолчанию */
  workOrderKindId?: string | null;
  /** Заказ на переработку (приём, отчёт о переработке и возврат): по нему берётся давалец */
  tollingOrderId?: string | null;
  organizationId?: string | null;
  /** Организация-получатель (покупатель) для передачи Intercompany */
  targetOrganizationId?: string | null;
  /** Флаг внутригрупповой операции (ВГО) */
  isIntercompany?: boolean;
  /** Подразделение / филиал (ЦФО): undefined — автоподстановка из склада/участка/сотрудника, null — без подразделения */
  departmentId?: string | null;
  currency?: string;
  counterpartyId?: string | null;
  /** Договор: пусто — договор по умолчанию контрагента (если он есть) */
  contractId?: string | null;
  /** Вид цен документа (задача 1178) */
  priceKindId?: string | null;
  warehouseId?: string | null;
  targetWarehouseId?: string | null;
  costItemId?: string | null;
  /** Участок списания: стоимость уходит в косвенные затраты участка (только у списания) */
  workCenterId?: string | null;
  /** Инвестпроект: документ идёт в факт проекта (только у типов из INVESTMENT_FACT_TYPES) */
  investmentProjectId?: string | null;
  /** Объект объектного учёта (задача 1268) */
  objectId?: string | null;
  /** Квартира / помещение объекта (задача 1538, ЛЗК) */
  objectUnitId?: string | null;
  /** Вид перемещения: сразу, «в пути», в эксплуатацию или обратно (только у перемещения между складами) */
  operation?: string;
  /** Получатель в эксплуатацию: участник или участок (ровно один) */
  inUseMemberId?: string | null;
  inUseWorkCenterId?: string | null;
  date?: string;
  dueDate?: string | null;
  priceIncludesVat?: boolean;
  comment?: string;
  responsibleId?: string | null;
  /** Ручное переопределение распределения прибыли (реализация, заказ покупателя, заказ-наряд) */
  profitSplitOverride?: ProfitSplitOverride | null;
  /** Документ-основание: выпуск производства, из которого сделан документ (списание брака) */
  basedOnId?: string | null;
  /** Сделка CRM: документ создан из неё, контрагент по умолчанию — контрагент сделки */
  dealId?: string | null;
  /** Источник привлечения (документы продаж): undefined — подставить из сделки / контрагента, null — без источника */
  sourceId?: string | null;
  campaignId?: string | null;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  lines?: DocumentLineInput[];
  custom?: Record<string, unknown>;
}

/** Вид операции документа: у перемещения и у заказов переработки — из запроса, у производственных — сборка или разборка
    (выпуск по заказу на переработку — «processing»), у остальных типов — из метаданных */
function operationOf(type: DocumentType, input?: string | null): string | null {
  if (type === 'production_order' || type === 'production') {
    const op = input ?? 'assembly';
    const allowed: readonly string[] = [...PRODUCTION_OPERATIONS, ...(DOCUMENT_OPERATION_CHOICES[type] ?? [])];
    if (!allowed.includes(op)) throw new DomainError(422, 'invalid_operation', 'Unknown kind of production operation');
    return op;
  }
  const choices = DOCUMENT_OPERATION_CHOICES[type];
  if (choices) {
    const op = input ?? null;
    if (op !== null && !choices.includes(op as never)) throw new DomainError(422, 'invalid_operation', 'Unknown kind of operation');
    return op ?? DOCUMENT_META[type].operation ?? null;
  }
  if (type !== 'stock_transfer') return DOCUMENT_META[type].operation ?? null;
  const op = input ?? 'transfer';
  if (!TRANSFER_OPERATIONS.includes(op as (typeof TRANSFER_OPERATIONS)[number])) throw new DomainError(422, 'invalid_operation', 'Unknown kind of transfer');
  return op;
}

/** Перемещению «в пути» и обычному перемещению нужен склад-получатель; передаче в эксплуатацию — нет */
const needsTargetWarehouse = (operation: string | null) => operation === 'transfer' || operation === 'in_transit';

/** Получатель имущества в эксплуатацию: участник или участок (ровно один) */
async function assertInUseHolder(db: Db, memberId: string | null, workCenterId: string | null): Promise<void> {
  if ((memberId ? 1 : 0) + (workCenterId ? 1 : 0) !== 1) throw new DomainError(422, 'in_use_holder_required', 'Select who receives the goods: a member or a work center');
  if (memberId) {
    const [m] = await db.select({ id: members.id }).from(members).where(eq(members.id, memberId)).limit(1);
    if (!m) throw new DomainError(422, 'invalid_reference', 'The member does not exist');
  }
  if (workCenterId) {
    const [w] = await db.select({ id: workCenters.id }).from(workCenters).where(eq(workCenters.id, workCenterId)).limit(1);
    if (!w) throw new DomainError(422, 'invalid_reference', 'The work center does not exist');
  }
}

/** Сделка документа: документ с контрагентом создаётся только для сделки с контрагентом; контрагент по умолчанию — контрагент сделки (задача 1252) */
async function resolveDeal(db: Db, dealId: string, partyType: boolean, counterpartyId: string | null): Promise<string> {
  if (!partyType) throw new DomainError(422, 'deal_document_type', 'Only documents with a counterparty can be linked to a deal');
  const [d] = await db.select({ id: deals.id, companyId: deals.companyId, archivedAt: deals.archivedAt }).from(deals).where(eq(deals.id, dealId)).limit(1);
  if (!d) throw new DomainError(422, 'invalid_reference', 'The deal does not exist');
  if (!d.companyId) throw new DomainError(422, 'deal_company_required', 'The deal has no counterparty: set a company on the deal first');
  if (counterpartyId && counterpartyId !== d.companyId) throw new DomainError(422, 'deal_counterparty_mismatch', 'The counterparty differs from the counterparty of the deal');
  return d.companyId;
}

export async function createDocument(db: Db, ctx: DocCtx, input: DocumentCreateInput): Promise<string> {
  const meta = DOCUMENT_META[input.type];
  const [organization] = await db
    .select({ id: organizations.id, country: organizations.country, archivedAt: organizations.archivedAt })
    .from(organizations)
    .where(input.organizationId ? eq(organizations.id, input.organizationId) : isNull(organizations.archivedAt))
    .orderBy(desc(organizations.isDefault), asc(organizations.createdAt))
    .limit(1);
  if (!organization || organization.archivedAt) {
    if (input.organizationId) throw new DomainError(422, 'invalid_reference', 'Organization does not exist or is archived');
    throw new DomainError(422, 'organization_required', 'Add an organization in Settings → Organizations first');
  }
  const organizationId = organization.id;
  let warehouseId = input.warehouseId ?? null;
  if (input.warehouseId === undefined && (meta.stock || meta.reserves || meta.stockRole)) {
    const [w] = await db.select({ id: warehouses.id }).from(warehouses).where(isNull(warehouses.archivedAt)).orderBy(desc(warehouses.isDefault), asc(warehouses.createdAt)).limit(1);
    warehouseId = w?.id ?? null;
  }
  // внутренний документ: контрагента нет, вид операции задаёт тип
  let counterpartyId = meta.party === null ? null : input.counterpartyId ?? null;
  const dealId = input.dealId ?? null;
  if (dealId) counterpartyId = await resolveDeal(db, dealId, meta.party !== null, counterpartyId);
  const operation = operationOf(input.type, input.operation);
  const inUseMemberId = input.type === 'stock_transfer' ? input.inUseMemberId ?? null : null;
  const inUseWorkCenterId = input.type === 'stock_transfer' ? input.inUseWorkCenterId ?? null : null;
  const targetWarehouseId = meta.production ? input.targetWarehouseId ?? null : meta.stockRole === 'transfer' ? (needsTargetWarehouse(operation) ? input.targetWarehouseId ?? null : null) : null;
  const needsCostItem = !!meta.costItemKind || operation === 'to_operation';
  const costItemId = needsCostItem ? input.costItemId ?? null : null;
  // участок списания: себестоимость списанного уходит в косвенные затраты участка (у остальных типов он не нужен)
  const workCenterId = input.type === 'write_off' || input.type === 'material_allocation' ? input.workCenterId ?? null : null;
  // вид заказ-наряда: только у work_order, пусто — вид по умолчанию (его поставит хук создания)
  const workOrderKindId = input.type === 'work_order' ? input.workOrderKindId ?? null : null;
  // заказ на переработку: только у документов переработки (приём, отчёт, возврат)
  const tollingOrderId = meta.tolling ? (input.tollingOrderId ?? null) : null;
  if (tollingOrderId) await assertProcessingOrder(db, tollingOrderId);
  const investmentProjectId = input.investmentProjectId ?? null;
  if (investmentProjectId) await assertInvestmentTarget(db, investmentProjectId, input.type);
  const objectId = input.objectId ?? null;
  if (objectId) await assertObjectRef(db, objectId);
  const objectUnitId = input.objectUnitId ?? null;
  if (objectUnitId) {
    if (!objectId) throw new DomainError(422, 'invalid_reference', 'Select an object before selecting a unit');
    const [u] = await db.select({ id: objectUnits.id }).from(objectUnits).where(and(eq(objectUnits.id, objectUnitId), eq(objectUnits.objectId, objectId))).limit(1);
    if (!u) throw new DomainError(422, 'invalid_reference', 'The unit does not exist in this object');
  }
  // договор: заданный или по умолчанию у контрагента; его условия подставляются в документ
  let contractId: string | null = null;
  let contract: Awaited<ReturnType<typeof defaultContract>> = null;
  if (meta.party !== null && counterpartyId) {
    if (input.contractId) {
      contract = await assertContractOfCompany(db, input.contractId, counterpartyId);
      contractId = contract.id;
    } else {
      contract = await defaultContract(db, counterpartyId);
      contractId = contract?.id ?? null;
    }
  }
  await assertRefs(db, { counterpartyId, warehouseId, targetWarehouseId, costItemId, workCenterId, responsibleId: input.responsibleId });
  const departmentId = input.departmentId === null ? null : await resolveDefaultDepartmentId(db, { departmentId: input.departmentId, warehouseId, workCenterId, memberId: input.responsibleId ?? ctx.memberId });
  const attribution = ATTRIBUTION_TYPES.includes(input.type) ? await newDocAttribution(db, ctx, input, dealId, counterpartyId) : null;
  if (needsTargetWarehouse(operation)) await assertSameWarehouseTransfer(db, ctx.workspaceId, operation, warehouseId, targetWarehouseId);
  if (operation === 'to_operation' || operation === 'from_operation') await assertInUseHolder(db, inUseMemberId, inUseWorkCenterId);
  if (costItemId) await assertCostItemKind(db, input.type, costItemId, operation === 'to_operation' ? 'expense' : undefined);
  const [row] = await db
    .insert(documents)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ctx.workspaceId,
      type: input.type,
      date: input.date ?? today(),
      dueDate: input.dueDate ?? (contract && contract.paymentDays ? addDays(input.date ?? today(), contract.paymentDays) : null),
      state: null,
      operation,
      organizationId,
      targetOrganizationId: input.type === 'intercompany_transfer' ? (input.targetOrganizationId ?? null) : null,
      isIntercompany: input.type === 'intercompany_transfer' ? true : (input.isIntercompany ?? false),
      departmentId,
      currency: input.currency ?? getCountryPack(organization.country).currency,
      counterpartyId,
      dealId,
      contractId,
      priceKindId: meta.party !== null ? (input.priceKindId ?? null) : null,
      warehouseId,
      targetWarehouseId,
      costItemId,
      workCenterId,
      workOrderKindId,
      inUseMemberId,
      inUseWorkCenterId,
      tollingOrderId,
      investmentProjectId,
      objectId,
      objectUnitId,
      basedOnId: input.basedOnId ?? null,
      ...(attribution ?? {}),
      priceIncludesVat: input.priceIncludesVat ?? true,
      comment: input.comment ?? '',
      responsibleId: input.responsibleId ?? ctx.memberId,
      profitSplitOverride: input.profitSplitOverride && (PROFIT_SPLIT_OVERRIDE_TYPES as readonly string[]).includes(input.type) ? input.profitSplitOverride : null,
      custom: input.custom ?? {},
      createdBy: ctx.memberId,
    })
    .returning();
  if (input.lines?.length) await saveLines(db, ctx, row!, input.lines, row!.priceIncludesVat);
  // ресурсы строк-работ заказ-наряда подставляются из норматива работ
  if (input.type === 'work_order') await syncWorkOrderResources(db, ctx, row!.id);
  await DOCUMENT_CREATED_HOOKS[input.type]?.(db, ctx, row!);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.created', entity: 'document', recordId: row!.id, actorId: ctx.memberId, payload: { documentType: input.type } });
  return row!.id;
}

export interface DocumentPatch {
  organizationId?: string | null;
  targetOrganizationId?: string | null;
  isIntercompany?: boolean;
  departmentId?: string | null;
  currency?: string;
  /** Вид заказ-наряда (только у work_order) */
  workOrderKindId?: string | null;
  /** Заказ на переработку (приём, отчёт о переработке, возврат) */
  tollingOrderId?: string | null;
  counterpartyId?: string | null;
  /** Договор документа */
  contractId?: string | null;
  /** Вид цен документа (задача 1178) */
  priceKindId?: string | null;
  warehouseId?: string | null;
  targetWarehouseId?: string | null;
  costItemId?: string | null;
  /** Участок списания: стоимость уходит в косвенные затраты участка (только у списания) */
  workCenterId?: string | null;
  investmentProjectId?: string | null;
  /** Объект объектного учёта (задача 1268) */
  objectId?: string | null;
  /** Квартира / помещение объекта (задача 1538, ЛЗК) */
  objectUnitId?: string | null;
  /** Вид перемещения (только у перемещения между складами) */
  operation?: string;
  /** Получатель в эксплуатацию: участник или участок */
  inUseMemberId?: string | null;
  inUseWorkCenterId?: string | null;
  date?: string;
  dueDate?: string | null;
  priceIncludesVat?: boolean;
  comment?: string;
  responsibleId?: string | null;
  /** Ручное переопределение распределения прибыли (реализация, заказ покупателя, заказ-наряд) */
  profitSplitOverride?: ProfitSplitOverride | null;
  /** Название основного варианта КП (КП и заказ покупателя) */
  variantName?: string | null;
  /** Источник привлечения (документы продаж): рекламный источник, кампания, метки utm_* */
  sourceId?: string | null;
  campaignId?: string | null;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  lines?: DocumentLineInput[];
  custom?: Record<string, unknown>;
}

/** Статья затрат или доходов должна соответствовать виду документа: списание — расходная, оприходование — доходная */
async function assertCostItemKind(db: Db, type: DocumentType, costItemId: string, kind?: 'expense' | 'income'): Promise<void> {
  const meta = DOCUMENT_META[type];
  const want = kind ?? meta.costItemKind;
  if (!want) return;
  const [c] = await db.select({ id: costItems.id, kind: costItems.kind }).from(costItems).where(eq(costItems.id, costItemId)).limit(1);
  if (!c) throw new DomainError(422, 'invalid_reference', 'The cost item does not exist');
  if (c.kind !== want) throw new DomainError(422, 'cost_item_kind_mismatch', want === 'expense' ? 'This document needs an expense cost item' : 'This document needs an income cost item');
}

export async function updateDocument(db: Db, ctx: DocCtx, id: string, patch: DocumentPatch): Promise<void> {
  const doc = await loadDoc(db, id, true);
  const type = doc.type as DocumentType;
  const meta = DOCUMENT_META[type];
  if (doc.status !== 'draft') throw new DomainError(409, 'not_draft', doc.status === 'posted' ? 'A posted document cannot be edited: unpost it first' : 'A cancelled document cannot be edited: restore it first');
  if (patch.organizationId !== undefined && patch.organizationId === null) throw new DomainError(422, 'organization_required', 'A document needs an organization');
  const orgChanged = patch.organizationId !== undefined && patch.organizationId !== doc.organizationId;
  if (doc.numberSeq !== null) {
    // номер принадлежит последовательности (организация, тип, год): сменой организации или года его не сломать
    if (orgChanged) throw new DomainError(422, 'number_locked', 'The document already has a number from this organization: it cannot move to another organization');
    if (patch.date && Number(patch.date.slice(0, 4)) !== doc.numberYear) throw new DomainError(422, 'number_locked', `The document is numbered in ${doc.numberYear}: its date must stay in that year`);
  }
  await assertRefs(db, { organizationId: orgChanged ? patch.organizationId : undefined, counterpartyId: patch.counterpartyId, warehouseId: patch.warehouseId, targetWarehouseId: patch.targetWarehouseId, costItemId: patch.costItemId, workCenterId: patch.workCenterId, responsibleId: patch.responsibleId });
  const operation = patch.operation !== undefined ? operationOf(type, patch.operation) : doc.operation;
  const inUseMemberId = patch.inUseMemberId !== undefined ? patch.inUseMemberId : doc.inUseMemberId;
  const inUseWorkCenterId = patch.inUseWorkCenterId !== undefined ? patch.inUseWorkCenterId : doc.inUseWorkCenterId;
  if (patch.costItemId) await assertCostItemKind(db, type, patch.costItemId, operation === 'to_operation' ? 'expense' : undefined);
  const targetWarehouseId = meta.stockRole === 'transfer' ? (needsTargetWarehouse(operation) ? (patch.targetWarehouseId === undefined ? doc.targetWarehouseId : patch.targetWarehouseId) : null) : doc.targetWarehouseId;
  if (needsTargetWarehouse(operation)) await assertSameWarehouseTransfer(db, ctx.workspaceId, operation, patch.warehouseId === undefined ? doc.warehouseId : patch.warehouseId, targetWarehouseId);
  if (operation === 'to_operation' || operation === 'from_operation') await assertInUseHolder(db, inUseMemberId, inUseWorkCenterId);
  const set: Partial<typeof documents.$inferInsert> = { updatedAt: new Date() };
  if (patch.organizationId) set.organizationId = patch.organizationId;
  if (patch.targetOrganizationId !== undefined && type === 'intercompany_transfer') set.targetOrganizationId = patch.targetOrganizationId;
  if (patch.isIntercompany !== undefined) set.isIntercompany = patch.isIntercompany;
  if (patch.departmentId !== undefined) set.departmentId = patch.departmentId;
  if (patch.currency !== undefined) set.currency = patch.currency;
  let countryChanged = false;
  if (orgChanged && patch.organizationId) {
    const orgs = await db.select({ id: organizations.id, country: organizations.country })
      .from(organizations).where(inArray(organizations.id, [doc.organizationId, patch.organizationId]));
    const previous = getCountryPack(orgs.find(org => org.id === doc.organizationId)?.country);
    const next = getCountryPack(orgs.find(org => org.id === patch.organizationId)?.country);
    countryChanged = previous.code !== next.code;
    if (countryChanged) {
      const lines = await db.select({ vatRate: documentLines.vatRate }).from(documentLines).where(eq(documentLines.documentId, id));
      if (!patch.lines && lines.some(line => !next.vatRates.includes(line.vatRate))) {
        throw new DomainError(422, 'invalid_vat_rate', 'Update the line VAT rates when changing the organization');
      }
      if (patch.currency === undefined && !lines.length && doc.currency === previous.currency) set.currency = next.currency;
    }
  }
  if (patch.counterpartyId !== undefined) set.counterpartyId = meta.party === null ? null : patch.counterpartyId;
  if (patch.priceKindId !== undefined && meta.party !== null) set.priceKindId = patch.priceKindId;
  if (patch.contractId !== undefined && meta.party !== null) {
    if (patch.contractId) {
      const c = await assertContractOfCompany(db, patch.contractId, patch.counterpartyId ?? doc.counterpartyId);
      set.contractId = c.id;
    } else set.contractId = null;
  }
  if (patch.warehouseId !== undefined) set.warehouseId = patch.warehouseId;
  if (patch.operation !== undefined && (type === 'stock_transfer' || type === 'production_order' || type === 'production' || DOCUMENT_OPERATION_CHOICES[type])) set.operation = operation;
  if (patch.tollingOrderId !== undefined && meta.tolling) {
    if (patch.tollingOrderId) await assertProcessingOrder(db, patch.tollingOrderId);
    set.tollingOrderId = patch.tollingOrderId;
  }
  // проверяем только смену проекта: черновик, привязанный до закрытия проекта, по-прежнему правится (проведение его не пустит)
  if (patch.investmentProjectId !== undefined && patch.investmentProjectId !== doc.investmentProjectId) {
    if (patch.investmentProjectId) await assertInvestmentTarget(db, patch.investmentProjectId, type);
    set.investmentProjectId = patch.investmentProjectId;
  }
  if (patch.objectId !== undefined && patch.objectId !== doc.objectId) {
    if (patch.objectId) await assertObjectRef(db, patch.objectId);
    set.objectId = patch.objectId;
  }
  const nextObjectId = patch.objectId === undefined ? doc.objectId : patch.objectId;
  const nextUnitId = patch.objectUnitId === undefined ? (patch.objectId === null ? null : doc.objectUnitId) : patch.objectUnitId;
  if (nextUnitId !== doc.objectUnitId) {
    if (nextUnitId) {
      if (!nextObjectId) throw new DomainError(422, 'invalid_reference', 'Select an object before selecting a unit');
      const [u] = await db.select({ id: objectUnits.id }).from(objectUnits).where(and(eq(objectUnits.id, nextUnitId), eq(objectUnits.objectId, nextObjectId))).limit(1);
      if (!u) throw new DomainError(422, 'invalid_reference', 'The unit does not exist in this object');
    }
    set.objectUnitId = nextUnitId;
  }
  if (patch.inUseMemberId !== undefined && type === 'stock_transfer') set.inUseMemberId = patch.inUseMemberId;
  if (patch.inUseWorkCenterId !== undefined && type === 'stock_transfer') set.inUseWorkCenterId = patch.inUseWorkCenterId;
  if (patch.targetWarehouseId !== undefined && (meta.stockRole === 'transfer' || meta.production)) set.targetWarehouseId = patch.targetWarehouseId;
  if (meta.stockRole === 'transfer' && !needsTargetWarehouse(operation)) set.targetWarehouseId = null;
  if (patch.costItemId !== undefined && (meta.costItemKind || operation === 'to_operation')) set.costItemId = patch.costItemId;
  if (patch.workCenterId !== undefined && (type === 'write_off' || type === 'material_allocation')) set.workCenterId = patch.workCenterId;
  // смена даты черновика в закрытый период запрещена: иначе документ нельзя будет провести
  if (patch.date) await assertPeriodOpen(db, ctx.workspaceId, patch.date);
  if (patch.workOrderKindId !== undefined && type === 'work_order') {
    // закрытый или отменённый заказ-наряд сменой вида не переоткрыть: возврат в работу — сменой состояния (admin+)
    if (patch.workOrderKindId !== doc.workOrderKindId && doc.state) {
      const [cur] = await db.select({ category: documentStates.category }).from(documentStates).where(and(eq(documentStates.kindId, doc.workOrderKindId!), eq(documentStates.key, doc.state))).limit(1);
      if (cur && (cur.category === 'delivered' || cur.category === 'cancelled')) throw new DomainError(422, 'invalid_state', 'A closed work order keeps its kind: move it back to work first');
    }
    // смена вида меняет и набор состояний: документ встаёт в первое состояние нового вида
    set.workOrderKindId = patch.workOrderKindId;
    if (patch.workOrderKindId && patch.workOrderKindId !== doc.workOrderKindId) {
      const [first] = await db.select({ key: documentStates.key }).from(documentStates).where(and(eq(documentStates.kindId, patch.workOrderKindId), eq(documentStates.category, 'new'))).limit(1);
      set.state = first?.key ?? null;
    }
  }
  if (patch.date) set.date = patch.date;
  if (patch.dueDate !== undefined) set.dueDate = patch.dueDate;
  if (patch.priceIncludesVat !== undefined) set.priceIncludesVat = patch.priceIncludesVat;
  if (patch.comment !== undefined) set.comment = patch.comment;
  if (patch.responsibleId !== undefined) set.responsibleId = patch.responsibleId;
  if (patch.profitSplitOverride !== undefined && (PROFIT_SPLIT_OVERRIDE_TYPES as readonly string[]).includes(type)) set.profitSplitOverride = patch.profitSplitOverride;
  if (patch.variantName !== undefined && hasQuoteVariants(type)) set.variantName = patch.variantName;
  if (ATTRIBUTION_TYPES.includes(type)) {
    if (patch.sourceId !== undefined || patch.campaignId !== undefined) {
      const attr = await resolveAttribution(db, ctx.workspaceId, { sourceId: patch.sourceId, campaignId: patch.campaignId }, { sourceId: doc.sourceId, campaignId: doc.campaignId });
      set.sourceId = attr.sourceId;
      set.campaignId = attr.campaignId;
    }
    for (const k of UTM_KEYS) if (patch[k] !== undefined) set[k] = textOf(patch[k]);
  }
  if (patch.custom) set.custom = { ...doc.custom, ...patch.custom };
  const [after] = await db.update(documents).set(set).where(eq(documents.id, id)).returning();
  if (doc.warehouseId !== after!.warehouseId || doc.targetWarehouseId !== after!.targetWarehouseId) {
    await db.update(documentLines).set({
      ...(doc.warehouseId !== after!.warehouseId ? { binId: null } : {}),
      ...(doc.targetWarehouseId !== after!.targetWarehouseId ? { toBinId: null } : {}),
    }).where(eq(documentLines.documentId, id));
  }
  if (patch.lines) {
    await saveLines(db, ctx, after!, patch.lines, after!.priceIncludesVat, !countryChanged);
    // ресурсы строк-работ заказ-наряда подставляются из норматива работ
    if (type === 'work_order') await syncWorkOrderResources(db, ctx, id);
  } else if (patch.priceIncludesVat !== undefined && patch.priceIncludesVat !== doc.priceIncludesVat) await recalcLines(db, after!);
  // гарантийный ремонт: цены нулевые, затраты на системную статью; другой вид снимает статью
  if (type === 'work_order') await syncWarrantyKind(db, ctx, id);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.updated', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { changes: Object.keys(patch) } });
}

/** Удалить можно черновик, у которого никогда не было номера: иначе в нумерации образовалась бы дыра — такой документ отменяют */
export async function deleteDocument(db: Db, ctx: DocCtx, id: string): Promise<void> {
  const doc = await loadDoc(db, id, true);
  if (doc.status !== 'draft') throw new DomainError(409, 'not_draft', 'Only drafts can be deleted: unpost or cancel the document instead');
  if (doc.numberSeq !== null) throw new DomainError(409, 'numbered', 'The document has been posted before and keeps its number: cancel it instead of deleting');
  await db.delete(documents).where(eq(documents.id, id));
  await archiveAttachmentsOf(db, ctx.workspaceId, 'document', id);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.deleted', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: doc.type } });
}

export async function cancelDocument(db: Db, ctx: DocCtx, id: string, reason?: string): Promise<void> {
  const doc = await loadDoc(db, id, true);
  if (doc.status !== 'draft') throw new DomainError(409, 'invalid_status', doc.status === 'posted' ? 'Unpost the document before cancelling it' : 'The document is already cancelled');
  await db.update(documents).set({ status: 'cancelled', cancelReason: reason?.trim() || null, updatedAt: new Date() }).where(eq(documents.id, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.cancelled', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: doc.type, number: doc.number, ...(reason?.trim() ? { reason: reason.trim() } : {}) } });
}

export async function restoreDocument(db: Db, ctx: DocCtx, id: string): Promise<void> {
  const doc = await loadDoc(db, id, true);
  if (doc.status !== 'cancelled') throw new DomainError(409, 'invalid_status', 'Only a cancelled document can be restored');
  await db.update(documents).set({ status: 'draft', cancelReason: null, updatedAt: new Date() }).where(eq(documents.id, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.restored', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: doc.type } });
}

/* ---------------- состояние документа ---------------- */

/** Смена состояния документа (отдельно от проведения). Переход проверяется по метаданным типа (или по состояниям воркспейса,
    если тип их задаёт сам — так у заказ-наряда); событие пишется как document.updated с changes.state —
    автоматизация «поле изменилось» срабатывает без нового триггера.
    Хук типа выполняет побочные действия (перемещение «в пути»: приёмка и её отмена; заказ-наряд: продажа при «выполнен») */
export async function changeDocumentState(db: Db, ctx: DocCtx, id: string, state: string, payload?: StatePayload): Promise<void> {
  const doc = await loadDoc(db, id, true);
  const type = doc.type as DocumentType;
  const meta = DOCUMENT_META[type];
  if (doc.type !== 'price_setting') await assertPeriodOpen(db, ctx.workspaceId, doc.date);
  const provider = STATE_PROVIDERS[type];
  if (!provider) {
    if (!meta.states?.length) throw new DomainError(422, 'state_not_allowed', `A ${meta.label.toLowerCase()} has no states`);
    // состояния есть только у перемещения «в пути»: у обычного перемещения их нет
    if (type === 'stock_transfer' && doc.operation !== 'in_transit') throw new DomainError(422, 'state_not_allowed', 'Only a transfer in transit has states');
    if (!canChangeState(meta, doc.state, state)) throw new DomainError(422, 'invalid_state', `Cannot change the state from "${doc.state ?? 'none'}" to "${state}"`);
  } else {
    // состояния задаёт воркспейс: набор и правила перехода — из провайдера типа
    const states = await provider.states(db, ctx, doc);
    const from = doc.state ? states.find(s => s.key === doc.state) ?? null : null;
    const to = states.find(s => s.key === state);
    if (!to) throw new DomainError(422, 'invalid_state', `Unknown state "${state}"`);
    const verdict = provider.canTransition(from, to, ctx);
    if (!verdict.ok) throw new DomainError(422, 'invalid_state', verdict.message ?? `Cannot change the state from "${doc.state ?? 'none'}" to "${state}"`);
    await provider.assertTransition?.(db, ctx, doc, to);
  }
  const from = doc.state;
  await db.update(documents).set({ state, updatedAt: new Date() }).where(eq(documents.id, id));
  await STATE_HOOKS[type]?.(db, ctx, doc, from, state, payload);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.updated', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { changes: { state: { from, to: state } } } });
}

/* ---------------- нумерация ---------------- */

/** Следующий номер по (организация, тип, год), без повторов.
    В запросе API (режим withSeparateNumbering, numbering.ts) — отдельной транзакцией, сразу закоммиченной: очереди проведений нет,
    но откат проведения оставляет пропуск. Вне него (воркер, сид) — в транзакции вызывающего: строка счётчика заблокирована
    до коммита, откат отменяет приращение, номера идут подряд */
async function nextNumber(db: Db, doc: DocumentRow): Promise<{ number: string; year: number; seq: number }> {
  const year = Number(doc.date.slice(0, 4));
  const bump = (d: Db) =>
    d
      .insert(documentCounters)
      .values({ workspaceId: doc.workspaceId, organizationId: doc.organizationId, type: doc.type, year, lastNumber: 1 })
      .onConflictDoUpdate({ target: [documentCounters.organizationId, documentCounters.type, documentCounters.year], set: { lastNumber: sql`${documentCounters.lastNumber} + 1` } })
      .returning({ n: documentCounters.lastNumber });
  const separate = separateNumberingSql();
  let n: number;
  if (separate) {
    try {
      n = await withContext(separate, { workspaceId: doc.workspaceId }, async (d, tx) => {
        await tx.unsafe(`set local lock_timeout = '${NUMBERING_LOCK_TIMEOUT}'`);
        return (await bump(d))[0]!.n;
      });
    } catch (e) {
      // строку счётчика держит долгая транзакция (проведение воркером): не ждём до дедлайна запроса
      const err = e as { code?: string; cause?: { code?: string } };
      if ((err.cause?.code ?? err.code) === '55P03') throw new DomainError(503, 'numbering_busy', 'Document numbering is busy, try again');
      throw e;
    }
  } else n = (await bump(db))[0]!.n;
  const [orgPref] = await db.select({ docPrefix: organizations.docPrefix }).from(organizations).where(eq(organizations.id, doc.organizationId)).limit(1);
  return { number: formatDocumentNumber(doc.type as DocumentType, year, n, orgPref?.docPrefix), year, seq: n };
}

/** Присваивает номер документу сразу (например, черновику заказа на производство), если его ещё нет; проведение номер не меняет */
export async function assignDocumentNumber(db: Db, id: string): Promise<void> {
  const [doc] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'document not found');
  if (doc.numberSeq !== null) return;
  const num = await nextNumber(db, doc);
  await db.update(documents).set({ number: num.number, numberYear: num.year, numberSeq: num.seq }).where(eq(documents.id, id));
}

/* ---------------- проведение ---------------- */

/** Не больше, чем заказано (исполнение заказа) и не больше, чем отгружено (возврат): суммы проведённых документов цепочки + этот */
async function checkLimits(db: Db, doc: DocumentRow, lines: DocumentLineRow[]): Promise<void> {
  const type = doc.type as DocumentType;
  const isReturn = type === 'customer_return' || type === 'supplier_return';
  if (!DOCUMENT_META[type].fulfils && !isReturn) return;
  const key = (l: DocumentLineRow) => (isReturn ? l.sourceLineId : l.originLineId);
  const refs = [...new Set(lines.map(key).filter((x): x is string => !!x))];
  if (!refs.length) return;
  const limits = await db.select({ id: documentLines.id, qty: documentLines.qty, name: documentLines.name }).from(documentLines).where(inArray(documentLines.id, refs));
  const col = isReturn ? documentLines.sourceLineId : documentLines.originLineId;
  const doneRows = await db
    .select({ ref: col, qty: sql<string>`sum(${documentLines.qty})` })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(and(inArray(col, refs), eq(documents.status, 'posted'), isReturn ? eq(documents.type, type) : inArray(documents.type, FULFIL_TYPES), ne(documents.id, doc.id)))
    .groupBy(col);
  const done = new Map(doneRows.map(r => [r.ref!, dec(r.qty)]));
  const mine = new Map<string, bigint>();
  for (const l of lines) {
    const k = key(l);
    if (k) mine.set(k, (mine.get(k) ?? 0n) + dec(l.qty));
  }
  for (const lim of limits) {
    const total = (done.get(lim.id) ?? 0n) + (mine.get(lim.id) ?? 0n);
    if (total > dec(lim.qty)) {
      const msg = isReturn ? `"${lim.name}": more is returned (${fmt(total, 3)}) than was ${type === 'customer_return' ? 'shipped' : 'received'} (${fmt(dec(lim.qty), 3)})` : `"${lim.name}": ${fmt(total, 3)} would be fulfilled, but only ${fmt(dec(lim.qty), 3)} was ordered`;
      throw new DomainError(422, isReturn ? 'over_return' : 'over_fulfilment', msg);
    }
  }
}

export async function postDocument(db: Db, ctx: DocCtx, id: string): Promise<string[]> {
  const doc = await loadDoc(db, id, true);
  const type = doc.type as DocumentType;
  const meta = DOCUMENT_META[type];
  if (doc.status !== 'draft') throw new DomainError(409, 'invalid_status', doc.status === 'posted' ? 'The document is already posted' : 'A cancelled document cannot be posted: restore it first');
  if (doc.type !== 'price_setting') await assertPeriodOpen(db, ctx.workspaceId, doc.date);
  if (doc.investmentProjectId && !(await investmentOpen(db, doc.investmentProjectId))) throw new DomainError(422, 'investment_closed', 'The investment project is closed or archived: unlink it before posting');
  if (meta.party && !doc.counterpartyId) throw new DomainError(422, 'counterparty_required', meta.party === 'customer' ? 'Select a customer before posting' : 'Select a supplier before posting');
  // документ закупки с контрагентом без флажка «Поставщик» — ставим флажок
  if (meta.party === 'supplier' && doc.counterpartyId) {
    await db.update(companies).set({ isSupplier: true }).where(and(eq(companies.workspaceId, ctx.workspaceId), eq(companies.id, doc.counterpartyId), eq(companies.isSupplier, false)));
  }
  // договор: должен быть того же контрагента и организации и действовать на дату документа
  const contractWarnings: string[] = [];
  if (doc.contractId) {
    const c = await assertContractOfCompany(db, doc.contractId, doc.counterpartyId);
    if (c.organizationId !== doc.organizationId) throw new DomainError(422, 'contract_mismatch', 'The contract belongs to another organization');
    if (doc.date < c.validFrom || (c.validTo && doc.date > c.validTo)) throw new DomainError(422, 'contract_not_valid', `The contract is not valid on ${doc.date}`);
    if (c.isService) {
      // номенклатура вне тарифного плана: разрешить, предупредить или запретить
      const planProducts = await contractPlanProductIds(db, doc.contractId);
      const outside = (await contractDocumentProducts(db, id)).filter(l => !planProducts.includes(l.productId));
      if (outside.length) {
        if (c.extraProductPolicy === 'forbid') throw new DomainError(422, 'extra_product_forbidden', `«${outside[0]!.name}» is not in the tariff plan: selling it under this contract is forbidden`);
        if (c.extraProductPolicy === 'warn') contractWarnings.push(`«${outside.map(l => l.name).join('», «')}» is not in the tariff plan`);
      }
    }
  }
  // рейтинг поставщика: политика при уровне D (задача 1276)
  if (type === 'supplier_order' && doc.counterpartyId) {
    const srSettings = await loadSupplierRatingSettings(db, ctx.workspaceId);
    if (srSettings.dPolicy !== 'none') {
      const level = await supplierRatingLevelOf(db, ctx.workspaceId, doc.counterpartyId);
      if (level === 'D') {
        if (srSettings.dPolicy === 'block') throw new DomainError(422, 'supplier_rating_blocked', 'Supplier rating level D');
        contractWarnings.push('supplier_rating_level_d');
      }
    }
  }
  await assertRefs(db, { organizationId: doc.organizationId, warehouseId: doc.warehouseId, targetWarehouseId: doc.targetWarehouseId, costItemId: doc.costItemId });
  if (doc.basedOnId) {
    const [base] = await db.select({ status: documents.status, number: documents.number, type: documents.type }).from(documents).where(eq(documents.id, doc.basedOnId)).limit(1);
    // заказ-наряд — исключение: счёт по нему выставляют до выполнения (предоплата)
    if (base && base.status !== 'posted' && base.type !== 'work_order') throw new DomainError(422, 'base_not_posted', `Post the basis document${base.number ? ` ${base.number}` : ''} first`);
  }
  const lines = await recalcLines(db, doc);
  await assertMarkingQuantities(db, ctx.workspaceId, doc.organizationId, lines.map(l => ({ productId: l.productId, qty: dec(l.qty) })));
  // маркировка (задача 1382, п. 12): отгрузка поэкземплярного товара требует кодов по количеству строки
  if (type === 'realization') await assertShipmentMarkingReady(db, ctx, doc, lines);
  // статью затрат несут только строки-услуги поступления — товар двигает склад, услуга становится косвенной затратой
  await assertServiceCostItems(db, type, lines);
  const hook = DOCUMENT_HOOKS[type];
  if (hook?.check) await hook.check(db, ctx, doc, lines);
  else if (!lines.length) throw new DomainError(422, 'no_lines', 'Add at least one line before posting');
  await checkLimits(db, doc, lines);

  const prodRows = await db.select({ id: products.id, kind: products.kind, isKit: products.isKit }).from(products).where(inArray(products.id, [...new Set(lines.map(l => l.productId))]));
  const kinds = new Map(prodRows.map(p => [p.id, p.kind]));
  const isKitMap = new Map(prodRows.map(p => [p.id, p.isKit]));
  const goods = lines.filter(l => kinds.get(l.productId) === 'goods');
  const hasKits = goods.some(l => isKitMap.get(l.productId));
  const kitAllowed = type === 'quote' || type === 'customer_order' || type === 'invoice' || type === 'act' || type === 'realization' || type === 'customer_return' || type === 'work_order';
  if (hasKits && !kitAllowed) throw new DomainError(422, 'kit_not_stockable', 'Kit products do not have their own stock and can only be sold or returned');
  if (type === 'inventory_count') await checkInventorySerials(db, { id: doc.id, warehouseId: doc.warehouseId }, goods.map(l => ({ id: l.id, productId: l.productId, qty: l.qty, name: l.name })));
  if (type === 'inventory_count' && !doc.warehouseId) throw new DomainError(422, 'warehouse_required', 'Select a warehouse before posting');
  // возврат из эксплуатации склад не меняет — склад ему не нужен
  const needsWarehouse = meta.stock || (meta.stockRole && doc.operation !== 'from_operation');
  if (goods.length && needsWarehouse && !doc.warehouseId) throw new DomainError(422, 'warehouse_required', 'Select a warehouse before posting');
  if (meta.costItemKind) {
    if (!doc.costItemId) throw new DomainError(422, 'cost_item_required', meta.costItemKind === 'expense' ? 'Select an expense cost item before posting' : 'Select an income cost item before posting');
    await assertCostItemKind(db, type, doc.costItemId);
  }
  if (type === 'intercompany_transfer') {
    const invSettings = await loadInventorySettings(db, ctx.workspaceId);
    await postIntercompanyTransfer(db, ctx, doc, async physMoves => {
      await applyStockMoves(
        db,
        ctx.workspaceId,
        { id: doc.id, date: doc.date },
        physMoves.map(m => ({ warehouseId: m.warehouseId, productId: m.productId, lineId: m.lineId, qty: dec(m.qty), direction: m.direction, costFromLine: m.direction === 'in' })),
        invSettings,
      );
    });
  } else if (hook?.post) {
    // свой тип документа проводит сам (выпуск: списание материалов и приход продукции по себестоимости)
    await hook.post(db, ctx, doc, lines);
  } else if (goods.length) {
    await applyDocumentMoves(db, ctx, doc, lines);
  }

  // прослеживаемость партий (задача 1253): связи «сырьё → продукция», «склад-источник → получатель»
  // и давальческое сырьё. Пишутся после движений склада, отмена проведения их удаляет.
  if (type === 'production' || type === 'stock_transfer' || type === 'tolling_receipt' || type === 'tolling_report' || type === 'tolling_return') {
    await recordStockBatchLinks(db, ctx.workspaceId, id);
  }

  // лояльность (задача 1179): списание баллов уменьшает суммы строк до начисления взаиморасчётов
  if ((LOYALTY_SALE_TYPES as readonly string[]).includes(type) && (await applyLoyaltyRedemption(db, ctx, doc))) await writeTotals(db, id);
  if ((LOYALTY_RETURN_TYPES as readonly string[]).includes(type) && doc.basedOnId && (await applyLoyaltyReturnRefund(db, ctx, doc, doc.basedOnId))) await writeTotals(db, id);

  // комплекты товаров (задача #1183): фиксируем распределение итоговой выручки (после лояльности) и себестоимость составляющих
  const kitStockLines = goods.filter(l => isKitMap.get(l.productId) && (type === 'realization' || type === 'customer_return' || type === 'work_order'));
  if (kitStockLines.length) {
    const finalLines = await linesOf(db, id);
    const finalById = new Map(finalLines.map(l => [l.id, l]));
    const expandedByLine = await resolveKitComponentsForLines(db, ctx.workspaceId, type, kitStockLines);
    await recordDocumentKitItems(db, ctx.workspaceId, { id: doc.id, priceIncludesVat: doc.priceIncludesVat }, kitStockLines.map(l => finalById.get(l.id)!), expandedByLine);
  }

  const num = doc.numberSeq === null ? await nextNumber(db, doc) : null;
  await db
    .update(documents)
    .set({ status: 'posted', postedAt: new Date(), postedBy: ctx.memberId, updatedAt: new Date(), ...(num ? { number: num.number, numberYear: num.year, numberSeq: num.seq } : {}) })
    .where(eq(documents.id, id));

  await syncAfterChange(db, ctx, doc, lines, true);
  await hook?.afterPost?.(db, ctx, doc, lines);
  // контроль бюджета объекта (задача 1270): факт считается после записи движений и статуса,
  // block бросает 422 budget_exceeded и откатывает проведение, warn добавляет код предупреждения в ответ
  contractWarnings.push(...(await documentBudgetWarnings(db, ctx, { id, type, objectId: doc.objectId })));
  // контроль ЛЗК объекта (задача 1538): списание/перемещение на объект проверяется по лимиту и увеличивает issued_qty
  contractWarnings.push(...(await applyLzkOnPost(db, ctx, { id, type, operation: doc.operation, objectId: doc.objectId, objectUnitId: doc.objectUnitId }, lines)));
  // взаиморасчёты (задача 1174б): начисление долга контрагента и зачёт авансов
  await postAccrual(db, ctx.workspaceId, id);
  // повторные продажи (задача 1133): у покупателя ставится дата следующего контакта
  await applySaleNextContact(db, ctx, doc, lines);
  const [after] = await db.select({ number: documents.number, total: documents.total }).from(documents).where(eq(documents.id, id)).limit(1);
  // лояльность (задача 1179): списание/начисление баллов по карте, промокод — на продажах; частичное сторно баллов — на возврате
  if ((LOYALTY_SALE_TYPES as readonly string[]).includes(type)) await applyLoyaltyOnPost(db, ctx, { ...doc, number: after!.number, total: after!.total });
  else if ((LOYALTY_RETURN_TYPES as readonly string[]).includes(type) && doc.basedOnId) await applyLoyaltyOnReturn(db, ctx, { ...doc, number: after!.number, total: after!.total }, doc.basedOnId);
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.posted', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: type, number: after!.number, total: after!.total, warnings: contractWarnings } });
  return contractWarnings;
}

/** Разворачивает строки комплектов: при возврате на основании реализации берёт снимок исходной строки. */
async function resolveKitComponentsForLines(db: Db, workspaceId: string, type: DocumentType, kitLines: DocumentLineRow[]): Promise<Map<string, ExpandedKitComponent[]>> {
  const out = new Map<string, ExpandedKitComponent[]>();
  if (!kitLines.length) return out;
  const fromSource = type === 'customer_return'
    ? await sourceKitComponentsOf(db, workspaceId, kitLines.map(l => l.sourceLineId).filter((x): x is string => !!x))
    : new Map<string, ExpandedKitComponent[]>();
  const toExpand: DocumentLineRow[] = [];
  for (const l of kitLines) {
    const snap = l.sourceLineId ? fromSource.get(l.sourceLineId) : undefined;
    if (snap?.length) out.set(l.id, snap);
    else toExpand.push(l);
  }
  if (toExpand.length) {
    const expanded = await expandKitProducts(db, workspaceId, toExpand.map(l => l.productId));
    for (const l of toExpand) out.set(l.id, expanded.get(l.productId) ?? []);
  }
  return out;
}

/** Движения склада по документу (общий путь): план строк → расходы и приходы. Продажи, закупки и обычное перемещение.
    Комплекты разворачиваются в составляющие без производства и собственного остатка комплекта.
    Приход перемещения — по фактической цене расхода той же строки, поэтому товар переезжает по своей себестоимости */
export async function applyDocumentMoves(db: Db, ctx: DocCtx, doc: DocumentRow, lines: DocumentLineRow[]): Promise<void> {
  const type = doc.type as DocumentType;
  const prodRows = await db.select({ id: products.id, kind: products.kind, isKit: products.isKit }).from(products).where(inArray(products.id, [...new Set(lines.map(l => l.productId))]));
  const kinds = new Map(prodRows.map(p => [p.id, p.kind]));
  const isKitMap = new Map(prodRows.map(p => [p.id, p.isKit]));
  const goods = lines.filter(l => kinds.get(l.productId) === 'goods');
  if (!goods.length) return;
  const regularGoods = goods.filter(l => !isKitMap.get(l.productId));
  const kitGoods = goods.filter(l => isKitMap.get(l.productId));
  if (kitGoods.length && type !== 'realization' && type !== 'customer_return' && type !== 'work_order') {
    throw new DomainError(422, 'kit_not_stockable', 'Kit products do not have their own stock and can only be sold or returned');
  }
  const regularPlan = stockPlan({ type, warehouseId: doc.warehouseId, targetWarehouseId: doc.targetWarehouseId }, regularGoods.map(l => ({ id: l.id, productId: l.productId, qty: l.qty, stockRole: l.stockRole })));
  const kitPlan = stockPlan({ type, warehouseId: doc.warehouseId, targetWarehouseId: doc.targetWarehouseId }, kitGoods.map(l => ({ id: l.id, productId: l.productId, qty: l.qty, stockRole: l.stockRole })));
  if (!regularPlan.length && !kitPlan.length) return;
  const [org] = await db.select({ taxSystem: organizations.taxSystem }).from(organizations).where(eq(organizations.id, doc.organizationId)).limit(1);
  const returnCosts = type === 'customer_return' ? await sourceMoveCosts(db, regularGoods.map(l => l.sourceLineId).filter((x): x is string => !!x)) : new Map<string, bigint>();
  const returnProductCosts = type === 'customer_return' ? await sourceMoveProductCosts(db, kitGoods.map(l => l.sourceLineId).filter((x): x is string => !!x)) : new Map<string, bigint>();
  const byLine = new Map(lines.map(l => [l.id, l]));
  // решения ОТК (задача 1186): возврат поставщику и списание на статью «брак» разрешены с карантина и для партий не в ok
  let qualityExit = type === 'supplier_return';
  if (type === 'write_off') {
    const itemIds = [...new Set([doc.costItemId, ...lines.map(l => l.costItemId)].filter((x): x is string => !!x))];
    if (itemIds.length) qualityExit = (await db.select({ id: costItems.id }).from(costItems).where(and(inArray(costItems.id, itemIds), eq(costItems.systemKey, 'brak'))).limit(1)).length > 0;
  }
  const reqs: MoveRequest[] = regularPlan.map(m => {
    const l = byLine.get(m.lineId)!;
    const req: MoveRequest = {
      warehouseId: m.warehouseId, productId: m.productId, lineId: m.lineId, qty: dec(m.qty), direction: m.direction,
      binId: type === 'stock_transfer' && m.direction === 'in' ? l.toBinId : l.binId,
      gtdNumber: l.gtdNumber, originCountry: l.originCountry,
    };
    if (m.transfer) req.transfer = true; // расход в составе перемещения (карантин снимается перемещением)
    if (qualityExit && m.direction === 'out') req.qualityExit = true;
    if (type === 'receipt') req.cost = div(dec(org?.taxSystem === 'usn' ? l.total : l.net), dec(l.qty)); // при УСН входной НДС входит в себестоимость
    if (type === 'customer_return' && l.sourceLineId && returnCosts.has(l.sourceLineId)) req.cost = returnCosts.get(l.sourceLineId);
    // цена оприходования — себестоимость прихода; цена строки за её единицу, себестоимость — за базовую
    if (type === 'stock_posting' || type === 'opening_stock') req.cost = div(dec(l.price), dec(l.unitFactor));
    if (type === 'stock_transfer' && m.direction === 'in') req.costFromLine = true; // приход по фактической цене расхода
    return req;
  });
  if (kitPlan.length) {
    const expandedByLine = await resolveKitComponentsForLines(db, ctx.workspaceId, type, kitGoods);
    for (const m of kitPlan) {
      const l = byLine.get(m.lineId)!;
      const comps = expandedByLine.get(m.lineId) ?? [];
      for (const c of comps) {
        const compQty = roundDiv(dec(m.qty) * dec(c.qtyPerKit), 1_000_000n);
        if (compQty <= 0n) throw new DomainError(422, 'invalid_qty', `"${c.name}": the quantity must be greater than zero`);
        const req: MoveRequest = {
          warehouseId: m.warehouseId,
          productId: c.componentProductId,
          lineId: m.lineId,
          qty: compQty,
          direction: m.direction,
          binId: l.binId,
          gtdNumber: l.gtdNumber,
          originCountry: l.originCountry,
        };
        if (type === 'customer_return' && l.sourceLineId) {
          const srcCost = returnProductCosts.get(`${l.sourceLineId}:${c.componentProductId}`);
          if (srcCost !== undefined) req.cost = srcCost;
        }
        reqs.push(req);
      }
    }
  }
  const regularIds = new Set(regularGoods.map(l => l.id));
  const invSettings = await loadInventorySettings(db, ctx.workspaceId);
  await applyStockMoves(db, ctx.workspaceId, { id: doc.id, date: doc.date }, reqs, invSettings, {
    // партии строк (задача 1187): номер партии и даты прихода — по ним создаются партии
    lineBatches: new Map(lines.filter(l => regularIds.has(l.id) && l.batchNumber).map(l => [l.id, { number: l.batchNumber, producedAt: l.batchProducedAt, expiresAt: l.batchExpiresAt }])),
  });
  // Intercompany: при включённом учёте дублируем складские движения в регистр владения по организациям
  if (invSettings.useIntercompany && reqs.length) {
    const written = await db.select().from(stockMoves).where(and(eq(stockMoves.workspaceId, ctx.workspaceId), eq(stockMoves.documentId, doc.id)));
    if (written.length) {
      await applyOrgStockDeltas(
        db,
        ctx.workspaceId,
        written.map(m => ({
          organizationId: doc.organizationId,
          warehouseId: m.warehouseId,
          productId: m.productId,
          documentId: doc.id,
          documentLineId: m.documentLineId,
          qty: m.qty,
          cost: m.cost,
          movedAt: m.movedAt,
        })),
      );
    }
  }
}

/** repost — документ снимается, чтобы сразу провести заново (дописывание в документ дня): свои запреты отмены не проверяются */
export async function unpostDocument(db: Db, ctx: DocCtx, id: string, opts: { repost?: boolean } = {}): Promise<void> {
  const doc = await loadDoc(db, id, true);
  const type = doc.type as DocumentType;
  if (doc.status !== 'posted') throw new DomainError(409, 'invalid_status', 'Only a posted document can be unposted');
  if (doc.type !== 'price_setting') await assertPeriodOpen(db, ctx.workspaceId, doc.date);
  const kids = await db.select({ id: documents.id, type: documents.type, number: documents.number }).from(documents).where(and(eq(documents.basedOnId, id), eq(documents.status, 'posted')));
  if (kids.length)
    throw new DomainError(409, 'has_posted_children', `Unpost the documents created from this one first: ${kids.map(k => k.number ?? DOCUMENT_META[k.type as DocumentType].label).join(', ')}`, { documents: kids });
  // дополнительные расходы (задача 1385): приход нельзя снять, пока на него отнесены проведённые расходы —
  // доли остались бы без прихода, а «на основании» их уже не пересчитать
  const landedParents = await db
    .select({ documentId: landedCostLines.documentId })
    .from(landedCostLines)
    .where(and(eq(landedCostLines.workspaceId, ctx.workspaceId), eq(landedCostLines.baseDocumentId, id)));
  if (landedParents.length) {
    const links = await db
      .select({ id: documents.id, number: documents.number })
      .from(documents)
      .where(and(inArray(documents.id, [...new Set(landedParents.map(l => l.documentId))]), eq(documents.status, 'posted')))
      .limit(5);
    if (links.length) throw new DomainError(409, 'has_posted_landed_costs', `Unpost the additional costs applied to this document first: ${links.map(l => l.number ?? 'draft').join(', ')}`, { documents: links });
  }
  // свои проверки типа документа: например, промежуточный этап нельзя снимать, если следующий уже выполнен
  if (!opts.repost) await DOCUMENT_HOOKS[type]?.beforeUnpost?.(db, ctx, doc);
  // ЭДО (задача 1528): отправленный/подписанный документ ЭДО блокирует отмену проведения до аннулирования
  if (!opts.repost) await assertDocumentNotSentToEdo(db, ctx.workspaceId, id);
  // маркировка (задача 1382): отмена проведения освобождает привязанные коды — их можно отгрузить другим документом.
  // При repost документ сразу проводится заново, поэтому привязка остаётся.
  if (!opts.repost) await releaseShipmentCodes(db, ctx, id);
  // отмена проведения возвращает движения склада (у внутренних документов — обе стороны перемещения)
  await revertStockMoves(db, ctx.workspaceId, id, await loadInventorySettings(db, ctx.workspaceId));
  if (type === 'intercompany_transfer') await unpostIntercompanyTransfer(db, ctx.workspaceId, id);
  else await revertOrgStockMoves(db, ctx.workspaceId, id);
  // прослеживаемость партий (задача 1253): связи документа больше не действительны
  await removeStockBatchLinks(db, ctx.workspaceId, id);
  await db.delete(documentLineKitItems).where(and(eq(documentLineKitItems.workspaceId, ctx.workspaceId), eq(documentLineKitItems.documentId, id)));
  await db.update(documents).set({ status: 'draft', postedAt: null, postedBy: null, updatedAt: new Date() }).where(eq(documents.id, id));
  const docLines = await linesOf(db, id);
  await syncAfterChange(db, ctx, { ...doc, status: 'draft' }, docLines, false);
  await revertLzkOnUnpost(db, ctx, { id, type, operation: doc.operation, objectId: doc.objectId, objectUnitId: doc.objectUnitId }, docLines);
  await DOCUMENT_HOOKS[doc.type as DocumentType]?.afterUnpost?.(db, ctx, { ...doc, status: 'draft' }, docLines);
  if (!isCashDocType(doc.type)) await removeSettlementMoves(db, ctx.workspaceId, id);
  // лояльность (задача 1179): сторно баллов, начисленных/списанных при проведении; возврат счётчика промокода
  if ((LOYALTY_SALE_TYPES as readonly string[]).includes(type)) {
    await reverseLoyaltyOnUnpost(db, ctx, doc);
    await recalcLines(db, doc);
  } else if ((LOYALTY_RETURN_TYPES as readonly string[]).includes(type)) {
    await reverseLoyaltyOnReturnUnpost(db, ctx, doc);
    await recalcLines(db, doc);
  }
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.unposted', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { documentType: type, number: doc.number } });
}

/** Резервы затронутых заказов: сам заказ (его строки) или заказы, которые исполняет документ (по originLineId).
    Здесь же косвенные затраты периода: при проведении они набираются, при отмене — очищаются */
async function syncAfterChange(db: Db, ctx: DocCtx, doc: DocumentRow, lines: DocumentLineRow[], posted: boolean): Promise<void> {
  const reserves = DOCUMENT_META[doc.type as DocumentType].reserves;
  const ids = reserves ? lines.map(l => l.id) : lines.map(l => l.originLineId).filter((x): x is string => !!x);
  if (ids.length) await syncReservations(db, ctx.workspaceId, ids);
  // косвенные затраты периода: набираются при проведении и очищаются при отмене.
  // У «Прочих затрат» строк товаров нет — их набирает хук проведения этого типа
  if (doc.type === 'other_costs' || doc.type === 'sales_plan' || doc.type === 'payroll' || doc.type === 'payroll_statement' || doc.type === 'price_setting' || doc.type === 'landed_cost') return;
  if (posted) await syncPeriodCosts(db, ctx, doc, lines);
  else await clearPeriodCosts(db, ctx.workspaceId, doc.id);
}

/* ---------------- на основании ---------------- */

/** Создаёт черновик указанного типа из документа: шапка и строки копируются, связь хранится в based_on_id и в строках (source / origin).
    Для документов, исполняющих заказ, количество строки = остаток к исполнению (заказано − уже в документах цепочки); для возвратов — остаток к возврату */
export async function createBasedOn(db: Db, ctx: DocCtx, sourceId: string, target: DocumentType, opts: { shipBy?: string } = {}): Promise<string> {
  const src = await loadDoc(db, sourceId);
  const srcType = src.type as DocumentType;
  if (src.status === 'cancelled') throw new DomainError(422, 'invalid_based_on', 'A cancelled document cannot be a basis');
  if (!basedOnTargets(srcType).includes(target)) throw new DomainError(422, 'invalid_based_on', `${DOCUMENT_META[target].label} cannot be created from ${DOCUMENT_META[srcType].label.toLowerCase()}`);
  // гарантийный ремонт не продаётся: счёт, акт и реализация на его основании недоступны
  if (srcType === 'work_order' && ['invoice', 'act', 'realization'].includes(target) && (await workOrderKindType(db, src.workOrderKindId)) === 'warranty') throw new DomainError(422, 'warranty_no_billing', 'A warranty repair has no revenue: invoices, acts and shipments cannot be created from it');
  const srcLines = await linesOf(db, sourceId);
  const isOrder = DOCUMENT_META[srcType].isOrder === true;
  const isReturn = DOCUMENT_META[target].isReturn === true;
  const fulfils = DOCUMENT_META[target].fulfils;

  // уже запланированное: непроведённые и проведённые (но не отменённые) документы-исполнители / возвраты по тем же строкам
  const refCol = isReturn ? documentLines.sourceLineId : documentLines.originLineId;
  const refIds = srcLines.map(l => (isReturn ? l.id : (isOrder ? l.id : l.originLineId))).filter((x): x is string => !!x);
  const plannedRows = refIds.length && (fulfils || isReturn)
    ? await db
        .select({ ref: refCol, qty: sql<string>`sum(${documentLines.qty})` })
        .from(documentLines)
        .innerJoin(documents, eq(documents.id, documentLines.documentId))
        .where(and(inArray(refCol, refIds), ne(documents.status, 'cancelled'), isReturn ? eq(documents.type, target) : inArray(documents.type, FULFIL_TYPES)))
        .groupBy(refCol)
    : [];
  const planned = new Map(plannedRows.map(r => [r.ref!, dec(r.qty)]));
  const originQty = new Map<string, bigint>();
  if (fulfils && !isOrder) {
    const origins = [...new Set(srcLines.map(l => l.originLineId).filter((x): x is string => !!x))];
    if (origins.length) for (const o of await db.select({ id: documentLines.id, qty: documentLines.qty }).from(documentLines).where(inArray(documentLines.id, origins))) originQty.set(o.id, dec(o.qty));
  }

  // «Отгрузка по дату»: реализация на основании заказа берёт только строки со сроком отгрузки не позже даты отбора
  // (строка без срока в отбор по дате не попадает); без даты — все строки
  const cutoff = srcType === 'customer_order' && target === 'realization' ? opts.shipBy : undefined;
  let cutOff = 0;
  const newLines: DocumentLineInput[] = [];
  const meta: { source: string; origin: string | null }[] = [];
  for (const l of srcLines) {
    if (cutoff && !(l.shipBy && l.shipBy <= cutoff)) {
      cutOff++;
      continue;
    }
    let qty = dec(l.qty);
    if (isReturn) qty = dec(l.qty) - (planned.get(l.id) ?? 0n);
    else if (fulfils) {
      const origin = isOrder ? l.id : l.originLineId;
      if (origin) {
        const total = isOrder ? dec(l.qty) : (originQty.get(origin) ?? dec(l.qty));
        const left = total - (planned.get(origin) ?? 0n);
        qty = left < qty ? left : qty;
      }
    }
    if (qty <= 0n) continue;
    newLines.push({ productId: l.productId, name: l.name, unitCode: l.unitCode, unitFactor: l.unitFactor, qty: fmt(qty, 3), price: l.price, discountPct: l.discountPct, vatRate: l.vatRate as VatRate, groupName: l.groupName, shipBy: l.shipBy, gtdNumber: l.gtdNumber, originCountry: l.originCountry });
    meta.push({ source: l.id, origin: isOrder ? l.id : l.originLineId });
  }
  if (!newLines.length && cutOff) throw new DomainError(422, 'nothing_by_ship_date', 'No order line has a shipping date up to the chosen date');
  if (!newLines.length) throw new DomainError(422, 'nothing_to_create', isReturn ? 'Everything has already been returned' : 'Everything from this document is already covered by other documents');

  const id = await createDocument(db, ctx, {
    type: target,
    organizationId: src.organizationId,
    currency: src.currency,
    counterpartyId: src.counterpartyId,
    // документ на основании остаётся в той же сделке
    dealId: src.dealId,
    warehouseId: src.warehouseId ?? undefined,
    priceIncludesVat: src.priceIncludesVat,
    comment: src.comment,
    dueDate: target === 'invoice' ? src.dueDate : null,
    // инвестпроект переходит в документ-исполнитель и возврат, если проект ещё принимает документы
    investmentProjectId: src.investmentProjectId && isInvestmentFactType(target) && (await investmentOpen(db, src.investmentProjectId)) ? src.investmentProjectId : null,
    basedOnId: sourceId,
    // ручное переопределение долей прибыли идёт по цепочке: заказ покупателя → реализация / заказ-наряд
    profitSplitOverride: (PROFIT_SPLIT_OVERRIDE_TYPES as readonly string[]).includes(target) ? (src.profitSplitOverride ?? undefined) : undefined,
    // источник привлечения идёт по цепочке; чего в основании нет — подставится из сделки и контрагента
    sourceId: src.sourceId ?? undefined,
    campaignId: src.campaignId ?? undefined,
    utmSource: src.utmSource || undefined,
    utmMedium: src.utmMedium || undefined,
    utmCampaign: src.utmCampaign || undefined,
    utmContent: src.utmContent || undefined,
    lines: newLines,
  });
  await db.update(documents).set({ basedOnId: sourceId }).where(eq(documents.id, id));
  // карта и промокод идут по цепочке продажи: промокод считается использованным при проведении отгрузки
  if ((DISCOUNT_DOCUMENT_TYPES as readonly string[]).includes(target)) {
    const dl = await documentLoyaltyOf(db, sourceId);
    if (dl) await saveDocumentLoyalty(db, ctx.workspaceId, id, { loyaltyCardId: dl.loyaltyCardId, promoCodeId: dl.promoCodeId, pointsRedeemed: dl.pointsRedeemed });
  }
  const created = await linesOf(db, id);
  for (const [i, l] of created.entries()) await db.update(documentLines).set({ sourceLineId: meta[i]!.source, originLineId: meta[i]!.origin }).where(eq(documentLines.id, l.id));
  // реализация на основании заказа наследует его доставку (задача 1100)
  if (srcType === 'customer_order' && target === 'realization') await inheritDelivery(db, ctx, sourceId, id);
  return id;
}

/* ---------------- карточка документа ---------------- */

export interface DocumentLineView extends DocumentLineRow {
  /** Количество в единице строки (qty — в базовых единицах) */
  unitQty: string;
  sku: string;
  kind: 'goods' | 'service' | 'work' | 'operation';
  /** Товар является комплектом (набором) */
  isKit: boolean;
  /** Расшифровка составляющих комплекта (для комплектов) */
  kitItems: DocumentLineKitItemView[];
  /** Товар с учётом по серийным номерам */
  trackSerials: boolean;
  /** Товар с партионным учётом (задача 1187) */
  trackBatches: boolean;
  /** Для строк заказов: исполнено проведёнными документами (отгружено / получено) и запланировано (с черновиками) */
  shipped: string;
  planned: string;
  /** Для строк реализации и поступления: уже возвращено проведёнными возвратами */
  returned: string;
  /** Источник скидки строки (задача 1179): null — скидки нет или запись об источнике отсутствует */
  discountSource: 'manual' | 'rule' | 'card' | null;
  discountRuleId: string | null;
  discountRuleName: string | null;
  discountCardId: string | null;
  discountCardNumber: string | null;
  /** Артикул и наименование товара у контрагента документа (пусто — не заданы) */
  partnerArticle: string;
  partnerName: string;
}

/** Промокод, карта и списание баллов документа для формы (код и номер карты — готовыми строками) */
async function documentLoyaltyView(db: Db, id: string) {
  const dl = await documentLoyaltyOf(db, id);
  if (!dl) return null;
  const [pc] = dl.promoCodeId ? await db.select({ code: promoCodes.code }).from(promoCodes).where(eq(promoCodes.id, dl.promoCodeId)).limit(1) : [];
  const [card] = dl.loyaltyCardId ? await db.select({ number: loyaltyCards.number, kind: loyaltyCards.kind }).from(loyaltyCards).where(eq(loyaltyCards.id, dl.loyaltyCardId)).limit(1) : [];
  return { promoCodeId: dl.promoCodeId, promoCode: pc?.code ?? null, loyaltyCardId: dl.loyaltyCardId, loyaltyCardNumber: card?.number ?? null, loyaltyCardKind: card?.kind ?? null, pointsRedeemed: dl.pointsRedeemed };
}

export async function documentDetail(db: Db, id: string) {
  const doc = await loadDoc(db, id);
  const type = doc.type as DocumentType;
  const [org] = await db.select({ id: organizations.id, name: organizations.name, country: organizations.country, defaultVatRate: organizations.defaultVatRate }).from(organizations).where(eq(organizations.id, doc.organizationId)).limit(1);
  const [cp] = doc.counterpartyId ? await db.select({ id: companies.id, name: companies.name, inn: companies.inn }).from(companies).where(eq(companies.id, doc.counterpartyId)).limit(1) : [];
  const [wh] = doc.warehouseId ? await db.select({ id: warehouses.id, name: warehouses.name }).from(warehouses).where(eq(warehouses.id, doc.warehouseId)).limit(1) : [];
  const [contract] = doc.contractId ? await db.select({ id: contracts.id, number: contracts.number, companyId: contracts.companyId, companyName: companies.name, validFrom: contracts.validFrom, validTo: contracts.validTo, isService: contracts.isService }).from(contracts).innerJoin(companies, eq(companies.id, contracts.companyId)).where(eq(contracts.id, doc.contractId)).limit(1) : [];
  const [base] = doc.basedOnId ? await db.select({ id: documents.id, type: documents.type, number: documents.number, status: documents.status, date: documents.date }).from(documents).where(eq(documents.id, doc.basedOnId)).limit(1) : [];
  const children = await db
    .select({ id: documents.id, type: documents.type, number: documents.number, status: documents.status, date: documents.date, total: documents.total })
    .from(documents)
    .where(eq(documents.basedOnId, id))
    .orderBy(asc(documents.createdAt));
  // выпуск в режиме смены: распределения материалов, в которые он вошёл, — тоже его дочерние документы
  if (type === 'production') {
    const allocs = await db
      .selectDistinct({ id: documents.id, type: documents.type, number: documents.number, status: documents.status, date: documents.date, total: documents.total, createdAt: documents.createdAt })
      .from(materialAllocationItems)
      .innerJoin(documents, eq(documents.id, materialAllocationItems.documentId))
      .where(eq(materialAllocationItems.releaseId, id))
      .orderBy(asc(documents.createdAt));
    for (const { createdAt: _, ...a } of allocs) if (!children.some(c => c.id === a.id)) children.push(a);
  }
  const rows = await db
    .select({ line: documentLines, sku: products.sku, kind: products.kind, isKit: products.isKit, trackSerials: products.trackSerials, trackBatches: products.trackBatches })
    .from(documentLines)
    .innerJoin(products, eq(products.id, documentLines.productId))
    .where(eq(documentLines.documentId, id))
    .orderBy(asc(documentLines.sortOrder), asc(documentLines.createdAt));
  const ids = rows.map(r => r.line.id);
  const isOrder = DOCUMENT_META[type].isOrder === true;
  const isReturnable = DOCUMENT_META[type].isReturn === true;
  const sums = async (col: typeof documentLines.originLineId | typeof documentLines.sourceLineId, types: string[], posted: boolean) => {
    if (!ids.length) return new Map<string, string>();
    const r = await db
      .select({ ref: col, qty: sql<string>`sum(${documentLines.qty})` })
      .from(documentLines)
      .innerJoin(documents, eq(documents.id, documentLines.documentId))
      .where(and(inArray(col, ids), inArray(documents.type, types), posted ? eq(documents.status, 'posted') : ne(documents.status, 'cancelled')))
      .groupBy(col);
    return new Map(r.map(x => [x.ref!, x.qty]));
  };
  const shipped = isOrder ? await sums(documentLines.originLineId, FULFIL_TYPES, true) : new Map<string, string>();
  const planned = isOrder ? await sums(documentLines.originLineId, FULFIL_TYPES, false) : new Map<string, string>();
  const returned = isReturnable ? await sums(documentLines.sourceLineId, [type === 'realization' ? 'customer_return' : 'supplier_return'], true) : new Map<string, string>();
  const kitItemsByLine = await loadDocumentKitItems(
    db,
    doc.workspaceId,
    doc,
    rows.map(r => ({ id: r.line.id, productId: r.line.productId, isKit: r.isKit, qty: r.line.qty, net: r.line.net, vatAmount: r.line.vatAmount, total: r.line.total })),
  );
  const lines: DocumentLineView[] = rows.map(r => ({ ...r.line, unitQty: unitQtyOf(r.line.qty, r.line.unitFactor), sku: r.sku, kind: r.kind, isKit: r.isKit, kitItems: kitItemsByLine.get(r.line.id) ?? [], trackSerials: r.trackSerials, trackBatches: r.trackBatches, shipped: fmt(dec(shipped.get(r.line.id) ?? 0), 3), planned: fmt(dec(planned.get(r.line.id) ?? 0), 3), returned: fmt(dec(returned.get(r.line.id) ?? 0), 3), discountSource: null, discountRuleId: null, discountRuleName: null, discountCardId: null, discountCardNumber: null, partnerArticle: '', partnerName: '' }));
  if (type === 'realization' && doc.status === 'posted') {
    const customs = await db.select({
      lineId: stockMoves.documentLineId,
      gtdNumber: sql<string | null>`case when count(*) = count(${stockMoves.gtdNumber}) and min(${stockMoves.gtdNumber}) = max(${stockMoves.gtdNumber}) then min(${stockMoves.gtdNumber}) end`,
      originCountry: sql<string | null>`case when count(*) = count(${stockMoves.originCountry}) and min(${stockMoves.originCountry}) = max(${stockMoves.originCountry}) then min(${stockMoves.originCountry}) end`,
    }).from(stockMoves).where(and(eq(stockMoves.documentId, id), sql`${stockMoves.qty} < 0`)).groupBy(stockMoves.documentLineId);
    const byLine = new Map(customs.map(row => [row.lineId, row]));
    for (const line of lines) {
      const trace = byLine.get(line.id);
      line.gtdNumber ??= trace?.gtdNumber ?? null;
      line.originCountry ??= trace?.originCountry ?? null;
    }
  }
  // номенклатура контрагента: артикул и наименование товара у контрагента документа
  const partner = await partnerArticlesFor(db, doc.counterpartyId, lines.map(l => l.productId));
  for (const l of lines) {
    const pa = partner.get(l.productId);
    l.partnerArticle = pa?.article ?? '';
    l.partnerName = pa?.name ?? '';
  }
  // источники скидок строк (ручная / правило / карта) — для отметки в форме документа
  const srcRows = ids.length
    ? await db
        .select({ lineId: documentLineDiscounts.lineId, source: documentLineDiscounts.source, ruleId: documentLineDiscounts.ruleId, ruleName: discountRules.name, cardId: documentLineDiscounts.cardId, cardNumber: loyaltyCards.number })
        .from(documentLineDiscounts)
        .leftJoin(discountRules, eq(discountRules.id, documentLineDiscounts.ruleId))
        .leftJoin(loyaltyCards, eq(loyaltyCards.id, documentLineDiscounts.cardId))
        .where(inArray(documentLineDiscounts.lineId, ids))
    : [];
  const srcOf = new Map(srcRows.map(r => [r.lineId, r]));
  for (const l of lines) {
    const s = srcOf.get(l.id);
    l.discountSource = s?.source ?? null;
    l.discountRuleId = s?.ruleId ?? null;
    l.discountRuleName = s?.ruleName ?? null;
    l.discountCardId = s?.cardId ?? null;
    l.discountCardNumber = s?.cardNumber ?? null;
  }
  const totals = computeTotals(lines.map(l => ({ net: l.net, vatAmount: l.vatAmount, total: l.total, vatRate: l.vatRate })));
  const loyalty = await documentLoyaltyView(db, id);
  const [targetWh] = doc.targetWarehouseId ? await db.select({ id: warehouses.id, name: warehouses.name, kind: warehouses.kind }).from(warehouses).where(eq(warehouses.id, doc.targetWarehouseId)).limit(1) : [];
  const [costItem] = doc.costItemId ? await db.select({ id: costItems.id, name: costItems.name, kind: costItems.kind }).from(costItems).where(eq(costItems.id, doc.costItemId)).limit(1) : [];
  // получатель имущества в эксплуатацию: сотрудник или участок
  const [inUseMember] = doc.inUseMemberId ? await db.select({ id: members.id, name: members.name }).from(members).where(eq(members.id, doc.inUseMemberId)).limit(1) : [];
  const [inUseWorkCenter] = doc.inUseWorkCenterId ? await db.select({ id: workCenters.id, name: workCenters.name }).from(workCenters).where(eq(workCenters.id, doc.inUseWorkCenterId)).limit(1) : [];
  // участок списания: себестоимость списанного уходит в косвенные затраты участка (закрытие периода)
  const [workCenter] = doc.workCenterId ? await db.select({ id: workCenters.id, name: workCenters.name }).from(workCenters).where(eq(workCenters.id, doc.workCenterId)).limit(1) : [];
  // внутренний документ: стоимость по себестоимости (сумма qty × cost движений)
  const costs = DOCUMENT_META[type].party === null ? await documentCosts(db, [id]) : new Map<string, string>();
  const [investmentProject] = doc.investmentProjectId ? await db.select({ id: investmentProjects.id, name: investmentProjects.name, status: investmentProjects.status }).from(investmentProjects).where(eq(investmentProjects.id, doc.investmentProjectId)).limit(1) : [];
  const [object] = doc.objectId ? await db.select({ id: objects.id, number: objects.number, name: objects.name }).from(objects).where(eq(objects.id, doc.objectId)).limit(1) : [];
  const [objectUnit] = doc.objectUnitId ? await db.select({ id: objectUnits.id, entrance: objectUnits.entrance, floor: objectUnits.floor, number: objectUnits.number }).from(objectUnits).where(eq(objectUnits.id, doc.objectUnitId)).limit(1) : [];
  return { ...doc, investmentProject: investmentProject ?? null, object: object ?? null, objectUnit: objectUnit ?? null, organization: org ?? null, counterparty: cp ?? null, contract: contract ?? null, warehouse: wh ?? null, targetWarehouse: targetWh ?? null, costItem: costItem ?? null, workCenter: workCenter ?? null, inUseMember: inUseMember ?? null, inUseWorkCenter: inUseWorkCenter ?? null, costTotal: costs.get(id) ?? '0.00', basedOn: base ?? null, children, lines, loyalty, totals, serials: await lineSerialsView(db, id), variants: hasQuoteVariants(type) ? await variantsOf(db, doc) : [] };
}

/* ---------------- данные для печатной формы ---------------- */

export async function defaultBank(db: Db, owner: { companyId?: string; organizationId?: string }): Promise<PrintBank | null> {
  const where = owner.companyId ? eq(bankAccounts.companyId, owner.companyId) : eq(bankAccounts.organizationId, owner.organizationId!);
  const [b] = await db.select().from(bankAccounts).where(where).orderBy(desc(bankAccounts.isDefault), asc(bankAccounts.createdAt)).limit(1);
  return b ? { bik: b.bik, account: b.account, corrAccount: b.corrAccount, bankName: b.bankName } : null;
}

/** Живая ссылка ЮКассы для печати счёта и заказа покупателя: ссылка привязана к корню цепочки расчётов (заказ, счёт…),
    поэтому ищем по корню; берём последнюю неоплаченную. Нет ссылки — блока в печати нет */
async function printPaymentLink(db: Db, id: string, type: string): Promise<{ url: string; amount: string } | null> {
  if (type !== 'invoice' && type !== 'customer_order') return null;
  const info = await payableOf(db, id);
  if (!info) return null;
  const [l] = await db
    .select({ url: paymentLinks.confirmationUrl, amount: paymentLinks.amount })
    .from(paymentLinks)
    .where(and(eq(paymentLinks.documentId, info.status.rootId), eq(paymentLinks.status, 'pending')))
    .orderBy(desc(paymentLinks.createdAt))
    .limit(1);
  return l ?? null;
}

/** Данные заказ-наряда для печатной формы: вид, состояние, материалы и исполнители */
async function workOrderPrintData(db: Db, d: DocumentRow): Promise<NonNullable<PrintData['workOrder']>> {
  const [kind] = d.workOrderKindId ? await db.select({ name: workOrderKinds.name }).from(workOrderKinds).where(eq(workOrderKinds.id, d.workOrderKindId)).limit(1) : [];
  // ключ состояния уникален только внутри вида
  const [state] = d.state && d.workOrderKindId ? await db.select({ label: documentStates.label }).from(documentStates).where(and(eq(documentStates.kindId, d.workOrderKindId), eq(documentStates.key, d.state))).limit(1) : [];
  const materials = await db
    .select({ name: products.name, unitCode: workOrderMaterials.unitCode, symbol: units.symbol, qty: workOrderMaterials.qty })
    .from(workOrderMaterials)
    .innerJoin(products, eq(products.id, workOrderMaterials.productId))
    .leftJoin(units, eq(units.code, workOrderMaterials.unitCode))
    .where(eq(workOrderMaterials.documentId, d.id))
    .orderBy(asc(workOrderMaterials.createdAt));
  const assignees = await db
    .select({ name: members.name, centerName: workCenters.name, plannedHours: workOrderAssignments.plannedHours, startDate: tasks.startDate, dueDate: tasks.dueDate })
    .from(workOrderAssignments)
    .innerJoin(tasks, eq(tasks.id, workOrderAssignments.taskId))
    .leftJoin(members, eq(members.id, tasks.assigneeId))
    .leftJoin(workCenters, eq(workCenters.id, workOrderAssignments.workCenterId))
    .where(eq(workOrderAssignments.documentId, d.id))
    .orderBy(asc(workOrderAssignments.createdAt));
  return {
    kindName: kind?.name ?? '',
    stateLabel: state?.label ?? '',
    materials: materials.map((m, i) => ({ n: i + 1, name: m.name, unitCode: m.unitCode, unitSymbol: m.symbol ?? m.unitCode, qty: m.qty })),
    assignees: assignees.map(a => ({ name: a.name ?? '', workCenterName: a.centerName, plannedHours: a.plannedHours, startDate: a.startDate, dueDate: a.dueDate })),
  };
}

/** Всё, что нужно шаблону печатной формы (счёт, УПД, акт, ТОРГ-12): документ, обе стороны с реквизитами и банком, строки с единицами */
export async function buildPrintData(db: Db, id: string): Promise<PrintData> {
  const d = await documentDetail(db, id);
  const [org] = await db.select().from(organizations).where(eq(organizations.id, d.organizationId)).limit(1);
  if (!org) throw new DomainError(404, 'not_found', 'organization not found');
  const [co] = d.counterpartyId ? await db.select().from(companies).where(eq(companies.id, d.counterpartyId)).limit(1) : [];
  const unitRows = await db.select({ code: units.code, symbol: units.symbol }).from(units);
  const symbol = new Map(unitRows.map(u => [u.code, u.symbol]));
  // себестоимость по строкам (внутренние документы): у перемещения — цена расходной стороны
  const lineCosts = DOCUMENT_META[d.type as DocumentType].party === null ? await documentLineCosts(db, id) : new Map<string, string>();
  // серийные номера строк и гарантия товаров (гарантийный талон)
  const serialsByLine = new Map<string, { serial: string; warrantyUntil: string | null }[]>();
  for (const sr of await lineSerialsView(db, id)) if (sr.lineId) serialsByLine.set(sr.lineId, [...(serialsByLine.get(sr.lineId) ?? []), { serial: sr.serial, warrantyUntil: sr.warrantyUntil }]);
  const warrantyRows = d.lines.length ? await db.select({ id: products.id, m: products.warrantyMonths, img: products.imageAttachmentId }).from(products).where(inArray(products.id, [...new Set(d.lines.map(l => l.productId))])) : [];
  const warrantyBy = new Map(warrantyRows.map(w => [w.id, w.m]));
  // картинка товара для КП с картинками (задача 1192): относительный URL, инлайнится при рендере PDF
  const imageBy = new Map(warrantyRows.map(w => [w.id, w.img ? `/api/attachments/${w.img}/content?thumb=256` : '']));
  const [targetOrg] = d.type === 'intercompany_transfer' && d.targetOrganizationId
    ? await db.select().from(organizations).where(eq(organizations.id, d.targetOrganizationId)).limit(1)
    : [];
  const party: PrintParty = co
    ? { name: co.name, fullName: co.name, inn: co.inn, kpp: co.kpp, ogrn: co.ogrn, address: co.legalAddress || co.city, requisites: co.requisites, phone: '', bank: await defaultBank(db, { companyId: co.id }) }
    : targetOrg
      ? { name: targetOrg.name, fullName: targetOrg.fullName || targetOrg.name, inn: targetOrg.inn, kpp: targetOrg.kpp, ogrn: targetOrg.ogrn, address: targetOrg.legalAddress || targetOrg.actualAddress, requisites: targetOrg.requisites, phone: targetOrg.phone, bank: await defaultBank(db, { organizationId: targetOrg.id }) }
      : { name: '', fullName: '', inn: '', kpp: '', ogrn: '', address: '', phone: '', bank: null };
  const headOrg = org.parentOrganizationId
    ? (await db.select().from(organizations).where(eq(organizations.id, org.parentOrganizationId)).limit(1))[0] ?? null
    : null;
  const orgBank = (await defaultBank(db, { organizationId: org.id })) ?? (headOrg ? await defaultBank(db, { organizationId: headOrg.id }) : null);
  const seller = headOrg ?? org;
  const shipper: PrintParty | null = headOrg
    ? {
        name: org.name,
        fullName: org.fullName || org.name,
        inn: headOrg.inn,
        kpp: org.kpp || headOrg.kpp,
        ogrn: headOrg.ogrn,
        requisites: org.requisites,
        address: org.actualAddress || org.legalAddress || headOrg.actualAddress || headOrg.legalAddress,
        phone: org.phone || headOrg.phone,
        bank: orgBank,
      }
    : null;
  const data: PrintData = {
    type: d.type as DocumentType,
    number: d.number,
    date: d.date,
    dueDate: d.dueDate,
    priceIncludesVat: d.priceIncludesVat,
    currency: d.currency,
    organization: {
      name: seller.name,
      fullName: seller.fullName || seller.name,
      inn: seller.inn,
      kpp: org.kpp || seller.kpp,
      ogrn: seller.ogrn,
      requisites: seller.requisites,
      address: seller.legalAddress,
      phone: org.phone || seller.phone,
      bank: orgBank,
      kind: seller.kind,
      directorName: org.directorName || seller.directorName,
      directorTitle: org.directorTitle || seller.directorTitle,
      accountantName: org.accountantName || seller.accountantName,
      taxSystem: seller.taxSystem,
      stampFile: org.stampFile ?? seller.stampFile ?? null,
      directorSignatureFile: org.directorSignatureFile ?? seller.directorSignatureFile ?? null,
      accountantSignatureFile: org.accountantSignatureFile ?? seller.accountantSignatureFile ?? null,
      shipper,
    },
    party,
    lines: d.lines.map((l, i) => ({
      n: i + 1,
      sku: l.sku,
      name: l.name,
      gtdNumber: l.gtdNumber,
      originCountry: l.originCountry,
      unitCode: l.unitCode,
      unitSymbol: symbol.get(l.unitCode) ?? l.unitCode,
      // печать — в единице строки (упаковке), цена за неё же
      qty: l.unitQty,
      price: l.price,
      discountPct: l.discountPct,
      vatRate: l.vatRate,
      net: l.net,
      vatAmount: l.vatAmount,
      total: l.total,
      // учётное и разница — в единице строки, как и количество
      ...(d.type === 'inventory_count' ? { bookQty: unitQtyOf(l.bookQty, l.unitFactor), diffQty: unitQtyOf(fmt(dec(l.qty) - dec(l.bookQty), 3), l.unitFactor) } : {}),
      ...(lineCosts.has(l.id) ? { cost: lineCosts.get(l.id)! } : {}),
      kind: l.kind,
      ...(serialsByLine.has(l.id) ? { serials: serialsByLine.get(l.id)! } : {}),
      warrantyMonths: warrantyBy.get(l.productId) ?? null,
      image: imageBy.get(l.productId) || undefined,
      group: l.groupName,
      ...(l.partnerArticle || l.partnerName ? { partnerArticle: l.partnerArticle, partnerName: l.partnerName } : {}),
    })),
    totals: d.totals,
    ...(d.type === 'work_order' ? { workOrder: await workOrderPrintData(db, d) } : {}),
    ...(d.type === 'work_order' ? await repairPrintData(db, id, d.workOrderKindId, d.date, today()).then(r => (r ? { repair: r } : {})) : {}),
    paymentLink: await printPaymentLink(db, d.id, d.type),
    basedOn: d.basedOn ? { type: d.basedOn.type as DocumentType, number: d.basedOn.number, date: d.basedOn.date } : null,
    comment: d.comment,
    warehouseName: d.warehouse?.name,
    targetWarehouseName: d.targetWarehouse?.name,
    costItemName: d.costItem?.name,
    holderName: d.inUseMember?.name ?? d.inUseWorkCenter?.name,
    operation: d.operation ?? undefined,
    ourCode: (await counterpartyCodeFor(db, d.counterpartyId, d.organizationId)) || undefined,
  };
  if (hasQuoteVariants(d.type)) {
    const [resp] = d.responsibleId ? await db.select({ name: members.name }).from(members).where(eq(members.id, d.responsibleId)).limit(1) : [];
    data.responsibleName = resp?.name ?? '';
    data.variants = await printVariants(db, d, data.lines, d.totals);
  }
  return data;
}
