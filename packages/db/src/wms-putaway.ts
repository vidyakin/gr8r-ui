/* Правила размещения WMS, подбор ячеек (suggestPutaway) и ABC/XYZ-анализ по движениям склада (задача 1218). */
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import {
  computeAbcXyzAnalysis,
  type AbcXyzBasis,
  type AbcXyzInputItem,
  type PutawaySuggestInput,
  type WmsPutawayRuleInput,
  type WmsPutawayRulePatch,
  type WmsPutawayStrategy,
} from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  productCategories,
  products,
  stockBinBalances,
  stockCostAdjustments,
  stockMoves,
  warehouseBins,
  warehouses,
  wmsProductClasses,
  wmsPutawayRules,
  wmsRacks,
  wmsZones,
} from './schema';

async function assertWarehouse(db: Db, workspaceId: string, warehouseId: string) {
  const [wh] = await db.select({ id: warehouses.id }).from(warehouses)
    .where(and(eq(warehouses.workspaceId, workspaceId), eq(warehouses.id, warehouseId), isNull(warehouses.archivedAt)))
    .limit(1);
  if (!wh) throw new DomainError(404, 'not_found', 'Warehouse not found');
}

async function assertRuleRefs(
  db: Db,
  workspaceId: string,
  warehouseId: string,
  refs: { productId?: string | null; categoryId?: string | null; targetZoneId?: string | null; targetRackId?: string | null; targetBinId?: string | null },
) {
  if (refs.productId) {
    const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.workspaceId, workspaceId), eq(products.id, refs.productId))).limit(1);
    if (!p) throw new DomainError(422, 'invalid_reference', 'Product not found');
  }
  if (refs.categoryId) {
    const [c] = await db.select({ id: productCategories.id }).from(productCategories).where(and(eq(productCategories.workspaceId, workspaceId), eq(productCategories.id, refs.categoryId))).limit(1);
    if (!c) throw new DomainError(422, 'invalid_reference', 'Category not found');
  }
  if (refs.targetZoneId) {
    const [z] = await db.select({ id: wmsZones.id }).from(wmsZones).where(and(eq(wmsZones.workspaceId, workspaceId), eq(wmsZones.warehouseId, warehouseId), eq(wmsZones.id, refs.targetZoneId))).limit(1);
    if (!z) throw new DomainError(422, 'invalid_reference', 'Target zone does not belong to this warehouse');
  }
  if (refs.targetRackId) {
    const [r] = await db.select({ id: wmsRacks.id }).from(wmsRacks).where(and(eq(wmsRacks.workspaceId, workspaceId), eq(wmsRacks.warehouseId, warehouseId), eq(wmsRacks.id, refs.targetRackId))).limit(1);
    if (!r) throw new DomainError(422, 'invalid_reference', 'Target rack does not belong to this warehouse');
  }
  if (refs.targetBinId) {
    const [b] = await db.select({ id: warehouseBins.id }).from(warehouseBins).where(and(eq(warehouseBins.workspaceId, workspaceId), eq(warehouseBins.warehouseId, warehouseId), eq(warehouseBins.id, refs.targetBinId))).limit(1);
    if (!b) throw new DomainError(422, 'invalid_reference', 'Target bin does not belong to this warehouse');
  }
}

/* ---------------- CRUD правил размещения ---------------- */

