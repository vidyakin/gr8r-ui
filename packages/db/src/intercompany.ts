/* Intercompany: регистр владения товарами по организациям, правила, проведение передачи,
   помощник закрытия дефицитов и взаиморасчёты между своими организациями (миграция 0196). */
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import { dec, div, fmt, mul, pctOf, type IntercompanyPriceModeId } from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  documentLines,
  documents,
  intercompanyRules,
  intercompanySettlements,
  organizations,
  orgStockBalances,
  orgStockMoves,
  products,
  stockBalances,
  warehouses,
} from './schema';

export interface OrgStockDelta {
  organizationId: string;
  warehouseId: string;
  productId: string;
  documentId: string;
  documentLineId?: string | null;
  qty: string;
  cost: string;
  movedAt: string;
}

/** Применить движения по регистру владения товарами организаций (org_stock_moves + org_stock_balances) */
export async function applyOrgStockDeltas(db: Db, workspaceId: string, deltas: OrgStockDelta[]): Promise<void> {
  if (!deltas.length) return;
  for (const d of deltas) {
    const q = dec(d.qty);
    if (q === 0n) continue;
    await db.insert(orgStockMoves).values({
      workspaceId,
      organizationId: d.organizationId,
      warehouseId: d.warehouseId,
      productId: d.productId,
      documentId: d.documentId,
      documentLineId: d.documentLineId ?? null,
      qty: d.qty,
      cost: d.cost,
      movedAt: d.movedAt,
    });
    await db
      .insert(orgStockBalances)
      .values({ workspaceId, organizationId: d.organizationId, warehouseId: d.warehouseId, productId: d.productId, qty: '0', avgCost: '0' })
      .onConflictDoNothing();
    const [bal] = await db
      .select()
      .from(orgStockBalances)
      .where(
        and(
          eq(orgStockBalances.workspaceId, workspaceId),
          eq(orgStockBalances.organizationId, d.organizationId),
          eq(orgStockBalances.warehouseId, d.warehouseId),
          eq(orgStockBalances.productId, d.productId),
        ),
      )
      .for('update');
    const curQty = dec(bal?.qty ?? '0');
    const curAvg = dec(bal?.avgCost ?? '0');
    const nextQty = curQty + q;
    let nextAvg = curAvg;
    if (q > 0n) {
      const inCost = dec(d.cost);
      nextAvg = curQty <= 0n ? inCost : nextQty > 0n ? div(mul(curQty, curAvg) + mul(q, inCost), nextQty) : curAvg;
    }
    await db
      .update(orgStockBalances)
      .set({ qty: fmt(nextQty, 3), avgCost: fmt(nextAvg < 0n ? 0n : nextAvg, 4), updatedAt: new Date() })
      .where(
        and(
          eq(orgStockBalances.workspaceId, workspaceId),
          eq(orgStockBalances.organizationId, d.organizationId),
          eq(orgStockBalances.warehouseId, d.warehouseId),
          eq(orgStockBalances.productId, d.productId),
        ),
      );
  }
}

/** Откатить движения документа в регистре владения товарами организаций */
export async function revertOrgStockMoves(db: Db, workspaceId: string, documentId: string): Promise<void> {
  const moves = await db.select().from(orgStockMoves).where(and(eq(orgStockMoves.workspaceId, workspaceId), eq(orgStockMoves.documentId, documentId)));
  if (!moves.length) return;
  await db.delete(orgStockMoves).where(and(eq(orgStockMoves.workspaceId, workspaceId), eq(orgStockMoves.documentId, documentId)));
  const keys = new Map<string, { organizationId: string; warehouseId: string; productId: string }>();
  for (const m of moves) keys.set(`${m.organizationId}:${m.warehouseId}:${m.productId}`, { organizationId: m.organizationId, warehouseId: m.warehouseId, productId: m.productId });
  for (const k of keys.values()) {
    const [sum] = await db
      .select({ qty: sql<string>`coalesce(sum(${orgStockMoves.qty}), 0)::text` })
      .from(orgStockMoves)
      .where(
        and(
          eq(orgStockMoves.workspaceId, workspaceId),
          eq(orgStockMoves.organizationId, k.organizationId),
          eq(orgStockMoves.warehouseId, k.warehouseId),
          eq(orgStockMoves.productId, k.productId),
        ),
      );
    await db
      .update(orgStockBalances)
      .set({ qty: fmt(dec(sum?.qty ?? '0'), 3), updatedAt: new Date() })
      .where(
        and(
          eq(orgStockBalances.workspaceId, workspaceId),
          eq(orgStockBalances.organizationId, k.organizationId),
          eq(orgStockBalances.warehouseId, k.warehouseId),
          eq(orgStockBalances.productId, k.productId),
        ),
      );
  }
}

