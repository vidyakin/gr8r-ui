/* Общий расчёт потребностей в запасах (обработка УНФ «Расчёт потребностей в запасах»): три шага —
   рекомендации, планирование и заказы. Источники движения: остатки, заказы покупателей, заказы поставщикам,
   заказы на производство и утверждённые планы производства (только та часть, что ещё не передана в заказы).

   Правила и чистые расчёты — packages/shared/src/replenishment.ts, нормы запаса — packages/db/src/stock-levels.ts. */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  applyLotSizing,
  dec,
  div,
  explodeBom,
  withItemParams,
  withPct,
  fmt,
  orderDateWithBuffer,
  runMultiLevelMrp,
  startBeforeLead,
  salesMinMax,
  salesStatistics,
  stockForecast,
  type Dec,
  type ForecastPeriod,
  type MrpItemInput,
  type MrpPeggingEntry,
  type Role,
  type StockFlow,
} from '@erp/shared';
import type { Db } from './client';
import { maskCost } from './cost';
import { recordEvent } from './events';
import { createDocument, postDocument, type DocCtx } from './documents';
import { supplierForProduct } from './materials';
import { createProductionOrder, GOOD_QTY, loadProductionGraph } from './production';
import { calendarContext } from './planning';
import { planOrderedQty } from './production-plans';
import { loadObjectDemandFlows } from './replenishment-objects';
import { lastSupplierPrice, supplierHistory } from './stock-levels';
import { companies, documentLines, documents, manufacturedItems, productManufacturing, productionComponents, productionHeaders, productionItems, productionPlanLines, productionPlans, products, stockBalances, stockLevels, stockMoves, stockReservations, warehouses, workCenters } from './schema';

/* ---------------- параметры расчёта ---------------- */

/** Параметры общего расчёта потребностей */
export interface NeedsQuery {
  /** Способ пополнения: закупка, производство, перемещение или все */
  replenishment: 'purchase' | 'production' | 'transfer' | 'all';
  /** Методика: по заказам с мин./макс. или по продажам */
  method: 'orders' | 'sales_minmax' | 'sales_statistics';
  /** Шаг периода: день, неделя или месяц */
  step: 'day' | 'week' | 'month';
  /** Сколько периодов в горизонте */
  periods: number;
  /** Начало горизонта */
  from: string;
  /** Учитывать потребность по складам (false — по компании в целом) */
  byWarehouse: boolean;
  warehouseId?: string;
  /** Источники: заказы (покупателей, поставщикам, на производство) и планы */
  source: 'all' | 'orders' | 'plan';
  productId?: string;
  /** Учитывать спрос по материалам из планов и смет активных объектов */
  includeObjects?: boolean;
  /** Многоуровневый расчёт MRP по BOM (Low-Level Code Netting + pegging) */
  multilevel?: boolean;
  /** Воркспейс (для рабочего календаря при многоуровневом расчёте) */
  workspaceId?: string;
}

const today = (): string => new Date().toISOString().slice(0, 10);

const shiftDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const shiftMonths = (date: string, months: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
};

/** Начала периодов горизонта: день, неделя или месяц */
export const horizonPeriods = (from: string, step: 'day' | 'week' | 'month', count: number): string[] => {
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(step === 'day' ? shiftDays(from, i) : step === 'week' ? shiftDays(from, 7 * i) : shiftMonths(from, i));
  return out;
};

/* ---------------- строка расчёта ---------------- */

/** Строка расчёта: товар и склад (или компания целиком). Строка сводной потребности этапа 3 — NeedsRow в needs.ts */
export interface NeedsCalcRow {
  productId: string;
  productName: string;
  unitCode: string;
  warehouseId: string | null;
  warehouseName: string | null;
  /** Способ пополнения — из нормы запаса */
  replenishment: 'purchase' | 'production' | 'transfer';
  /** Склад-источник (для перемещения) */
  sourceWarehouseId: string | null;
  balance: string;
  /** Резерв показывается, но в прогноз не вычитается: заказ покупателя уже стоит в потреблении */
  reserved: string;
  minQty: string;
  maxQty: string;
  /** Прогноз остатка по периодам */
  forecast: ForecastPeriod[];
  /** Исходный дефицит до применения MOQ и кратности партии */
  rawRecommendation: string;
  /** Рекомендуемое количество к заказу (с учётом MOQ и кратности партии) */
  recommendation: string;
  /** Минимальная партия заказа (MOQ) */
  minOrderQty: string | null;
  /** Кратность партии заказа */
  orderMultiple: string | null;
  /** Буфер на приёмку / ОТК, дней */
  safetyLeadDays: number;
  /** Просрочено: движения с прошедшей датой и добор до максимума при остатке ниже минимума */
  overdue: string;
  /** Дата потребности: начало периода, где нужен заказ */
  dueDate: string | null;
  /** Дата размещения заказа с учётом срока поставки/изготовления и буфера на приёмку/ОТК */
  orderDate: string | null;
  /** Средние продажи в день (методики по продажам) */
  avgPerDay: string;
  /** Срок поставки, дней */
  leadDays: number;
  /** Поставщик по умолчанию и его последняя цена (цены видят admin и owner) */
  supplierId: string | null;
  supplierName: string | null;
  price: string | null;
  priceDate: string | null;
  /** Поставщики, у которых товар покупали: цена и дата последнего поступления */
  suppliers: { supplierId: string; name: string; price: string | null; date: string | null }[];
  /** Документы-источники */
  incoming: ProductFlow[];
  demand: ProductFlow[];
  /** Заказ покупателя, под который нужен заказ */
  customerOrderId: string | null;
  /** Объект строительства, если потребность пришла из плана/сметы объекта */
  objectId: string | null;
  /** Код объекта строительства */
  objectNumber: string | null;
  /** Что производим вместо закупки */
  itemId: string | null;
  /** Сумма заказа по цене поставщика (видна admin и owner) */
  amount: string | null;
  /** Уровень BOM (при multilevel=true): 0 = ГП, 1 = ПФ, 2 = сырьё */
  bomLevel?: number;
  /** Цепочка источников спроса (при multilevel=true) */
  pegging?: MrpPeggingEntry[];
}

export interface NeedsResult {
  rows: NeedsCalcRow[];
  periods: string[];
  today: string;
  from: string;
  method: NeedsQuery['method'];
  step: NeedsQuery['step'];
  byWarehouse: boolean;
  /** Параметры страхового запаса методики «по статистике продаж» */
  safety: { leadDays: number; safetyDays: number; safetyPct: string; historyPeriods: number };
}