export async function listWmsPutawayRules(db: Db, workspaceId: string, warehouseId?: string) {
  const rows = await db.select({
    rule: wmsPutawayRules,
    productName: products.name,
    categoryName: productCategories.name,
    targetZoneCode: wmsZones.code,
    targetZoneName: wmsZones.name,
    targetRackCode: wmsRacks.code,
    targetBinCode: warehouseBins.code,
  }).from(wmsPutawayRules)
    .leftJoin(products, and(eq(products.workspaceId, wmsPutawayRules.workspaceId), eq(products.id, wmsPutawayRules.productId)))
    .leftJoin(productCategories, and(eq(productCategories.workspaceId, wmsPutawayRules.workspaceId), eq(productCategories.id, wmsPutawayRules.categoryId)))
    .leftJoin(wmsZones, and(eq(wmsZones.workspaceId, wmsPutawayRules.workspaceId), eq(wmsZones.id, wmsPutawayRules.targetZoneId)))
    .leftJoin(wmsRacks, and(eq(wmsRacks.workspaceId, wmsPutawayRules.workspaceId), eq(wmsRacks.id, wmsPutawayRules.targetRackId)))
    .leftJoin(warehouseBins, and(eq(warehouseBins.workspaceId, wmsPutawayRules.workspaceId), eq(warehouseBins.id, wmsPutawayRules.targetBinId)))
    .where(and(eq(wmsPutawayRules.workspaceId, workspaceId), warehouseId ? eq(wmsPutawayRules.warehouseId, warehouseId) : undefined))
    .orderBy(asc(wmsPutawayRules.priority), asc(wmsPutawayRules.createdAt));

  return rows.map(r => ({
    ...r.rule,
    productName: r.productName ?? null,
    categoryName: r.categoryName ?? null,
    targetZoneCode: r.targetZoneCode ?? null,
    targetZoneName: r.targetZoneName ?? null,
    targetRackCode: r.targetRackCode ?? null,
    targetBinCode: r.targetBinCode ?? null,
  }));
}

export async function createWmsPutawayRule(db: Db, workspaceId: string, input: WmsPutawayRuleInput, actorId: string) {
  await assertWarehouse(db, workspaceId, input.warehouseId);
  await assertRuleRefs(db, workspaceId, input.warehouseId, input);
  const [row] = await db.insert(wmsPutawayRules).values({ workspaceId, ...input }).returning();
  await recordEvent(db, { workspaceId, type: 'wms_putaway_rule.created', entity: 'wms_putaway_rule', recordId: row!.id, actorId, payload: { warehouseId: row!.warehouseId } });
  return row!;
}

export async function updateWmsPutawayRule(db: Db, workspaceId: string, id: string, patch: WmsPutawayRulePatch, actorId: string) {
  const [current] = await db.select().from(wmsPutawayRules).where(and(eq(wmsPutawayRules.workspaceId, workspaceId), eq(wmsPutawayRules.id, id))).limit(1);
  if (!current) throw new DomainError(404, 'not_found', 'Putaway rule not found');
  if (!Object.keys(patch).length) return current;
  await assertRuleRefs(db, workspaceId, current.warehouseId, patch);
  const [row] = await db.update(wmsPutawayRules).set({ ...patch, updatedAt: new Date() })
    .where(and(eq(wmsPutawayRules.workspaceId, workspaceId), eq(wmsPutawayRules.id, id)))
    .returning();
  await recordEvent(db, { workspaceId, type: 'wms_putaway_rule.updated', entity: 'wms_putaway_rule', recordId: id, actorId, payload: { warehouseId: current.warehouseId } });
  return row!;
}

export async function deleteWmsPutawayRule(db: Db, workspaceId: string, id: string, actorId: string) {
  const [current] = await db.select().from(wmsPutawayRules).where(and(eq(wmsPutawayRules.workspaceId, workspaceId), eq(wmsPutawayRules.id, id))).limit(1);
  if (!current) throw new DomainError(404, 'not_found', 'Putaway rule not found');
  await db.delete(wmsPutawayRules).where(and(eq(wmsPutawayRules.workspaceId, workspaceId), eq(wmsPutawayRules.id, id)));
  await recordEvent(db, { workspaceId, type: 'wms_putaway_rule.deleted', entity: 'wms_putaway_rule', recordId: id, actorId, payload: { warehouseId: current.warehouseId } });
}

/* ---------------- подбор ячеек размещения (suggestPutaway) ---------------- */

interface BinCandidate {
  id: string;
  code: string;
  name: string;
  binType: string;
  sortOrder: number;
  maxWeightKg: number | null;
  zoneId: string | null;
  zoneCode: string | null;
  zoneName: string | null;
  zoneKind: string | null;
  zonePriority: number;
  rackId: string | null;
  rackCode: string | null;
  totalQty: number;
  currentWeightKg: number;
  productQtys: Map<string, number>;
}

function ruleTier(rule: typeof wmsPutawayRules.$inferSelect): number {
  if (rule.productId) return 0;
  if (rule.categoryId) return 1;
  if (rule.abcClass || rule.xyzClass) return 2;
  return 3;
}

