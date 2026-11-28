/* Аналоги / замены материалов (задача #1486): справочник замен на товаре с коэффициентом и приоритетом,
   а также подбор аналогов по свободному остатку при дефиците. Вызывается под контекстом арендатора (RLS). */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { dec, fmt, resolveSubstitutes, type SubstituteAllocation, type SubstituteResolution, type SubstituteSpec } from '@erp/shared';
import type { Db } from './client';
import type { Actor } from './attachments';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { products, productSubstitutes, stockBalances, stockReservations } from './schema';

export interface ProductSubstituteView {
  id: string;
  productId: string;
  substituteProductId: string;
  substituteName: string;
  substituteSku: string;
  substituteUnitCode: string;
  ratio: string;
  priority: number;
  note: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface SubstituteDetail extends SubstituteSpec {
  substituteName: string;
  substituteUnitCode: string;
}

export interface SubstituteAllocationView extends SubstituteAllocation {
  substituteName: string;
  substituteUnitCode: string;
}

export interface SubstituteResolutionView extends Omit<SubstituteResolution, 'allocations'> {
  allocations: SubstituteAllocationView[];
}

function normRatio(v: string | number): string | null {
  const d = dec(v);
  return d > 0n ? fmt(d, 6) : null;
}

/** Список аналогов товара, отсортированный по приоритету */
export async function listProductSubstitutes(db: Db, workspaceId: string, productId: string): Promise<ProductSubstituteView[]> {
  const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.workspaceId, workspaceId), eq(products.id, productId))).limit(1);
  if (!p) throw new DomainError(404, 'not_found', 'product not found');
  return db
    .select({
      id: productSubstitutes.id,
      productId: productSubstitutes.productId,
      substituteProductId: productSubstitutes.substituteProductId,
      substituteName: products.name,
      substituteSku: products.sku,
      substituteUnitCode: products.unitCode,
      ratio: productSubstitutes.ratio,
      priority: productSubstitutes.priority,
      note: productSubstitutes.note,
      createdAt: productSubstitutes.createdAt,
      updatedAt: productSubstitutes.updatedAt,
    })
    .from(productSubstitutes)
    .innerJoin(products, and(eq(products.workspaceId, productSubstitutes.workspaceId), eq(products.id, productSubstitutes.substituteProductId)))
    .where(and(eq(productSubstitutes.workspaceId, workspaceId), eq(productSubstitutes.productId, productId)))
    .orderBy(asc(productSubstitutes.priority), asc(productSubstitutes.createdAt));
}

/** Добавить аналог к товару */
export async function createProductSubstitute(
  db: Db,
  actor: Actor,
  productId: string,
  input: { id?: string; substituteProductId: string; ratio?: string; priority?: number; note?: string },
): Promise<ProductSubstituteView> {
  const ws = actor.workspaceId;
  if (productId === input.substituteProductId) throw new DomainError(422, 'substitute_self', 'A product cannot be a substitute for itself');

  const found = await db
    .select({ id: products.id, kind: products.kind, archivedAt: products.archivedAt })
    .from(products)
    .where(and(eq(products.workspaceId, ws), inArray(products.id, [productId, input.substituteProductId])));
  const main = found.find(r => r.id === productId);
  if (!main) throw new DomainError(404, 'not_found', 'product not found');
  const sub = found.find(r => r.id === input.substituteProductId);
  if (!sub || sub.archivedAt) throw new DomainError(422, 'invalid_reference', 'The substitute product does not exist');
  if (sub.kind !== 'goods') throw new DomainError(422, 'invalid_substitute', 'Only goods can be used as a substitute');

  const ratio = normRatio(input.ratio ?? '1');
  if (!ratio) throw new DomainError(422, 'invalid_ratio', 'The substitute ratio must be greater than zero');

  const [dup] = await db
    .select({ id: productSubstitutes.id })
    .from(productSubstitutes)
    .where(and(eq(productSubstitutes.workspaceId, ws), eq(productSubstitutes.productId, productId), eq(productSubstitutes.substituteProductId, input.substituteProductId)))
    .limit(1);
  if (dup) throw new DomainError(409, 'substitute_duplicate', 'This substitute is already added to the product');

  const [created] = await db
    .insert(productSubstitutes)
    .values({
      ...(input.id ? { id: input.id } : {}),
      workspaceId: ws,
      productId,
      substituteProductId: input.substituteProductId,
      ratio,
      priority: input.priority ?? 1,
      note: input.note ?? '',
    })
    .returning();

  await recordEvent(db, {
    workspaceId: ws,
    type: 'product.updated',
    entity: 'product',
    recordId: productId,
    actorId: actor.memberId,
    payload: { substituteId: created!.id, substituteProductId: input.substituteProductId },
  });

  const list = await listProductSubstitutes(db, ws, productId);
  return list.find(r => r.id === created!.id)!;
}