/** Проверка: продавец и покупатель должны относиться к разным головным юрлицам (между головной и её ОП — обычное перемещение) */
export async function assertDifferentLegalEntities(db: Db, sellerOrgId: string, buyerOrgId: string): Promise<void> {
  if (sellerOrgId === buyerOrgId) throw new DomainError(422, 'same_organization', 'Seller and buyer organizations must differ');
  const rows = await db
    .select({ id: organizations.id, parentId: organizations.parentOrganizationId, archivedAt: organizations.archivedAt })
    .from(organizations)
    .where(sql`${organizations.id} in (${sellerOrgId}::uuid, ${buyerOrgId}::uuid)`);
  const seller = rows.find(r => r.id === sellerOrgId);
  const buyer = rows.find(r => r.id === buyerOrgId);
  if (!seller || seller.archivedAt) throw new DomainError(422, 'invalid_reference', 'Seller organization does not exist or is archived');
  if (!buyer || buyer.archivedAt) throw new DomainError(422, 'invalid_reference', 'Buyer organization does not exist or is archived');
  const headSeller = seller.parentId ?? seller.id;
  const headBuyer = buyer.parentId ?? buyer.id;
  if (headSeller === headBuyer) {
    throw new DomainError(422, 'same_legal_entity', 'Transfers between a head organization and its separate unit must use a regular stock transfer, not Intercompany');
  }
}

/* ---------------- правила Intercompany ---------------- */

export async function listIntercompanyRules(db: Db, workspaceId: string) {
  const rows = await db
    .select({
      id: intercompanyRules.id,
      sellerOrganizationId: intercompanyRules.sellerOrganizationId,
      buyerOrganizationId: intercompanyRules.buyerOrganizationId,
      priceMode: intercompanyRules.priceMode,
      markupPct: intercompanyRules.markupPct,
      active: intercompanyRules.active,
      createdAt: intercompanyRules.createdAt,
    })
    .from(intercompanyRules)
    .where(eq(intercompanyRules.workspaceId, workspaceId))
    .orderBy(asc(intercompanyRules.createdAt));
  const orgRows = await db.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.workspaceId, workspaceId));
  const orgName = new Map(orgRows.map(o => [o.id, o.name]));
  return rows.map(r => ({
    ...r,
    sellerOrganizationName: orgName.get(r.sellerOrganizationId) ?? '',
    buyerOrganizationName: orgName.get(r.buyerOrganizationId) ?? '',
  }));
}

export async function upsertIntercompanyRule(
  db: Db,
  ctx: DocCtx,
  input: { sellerOrganizationId: string; buyerOrganizationId: string; priceMode: IntercompanyPriceModeId; markupPct: number; active: boolean },
) {
  await assertDifferentLegalEntities(db, input.sellerOrganizationId, input.buyerOrganizationId);
  const [row] = await db
    .insert(intercompanyRules)
    .values({
      workspaceId: ctx.workspaceId,
      sellerOrganizationId: input.sellerOrganizationId,
      buyerOrganizationId: input.buyerOrganizationId,
      priceMode: input.priceMode,
      markupPct: input.markupPct.toFixed(2),
      active: input.active,
    })
    .onConflictDoUpdate({
      target: [intercompanyRules.workspaceId, intercompanyRules.sellerOrganizationId, intercompanyRules.buyerOrganizationId],
      set: { priceMode: input.priceMode, markupPct: input.markupPct.toFixed(2), active: input.active, updatedAt: new Date() },
    })
    .returning();
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'intercompany_rule.updated', entity: 'intercompany_rule', recordId: row!.id, actorId: ctx.memberId, payload: input });
  return row!;
}