function sortBinsByStrategy(bins: BinCandidate[], strategy: WmsPutawayStrategy, productId: string): BinCandidate[] {
  const copy = [...bins];
  copy.sort((a, b) => {
    if (strategy === 'empty_first') {
      const aEmpty = a.totalQty <= 0 ? 0 : 1;
      const bEmpty = b.totalQty <= 0 ? 0 : 1;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      return a.zonePriority - b.zonePriority || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code);
    }
    if (strategy === 'consolidate') {
      const aSame = (a.productQtys.get(productId) ?? 0) > 0 ? 0 : 1;
      const bSame = (b.productQtys.get(productId) ?? 0) > 0 ? 0 : 1;
      if (aSame !== bSame) return aSame - bSame;
      if (aSame === 0) {
        const diff = (b.productQtys.get(productId) ?? 0) - (a.productQtys.get(productId) ?? 0);
        if (diff !== 0) return diff;
      }
      const aEmpty = a.totalQty <= 0 ? 0 : 1;
      const bEmpty = b.totalQty <= 0 ? 0 : 1;
      if (aEmpty !== bEmpty) return aEmpty - bEmpty;
      return a.sortOrder - b.sortOrder || a.code.localeCompare(b.code);
    }
    if (strategy === 'nearest_exit') {
      const exitScore = (z: string | null) => (z === 'shipping' ? 0 : z === 'picking' ? 1 : 2);
      const sd = exitScore(a.zoneKind) - exitScore(b.zoneKind);
      if (sd !== 0) return sd;
      return a.zonePriority - b.zonePriority || a.sortOrder - b.sortOrder || a.code.localeCompare(b.code);
    }
    // max_capacity
    const capOf = (x: BinCandidate) => (x.maxWeightKg !== null ? x.maxWeightKg - x.currentWeightKg : -1);
    const cd = capOf(b) - capOf(a);
    if (cd !== 0) return cd;
    return a.sortOrder - b.sortOrder || a.code.localeCompare(b.code);
  });
  return copy;
}