/** Параметры страхового запаса: по дням поставки или в процентах от плановой потребности (процент бывает отрицательным) */
export interface SafetyInput {
  /** Страховой запас по дням поставки */
  safetyDays?: number;
  /** Страховой запас в процентах от плановой потребности; имеет приоритет над днями */
  safetyPct?: string;
  /** Сколько прошлых периодов брать для средних продаж */
  historyPeriods?: number;
}

/* ---------------- расчёт ---------------- */

/** Общий расчёт потребностей: остатки, резервы, заказы, планы → рекомендации по периодам */
export async function calculateNeeds(db: Db, role: Role | undefined, query: NeedsQuery, safetyInput: SafetyInput = {}): Promise<NeedsResult> {
  const from = query.from ?? today();
  const periods = horizonPeriods(from, query.step, query.periods);
  const now = today();
  const safety: SafetyInput = { safetyDays: 0, historyPeriods: 6, ...safetyInput };
  const empty = (): NeedsResult => ({ rows: [], periods, today: now, from, method: query.method, step: query.step, byWarehouse: query.byWarehouse, safety: { leadDays: 0, safetyDays: safety.safetyDays ?? 0, safetyPct: safety.safetyPct ?? '0', historyPeriods: safety.historyPeriods ?? 0 } });

  const whs = await db.select({ id: warehouses.id, name: warehouses.name, isDefault: warehouses.isDefault }).from(warehouses);
  const whNames = new Map(whs.map(w => [w.id, w.name]));
  // документ без склада относится к складу по умолчанию (так его и проводит склад)
  const defaultWh = whs.find(w => w.isDefault)?.id ?? null;

  const all = await db.select().from(stockLevels);
  // по складам действуют нормы складов, по компании — строка без склада: иначе один товар дал бы несколько рекомендаций
  type LevelRow = {
    productId: string;
    warehouseId: string | null;
    replenishment: 'purchase' | 'production' | 'transfer';
    sourceWarehouseId: string | null;
    minQty: string;
    maxQty: string;
    minOrderQty: string | null;
    orderMultiple: string | null;
    safetyLeadDays: number;
  };
  const levels: LevelRow[] = all.filter(l => (query.productId ? l.productId === query.productId : true) && (query.byWarehouse ? l.warehouseId !== null : l.warehouseId === null));

  const objectDemand = query.includeObjects !== false ? await loadObjectDemandFlows(db, query.productId) : [];
  const openOrderRows = await db
    .select({
      productId: documentLines.productId,
      warehouseId: documents.warehouseId,
      qty: documentLines.qty,
      shipped: sql<string>`coalesce((select sum(f.qty) from document_lines f join documents d2 on d2.id = f.document_id where f.origin_line_id = document_lines.id and d2.type = 'realization' and d2.status = 'posted'), 0)`,
    })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(and(eq(documents.type, 'customer_order'), eq(documents.status, 'posted'), ...(query.productId ? [eq(documentLines.productId, query.productId)] : [])));
  const openOrderDemand = openOrderRows.filter(o => dec(o.qty) > dec(o.shipped));

  // товары из проведённых заказов покупателей и спроса объектов попадают в расчёт даже без настроенной нормы запаса
  if (objectDemand.length || openOrderDemand.length) {
    const [mfgAll, activeItems] = await Promise.all([
      db.select({ productId: productManufacturing.productId, replenishment: productManufacturing.replenishment }).from(productManufacturing),
      db.select({ productId: manufacturedItems.productId }).from(manufacturedItems).where(isNull(manufacturedItems.archivedAt)),
    ]);
    const mfgMode = new Map(mfgAll.map(m => [m.productId, m.replenishment]));
    const itemProducts = new Set(activeItems.map(i => i.productId).filter((id): id is string => !!id));
    const existingKeys = new Set(levels.map(l => `${l.productId}:${l.warehouseId ?? ''}`));
    for (const f of [...objectDemand, ...openOrderDemand]) {
      const whId = query.byWarehouse ? (f.warehouseId ?? defaultWh) : null;
      if (query.byWarehouse && !whId) continue;
      const k = `${f.productId}:${whId ?? ''}`;
      if (existingKeys.has(k)) continue;
      existingKeys.add(k);
      levels.push({
        productId: f.productId,
        warehouseId: whId,
        replenishment: mfgMode.get(f.productId) ?? (itemProducts.has(f.productId) ? 'production' : 'purchase'),
        sourceWarehouseId: null,
        minQty: '0.000',
        maxQty: '0.000',
        minOrderQty: null,
        orderMultiple: null,
        safetyLeadDays: 0,
      });
    }
  }
  if (!levels.length) return empty();

  const graph = query.multilevel ? await loadProductionGraph(db) : null;
  const itemById = graph ? new Map(graph.items.map(i => [i.id, i])) : new Map();
  const itemOfGraphProduct = graph ? new Map(graph.items.filter(i => i.productId).map(i => [i.productId!, i])) : new Map();
  const allSettings = query.multilevel ? await db.select().from(productManufacturing) : [];
  const allSettingsMap = new Map(allSettings.map(s => [s.productId, s]));

  // при многоуровневом расчёте добавляем дочерние компоненты BOM, даже если на них не задана норма запаса
  const bomChildrenFor = (productId: string): { productId: string; qtyPerUnit: string }[] => {
    if (!graph) return [];
    const defId = allSettingsMap.get(productId)?.defaultItemId;
    const item = (defId ? itemById.get(defId) : null) ?? itemOfGraphProduct.get(productId);
    if (!item) return [];
    const batch = dec(item.batchQty);
    const denom = batch > 0n ? batch : 1000000n;
    const rawLines = graph.byItem.get(item.id) ?? [];
    const acc = new Map<string, Dec>();
    for (const l of rawLines) {
      if (l.kind === 'material' && l.productId) {
        const q = div(withPct(dec(l.qty), dec(l.scrapPct)), denom);
        if (q > 0n) acc.set(l.productId, (acc.get(l.productId) ?? 0n) + q);
      } else if (l.kind === 'semi' && l.childItemId) {
        const child = itemById.get(l.childItemId);
        if (child?.productId) {
          const q = div(dec(l.qty), denom);
          if (q > 0n) acc.set(child.productId, (acc.get(child.productId) ?? 0n) + q);
        }
      }
    }
    return [...acc.entries()].map(([pid, q]) => ({ productId: pid, qtyPerUnit: fmt(q, 6) }));
  };

  if (query.multilevel) {
    const levelKeys = new Set(levels.map(l => `${l.productId}:${l.warehouseId ?? ''}`));
    const queue = [...levels];
    const visited = new Set<string>();
    while (queue.length) {
      const cur = queue.shift()!;
      const vKey = `${cur.productId}:${cur.warehouseId ?? ''}`;
      if (visited.has(vKey)) continue;
      visited.add(vKey);
      for (const ch of bomChildrenFor(cur.productId)) {
        const key = `${ch.productId}:${cur.warehouseId ?? ''}`;
        if (!levelKeys.has(key)) {
          levelKeys.add(key);
          const s = allSettingsMap.get(ch.productId);
          const hasItem = !!((s?.defaultItemId && itemById.get(s.defaultItemId)) || itemOfGraphProduct.get(ch.productId));
          const virtual: LevelRow = {
            productId: ch.productId,
            warehouseId: cur.warehouseId,
            minQty: '0.000',
            maxQty: '0.000',
            replenishment: s?.replenishment ?? (hasItem ? 'production' : 'purchase'),
            sourceWarehouseId: null,
            minOrderQty: null,
            orderMultiple: null,
            safetyLeadDays: 0,
          };
          levels.push(virtual);
          queue.push(virtual);
        }
      }
    }
  }
  const productIds = [...new Set(levels.map(l => l.productId))];
  const prods = await db.select().from(products).where(inArray(products.id, productIds));
  const byProduct = new Map(prods.map(p => [p.id, p]));
  const settings = (await db.select().from(productManufacturing).where(inArray(productManufacturing.productId, productIds))).map(s => [s.productId, s] as const);
  const settingsBy = new Map(settings);
  const items = await db.select({ id: manufacturedItems.id, productId: manufacturedItems.productId, leadDays: manufacturedItems.leadDays }).from(manufacturedItems);
  const itemOfProduct = new Map(items.filter(i => i.productId).map(i => [i.productId!, i]));

  const balances = await db.select({ warehouseId: stockBalances.warehouseId, productId: stockBalances.productId, qty: stockBalances.qty }).from(stockBalances).where(inArray(stockBalances.productId, productIds));
  const reservations = await db
    .select({ warehouseId: stockReservations.warehouseId, productId: stockReservations.productId, qty: sql<string>`sum(${stockReservations.qty})` })
    .from(stockReservations)
    .where(inArray(stockReservations.productId, productIds))
    .groupBy(stockReservations.warehouseId, stockReservations.productId);
  const incoming = await incomingFlows(db, productIds, query);
  const demand = await demandFlows(db, productIds, query);
  if (objectDemand.length) demand.push(...objectDemand.filter(f => productIds.includes(f.productId)));
  const companyNames = new Map((await db.select({ id: companies.id, name: companies.name }).from(companies)).map(c => [c.id, c.name]));
  const history = query.method === 'sales_statistics' ? await salesPerDay(db, productIds, from, query.step, safety.historyPeriods ?? 6, defaultWh) : new Map<string, string>();
  const inWarehouse = (f: ProductFlow, warehouseId: string | null) => !query.byWarehouse || !warehouseId || (f.warehouseId ?? defaultWh) === warehouseId;

  // при multilevel=1 прогоняем runMultiLevelMrp по уровням BOM (по складам или по компании целиком)
  type MrpResultItem = ReturnType<typeof runMultiLevelMrp>['items'][number];
  const mrpByKey = new Map<string, MrpResultItem>();
  if (query.multilevel) {
    const cal = query.workspaceId ? await calendarContext(db, query.workspaceId) : null;
    const byWh = new Map<string, LevelRow[]>();
    for (const level of levels) {
      if (query.warehouseId && level.warehouseId !== query.warehouseId) continue;
      const whKey = query.byWarehouse ? (level.warehouseId ?? '') : '';
      byWh.set(whKey, [...(byWh.get(whKey) ?? []), level]);
    }
    for (const [whKey, whLevels] of byWh) {
      const mrpInputs: MrpItemInput[] = [];
      for (const level of whLevels) {
        const product = byProduct.get(level.productId);
        if (!product) continue;
        const item = itemOfProduct.get(level.productId) ?? null;
        const made = (allSettingsMap.get(level.productId)?.replenishment ?? level.replenishment) === 'production' ? item : null;
        const bal = (query.byWarehouse && level.warehouseId ? balances.filter(b => b.productId === level.productId && b.warehouseId === level.warehouseId) : balances.filter(b => b.productId === level.productId)).reduce((a, b) => a + dec(b.qty), 0n);
        const inc = incoming.filter(f => f.productId === level.productId && inWarehouse(f, level.warehouseId));
        const dem = demand.filter(f => f.productId === level.productId && inWarehouse(f, level.warehouseId));
        const leadDays = made ? (made.leadDays ?? 0) : (product.leadDays ?? 0);
        mrpInputs.push({
          productId: level.productId,
          productName: product.name,
          balance: fmt(bal, 3),
          reserved: '0.000', // резерв не вычитаем повторно: заказ покупателя уже в demand
          minQty: level.minQty,
          maxQty: level.maxQty,
          minOrderQty: level.minOrderQty,
          orderMultiple: level.orderMultiple,
          leadDays: level.replenishment === 'transfer' ? 0 : leadDays,
          safetyLeadDays: level.safetyLeadDays,
          incoming: inc,
          demand: dem,
          bomChildren: bomChildrenFor(level.productId),
        });
      }
      const mrp = runMultiLevelMrp({
        items: mrpInputs,
        periods,
        today: now,
        calendar: cal?.defaultCalendar ?? null,
        holidays: cal?.holidays ?? [],
        exceptions: cal?.exceptions ?? [],
      });
      for (const r of mrp.items) mrpByKey.set(`${r.productId}:${whKey}`, r);
    }
  }

  const rows: NeedsCalcRow[] = [];
  for (const level of levels) {
    if (query.replenishment !== 'all' && level.replenishment !== query.replenishment) continue;
    if (query.warehouseId && level.warehouseId !== query.warehouseId) continue;
    const product = byProduct.get(level.productId);
    if (!product) continue;
    const item = itemOfProduct.get(level.productId) ?? null;
    const made = settingsBy.get(level.productId)?.replenishment === 'production' ? item : null;
    const balance = (query.byWarehouse && level.warehouseId ? balances.filter(b => b.productId === level.productId && b.warehouseId === level.warehouseId) : balances.filter(b => b.productId === level.productId)).reduce((a, b) => a + dec(b.qty), 0n);
    const reserved = reservations.filter(r => r.productId === level.productId && (level.warehouseId && query.byWarehouse ? r.warehouseId === level.warehouseId : true)).reduce((a, r) => a + dec(r.qty), 0n);
    const inc = incoming.filter(f => f.productId === level.productId && inWarehouse(f, level.warehouseId));
    let dem = demand.filter(f => f.productId === level.productId && inWarehouse(f, level.warehouseId));
    const avgPerDay = history.get(query.byWarehouse && level.warehouseId ? `${level.productId}:${level.warehouseId}` : level.productId) ?? '0.000';
    const leadDays = made ? (made.leadDays ?? 0) : (product.leadDays ?? 0);
    const mrp = query.multilevel ? mrpByKey.get(`${level.productId}:${query.byWarehouse ? (level.warehouseId ?? '') : ''}`) : undefined;
    let rawRecommendation = '0.000';
    let recommendation = '0.000';
    let overdue = '0.000';
    let forecast: ForecastPeriod[] = [];
    let dueDate: string | null = null;
    let orderDate: string | null = null;
    if (mrp) {
      rawRecommendation = mrp.rawRecommendation;
      recommendation = mrp.recommendation;
      overdue = mrp.overdue;
      forecast = mrp.forecast;
      dueDate = mrp.dueDate;
      orderDate = mrp.orderDate;
      dem = mrp.demand.map(d => ({ ...d, productId: level.productId, warehouseId: level.warehouseId }));
    } else {
      if (query.method === 'orders') {
        const f = stockForecast({ balance: fmt(balance, 3), periods, incoming: inc, demand: dem, minQty: level.minQty, maxQty: level.maxQty, today: now });
        rawRecommendation = f.recommendation;
        overdue = f.overdue;
        forecast = f.periods;
      } else if (query.method === 'sales_minmax') {
        rawRecommendation = salesMinMax(fmt(balance, 3), level.minQty, level.maxQty);
        forecast = stockForecast({ balance: fmt(balance, 3), periods, incoming: [], demand: [], minQty: level.minQty, maxQty: level.maxQty, today: now }).periods;
      } else {
        rawRecommendation = salesStatistics({ avgPerDay, leadDays: String(leadDays), balance: fmt(balance, 3), safetyDays: String(safety.safetyDays ?? 0), safetyPct: safety.safetyPct ?? null });
      }
      recommendation = applyLotSizing(rawRecommendation, { minOrderQty: level.minOrderQty, orderMultiple: level.orderMultiple });
      dueDate = dueDateOf(forecast, inc);
      orderDate = dueDate ? orderDateWithBuffer(dueDate, level.replenishment === 'transfer' ? 0 : leadDays, level.safetyLeadDays) : null;
    }
    const supplierId = level.replenishment === 'purchase' ? await supplierForProduct(db, level.productId) : null;
    const last = supplierId ? await lastSupplierPrice(db, level.productId, supplierId) : { price: null, date: null };
    const price = last.price ?? product.purchasePrice;
    const rec = dec(recommendation);
    const peggingCustomerOrder = mrp?.pegging.find(p => p.sourceType === 'customer_order')?.sourceId ?? mrp?.pegging.flatMap(p => p.chain ?? []).find(c => c.sourceType === 'customer_order')?.sourceId ?? null;
    rows.push({
      productId: level.productId,
      productName: product.name,
      unitCode: product.unitCode,
      warehouseId: level.warehouseId,
      warehouseName: level.warehouseId ? (whNames.get(level.warehouseId) ?? null) : null,
      replenishment: level.replenishment,
      sourceWarehouseId: level.sourceWarehouseId,
      balance: fmt(balance, 3),
      reserved: fmt(reserved, 3),
      minQty: level.minQty,
      maxQty: level.maxQty,
      forecast,
      rawRecommendation,
      recommendation,
      minOrderQty: level.minOrderQty,
      orderMultiple: level.orderMultiple,
      safetyLeadDays: level.safetyLeadDays,
      overdue,
      dueDate,
      orderDate,
      avgPerDay,
      leadDays,
      supplierId,
      supplierName: supplierId ? (companyNames.get(supplierId) ?? null) : null,
      price: maskCost(price, role),
      priceDate: last.date,
      suppliers: level.replenishment === 'purchase' ? (await supplierHistory(db, level.productId)).map(s => ({ ...s, price: maskCost(s.price, role) })) : [],
      incoming: inc,
      demand: dem,
      customerOrderId: dem.find(d => d.source === 'customer_order')?.documentId ?? peggingCustomerOrder,
      objectId: dem.find(d => d.objectId)?.objectId ?? null,
      objectNumber: dem.find(d => d.objectId)?.objectNumber ?? null,
      itemId: made?.id ?? null,
      amount: rec > 0n ? maskCost(fmt(dec(price) * rec / 1000000n, 2), role) : null,
      ...(mrp ? { bomLevel: mrp.bomLevel, pegging: mrp.pegging } : {}),
    });
  }
  return {
    rows: rows.sort((a, b) => ((a.bomLevel ?? 0) - (b.bomLevel ?? 0)) || a.productName.localeCompare(b.productName) || (a.warehouseName ?? '').localeCompare(b.warehouseName ?? '')),
    periods,
    today: now,
    from,
    method: query.method,
    step: query.step,
    byWarehouse: query.byWarehouse,
    safety: { leadDays: 0, safetyDays: safety.safetyDays ?? 0, safetyPct: safety.safetyPct ?? '0', historyPeriods: safety.historyPeriods ?? 0 },
  };
}