export async function deleteIntercompanyRule(db: Db, ctx: DocCtx, id: string): Promise<void> {
  const [row] = await db.delete(intercompanyRules).where(and(eq(intercompanyRules.workspaceId, ctx.workspaceId), eq(intercompanyRules.id, id))).returning({ id: intercompanyRules.id });
  if (!row) throw new DomainError(404, 'not_found', 'Intercompany rule not found');
}

/* ---------------- дефициты и остатки по организациям ---------------- */

export async function listOrgStockBalances(db: Db, workspaceId: string, organizationId?: string) {
  const rows = await db
    .select({
      organizationId: orgStockBalances.organizationId,
      organizationName: organizations.name,
      warehouseId: orgStockBalances.warehouseId,
      warehouseName: warehouses.name,
      productId: orgStockBalances.productId,
      productName: products.name,
      sku: products.sku,
      qty: orgStockBalances.qty,
      avgCost: orgStockBalances.avgCost,
    })
    .from(orgStockBalances)
    .innerJoin(organizations, eq(organizations.id, orgStockBalances.organizationId))
    .innerJoin(warehouses, eq(warehouses.id, orgStockBalances.warehouseId))
    .innerJoin(products, eq(products.id, orgStockBalances.productId))
    .where(and(eq(orgStockBalances.workspaceId, workspaceId), organizationId ? eq(orgStockBalances.organizationId, organizationId) : undefined, sql`${orgStockBalances.qty} <> 0`))
    .orderBy(asc(organizations.name), asc(warehouses.name), asc(products.name));
  return rows;
}