export async function suggestPutaway(
  db: Db,
  scope: { workspaceId: string; warehouseId: string },
  items: PutawaySuggestInput['items'],
) {
  await assertWarehouse(db, scope.workspaceId, scope.warehouseId);

  const rawBins = await db.select({
    bin: warehouseBins,
    zoneName: wmsZones.name,
    zoneCode: wmsZones.code,
    zoneKind: wmsZones.kind,
    zonePriority: wmsZones.priority,
    zoneActive: wmsZones.active,
    rackCode: wmsRacks.code,
    rackActive: wmsRacks.active,
  }).from(warehouseBins)
    .leftJoin(wmsZones, and(eq(wmsZones.workspaceId, warehouseBins.workspaceId), eq(wmsZones.id, warehouseBins.zoneId)))
    .leftJoin(wmsRacks, and(eq(wmsRacks.workspaceId, warehouseBins.workspaceId), eq(wmsRacks.id, warehouseBins.rackId)))
    .where(and(eq(warehouseBins.workspaceId, scope.workspaceId), eq(warehouseBins.warehouseId, scope.warehouseId), eq(warehouseBins.active, true)))
    .orderBy(asc(warehouseBins.sortOrder), asc(warehouseBins.code));

  const activeBins = rawBins.filter(r => (r.zoneActive === null || r.zoneActive) && (r.rackActive === null || r.rackActive));
  const candidates = new Map<string, BinCandidate>();
  for (const r of activeBins) {
    candidates.set(r.bin.id, {
      id: r.bin.id,
      code: r.bin.code,
      name: r.bin.name,
      binType: r.bin.binType,
      sortOrder: r.bin.sortOrder,
      maxWeightKg: r.bin.maxWeightKg !== null ? Number(r.bin.maxWeightKg) : null,
      zoneId: r.bin.zoneId,
      zoneCode: r.zoneCode ?? null,
      zoneName: r.zoneName ?? null,
      zoneKind: r.zoneKind ?? null,
      zonePriority: r.zonePriority ?? 100,
      rackId: r.bin.rackId,
      rackCode: r.rackCode ?? null,
      totalQty: 0,
      currentWeightKg: 0,
      productQtys: new Map(),
    });
  }

  const balances = await db.select({
    binId: stockBinBalances.binId,
    productId: stockBinBalances.productId,
    qty: stockBinBalances.qty,
    weightKg: products.weightKg,
  }).from(stockBinBalances)
    .innerJoin(products, and(eq(products.workspaceId, stockBinBalances.workspaceId), eq(products.id, stockBinBalances.productId)))
    .where(and(eq(stockBinBalances.workspaceId, scope.workspaceId), eq(stockBinBalances.warehouseId, scope.warehouseId), sql`${stockBinBalances.qty} <> 0`));

  for (const b of balances) {
    const c = candidates.get(b.binId);
    if (!c) continue;
    const qty = Number(b.qty);
    c.totalQty += qty;
    c.productQtys.set(b.productId, (c.productQtys.get(b.productId) ?? 0) + qty);
    if (b.weightKg !== null) c.currentWeightKg += qty * Number(b.weightKg);
  }

  const productIds = [...new Set(items.map(i => i.productId))];
  const productRows = productIds.length
    ? await db.select({
        id: products.id,
        name: products.name,
        sku: products.sku,
        categoryId: products.categoryId,
        categoryPath: productCategories.path,
        weightKg: products.weightKg,
      }).from(products)
        .leftJoin(productCategories, and(eq(productCategories.workspaceId, products.workspaceId), eq(productCategories.id, products.categoryId)))
        .where(and(eq(products.workspaceId, scope.workspaceId), inArray(products.id, productIds)))
    : [];
  const productMap = new Map(productRows.map(p => [p.id, p]));

  const classRows = productIds.length
    ? await db.select().from(wmsProductClasses)
        .where(and(eq(wmsProductClasses.workspaceId, scope.workspaceId), eq(wmsProductClasses.warehouseId, scope.warehouseId), inArray(wmsProductClasses.productId, productIds)))
    : [];
  const classMap = new Map(classRows.map(c => [c.productId, c]));

  const rules = await db.select().from(wmsPutawayRules)
    .where(and(eq(wmsPutawayRules.workspaceId, scope.workspaceId), eq(wmsPutawayRules.warehouseId, scope.warehouseId), eq(wmsPutawayRules.active, true)))
    .orderBy(asc(wmsPutawayRules.priority), asc(wmsPutawayRules.createdAt));

  const allBinList = [...candidates.values()];

  return items.map(item => {
    const product = productMap.get(item.productId);
    if (!product) throw new DomainError(404, 'not_found', 'Product not found');
    const qtyNum = Number(item.qty);
    const unitWeight = product.weightKg !== null ? Number(product.weightKg) : null;
    const incomingWeightKg = unitWeight !== null ? qtyNum * unitWeight : 0;
    const pClass = classMap.get(item.productId) ?? null;
    const catIds = product.categoryPath ? product.categoryPath.split('/') : product.categoryId ? [product.categoryId] : [];

    const matchingRules = rules
      .filter(r => {
        if (r.productId && r.productId !== product.id) return false;
        if (r.categoryId && !catIds.includes(r.categoryId)) return false;
        if (r.abcClass && r.abcClass !== pClass?.abcClass) return false;
        if (r.xyzClass && r.xyzClass !== pClass?.xyzClass) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        const td = ruleTier(a) - ruleTier(b);
        if (td !== 0) return td;
        const aSpecs = (a.abcClass ? 1 : 0) + (a.xyzClass ? 1 : 0);
        const bSpecs = (b.abcClass ? 1 : 0) + (b.xyzClass ? 1 : 0);
        return bSpecs - aSpecs;
      });

    const fitsWeight = (bin: BinCandidate) => {
      if (bin.maxWeightKg === null) return true;
      if (incomingWeightKg <= 0) return bin.currentWeightKg < bin.maxWeightKg;
      return bin.currentWeightKg + incomingWeightKg <= bin.maxWeightKg + 1e-9;
    };

    let selectedRule: (typeof wmsPutawayRules.$inferSelect) | null = null;
    let ranked: BinCandidate[] = [];

    for (const rule of matchingRules) {
      const pool = allBinList.filter(b => {
        if (rule.targetBinId && b.id !== rule.targetBinId) return false;
        if (rule.targetRackId && b.rackId !== rule.targetRackId) return false;
        if (rule.targetZoneId && b.zoneId !== rule.targetZoneId) return false;
        return fitsWeight(b);
      });
      if (pool.length) {
        selectedRule = rule;
        ranked = sortBinsByStrategy(pool, rule.strategy, product.id);
        break;
      }
    }

    let fallbackStrategy: WmsPutawayStrategy = 'empty_first';
    if (!ranked.length) {
      const nonQuarantine = allBinList.filter(b => b.zoneKind !== 'quarantine' && fitsWeight(b));
      const preferred = pClass
        ? nonQuarantine.filter(b => b.zoneKind === pClass.recommendedZoneKind)
        : [];
      const pool = preferred.length ? preferred : nonQuarantine.length ? nonQuarantine : allBinList.filter(fitsWeight);
      ranked = sortBinsByStrategy(pool, fallbackStrategy, product.id);
    }

    const effectiveStrategy = selectedRule?.strategy ?? fallbackStrategy;
    const suggestions = ranked.slice(0, 5).map(bin => ({
      binId: bin.id,
      binCode: bin.code,
      binName: bin.name,
      binType: bin.binType,
      zoneId: bin.zoneId,
      zoneName: bin.zoneName,
      zoneKind: bin.zoneKind,
      rackId: bin.rackId,
      rackCode: bin.rackCode,
      ruleId: selectedRule?.id ?? null,
      ruleName: selectedRule?.name ?? null,
      strategy: effectiveStrategy,
      currentQty: bin.totalQty.toFixed(3),
      currentWeightKg: bin.currentWeightKg.toFixed(3),
      maxWeightKg: bin.maxWeightKg !== null ? bin.maxWeightKg.toFixed(3) : null,
    }));

    const top = ranked[0] ?? null;
    if (top) {
      top.totalQty += qtyNum;
      top.currentWeightKg += incomingWeightKg;
      top.productQtys.set(product.id, (top.productQtys.get(product.id) ?? 0) + qtyNum);
    }

    return {
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      qty: item.qty,
      incomingWeightKg: unitWeight !== null ? incomingWeightKg.toFixed(3) : null,
      abcClass: pClass?.abcClass ?? null,
      xyzClass: pClass?.xyzClass ?? null,
      recommendedBinId: top?.id ?? null,
      recommendedBinCode: top?.code ?? null,
      ruleId: selectedRule?.id ?? null,
      ruleName: selectedRule?.name ?? null,
      zoneName: top?.zoneName ?? null,
      strategy: effectiveStrategy,
      suggestions,
    };
  });
}