/** Дата потребности: начало первого периода с заказом, иначе ближайшее ожидаемое поступление */
const dueDateOf = (forecast: ForecastPeriod[], incoming: StockFlow[]): string | null =>
  forecast.find(f => dec(f.order) > 0n)?.period ?? [...incoming].sort((a, b) => a.date.localeCompare(b.date))[0]?.date ?? null;

/** Дни до исчерпания текущего остатка по фактическим расходам последних завершённых дней.
    Расчёт ведётся по складам: перемещения, возвраты и будущие поставки не считаются расходом. */
export async function stockDepletionForecast(db: Db, query: {
  days: number; historyDays: number; warehouseId?: string; productId?: string; limit: number; offset: number;
}) {
  const asOf = today();
  const since = shiftDays(asOf, -query.historyDays);
  const consumption = db.select({
    productId: stockMoves.productId,
    warehouseId: stockMoves.warehouseId,
    qty: sql<string>`-sum(${stockMoves.qty})`.as('consumed'),
  }).from(stockMoves)
    .innerJoin(documents, and(eq(documents.workspaceId, stockMoves.workspaceId), eq(documents.id, stockMoves.documentId)))
    .where(and(
      eq(documents.status, 'posted'),
      inArray(documents.type, ['realization', 'write_off', 'production', 'material_allocation', 'work_order', 'tolling_report']),
      sql`${stockMoves.qty} < 0 and ${stockMoves.movedAt} >= ${since} and ${stockMoves.movedAt} < ${asOf}`,
      query.warehouseId ? eq(stockMoves.warehouseId, query.warehouseId) : undefined,
      query.productId ? eq(stockMoves.productId, query.productId) : undefined,
    ))
    .groupBy(stockMoves.productId, stockMoves.warehouseId).as('consumption');
  const balance = sql<string>`coalesce(${stockBalances.qty}, 0)`;
  const days = sql<number>`ceil(greatest(${balance}, 0) * ${query.historyDays} / ${consumption.qty})`;
  const rows = await db.select({
    productId: products.id, productName: products.name, unitCode: products.unitCode,
    warehouseId: warehouses.id, warehouseName: warehouses.name, balance,
    consumed: consumption.qty,
    avgPerDay: sql<string>`round(${consumption.qty} / ${query.historyDays}, 6)`,
    daysUntilDepletion: days.mapWith(Number),
  }).from(consumption)
    .innerJoin(products, eq(products.id, consumption.productId))
    .innerJoin(warehouses, eq(warehouses.id, consumption.warehouseId))
    .leftJoin(stockBalances, and(eq(stockBalances.productId, consumption.productId), eq(stockBalances.warehouseId, consumption.warehouseId)))
    .where(sql`${days} <= ${query.days}`)
    .orderBy(days, products.id, warehouses.id).limit(query.limit + 1).offset(query.offset);
  return {
    asOf, since, days: query.days, historyDays: query.historyDays, nextOffset: rows.length > query.limit ? query.offset + query.limit : null,
    items: rows.slice(0, query.limit).map(row => ({ ...row, depletionDate: shiftDays(asOf, row.daysUntilDepletion) })),
  };
}