/** Дефициты (qty < 0 в org_stock_balances) с автоподбором организации-продавца и рекомендуемой цены передачи */
export async function listOrgStockDeficits(db: Db, workspaceId: string) {
  const deficits = await db
    .select({
      buyerOrganizationId: orgStockBalances.organizationId,
      buyerOrganizationName: organizations.name,
      warehouseId: orgStockBalances.warehouseId,
      warehouseName: warehouses.name,
      productId: orgStockBalances.productId,
      productName: products.name,
      sku: products.sku,
      qty: orgStockBalances.qty,
    })
    .from(orgStockBalances)
    .innerJoin(organizations, eq(organizations.id, orgStockBalances.organizationId))
    .innerJoin(warehouses, eq(warehouses.id, orgStockBalances.warehouseId))
    .innerJoin(products, eq(products.id, orgStockBalances.productId))
    .where(and(eq(orgStockBalances.workspaceId, workspaceId), lt(orgStockBalances.qty, '0')))
    .orderBy(asc(organizations.name), asc(warehouses.name), asc(products.name));

  if (!deficits.length) return [];

  const [rules, positives, orgList, whCosts] = await Promise.all([
    db.select().from(intercompanyRules).where(and(eq(intercompanyRules.workspaceId, workspaceId), eq(intercompanyRules.active, true))),
    db.select().from(orgStockBalances).where(and(eq(orgStockBalances.workspaceId, workspaceId), sql`${orgStockBalances.qty} > 0`)),
    db.select({ id: organizations.id, name: organizations.name, parentId: organizations.parentOrganizationId }).from(organizations).where(eq(organizations.workspaceId, workspaceId)),
    db.select({ warehouseId: stockBalances.warehouseId, productId: stockBalances.productId, avgCost: stockBalances.avgCost }).from(stockBalances).where(eq(stockBalances.workspaceId, workspaceId)),
  ]);
  const orgById = new Map(orgList.map(o => [o.id, o]));
  const whCostMap = new Map(whCosts.map(w => [`${w.warehouseId}:${w.productId}`, w.avgCost]));

  return deficits.map(def => {
    const neededQty = fmt(-dec(def.qty), 3);
    const buyerHead = orgById.get(def.buyerOrganizationId)?.parentId ?? def.buyerOrganizationId;
    const ruleSellers = new Map(rules.filter(r => r.buyerOrganizationId === def.buyerOrganizationId).map(r => [r.sellerOrganizationId, r]));
    // кандидаты: организации другого юрлица с положительным остатком на том же складе
    const candidates = positives
      .filter(p => p.warehouseId === def.warehouseId && p.productId === def.productId)
      .filter(p => (orgById.get(p.organizationId)?.parentId ?? p.organizationId) !== buyerHead)
      .sort((a, b) => {
        const aRule = ruleSellers.has(a.organizationId) ? 0 : 1;
        const bRule = ruleSellers.has(b.organizationId) ? 0 : 1;
        if (aRule !== bRule) return aRule - bRule;
        return Number(b.qty) - Number(a.qty);
      });
    const best = candidates[0] ?? null;
    const rule = best ? ruleSellers.get(best.organizationId) : undefined;
    const baseCost = dec(best?.avgCost ?? whCostMap.get(`${def.warehouseId}:${def.productId}`) ?? '0');
    let suggestedPrice = baseCost;
    if (rule?.priceMode === 'cost_markup') {
      suggestedPrice = baseCost + pctOf(baseCost, dec(rule.markupPct));
    }
    return {
      buyerOrganizationId: def.buyerOrganizationId,
      buyerOrganizationName: def.buyerOrganizationName,
      warehouseId: def.warehouseId,
      warehouseName: def.warehouseName,
      productId: def.productId,
      productName: def.productName,
      sku: def.sku,
      deficitQty: neededQty,
      suggestedSellerOrganizationId: best?.organizationId ?? null,
      suggestedSellerOrganizationName: best ? (orgById.get(best.organizationId)?.name ?? '') : null,
      sellerAvailableQty: best?.qty ?? '0.000',
      suggestedPrice: fmt(suggestedPrice, 2),
      priceMode: rule?.priceMode ?? 'cost',
      markupPct: rule?.markupPct ?? '0.00',
    };
  });
}

/* ---------------- взаиморасчёты между своими организациями ---------------- */

export async function listIntercompanyBalances(db: Db, workspaceId: string) {
  const rows = await db
    .select({
      sellerOrganizationId: intercompanySettlements.sellerOrganizationId,
      buyerOrganizationId: intercompanySettlements.buyerOrganizationId,
      transferred: sql<string>`coalesce(sum(${intercompanySettlements.amount}) filter (where ${intercompanySettlements.kind} = 'transfer'), 0)::text`,
      paid: sql<string>`coalesce(sum(-${intercompanySettlements.amount}) filter (where ${intercompanySettlements.kind} = 'payment'), 0)::text`,
      debt: sql<string>`coalesce(sum(${intercompanySettlements.amount}), 0)::text`,
    })
    .from(intercompanySettlements)
    .where(eq(intercompanySettlements.workspaceId, workspaceId))
    .groupBy(intercompanySettlements.sellerOrganizationId, intercompanySettlements.buyerOrganizationId);
  const orgRows = await db.select({ id: organizations.id, name: organizations.name }).from(organizations).where(eq(organizations.workspaceId, workspaceId));
  const orgName = new Map(orgRows.map(o => [o.id, o.name]));
  return rows.map(r => ({
    sellerOrganizationId: r.sellerOrganizationId,
    sellerOrganizationName: orgName.get(r.sellerOrganizationId) ?? '',
    buyerOrganizationId: r.buyerOrganizationId,
    buyerOrganizationName: orgName.get(r.buyerOrganizationId) ?? '',
    transferred: fmt(dec(r.transferred), 2),
    paid: fmt(dec(r.paid), 2),
    debt: fmt(dec(r.debt), 2),
  }));
}

/* ---------------- проведение и отмена intercompany_transfer ---------------- */

