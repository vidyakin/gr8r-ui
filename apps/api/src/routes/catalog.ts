/* Каталог: единицы ОКЕИ, дерево категорий, характеристики категорий (с наследованием), товары и услуги.
   Чтение — любой участник; единицы, категории и характеристики меняет admin и выше; товары — member и выше. */
import { zValidator } from '@hono/zod-validator';
import { asc, eq, inArray, max, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { assertMarkableProduct, enabledMarkingGroups, requireEnabledMarkingGroup, generateProductBarcodes, assertProductKind, listProductKitItems, listProductUnits, saveProductKitItems, saveProductUnits, attributeDefs, attachments, companies, generateVariants, listVariants, productCategories, products, recordEvent, recordProductPrice, specParamsOfProduct, units, uuidv7, workspaceVatDefaults } from '@erp/db';
import { MARKING_GROUPS, attributeCreate, attributeUpdate, categoryCreate, categoryQuery, categoryUpdate, destroyQuery, idParam, keyFromName, productCreate, productKitItemsBody, productQuery, productUnitsBody, productUpdate, unitCreate, unitQuery, unitUpdate, type RecordData } from '@erp/shared';
import { crud, ctxOf, validationHook, type Ctx, escapeLike } from '../crud';
import { AppError, notFound } from '../errors';
import { accessOf, requireRole } from '../middleware';
import { assertAttributeKeyFree, assertUnit, chainIds, effectiveAttributes, loadCategory, subtreeWhere, validateAttrs } from '../catalog/service';
import { customForCreate, customForUpdate, mergeData } from '../meta/service';
import type { AppEnv } from '../types';

const admin = requireRole('admin');

/* ---------------- единицы ---------------- */

export const unitRoutes = crud({
  entity: 'unit',
  table: units,
  create: unitCreate,
  update: unitUpdate,
  query: unitQuery,
  sortable: { code: units.code, name: units.name, symbol: units.symbol, createdAt: units.createdAt },
  defaultSort: 'code',
  search: [units.code, units.name, units.symbol],
  writeRole: 'admin',
  beforeDelete: (_ctx, row) => {
    if (row.isBase) throw new AppError(422, 'base_unit', 'Base OKEI units cannot be deleted');
  },
});

/* ---------------- категории ---------------- */

const categoryParam = z.object({ id: idParam.shape.id });

export const categoryRoutes = new Hono<AppEnv>()
  // всё дерево плоским списком (путь — из id предков): интерфейс строит дерево сам; productCount — товары прямо в категории
  .get('/', zValidator('query', categoryQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const rows = await ctx.db.select().from(productCategories).orderBy(asc(productCategories.sortOrder), asc(productCategories.name));
    const counts = await ctx.db.select({ id: products.categoryId, n: sql<number>`count(*)::int` }).from(products).where(sql`${products.archivedAt} is null`).groupBy(products.categoryId);
    const n = new Map(counts.map(r => [r.id, r.n]));
    const items = rows.map(r => ({ ...r, productCount: n.get(r.id) ?? 0 }));
    return c.json({ items, total: items.length, limit: items.length, offset: 0 });
  })
  .get('/:id', zValidator('param', categoryParam, validationHook), async c => c.json(await loadCategory(ctxOf(c), c.req.valid('param').id)))
  .post('/', admin, zValidator('json', categoryCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const parent = body.parentId ? await loadCategory(ctx, body.parentId) : null;
    const id = body.id ?? uuidv7();
    const [ord] = await ctx.db.select({ m: max(productCategories.sortOrder) }).from(productCategories);
    const [row] = await ctx.db
      .insert(productCategories)
      .values({ id, workspaceId: ctx.workspaceId, parentId: parent?.id ?? null, name: body.name, path: parent ? `${parent.path}/${id}` : id, sortOrder: body.sortOrder ?? Number(ord?.m ?? 0) + 1 })
      .returning();
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product_category.created', entity: 'product_category', recordId: id, actorId: ctx.memberId, payload: { name: body.name } });
    return c.json(row!, 201);
  })
  .patch('/:id', admin, zValidator('param', categoryParam, validationHook), zValidator('json', categoryUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const cat = await loadCategory(ctx, c.req.valid('param').id);
    const set: Partial<typeof productCategories.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) set.name = body.name;
    if (body.sortOrder !== undefined) set.sortOrder = body.sortOrder;
    // Перенос: нельзя в себя и в своих потомков; пути всего поддерева пересчитываются; ключи характеристик не должны столкнуться
    if (body.parentId !== undefined && (body.parentId ?? null) !== cat.parentId) {
      const parent = body.parentId ? await loadCategory(ctx, body.parentId) : null;
      if (parent && (parent.id === cat.id || parent.path.startsWith(`${cat.path}/`))) throw new AppError(422, 'category_cycle', 'A category cannot be moved into itself or its own sub-categories');
      const newPath = parent ? `${parent.path}/${cat.id}` : cat.id;
      const moving = await ctx.db.select({ key: attributeDefs.key }).from(attributeDefs).innerJoin(productCategories, eq(productCategories.id, attributeDefs.categoryId)).where(subtreeWhere(cat.path));
      if (parent && moving.length) {
        const inherited = await ctx.db.select({ key: attributeDefs.key }).from(attributeDefs).where(inArray(attributeDefs.categoryId, chainIds(parent)));
        const taken = new Set(inherited.map(r => r.key));
        const clash = moving.find(r => taken.has(r.key));
        if (clash) throw new AppError(409, 'conflict', `Cannot move: the new parent already has a characteristic with the key "${clash.key}"`);
      }
      // Товары переносимого поддерева сохраняют значения характеристик, которых у новой цепочки может не быть — запрещаем такой перенос
      const lost = await lostAttributeKeys(ctx, cat, parent);
      if (lost.length) throw new AppError(422, 'attributes_in_use', `Cannot move: products in this branch use characteristics inherited from the current parent (${lost.join(', ')}). Clear those values first`, { keys: lost });
      set.parentId = parent?.id ?? null;
      set.path = newPath;
      await ctx.db.execute(sql`update product_categories set path = ${newPath} || substr(path, ${cat.path.length + 1}) where path like ${cat.path + '/%'}`);
    }
    const [row] = await ctx.db.update(productCategories).set(set).where(eq(productCategories.id, cat.id)).returning();
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product_category.updated', entity: 'product_category', recordId: cat.id, actorId: ctx.memberId, payload: { changes: Object.keys(body) } });
    return c.json(row!);
  })
  .delete('/:id', admin, zValidator('param', categoryParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const cat = await loadCategory(ctx, c.req.valid('param').id);
    const [{ kids }] = await ctx.db.select({ kids: sql<number>`count(*)::int` }).from(productCategories).where(eq(productCategories.parentId, cat.id));
    if (kids) throw new AppError(422, 'category_not_empty', 'Delete or move the sub-categories first');
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(products).where(eq(products.categoryId, cat.id));
    if (n) throw new AppError(422, 'category_not_empty', `The category still has ${n} product${n === 1 ? '' : 's'}; move or delete them first`);
    await ctx.db.delete(productCategories).where(eq(productCategories.id, cat.id)); // характеристики уходят каскадом
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product_category.deleted', entity: 'product_category', recordId: cat.id, actorId: ctx.memberId, payload: { name: cat.name } });
    return c.json({ id: cat.id, deleted: true as const });
  })
  // ---- характеристики: действующий набор категории вместе с унаследованными ----
  .get('/:id/attributes', zValidator('param', categoryParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const items = await effectiveAttributes(ctx, await loadCategory(ctx, c.req.valid('param').id));
    return c.json({ items, total: items.length, limit: items.length, offset: 0 });
  })
  .post('/:id/attributes', admin, zValidator('param', categoryParam, validationHook), zValidator('json', attributeCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const cat = await loadCategory(ctx, c.req.valid('param').id);
    const key = body.key ?? keyFromName(body.name, 'attr');
    await assertAttributeKeyFree(ctx, cat, key);
    const [ord] = await ctx.db.select({ m: max(attributeDefs.sortOrder) }).from(attributeDefs).where(eq(attributeDefs.categoryId, cat.id));
    const [row] = await ctx.db
      .insert(attributeDefs)
      .values({ ...(body.id ? { id: body.id } : {}), workspaceId: ctx.workspaceId, categoryId: cat.id, key, name: body.name, type: body.type, required: body.required, unit: body.unit, options: body.options, sortOrder: Number(ord?.m ?? -1) + 1 })
      .returning();
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'attribute_def.created', entity: 'attribute_def', recordId: row!.id, actorId: ctx.memberId, payload: { category: cat.id, key } });
    return c.json({ ...row!, inherited: false, categoryName: cat.name }, 201);
  });

