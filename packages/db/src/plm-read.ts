/* Обратный Read-API для внешних PLM/CAD: справочник материалов с остатками, ценами, аналогами и связями PLM. */
import { and, asc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { dec, fmt, type PlmMaterialsQuery } from '@erp/shared';
import type { Db } from './client';
import { plmLinks, productSubstitutes, products, stockBalances, stockReservations } from './schema';
import { loadAvgCosts } from './stock';

export async function readPlmMaterials(db: Db, workspaceId: string, q: PlmMaterialsQuery) {
  const conds = [eq(products.workspaceId, workspaceId), isNull(products.archivedAt)];
  if (q.sku) conds.push(eq(products.sku, q.sku));
  if (q.q) {
    const pattern = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
    conds.push(or(ilike(products.name, pattern), ilike(products.sku, pattern))!);
  }

  const rows = await db
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      unitCode: products.unitCode,
      kind: products.kind,
      purchasePrice: products.purchasePrice,
      price: products.price,
    })
    .from(products)
    .where(and(...conds))
    .orderBy(asc(products.name), asc(products.id))
    .limit(q.inStockOnly ? 1000 : q.limit)
    .offset(q.inStockOnly ? 0 : q.offset);

  const ids = rows.map(r => r.id);
  if (!ids.length) return { items: [], limit: q.limit, offset: q.offset };

  const balConds = [eq(stockBalances.workspaceId, workspaceId), inArray(stockBalances.productId, ids)];
  if (q.warehouseId) balConds.push(eq(stockBalances.warehouseId, q.warehouseId));

  const resConds = [eq(stockReservations.workspaceId, workspaceId), inArray(stockReservations.productId, ids)];
  if (q.warehouseId) resConds.push(eq(stockReservations.warehouseId, q.warehouseId));

  const [balRows, resRows, avgMap, subRows, linkRows] = await Promise.all([
    db
      .select({ productId: stockBalances.productId, qty: sql<string>`coalesce(sum(${stockBalances.qty}), 0)` })
      .from(stockBalances)
      .where(and(...balConds))
      .groupBy(stockBalances.productId),
    db
      .select({ productId: stockReservations.productId, qty: sql<string>`coalesce(sum(${stockReservations.qty}), 0)` })
      .from(stockReservations)
      .where(and(...resConds))
      .groupBy(stockReservations.productId),
    loadAvgCosts(db, ids),
    db
      .select({
        productId: productSubstitutes.productId,
        substituteProductId: productSubstitutes.substituteProductId,
        ratio: productSubstitutes.ratio,
        priority: productSubstitutes.priority,
        note: productSubstitutes.note,
        subSku: products.sku,
        subName: products.name,
      })
      .from(productSubstitutes)
      .innerJoin(products, and(eq(products.workspaceId, productSubstitutes.workspaceId), eq(products.id, productSubstitutes.substituteProductId)))
      .where(and(eq(productSubstitutes.workspaceId, workspaceId), inArray(productSubstitutes.productId, ids)))
      .orderBy(asc(productSubstitutes.priority)),
    db
      .select({
        entityId: plmLinks.entityId,
        source: plmLinks.source,
        externalId: plmLinks.externalId,
        externalRevision: plmLinks.externalRevision,
      })
      .from(plmLinks)
      .where(and(eq(plmLinks.workspaceId, workspaceId), eq(plmLinks.entityType, 'product'), inArray(plmLinks.entityId, ids))),
  ]);

  const balMap = new Map(balRows.map(r => [r.productId, dec(r.qty)]));
  const resMap = new Map(resRows.map(r => [r.productId, dec(r.qty)]));
  const subMap = new Map<string, { productId: string; sku: string; name: string; ratio: string; priority: number; note: string }[]>();
  for (const s of subRows) {
    subMap.set(s.productId, [
      ...(subMap.get(s.productId) ?? []),
      { productId: s.substituteProductId, sku: s.subSku, name: s.subName, ratio: s.ratio, priority: s.priority, note: s.note },
    ]);
  }
  const linkMap = new Map<string, { source: string; externalId: string; externalRevision: string }[]>();
  for (const l of linkRows) {
    linkMap.set(l.entityId, [
      ...(linkMap.get(l.entityId) ?? []),
      { source: l.source, externalId: l.externalId, externalRevision: l.externalRevision },
    ]);
  }

  let items = rows.map(r => {
    const onHand = balMap.get(r.id) ?? 0n;
    const reserved = resMap.get(r.id) ?? 0n;
    const available = onHand > reserved ? onHand - reserved : 0n;
    return {
      ...r,
      avgCost: avgMap.get(r.id) ?? null,
      stockOnHand: fmt(onHand, 3),
      stockReserved: fmt(reserved, 3),
      stockAvailable: fmt(available, 3),
      substitutes: subMap.get(r.id) ?? [],
      plmLinks: linkMap.get(r.id) ?? [],
    };
  });

  if (q.inStockOnly) {
    items = items.filter(i => dec(i.stockOnHand) > 0n).slice(q.offset, q.offset + q.limit);
  }

  return { items, limit: q.limit, offset: q.offset };
}