export async function postIntercompanyTransfer(
  db: Db,
  ctx: DocCtx,
  doc: typeof documents.$inferSelect,
  applyPhysicalTransfer: (reqs: { lineId: string; productId: string; warehouseId: string; qty: string; direction: 'out' | 'in'; role: 'out' | 'in'; transfer: boolean }[]) => Promise<void>,
): Promise<void> {
  if (!doc.targetOrganizationId) throw new DomainError(422, 'target_organization_required', 'Select a buyer organization for Intercompany transfer');
  if (!doc.warehouseId) throw new DomainError(422, 'warehouse_required', 'Select a warehouse for Intercompany transfer');
  await assertDifferentLegalEntities(db, doc.organizationId, doc.targetOrganizationId);
  const lines = await db.select().from(documentLines).where(eq(documentLines.documentId, doc.id));
  if (!lines.length) throw new DomainError(422, 'empty_document', 'Add at least one line before posting');

  const targetWh = doc.targetWarehouseId || doc.warehouseId;
  const physicalMoves: { lineId: string; productId: string; warehouseId: string; qty: string; direction: 'out' | 'in'; role: 'out' | 'in'; transfer: boolean }[] = [];
  const orgDeltas: OrgStockDelta[] = [];

  for (const l of lines) {
    const qty = dec(l.qty);
    if (qty <= 0n) continue;
    const [sellerBal] = await db
      .select({ avgCost: orgStockBalances.avgCost })
      .from(orgStockBalances)
      .where(
        and(
          eq(orgStockBalances.workspaceId, ctx.workspaceId),
          eq(orgStockBalances.organizationId, doc.organizationId),
          eq(orgStockBalances.warehouseId, doc.warehouseId),
          eq(orgStockBalances.productId, l.productId),
        ),
      )
      .limit(1);
    const outCost = sellerBal?.avgCost ?? l.price;
    const inCost = dec(l.net) > 0n ? fmt((dec(l.net) * 1000n) / qty, 4) : l.price;
    orgDeltas.push({
      organizationId: doc.organizationId,
      warehouseId: doc.warehouseId,
      productId: l.productId,
      documentId: doc.id,
      documentLineId: l.id,
      qty: fmt(-qty, 3),
      cost: outCost,
      movedAt: doc.date,
    });
    orgDeltas.push({
      organizationId: doc.targetOrganizationId,
      warehouseId: targetWh,
      productId: l.productId,
      documentId: doc.id,
      documentLineId: l.id,
      qty: fmt(qty, 3),
      cost: inCost,
      movedAt: doc.date,
    });
    if (targetWh !== doc.warehouseId) {
      physicalMoves.push({ lineId: l.id, productId: l.productId, warehouseId: doc.warehouseId, qty: l.qty, direction: 'out', role: 'out', transfer: true });
      physicalMoves.push({ lineId: l.id, productId: l.productId, warehouseId: targetWh, qty: l.qty, direction: 'in', role: 'in', transfer: true });
    }
  }

  if (physicalMoves.length) await applyPhysicalTransfer(physicalMoves);
  await applyOrgStockDeltas(db, ctx.workspaceId, orgDeltas);
  await db.update(documents).set({ isIntercompany: true, updatedAt: new Date() }).where(eq(documents.id, doc.id));
  if (dec(doc.total) > 0n) {
    await db.insert(intercompanySettlements).values({
      workspaceId: ctx.workspaceId,
      sellerOrganizationId: doc.organizationId,
      buyerOrganizationId: doc.targetOrganizationId,
      documentId: doc.id,
      date: doc.date,
      kind: 'transfer',
      amount: doc.total,
    });
  }
}

export async function unpostIntercompanyTransfer(db: Db, workspaceId: string, documentId: string): Promise<void> {
  await revertOrgStockMoves(db, workspaceId, documentId);
  await db.delete(intercompanySettlements).where(and(eq(intercompanySettlements.workspaceId, workspaceId), eq(intercompanySettlements.documentId, documentId)));
}