/** Ключи характеристик, значения которых есть у товаров поддерева и которые пропадут из цепочки после переноса */
async function lostAttributeKeys(ctx: ReturnType<typeof ctxOf>, cat: typeof productCategories.$inferSelect, newParent: typeof productCategories.$inferSelect | null): Promise<string[]> {
  const oldParentChain = cat.parentId ? chainIds(cat).slice(0, -1) : [];
  if (!oldParentChain.length) return [];
  const keep = new Set(newParent ? (await ctx.db.select({ key: attributeDefs.key }).from(attributeDefs).where(inArray(attributeDefs.categoryId, chainIds(newParent)))).map(r => r.key) : []);
  const oldKeys = (await ctx.db.select({ key: attributeDefs.key }).from(attributeDefs).where(inArray(attributeDefs.categoryId, oldParentChain))).map(r => r.key).filter(k => !keep.has(k));
  if (!oldKeys.length) return [];
  const used: string[] = [];
  for (const k of oldKeys) {
    const rows = await ctx.db.execute(sql`select 1 from products p join product_categories c on c.id = p.category_id where jsonb_exists(p.attrs, ${k}::text) and (c.path = ${cat.path} or c.path like ${cat.path + '/%'}) limit 1`);
    if (rows.length) used.push(k);
  }
  return used;
}