/** Обновить параметры аналога */
export async function updateProductSubstitute(
  db: Db,
  actor: Actor,
  productId: string,
  subId: string,
  patch: { ratio?: string; priority?: number; note?: string },
): Promise<ProductSubstituteView> {
  const ws = actor.workspaceId;
  const [existing] = await db
    .select()
    .from(productSubstitutes)
    .where(and(eq(productSubstitutes.workspaceId, ws), eq(productSubstitutes.productId, productId), eq(productSubstitutes.id, subId)))
    .limit(1);
  if (!existing) throw new DomainError(404, 'not_found', 'substitute not found');

  const set: Partial<typeof productSubstitutes.$inferInsert> = { updatedAt: new Date() };
  if (patch.ratio !== undefined) {
    const ratio = normRatio(patch.ratio);
    if (!ratio) throw new DomainError(422, 'invalid_ratio', 'The substitute ratio must be greater than zero');
    set.ratio = ratio;
  }
  if (patch.priority !== undefined) set.priority = patch.priority;
  if (patch.note !== undefined) set.note = patch.note;

  await db.update(productSubstitutes).set(set).where(and(eq(productSubstitutes.workspaceId, ws), eq(productSubstitutes.id, subId)));
  await recordEvent(db, {
    workspaceId: ws,
    type: 'product.updated',
    entity: 'product',
    recordId: productId,
    actorId: actor.memberId,
    payload: { substituteId: subId },
  });

  const list = await listProductSubstitutes(db, ws, productId);
  return list.find(r => r.id === subId)!;
}

/** Удалить аналог товара */
export async function deleteProductSubstitute(db: Db, actor: Actor, productId: string, subId: string): Promise<void> {
  const ws = actor.workspaceId;
  const [deleted] = await db
    .delete(productSubstitutes)
    .where(and(eq(productSubstitutes.workspaceId, ws), eq(productSubstitutes.productId, productId), eq(productSubstitutes.id, subId)))
    .returning({ id: productSubstitutes.id });
  if (!deleted) throw new DomainError(404, 'not_found', 'substitute not found');

  await recordEvent(db, {
    workspaceId: ws,
    type: 'product.updated',
    entity: 'product',
    recordId: productId,
    actorId: actor.memberId,
    payload: { deletedSubstituteId: subId },
  });
}

/** Загрузить аналоги для набора товаров (пачкой, отсортированы по приоритету) */
export async function loadSubstitutesForProducts(db: Db, productIds: string[]): Promise<Map<string, SubstituteDetail[]>> {
  const out = new Map<string, SubstituteDetail[]>();
  const ids = [...new Set(productIds)];
  if (!ids.length) return out;
  const rows = await db
    .select({
      productId: productSubstitutes.productId,
      substituteProductId: productSubstitutes.substituteProductId,
      ratio: productSubstitutes.ratio,
      priority: productSubstitutes.priority,
      note: productSubstitutes.note,
      substituteName: products.name,
      substituteUnitCode: products.unitCode,
    })
    .from(productSubstitutes)
    .innerJoin(products, and(eq(products.workspaceId, productSubstitutes.workspaceId), eq(products.id, productSubstitutes.substituteProductId)))
    .where(inArray(productSubstitutes.productId, ids))
    .orderBy(asc(productSubstitutes.priority), asc(productSubstitutes.createdAt));

  for (const r of rows) {
    out.set(r.productId, [
      ...(out.get(r.productId) ?? []),
      {
        substituteProductId: r.substituteProductId,
        ratio: r.ratio,
        priority: r.priority,
        note: r.note,
        substituteName: r.substituteName,
        substituteUnitCode: r.substituteUnitCode,
      },
    ]);
  }
  return out;
}

/** Проверить свободный остаток аналогов для дефицитных материалов */
export async function resolveSubstitutesForDeficits(
  db: Db,
  deficits: readonly { productId: string; deficit: string }[],
  warehouseId?: string,
): Promise<Map<string, SubstituteResolutionView>> {
  const out = new Map<string, SubstituteResolutionView>();
  const needing = deficits.filter(d => dec(d.deficit) > 0n);
  if (!needing.length) return out;

  const subsMap = await loadSubstitutesForProducts(db, needing.map(n => n.productId));
  const subProductIds = [...new Set([...subsMap.values()].flat().map(s => s.substituteProductId))];
  if (!subProductIds.length) return out;

  const reserved = sql<string>`coalesce((select sum(r.qty) from ${stockReservations} r where r.warehouse_id = ${stockBalances.warehouseId} and r.product_id = ${stockBalances.productId}), 0)`;
  const stockRows = await db
    .select({
      productId: stockBalances.productId,
      available: sql<string>`sum((${stockBalances.qty} - ${reserved}))::numeric(18,3)::text`,
    })
    .from(stockBalances)
    .where(and(inArray(stockBalances.productId, subProductIds), warehouseId ? eq(stockBalances.warehouseId, warehouseId) : undefined))
    .groupBy(stockBalances.productId);

  const freeStock = new Map<string, string>();
  for (const r of stockRows) {
    const val = dec(r.available);
    freeStock.set(r.productId, fmt(val > 0n ? val : 0n, 3));
  }

  for (const item of needing) {
    const subs = subsMap.get(item.productId);
    if (!subs?.length) continue;
    const res = resolveSubstitutes(item.deficit, subs, freeStock);
    const bySubId = new Map(subs.map(s => [s.substituteProductId, s]));
    out.set(item.productId, {
      ...res,
      allocations: res.allocations.map(a => ({
        ...a,
        substituteName: bySubId.get(a.substituteProductId)?.substituteName ?? a.substituteProductId,
        substituteUnitCode: bySubId.get(a.substituteProductId)?.substituteUnitCode ?? '796',
      })),
    });
  }
  return out;
}