/** Средние продажи в день за N прошлых периодов (проведённые реализации) */
async function salesPerDay(db: Db, productIds: string[], from: string, step: 'day' | 'week' | 'month', periods: number, defaultWh: string | null): Promise<Map<string, string>> {
  const count = Math.max(1, periods);
  const since = step === 'day' ? shiftDays(from, -count) : step === 'week' ? shiftDays(from, -7 * count) : shiftMonths(from, -count);
  const rows = await db
    .select({ productId: documentLines.productId, warehouseId: documents.warehouseId, qty: documentLines.qty })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(and(eq(documents.type, 'realization'), eq(documents.status, 'posted'), sql`${documents.date} >= ${since}`, sql`${documents.date} < ${from}`, inArray(documentLines.productId, productIds)));
  const acc = new Map<string, Dec>();
  // ключ — товар (по компании) и товар со складом реализации (по складам; без склада — склад по умолчанию)
  for (const r of rows) {
    acc.set(r.productId, (acc.get(r.productId) ?? 0n) + dec(r.qty));
    const wk = `${r.productId}:${r.warehouseId ?? defaultWh ?? ''}`;
    acc.set(wk, (acc.get(wk) ?? 0n) + dec(r.qty));
  }
  // дни истории — по календарю шага (месяцы разной длины), а не «периоды × 7»
  const days = BigInt(Math.max(1, Math.round((Date.parse(`${from}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 864e5)));
  const out = new Map<string, string>();
  for (const [key, total] of acc) out.set(key, fmt(total / days, 3));
  return out;
}

/** Ожидаемые поступления: заказы поставщикам, заказы на производство и утверждённые планы (незаказанная часть) */
async function incomingFlows(db: Db, productIds: string[], query: NeedsQuery): Promise<ProductFlow[]> {
  const out: ProductFlow[] = [];
  if (query.source !== 'plan') {
    const orders = await db
      .select({
        productId: documentLines.productId,
        qty: documentLines.qty,
        date: documents.date,
        docId: documents.id,
        number: documents.number,
        warehouseId: documents.warehouseId,
        received: sql<string>`coalesce((select sum(f.qty) from document_lines f join documents d2 on d2.id = f.document_id where f.origin_line_id = document_lines.id and d2.type = 'receipt' and d2.status = 'posted'), 0)`,
      })
      .from(documentLines)
      .innerJoin(documents, eq(documents.id, documentLines.documentId))
      .where(and(eq(documents.type, 'supplier_order'), sql`${documents.status} <> 'cancelled'`, inArray(documentLines.productId, productIds)));
    for (const o of orders) {
      const left = dec(o.qty) - dec(o.received);
      if (left > 0n) out.push({ productId: o.productId, warehouseId: o.warehouseId, date: o.date, qty: fmt(left, 3), source: 'supplier_order', documentId: o.docId, label: o.number });
    }
  }
  const orders = await db
    .select({ id: productionItems.id, itemId: productionItems.itemId, productId: manufacturedItems.productId, qty: productionItems.qty, docId: productionItems.documentId, number: documents.number, date: documents.date, end: productionHeaders.plannedEnd, warehouseId: documents.targetWarehouseId })
    .from(productionItems)
    .innerJoin(manufacturedItems, eq(manufacturedItems.id, productionItems.itemId))
    .innerJoin(documents, eq(documents.id, productionItems.documentId))
    .leftJoin(productionHeaders, eq(productionHeaders.documentId, documents.id))
    .where(and(eq(documents.type, 'production_order'), sql`${documents.status} <> 'cancelled'`, sql`${documents.state} is distinct from 'closed'`));
  const produced = await db
    .select({ source: productionItems.sourceItemId, qty: sql<string>`sum(${GOOD_QTY})` })
    .from(productionItems)
    .innerJoin(documents, eq(documents.id, productionItems.documentId))
    .where(and(eq(documents.type, 'production'), eq(documents.status, 'posted')))
    .groupBy(productionItems.sourceItemId);
  const doneBy = new Map(produced.map(p => [p.source!, dec(p.qty)]));
  for (const p of orders) {
    if (!p.productId || !productIds.includes(p.productId)) continue;
    const left = dec(p.qty) - (doneBy.get(p.id) ?? 0n);
    if (left <= 0n) continue;
    out.push({ productId: p.productId, warehouseId: p.warehouseId, date: p.end ? new Date(p.end).toISOString().slice(0, 10) : p.date, qty: fmt(left, 3), source: 'production_order', documentId: p.docId, label: p.number });
  }
  if (query.source !== 'orders') {
    for (const l of await planLines(db)) {
      if (!l.item.productId || !productIds.includes(l.item.productId)) continue;
      const left = dec(l.line.qty) - (l.ordered ?? 0n);
      if (left <= 0n) continue;
      out.push({ productId: l.item.productId, warehouseId: l.warehouseId, date: l.line.periodStart, qty: fmt(left, 3), source: 'plan', documentId: null, label: l.name });
    }
  }
  return out;
}

/** Строки утверждённых планов с остатком «план − заказано» */
async function planLines(db: Db) {
  const rows = await db
    .select({ line: productionPlanLines, item: manufacturedItems, name: productionPlans.name, warehouseId: productionPlans.warehouseId, materialsWarehouseId: workCenters.warehouseId })
    .from(productionPlanLines)
    .innerJoin(manufacturedItems, eq(manufacturedItems.id, productionPlanLines.itemId))
    .innerJoin(productionPlans, eq(productionPlans.id, productionPlanLines.planId))
    .leftJoin(workCenters, eq(workCenters.id, productionPlans.workCenterId))
    .where(and(eq(productionPlans.status, 'approved'), isNull(productionPlans.archivedAt)));
  const ordered = await planOrderedQty(db, rows.map(r => r.line.id));
  return rows.map(r => ({ ...r, ordered: ordered.get(r.line.id) ?? 0n }));
}

/** Потребление: заказы покупателей (остаток к отгрузке), материалы заказов на производство и утверждённых планов */
async function demandFlows(db: Db, productIds: string[], query: NeedsQuery): Promise<ProductFlow[]> {
  const out: ProductFlow[] = [];
  const customerOrders = await db
    .select({
      productId: documentLines.productId,
      qty: documentLines.qty,
      date: documents.date,
      dueDate: documents.dueDate,
      docId: documents.id,
      number: documents.number,
      warehouseId: documents.warehouseId,
      shipped: sql<string>`coalesce((select sum(f.qty) from document_lines f join documents d2 on d2.id = f.document_id where f.origin_line_id = document_lines.id and d2.type = 'realization' and d2.status = 'posted'), 0)`,
    })
    .from(documentLines)
    .innerJoin(documents, eq(documents.id, documentLines.documentId))
    .where(and(eq(documents.type, 'customer_order'), eq(documents.status, 'posted'), inArray(documentLines.productId, productIds)));
  for (const o of customerOrders) {
    const left = dec(o.qty) - dec(o.shipped);
    if (left > 0n) out.push({ productId: o.productId, warehouseId: o.warehouseId, date: o.dueDate ?? o.date, qty: fmt(left, 3), source: 'customer_order', documentId: o.docId, label: o.number });
  }
  if (query.source === 'plan') return out;
  const orders = await db
    .select({ docId: documents.id, number: documents.number, date: documents.date, start: productionHeaders.plannedStart, warehouseId: documents.warehouseId })
    .from(documents)
    .leftJoin(productionHeaders, eq(productionHeaders.documentId, documents.id))
    .where(and(eq(documents.type, 'production_order'), sql`${documents.status} <> 'cancelled'`, sql`${documents.state} is distinct from 'closed'`));
  const orderBy = new Map(orders.map(o => [o.docId, o]));
  const ids = orders.map(o => o.docId);
  if (ids.length) {
    const comps = await db
      .select({
        documentId: productionComponents.documentId,
        productId: productionComponents.productId,
        qty: productionComponents.qty,
        written: sql<string>`coalesce((select sum(c.actual_qty) from production_components c join documents d2 on d2.id = c.document_id where c.source_component_id = production_components.id and d2.type = 'production' and d2.status = 'posted'), 0)`,
      })
      .from(productionComponents)
      .where(and(inArray(productionComponents.kind, ['material', 'semi']), inArray(productionComponents.documentId, ids)));
    for (const c of comps) {
      if (!c.productId || !productIds.includes(c.productId)) continue;
      const left = dec(c.qty) - dec(c.written);
      if (left <= 0n) continue;
      const o = orderBy.get(c.documentId);
      out.push({ productId: c.productId, warehouseId: o?.warehouseId ?? null, date: o?.start ? new Date(o.start).toISOString().slice(0, 10) : (o?.date ?? today()), qty: fmt(left, 3), source: 'production_order', documentId: c.documentId, label: o?.number ?? null });
    }
  }
  if (query.source !== 'orders') {
    const rest = (await planLines(db)).filter(l => dec(l.line.qty) - l.ordered > 0n);
    if (rest.length) {
      const graph = await loadProductionGraph(db);
      for (const l of rest) {
        const left = fmt(dec(l.line.qty) - l.ordered, 3);
        let explosion;
        try {
          explosion = explodeBom(withItemParams(graph.inputs, l.line.itemId, l.line.params), l.line.itemId, left);
        } catch {
          continue; // цикл или нет значений параметров — строка в расчёт не попадает; причина видна в потребностях плана
        }
        // материалы плана списывает склад участка-диспетчера (без участка — склад по умолчанию)
        for (const m of explosion.materials) if (!m.expense && productIds.includes(m.productId)) out.push({ productId: m.productId, warehouseId: l.materialsWarehouseId, date: l.line.periodStart, qty: m.qty, source: 'plan', documentId: null, label: l.name });
        for (const s of explosion.semis) if (s.productId && productIds.includes(s.productId)) out.push({ productId: s.productId, warehouseId: l.materialsWarehouseId, date: l.line.periodStart, qty: s.qty, source: 'plan', documentId: null, label: l.name });
      }
    }
  }
  return out;
}

/* ---------------- черновики заказов ---------------- */

/** Событие движения по товару: дата, количество и документ-источник */
export interface ProductFlow extends StockFlow {
  productId: string;
  /** Склад движения: пусто — склад по умолчанию */
  warehouseId?: string | null;
}

/** Строка черновика: что и откуда заказываем */
export interface NeedsDraftLine {
  productId: string;
  /** Склад-получатель */
  warehouseId?: string | null;
  /** Склад-источник (для перемещения) */
  sourceWarehouseId?: string | null;
  /** Участок-производитель */
  workCenterId?: string | null;
  qty: string;
  /** Дата потребности */
  date?: string | null;
  /** Заказ покупателя (для группировки «отдельно под каждый заказ») */
  customerOrderId?: string | null;
  /** Объект строительства (попадает в создаваемый supplier_order / stock_transfer) */
  objectId?: string | null;
  /** Цена: пусто — последняя цена поставщика */
  price?: string | null;
  /** Поставщик строки (выбран на шаге «Планирование»): пусто — поставщик товара по умолчанию */
  supplierId?: string | null;
  /** Способ пополнения строки (перекрывает общий для многоуровневого расчёта) */
  replenishment?: 'purchase' | 'production' | 'transfer' | null;
  /** Уровень BOM строки (0 = ГП, 1 = ПФ, 2 = сырьё) */
  bomLevel?: number | null;
}

export interface NeedsDraftsResult {
  orders: { id: string; type: string; number: string | null; supplierId: string | null; date: string; lines: { productId: string; productName: string; qty: string }[] }[];
  skipped: { productId: string; productName: string; qty: string; reason: 'no_supplier' | 'no_specification' | 'no_source_warehouse' | 'no_target_warehouse' }[];
}

/** Черновики по рассчитанной потребности: закупка → заказ поставщику, производство → заказ на производство,
    перемещение → черновик перемещения между складами. Группировка: способ, контрагент (участок или склад-источник) и дата. */
export async function createNeedsDrafts(
  db: Db,
  ctx: DocCtx,
  input: {
    replenishment: 'purchase' | 'production' | 'transfer';
    supplierId?: string | null;
    workCenterId?: string | null;
    date?: string | null;
    /** Поставка одной датой, а не на каждый период дефицита */
    singleDate?: boolean;
    /** Отдельный заказ под каждый заказ покупателя */
    perCustomerOrder?: boolean;
    comment?: string;
    lines: NeedsDraftLine[];
  },
): Promise<NeedsDraftsResult> {
  const prods = await db.select({ id: products.id, name: products.name }).from(products);
  const nameOf = new Map(prods.map(p => [p.id, p.name]));
  const itemOf = new Map(
    (await db.select().from(productManufacturing).where(sql`${productManufacturing.defaultItemId} is not null`))
      .filter(s => s.defaultItemId)
      .map(s => [s.productId, s.defaultItemId!] as const),
  );
  // fallback: если в productManufacturing не задана defaultItemId, берём действующую спецификацию по productId (как в calculateNeeds)
  const fallbackItems = await db
    .select({ id: manufacturedItems.id, productId: manufacturedItems.productId, revisionStatus: manufacturedItems.revisionStatus })
    .from(manufacturedItems)
    .where(and(isNull(manufacturedItems.archivedAt), eq(manufacturedItems.isInvalid, false), sql`${manufacturedItems.productId} is not null`));
  for (const it of fallbackItems) {
    if (!it.productId || itemOf.has(it.productId)) continue;
    if (it.revisionStatus === 'approved') itemOf.set(it.productId, it.id);
  }
  for (const it of fallbackItems) {
    if (!it.productId || itemOf.has(it.productId)) continue;
    itemOf.set(it.productId, it.id);
  }
  const cal = await calendarContext(db, ctx.workspaceId);
  // дата поступления — дата дефицита, но не раньше «сегодня + срок + буфер» (поставки или изготовления): прошлую дату заказ не исполнит
  const prodIds = [...new Set(input.lines.map(l => l.productId))];
  const leadOf = new Map<string, number>();
  if (prodIds.length) {
    for (const p of await db.select({ id: products.id, leadDays: products.leadDays }).from(products).where(inArray(products.id, prodIds)))
      leadOf.set(p.id, p.leadDays);
  }
  const modeOf = (l: NeedsDraftLine): 'purchase' | 'production' | 'transfer' => l.replenishment ?? input.replenishment;
  const hasProduction = input.lines.some(l => modeOf(l) === 'production');
  if (hasProduction)
    for (const [productId, itemId] of itemOf) {
      const [it] = await db.select({ leadDays: manufacturedItems.leadDays }).from(manufacturedItems).where(eq(manufacturedItems.id, itemId)).limit(1);
      if (it) leadOf.set(productId, it.leadDays);
    }
  const safetyOf = new Map<string, number>();
  if (prodIds.length) {
    for (const sl of await db.select({ productId: stockLevels.productId, warehouseId: stockLevels.warehouseId, safetyLeadDays: stockLevels.safetyLeadDays }).from(stockLevels).where(inArray(stockLevels.productId, prodIds)))
      safetyOf.set(`${sl.productId}:${sl.warehouseId ?? ''}`, sl.safetyLeadDays);
  }
  const safetyDaysFor = (l: NeedsDraftLine): number => safetyOf.get(`${l.productId}:${l.warehouseId ?? ''}`) ?? safetyOf.get(`${l.productId}:`) ?? 0;
  const earliest = (l: NeedsDraftLine): string => shiftDays(today(), (modeOf(l) === 'transfer' ? 0 : (leadOf.get(l.productId) ?? 0)) + safetyDaysFor(l));
  const lineDate = (l: NeedsDraftLine): string => {
    const want = l.date || input.date || today();
    const min = earliest(l);
    return want < min ? min : want;
  };
  const dateOf = (lines: NeedsDraftLine[]): string => {
    if (input.singleDate) {
      const base = input.date || today();
      const min = lines.map(earliest).sort().at(-1) ?? base;
      return base < min ? min : base;
    }
    return lines.map(lineDate).sort()[0] ?? (input.date || today());
  };
  const groups = new Map<string, NeedsDraftLine[]>();
  /** Поставщик строки закупки: выбранный на строке, общий из запроса, иначе поставщик товара по умолчанию */
  const supplierOf = new Map<NeedsDraftLine, string | null>();
  const sortedLines = [...input.lines].sort((a, b) => (a.bomLevel ?? 0) - (b.bomLevel ?? 0));
  for (const line of sortedLines) {
    const mode = modeOf(line);
    if (mode === 'purchase') supplierOf.set(line, line.supplierId ?? input.supplierId ?? (await supplierForProduct(db, line.productId)));
    const source = mode === 'purchase' ? (supplierOf.get(line) ?? '—') : mode === 'transfer' ? (line.sourceWarehouseId ?? '—') : (input.workCenterId ?? line.workCenterId ?? '—');
    // склад-получатель — тоже часть ключа: один документ приходует на один склад.
    // «отдельно под каждый заказ покупателя» добавляет заказ покупателя в ключ группировки
    const levelPart = mode === 'production' && line.bomLevel !== undefined && line.bomLevel !== null ? `|L${line.bomLevel}` : '';
    const key = `${mode}|${source}|${line.warehouseId ?? ''}${levelPart}${input.perCustomerOrder && line.customerOrderId ? `|${line.customerOrderId}` : ''}${line.objectId ? `|obj:${line.objectId}` : ''}|${dateOf([line])}`;
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  const orders: NeedsDraftsResult['orders'] = [];
  const skipped: NeedsDraftsResult['skipped'] = [];
  for (const lines of groups.values()) {
    const mode = modeOf(lines[0]!);
    const date = dateOf(lines);
    if (mode === 'purchase') {
      const supplierId = supplierOf.get(lines[0]!) ?? null;
      if (!supplierId) {
        for (const l of lines) skipped.push({ productId: l.productId, productName: nameOf.get(l.productId) ?? l.productId, qty: l.qty, reason: 'no_supplier' });
        continue;
      }
      const rows: { productId: string; qty: string; price: string }[] = [];
      for (const l of lines) {
        const [p] = await db.select({ purchasePrice: products.purchasePrice }).from(products).where(eq(products.id, l.productId)).limit(1);
        const last = await lastSupplierPrice(db, l.productId, supplierId);
        rows.push({ productId: l.productId, qty: l.qty, price: l.price ?? last.price ?? p?.purchasePrice ?? '0' });
      }
      const id = await createDocument(db, ctx, {
        type: 'supplier_order',
        counterpartyId: supplierId,
        warehouseId: lines[0]!.warehouseId ?? undefined,
        objectId: lines[0]!.objectId ?? null,
        date,
        comment: input.comment ?? '',
        lines: rows.map(r => ({ productId: r.productId, qty: r.qty, price: r.price, discountPct: '0' })),
      });
      const [doc] = await db.select({ number: documents.number }).from(documents).where(eq(documents.id, id)).limit(1);
      orders.push({ id, type: 'supplier_order', number: doc?.number ?? null, supplierId, date, lines: rows.map(r => ({ productId: r.productId, productName: nameOf.get(r.productId) ?? r.productId, qty: r.qty })) });
    } else if (mode === 'production') {
      const items: { itemId: string; qty: string }[] = [];
      for (const l of lines) {
        const itemId = itemOf.get(l.productId);
        if (!itemId) {
          skipped.push({ productId: l.productId, productName: nameOf.get(l.productId) ?? l.productId, qty: l.qty, reason: 'no_specification' });
          continue;
        }
        items.push({ itemId, qty: l.qty });
      }
      if (!items.length) continue;
      const leads = await db.select({ leadDays: manufacturedItems.leadDays }).from(manufacturedItems).where(inArray(manufacturedItems.id, items.map(i => i.itemId)));
      const lead = Math.max(0, ...leads.map(l => l.leadDays));
      const id = await createProductionOrder(db, ctx, {
        workCenterId: input.workCenterId ?? lines[0]!.workCenterId ?? null,
        targetWarehouseId: lines[0]!.warehouseId ?? null,
        date,
        plannedStart: `${startBeforeLead(cal.defaultCalendar, cal.holidays, cal.exceptions, date, lead)}T00:00:00.000Z`,
        plannedEnd: `${date}T00:00:00.000Z`,
        comment: input.comment ?? '',
        items,
      });
      const [doc] = await db.select({ number: documents.number }).from(documents).where(eq(documents.id, id)).limit(1);
      orders.push({ id, type: 'production_order', number: doc?.number ?? null, supplierId: null, date, lines: items.map(i => ({ productId: i.itemId, productName: nameOf.get(i.itemId) ?? i.itemId, qty: i.qty })) });
    } else {
      const source = lines[0]!.sourceWarehouseId;
      if (!source) {
        for (const l of lines) skipped.push({ productId: l.productId, productName: nameOf.get(l.productId) ?? l.productId, qty: l.qty, reason: 'no_source_warehouse' });
        continue;
      }
      // перемещение — на конкретный склад: строка расчёта по компании склада-получателя не знает
      if (!lines[0]!.warehouseId) {
        for (const l of lines) skipped.push({ productId: l.productId, productName: nameOf.get(l.productId) ?? l.productId, qty: l.qty, reason: 'no_target_warehouse' });
        continue;
      }
      const id = await createDocument(db, ctx, {
        type: 'stock_transfer',
        warehouseId: source,
        targetWarehouseId: lines[0]!.warehouseId ?? null,
        objectId: lines[0]!.objectId ?? null,
        date,
        comment: input.comment ?? '',
        lines: lines.map(l => ({ productId: l.productId, qty: l.qty, price: '0', discountPct: '0' })),
      });
      const [doc] = await db.select({ number: documents.number }).from(documents).where(eq(documents.id, id)).limit(1);
      orders.push({ id, type: 'stock_transfer', number: doc?.number ?? null, supplierId: null, date, lines: lines.map(l => ({ productId: l.productId, productName: nameOf.get(l.productId) ?? l.productId, qty: l.qty })) });
    }
  }
  return { orders, skipped };
}

/** Массовое проведение созданных черновиков */
export async function postNeedsDrafts(db: Db, ctx: DocCtx, documentIds: string[]): Promise<{ posted: string[]; failed: { id: string; error: string }[] }> {
  const posted: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of documentIds) {
    try {
      await postDocument(db, ctx, id);
      posted.push(id);
    } catch (e) {
      failed.push({ id, error: e instanceof Error ? e.message : 'The document cannot be posted' });
    }
  }
  for (const id of posted) await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'document.posted', entity: 'document', recordId: id, actorId: ctx.memberId, payload: { fromNeeds: true } });
  return { posted, failed };
}