/** Правка и удаление характеристики по её id */
export const attributeRoutes = new Hono<AppEnv>()
  .patch('/:id', admin, zValidator('param', idParam, validationHook), zValidator('json', attributeUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    const [a] = await ctx.db.select().from(attributeDefs).where(eq(attributeDefs.id, c.req.valid('param').id)).limit(1).for('update');
    if (!a) throw notFound('attribute');
    // Параметры проверяются теми же правилами, что и при создании (варианты select…)
    const check = attributeCreate.safeParse({ name: body.name ?? a.name, type: a.type, options: body.options ?? a.options, unit: body.unit ?? a.unit });
    if (!check.success) validationHook({ success: false, error: check.error });
    const [row] = await ctx.db
      .update(attributeDefs)
      .set({ ...(body.name !== undefined ? { name: body.name } : {}), ...(body.required !== undefined ? { required: body.required } : {}), ...(body.unit !== undefined ? { unit: body.unit } : {}), ...(body.options ? { options: body.options } : {}), ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}), updatedAt: new Date() })
      .where(eq(attributeDefs.id, a.id))
      .returning();
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'attribute_def.updated', entity: 'attribute_def', recordId: a.id, actorId: ctx.memberId, payload: { changes: Object.keys(body) } });
    return c.json(row!);
  })
  // Удаление необратимо: значения характеристики стираются у товаров всей ветки. Подтверждение — ?confirm=<ключ>
  .delete('/:id', admin, zValidator('param', idParam, validationHook), zValidator('query', destroyQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const [a] = await ctx.db.select().from(attributeDefs).where(eq(attributeDefs.id, c.req.valid('param').id)).limit(1).for('update');
    if (!a) throw notFound('attribute');
    if (c.req.valid('query').confirm !== a.key) throw new AppError(400, 'confirmation_required', `Confirm deleting characteristic "${a.name}" by passing confirm=${a.key}`);
    const cat = await loadCategory(ctx, a.categoryId);
    const cleared = await ctx.db.execute(
      sql`update products set attrs = attrs - ${a.key}::text where jsonb_exists(attrs, ${a.key}::text) and category_id in (select id from product_categories where path = ${cat.path} or path like ${cat.path + '/%'})`,
    );
    await ctx.db.delete(attributeDefs).where(eq(attributeDefs.id, a.id));
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'attribute_def.deleted', entity: 'attribute_def', recordId: a.id, actorId: ctx.memberId, payload: { category: cat.id, key: a.key, cleared: cleared.count } });
    return c.json({ id: a.id, deleted: true as const, cleared: cleared.count });
  });

/* ---------------- товары и услуги ---------------- */

/** Поставщик по умолчанию: контрагент должен существовать в этом же арендаторе */
const assertSupplier = async (ctx: Ctx, id: string) => {
  const [c] = await ctx.db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1);
  if (!c) throw new AppError(422, 'invalid_reference', 'The supplier does not exist');
};

export const barcodeRoutes = new Hono<AppEnv>().post('/generate-barcodes', requireRole('member'), zValidator('json', z.object({ ids: z.array(z.string().uuid()).min(1).max(1000) }), validationHook), async c => {
  const ctx = ctxOf(c);
  return c.json({ items: await generateProductBarcodes(ctx.db, ctx.workspaceId, ctx.memberId, [...new Set(c.req.valid('json').ids)]) });
});