/* ---------------- ABC/XYZ-анализ по расходным движениям ---------------- */

export async function calculateWarehouseAbcXyz(
  db: Db,
  workspaceId: string,
  opts: { warehouseId: string; days?: number; basis?: AbcXyzBasis },
) {
  await assertWarehouse(db, workspaceId, opts.warehouseId);
  const days = opts.days ?? 90;
  const basis = opts.basis ?? 'amount';

  const today = new Date();
  const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  const cutoffMs = todayUtc - (days - 1) * 86_400_000;
  const cutoffStr = new Date(cutoffMs).toISOString().slice(0, 10);
  const bucketDays = days <= 60 ? 7 : 30;
  const numBuckets = Math.max(2, Math.ceil(days / bucketDays));

  const moves = await db.select({
    productId: stockMoves.productId,
    productName: products.name,
    sku: products.sku,
    unitCode: products.unitCode,
    weightKg: products.weightKg,
    qty: stockMoves.qty,
    cost: sql<string>`(${stockMoves.cost} + coalesce(${stockCostAdjustments.deltaCost}, 0))::numeric(18,4)::text`,
    movedAt: stockMoves.movedAt,
  }).from(stockMoves)
    .innerJoin(products, and(eq(products.workspaceId, stockMoves.workspaceId), eq(products.id, stockMoves.productId)))
    .leftJoin(stockCostAdjustments, and(eq(stockCostAdjustments.workspaceId, stockMoves.workspaceId), eq(stockCostAdjustments.moveId, stockMoves.id)))
    .where(and(
      eq(stockMoves.workspaceId, workspaceId),
      eq(stockMoves.warehouseId, opts.warehouseId),
      sql`${stockMoves.qty} < 0`,
      gte(stockMoves.movedAt, cutoffStr),
    ));

  const byProduct = new Map<string, {
    productId: string;
    productName: string;
    sku: string;
    unitCode: string;
    weightKg: string | null;
    periodQtys: number[];
    periodAmounts: number[];
    eventCount: number;
  }>();

  for (const m of moves) {
    const qty = Math.abs(Number(m.qty));
    const amount = qty * Math.max(0, Number(m.cost));
    const movedMs = Date.parse(`${m.movedAt}T00:00:00Z`);
    const offsetDays = Math.max(0, Math.floor((movedMs - cutoffMs) / 86_400_000));
    const bucket = Math.min(numBuckets - 1, Math.floor(offsetDays / bucketDays));

    let entry = byProduct.get(m.productId);
    if (!entry) {
      entry = {
        productId: m.productId,
        productName: m.productName,
        sku: m.sku,
        unitCode: m.unitCode,
        weightKg: m.weightKg,
        periodQtys: Array<number>(numBuckets).fill(0),
        periodAmounts: Array<number>(numBuckets).fill(0),
        eventCount: 0,
      };
      byProduct.set(m.productId, entry);
    }
    entry.periodQtys[bucket] = (entry.periodQtys[bucket] ?? 0) + qty;
    entry.periodAmounts[bucket] = (entry.periodAmounts[bucket] ?? 0) + amount;
    entry.eventCount += 1;
  }

  const inputItems: AbcXyzInputItem[] = [...byProduct.values()];
  const analysis = computeAbcXyzAnalysis(inputItems, { basis });

  const savedRows = await db.select({
    productId: wmsProductClasses.productId,
    abcClass: wmsProductClasses.abcClass,
    xyzClass: wmsProductClasses.xyzClass,
    calculatedAt: wmsProductClasses.calculatedAt,
  }).from(wmsProductClasses)
    .where(and(eq(wmsProductClasses.workspaceId, workspaceId), eq(wmsProductClasses.warehouseId, opts.warehouseId)));

  const savedAt = savedRows.length
    ? new Date(Math.max(...savedRows.map(r => r.calculatedAt.getTime()))).toISOString()
    : null;

  return {
    warehouseId: opts.warehouseId,
    days,
    cutoffDate: cutoffStr,
    savedAt,
    savedCount: savedRows.length,
    ...analysis,
  };
}

export async function applyWarehouseAbcXyz(
  db: Db,
  workspaceId: string,
  opts: { warehouseId: string; days?: number; basis?: AbcXyzBasis },
  actorId: string,
) {
  const analysis = await calculateWarehouseAbcXyz(db, workspaceId, opts);
  const now = new Date();

  await db.delete(wmsProductClasses)
    .where(and(eq(wmsProductClasses.workspaceId, workspaceId), eq(wmsProductClasses.warehouseId, opts.warehouseId)));

  if (analysis.items.length) {
    const rows = analysis.items.map(item => ({
      workspaceId,
      warehouseId: opts.warehouseId,
      productId: item.productId,
      abcClass: item.abcClass,
      xyzClass: item.xyzClass,
      demandQty: item.demandQty,
      demandAmount: item.demandAmount,
      cv: item.cv,
      recommendedZoneKind: item.recommendedZoneKind,
      calculatedAt: now,
    }));
    for (let i = 0; i < rows.length; i += 1000) {
      await db.insert(wmsProductClasses).values(rows.slice(i, i + 1000));
    }
  }

  await recordEvent(db, {
    workspaceId,
    type: 'wms_product_class.updated',
    entity: 'wms_product_class',
    recordId: opts.warehouseId,
    actorId,
    payload: { warehouseId: opts.warehouseId, count: analysis.items.length },
  });

  return {
    ...analysis,
    savedAt: now.toISOString(),
    savedCount: analysis.items.length,
  };
}