/** Каталог общий для воркспейса, поэтому ставки берутся у его основной организации. */
async function catalogVatRate(ctx: Ctx, rate?: string): Promise<string> {
  const { pack, defaultVatRate } = await workspaceVatDefaults(ctx.db);
  if (rate === undefined) return defaultVatRate;
  if (!pack.vatRates.includes(rate)) throw new AppError(422, 'invalid_vat_rate', 'VAT rate is unavailable for the default organization');
  return rate;
}

const markingKeys = ['markingEnabled', 'markingGroup', 'markingKind', 'gtin'] as const;
type ProductMarkingPatch = Partial<Pick<typeof products.$inferSelect, (typeof markingKeys)[number] | 'trackBatches' | 'kind' | 'isKit'>>;

async function prepareProductMarking(ctx: Ctx, patch: ProductMarkingPatch, before?: typeof products.$inferSelect) {
  const changed = markingKeys.some(key => patch[key] !== undefined && patch[key] !== (before?.[key] ??
    (key === 'markingEnabled' ? false : key === 'markingKind' ? 'unit' : null)));
  if (changed) {
    const access = await accessOf(ctx.c);
    if (!access.active.has('marking')) {
      const code = access.readable.has('marking') ? 'module_expired' : 'module_disabled';
      throw new AppError(403, code, 'The marking module must be active', { module: 'marking' });
    }
  }
  const enabled = patch.markingEnabled ?? before?.markingEnabled;
  const group = patch.markingGroup !== undefined ? patch.markingGroup : before?.markingGroup;
  if (enabled) {
    assertMarkableProduct(patch.kind ?? before?.kind ?? 'goods', patch.isKit ?? before?.isKit ?? false);
    if (changed) await requireEnabledMarkingGroup(ctx.db, ctx.workspaceId, group);
    if (group && MARKING_GROUPS[group].requiresBatch) return { trackBatches: true };
  } else if (group && patch.markingGroup !== before?.markingGroup && patch.markingGroup !== undefined) {
    await requireEnabledMarkingGroup(ctx.db, ctx.workspaceId, group);
  }
  return {};
}

export const productRoutes = crud({
  entity: 'product',
  table: products,
  create: productCreate,
  update: productUpdate,
  query: productQuery,
  sortable: { name: products.name, sku: products.sku, kind: products.kind, price: products.price, purchasePrice: products.purchasePrice, createdAt: products.createdAt, updatedAt: products.updatedAt },
  defaultSort: 'name',
  search: [products.name, products.sku, products.barcode],
  // подбор в документе с контрагентом: находит и по артикулу / наименованию товара у контрагента
  searchExtra: (term, q) =>
    q.counterpartyId
      ? sql`${products.id} in (select pa.product_id from product_partner_articles pa where pa.company_id = ${q.counterpartyId} and (pa.article ilike ${`%${escapeLike(term)}%`} or pa.name ilike ${`%${escapeLike(term)}%`}))`
      : undefined,
  filters: q => [
    q.kind ? eq(products.kind, q.kind) : undefined,
    q.active !== undefined ? eq(products.isActive, q.active) : undefined,
    q.markingEnabled !== undefined ? eq(products.markingEnabled, q.markingEnabled) : undefined,
    q.markingGroup ? eq(products.markingGroup, q.markingGroup) : undefined,
    q.productKindId ? eq(products.productKindId, q.productKindId) : undefined,
    q.categoryId
      ? q.subtree === false
        ? eq(products.categoryId, q.categoryId)
        : sql`${products.categoryId} in (select c.id from product_categories c, product_categories r where r.id = ${q.categoryId} and (c.path = r.path or c.path like r.path || '/%'))`
      : undefined,
  ],
  prepareCreate: async (ctx, body) => {
    await assertUnit(ctx, body.unitCode);
    await assertProductKind(ctx.db, body.kind, body.productKindId);
    if (body.isKit && body.kind !== 'goods') throw new AppError(422, 'kit_goods_only', 'Only goods products can be configured as kits');
    if (body.isKit && (body.trackSerials || body.trackBatches)) throw new AppError(422, 'kit_no_tracking', 'Kit products cannot use serial or batch tracking');
    if (body.defaultSupplierId) await assertSupplier(ctx, body.defaultSupplierId);
    if (body.parentProductId) await assertVariantParent(ctx, body.parentProductId);
    const cat = body.categoryId ? await loadCategory(ctx, body.categoryId) : null;
    const attrs = validateAttrs(cat ? await effectiveAttributes(ctx, cat) : [], body.attrs, 'create');
    return { attrs, vatRate: await catalogVatRate(ctx, body.vatRate), ...(await prepareProductMarking(ctx, body)), ...(await customForCreate(ctx, 'product', body.custom)) };
  },
  prepareUpdate: async (ctx, existing, body) => {
    const nextKind = body.kind ?? existing.kind;
    const nextIsKit = body.isKit !== undefined ? body.isKit : existing.isKit;
    if (nextIsKit && nextKind !== 'goods') throw new AppError(422, 'kit_goods_only', 'Only goods products can be configured as kits');
    if (nextIsKit && (body.trackSerials === true || body.trackBatches === true)) throw new AppError(422, 'kit_no_tracking', 'Kit products cannot use serial or batch tracking');
    if (body.vatRate !== undefined && body.vatRate !== existing.vatRate) await catalogVatRate(ctx, body.vatRate);
    if (body.unitCode !== undefined && body.unitCode !== existing.unitCode) await assertUnit(ctx, body.unitCode);
    if (body.kind !== undefined || body.productKindId !== undefined) await assertProductKind(ctx.db, body.kind ?? existing.kind, body.productKindId !== undefined ? body.productKindId : existing.productKindId);
    if (body.defaultSupplierId) await assertSupplier(ctx, body.defaultSupplierId);
    if (body.parentProductId !== undefined && body.parentProductId && body.parentProductId !== existing.parentProductId) await assertVariantParent(ctx, body.parentProductId);
    // основная картинка — вложение этого же товара (задача 1192)
    if (body.imageAttachmentId !== undefined && body.imageAttachmentId !== null) await assertProductImage(ctx, existing.id, body.imageAttachmentId);
    const out: Record<string, unknown> = {
      ...(await customForUpdate(ctx, 'product', existing.custom, body.custom, existing.id)),
      ...(nextIsKit && !existing.isKit ? { trackSerials: false, trackBatches: false } : {}),
      ...(await prepareProductMarking(ctx, body, existing)),
    };
    const categoryChanged = body.categoryId !== undefined && (body.categoryId ?? null) !== existing.categoryId;
    if (categoryChanged || body.attrs !== undefined) {
      const catId = categoryChanged ? (body.categoryId ?? null) : existing.categoryId;
      const defs = catId ? await effectiveAttributes(ctx, await loadCategory(ctx, catId)) : [];
      if (categoryChanged) {
        // Новая схема: итог (имеющиеся значения + присланные, null убирает ключ) проверяется целиком, как при создании
        const merged = mergeData(existing.attrs, (body.attrs ?? {}) as RecordData);
        out.attrs = validateAttrs(defs, merged, 'create');
      } else {
        // Та же категория: проверяются только изменённые ключи (старые значения не перепроверяются), null убирает ключ
        const input = (body.attrs ?? {}) as Record<string, unknown>;
        const changed = Object.fromEntries(Object.entries(input).filter(([k, v]) => (v === null ? existing.attrs[k] !== undefined : JSON.stringify(v) !== JSON.stringify(existing.attrs[k]))));
        out.attrs = mergeData(existing.attrs, validateAttrs(defs, changed, 'patch'));
      }
    }
    return out;
  },
  // цена в карточке — запись истории «Розничной» / «Закупочной» на сегодня (задача 1178), иначе история перекрыла бы правку
  afterCreate: async (ctx, row) => {
    if (Number(row.price) > 0) await recordProductPrice(ctx.db, ctx.workspaceId, row.id, 'retail', row.price);
    if (Number(row.purchasePrice) > 0) await recordProductPrice(ctx.db, ctx.workspaceId, row.id, 'purchase', row.purchasePrice);
  },
  afterUpdate: async (ctx, before, after) => {
    if (after.price !== before.price) await recordProductPrice(ctx.db, ctx.workspaceId, after.id, 'retail', after.price);
    if (after.purchasePrice !== before.purchasePrice) await recordProductPrice(ctx.db, ctx.workspaceId, after.id, 'purchase', after.purchasePrice);
  },
  // товар с вариантами нельзя убрать: сначала удалите варианты
  beforeDelete: async (ctx, row) => {
    const [{ n }] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(products).where(eq(products.parentProductId, row.id));
    if (n) throw new AppError(422, 'variants_exist', `“${row.name}” has ${n} variant${n === 1 ? '' : 's'}: remove them first`);
  },
}).get('/marking/groups', async c => {
  const groups = (await accessOf(c)).readable.has('marking') ? await enabledMarkingGroups(c.var.db, c.var.workspaceId) : [];
  return c.json(groups);
});

/** Основная картинка: живое image-вложение этого же товара */
async function assertProductImage(ctx: Ctx, productId: string, attachmentId: string): Promise<void> {
  const [a] = await ctx.db.select({ id: attachments.id, entityType: attachments.entityType, entityId: attachments.entityId, archivedAt: attachments.archivedAt }).from(attachments).where(eq(attachments.id, attachmentId)).limit(1);
  if (!a || a.entityType !== 'product' || a.entityId !== productId) throw new AppError(422, 'invalid_image', 'The image must be an attachment of this product');
  if (a.archivedAt) throw new AppError(422, 'invalid_image', 'The image attachment is archived');
  const [v] = await ctx.db.execute(sql`select mime from attachment_versions where attachment_id = ${attachmentId} order by version desc limit 1`).then(r => (r as unknown as { mime: string | null }[]));
  if (!v?.mime || !v.mime.startsWith('image/')) throw new AppError(422, 'invalid_image', 'The attachment is not an image');
}

/** Родитель варианта: вариант не может быть родителем другого варианта */
async function assertVariantParent(ctx: Ctx, parentId: string): Promise<void> {
  const [parent] = await ctx.db.select({ name: products.name, parentProductId: products.parentProductId }).from(products).where(eq(products.id, parentId)).limit(1);
  if (!parent) throw new AppError(422, 'invalid_reference', 'The parent product does not exist');
  if (parent.parentProductId) throw new AppError(422, 'nested_variants', `“${parent.name}” is a variant itself: variants of variants are not allowed`);
}

/* ---------------- варианты товара ---------------- */

export const variantRoutes = new Hono<AppEnv>()
  // параметры спецификации товара: значения их вводят в строках заказов
  .get('/:id/params', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [row] = await ctx.db.select({ id: products.id }).from(products).where(eq(products.id, id)).limit(1);
    if (!row) throw notFound('product');
    return c.json({ params: await specParamsOfProduct(ctx.db, ctx.workspaceId, id) });
  })
  // варианты товара: комбинации значений параметров с флажком «разрез склада»
  .get('/:id/variants', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const items = await listVariants(ctx.db, c.req.valid('param').id);
    return c.json({ items, total: items.length, limit: items.length, offset: 0 });
  })
  // упаковки товара: единицы с коэффициентом в базовую («ящик = 100 шт»)
  .get('/:id/units', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [p] = await ctx.db.select({ unitCode: products.unitCode }).from(products).where(eq(products.id, id)).limit(1);
    if (!p) throw notFound('product');
    // базовая единица — для выбора единицы в строке документа
    return c.json({ baseUnitCode: p.unitCode, items: await listProductUnits(ctx.db, ctx.workspaceId, id) });
  })
  .put('/:id/units', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', productUnitsBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const items = await saveProductUnits(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role }, c.req.valid('param').id, c.req.valid('json').items);
    return c.json({ items });
  })
  // состав комплекта (набора как в УНФ, задача #1183)
  .get('/:id/kit-items', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [p] = await ctx.db.select({ id: products.id, isKit: products.isKit }).from(products).where(eq(products.id, id)).limit(1);
    if (!p) throw notFound('product');
    return c.json({ isKit: p.isKit, items: await listProductKitItems(ctx.db, ctx.workspaceId, id) });
  })
  .put('/:id/kit-items', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', productKitItemsBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const items = await saveProductKitItems(ctx.db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role }, c.req.valid('param').id, c.req.valid('json').items);
    return c.json({ items });
  })
  // «создать все комбинации»: по select-параметрам с флажком «разрез склада»
  .post('/:id/variants/generate', requireRole('member'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [parent] = await ctx.db.select().from(products).where(eq(products.id, id)).limit(1);
    if (!parent) throw notFound('product');
    if (parent.parentProductId) throw new AppError(422, 'nested_variants', 'Variants of variants are not allowed');
    const params = await specParamsOfProduct(ctx.db, ctx.workspaceId, parent.id);
    const res = await generateVariants(ctx.db, ctx.workspaceId, parent, params);
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product.variants_generated', entity: 'product', recordId: parent.id, actorId: ctx.memberId, payload: { created: res.created, total: res.total } });
    return c.json({ ...res, items: await listVariants(ctx.db, parent.id) }, 201);
  });
