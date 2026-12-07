/* Организации воркспейса, банковские счета, склады, документы продаж и закупок, печатные формы, остатки склада.
   Чтение — любой участник; организации, склады и настройки склада меняет admin и выше; документы — member и выше.
   Правила проведения, нумерации и склада — в packages/db (documents.ts, stock.ts); здесь только HTTP. */
import { zValidator } from '@hono/zod-validator';
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  assertBinsCanBeDisabled,
  createWarehouseBin,
  listWarehouseBins,
  listBinBalances,
  updateWarehouseBin,
  bankAccounts,
  counterpartyCodes,
  productPartnerArticles,
  renderDocumentHtml,
  documentServiceCost,
  processingOrderCost,
  cancelDocument,
  canSeeCost,
  changeDocumentState,
  companies,
  costItems,
  countSheet,
  createBasedOn,
  createDocument,
  createInventoryBasedOn,
  createOtherCostsFromWorkOrder,
  createProductionFromCustomerOrder,
  createProductionFromOrder,
  createProductionOrderFromCustomerOrder,
  defaultPostingCost,
  deleteDocument,
  documentCosts,
  paymentStatuses,
  documentDetail,
  documentFiles,
  // отмена заказа переработчику снимает резерв его сырья (задача 1387)
  releaseProcessingMaterials,
  documents,
  fillCountSheet,
  jobs,
  loadAvgCosts,
  loadInventorySettings,
  organizations,
  departments,
  postDocument,
  assertApproved,
  products,
  maskProductionDetail,
  productionDetail,
  writeOffDefects,
  recordEvent,
  restoreDocument,
  stockBalances,
  stockCostAdjustments,
  stockMoves,
  stockReservations,
  unpostDocument,
  updateDocument,
  warehouseBins,
  warehouses,
  workspaces,
  workCenters,
  workOrderDetail,
  assertWorkOrderPostingByState,
  inUseBalances,
  members,
  lineSerialsView,
  maskDocumentKitCosts,
  saveSerials,
  activateVariant,
  batchBalances,
  documentMovesView,
  stockAging,
  createVariant,
  deleteVariant,
  renameVariant,
  getTemplate,
  assertLimit,
} from '@erp/db';
import {
  bankAccountCreate,
  bankAccountRequisites,
  batchQuery,
  bankAccountUpdate,
  counterpartyCodeSet,
  partnerArticleSet,
  basedOnCreate,
  costItemCreate,
  costItemQuery,
  costItemUpdate,
  DOCUMENT_META,
  assertNoHiddenFieldWrite,
  hidesDocumentAmounts,
  maskFields,
  maskRows,
  documentCreate,
  formAllowedFor,
  isContractForm,
  usesTemplate,
  documentQuery,
  documentCancel,
  documentStateChange,
  documentSerialsSave,
  documentTypesOf,
  documentUpdate,
  idParam,
  inventorySettingsUpdate,
  isCashDocType,
  PAYABLE_TYPES,
  organizationCreate,
  organizationQuery,
  organizationUpdate,
  pdfRequest,
  printParam,
  printQuery,
  variantCreate,
  variantUpdate,
  stockAgingQuery,
  stockBalanceQuery,
  stockMoveQuery,
  validateRequisites,
  getCountryPack,
  type CountryCode,
  type CountryRequisites,
  warehouseBinCreate,
  warehouseBinUpdate,
  warehouseCreate,
  warehouseQuery,
  warehouseUpdate,
  type CompanyKind,
  type DocumentType,
  uuid,
} from '@erp/shared';
import { crud, ctxOf, validationHook, type Ctx } from '../crud';
import { allowDocumentProjection, assertDocumentFieldWrite, assertDocumentPrintAccess, assertFieldFilters, hiddenFieldsOf, readOnlyFieldsOf, recordScopeOf, requireVisibleFields, visibleSearchColumns } from '../field-access';
import { AppError, notFound } from '../errors';
import { aiAgentForecastQuery } from '@erp/shared';
import { stockDepletionForecast } from '@erp/db';
import { hasRole, requireRole, requireSection } from '../middleware';
import type { AppEnv } from '../types';

const admin = requireRole('admin');
const write = requireRole('member');
const escapeLike = (s: string) => s.replace(/[\\%_]/g, m => '\\' + m);
const docCtx = (ctx: Ctx) => ({ workspaceId: ctx.workspaceId, memberId: ctx.memberId, role: ctx.role });

/** Реквизиты проверяются по итоговому состоянию записи (тип + ИНН + КПП + ОГРН): ошибка — в том же формате, что у zod */
export function assertRequisites(r: { country: CountryCode; requisites: CountryRequisites; kind: CompanyKind; inn?: string | null; kpp?: string | null; ogrn?: string | null }) {
  const result = getCountryPack(r.country).requisitesSchema.safeParse(r.requisites);
  const issues = result.success ? [] : result.error.issues.map(issue => ({
    path: ['requisites', ...issue.path].join('.'),
    message: issue.message,
  }));
  if (r.country === 'RU') {
    issues.push(...Object.entries(validateRequisites(r)).map(([path, message]) => ({ path, message })));
  }
  if (issues[0]) throw new AppError(400, 'validation_error', `${issues[0].path}: ${issues[0].message}`, { issues });
}

/* ---------------- организации ---------------- */

async function clearDefault(ctx: Ctx, table: typeof organizations | typeof warehouses, exceptId?: string) {
  await ctx.db.update(table).set({ isDefault: false }).where(and(eq(table.isDefault, true), exceptId ? ne(table.id, exceptId) : undefined));
}

export const organizationRoutes = crud({
  entity: 'organization',
  table: organizations,
  create: organizationCreate,
  update: organizationUpdate,
  query: organizationQuery,
  sortable: { name: organizations.name, inn: organizations.inn, createdAt: organizations.createdAt },
  defaultSort: 'name',
  search: [organizations.name, organizations.fullName, organizations.inn],
  writeRole: 'admin',
  prepareCreate: async (ctx, body) => {
    await assertLimit(ctx.db, 'organizations');
    let inherited: Partial<typeof organizations.$inferInsert> = {};
    if (body.parentOrganizationId) {
      if (body.kind === 'individual') throw new AppError(422, 'invalid_parent_org', 'An individual cannot be a separate unit');
      const [parent] = await ctx.db.select().from(organizations).where(eq(organizations.id, body.parentOrganizationId)).limit(1);
      if (!parent || parent.archivedAt) throw new AppError(422, 'invalid_parent_org', 'The head organization does not exist or is archived');
      if (parent.parentOrganizationId) throw new AppError(422, 'invalid_parent_org', 'A separate unit cannot be nested under another separate unit');
      inherited = { country: parent.country, kind: parent.kind, inn: parent.inn, ogrn: parent.ogrn, taxSystem: parent.taxSystem };
    }
    assertRequisites({ ...body, ...inherited });
    const [any] = await ctx.db.select({ id: organizations.id }).from(organizations).where(isNull(organizations.archivedAt)).limit(1);
    const isDefault = body.isDefault ?? !any;
    if (isDefault) await clearDefault(ctx, organizations);
    return { ...inherited, isDefault };
  },
  prepareUpdate: async (ctx, existing, body) => {
    let inherited: Partial<typeof organizations.$inferInsert> = {};
    const parentId = body.parentOrganizationId !== undefined ? body.parentOrganizationId : existing.parentOrganizationId;
    if (parentId) {
      if (parentId === existing.id) throw new AppError(422, 'invalid_parent_org', 'An organization cannot be its own head organization');
      const [hasChildren] = await ctx.db.select({ id: organizations.id }).from(organizations).where(eq(organizations.parentOrganizationId, existing.id)).limit(1);
      if (hasChildren) throw new AppError(422, 'invalid_parent_org', 'An organization with separate units cannot become a separate unit itself');
      const [parent] = await ctx.db.select().from(organizations).where(eq(organizations.id, parentId)).limit(1);
      if (!parent || parent.archivedAt) throw new AppError(422, 'invalid_parent_org', 'The head organization does not exist or is archived');
      if (parent.parentOrganizationId) throw new AppError(422, 'invalid_parent_org', 'A separate unit cannot be nested under another separate unit');
      inherited = { country: parent.country, kind: parent.kind, inn: parent.inn, ogrn: parent.ogrn, taxSystem: parent.taxSystem };
    }
    const next = { ...existing, ...body, ...inherited };
    assertRequisites(next);
    const pack = getCountryPack(next.country);
    const countryChanged = next.country !== existing.country;
    const taxSystem = inherited.taxSystem ?? body.taxSystem ?? (countryChanged ? pack.taxSystems[0]! : existing.taxSystem);
    const defaultVatRate = body.defaultVatRate ?? (countryChanged ? pack.defaultVatRate : existing.defaultVatRate);
    const issues: { path: string; message: string }[] = [];
    if (!pack.taxSystems.includes(taxSystem)) issues.push({ path: 'taxSystem', message: 'Tax system is unavailable for this country' });
    if (!pack.vatRates.includes(defaultVatRate)) issues.push({ path: 'defaultVatRate', message: 'VAT rate is unavailable for this country' });
    if (issues[0]) throw new AppError(400, 'validation_error', `${issues[0].path}: ${issues[0].message}`, { issues });
    if (body.isDefault === true) await clearDefault(ctx, organizations, existing.id);
    if (body.isDefault === false && existing.isDefault) throw new AppError(422, 'default_required', 'Make another organization the default instead');
    // если это головная организация — синхронизируем общие юр. реквизиты на её обособленные подразделения
    if (!parentId && (next.country !== existing.country || next.inn !== existing.inn || next.ogrn !== existing.ogrn || taxSystem !== existing.taxSystem || next.kind !== existing.kind)) {
      await ctx.db
        .update(organizations)
        .set({ country: next.country, kind: next.kind, inn: next.inn, ogrn: next.ogrn, taxSystem: taxSystem as typeof existing.taxSystem, updatedAt: new Date() })
        .where(eq(organizations.parentOrganizationId, existing.id));
    }
    return { ...inherited, ...(countryChanged ? { taxSystem, defaultVatRate } : {}) };
  },
  beforeDelete: async (ctx, row) => {
    const [child] = await ctx.db.select({ id: organizations.id }).from(organizations).where(and(eq(organizations.parentOrganizationId, row.id), isNull(organizations.archivedAt))).limit(1);
    if (child) throw new AppError(422, 'has_separate_units', 'Archive or detach the separate units of this organization first');
    if (row.isDefault) {
      const [other] = await ctx.db.select({ id: organizations.id }).from(organizations).where(and(ne(organizations.id, row.id), isNull(organizations.archivedAt))).limit(1);
      if (other) throw new AppError(422, 'default_required', 'Make another organization the default before archiving this one');
    }
  },
});

export const warehouseRoutes = crud({
  entity: 'warehouse',
  table: warehouses,
  create: warehouseCreate,
  update: warehouseUpdate,
  query: warehouseQuery,
  sortable: { name: warehouses.name, code: warehouses.code, createdAt: warehouses.createdAt },
  defaultSort: 'name',
  search: [warehouses.name, warehouses.code, warehouses.address],
  writeRole: 'admin',
  prepareCreate: async (ctx, body) => {
    await assertLimit(ctx.db, 'warehouses');
    const [any] = await ctx.db.select({ id: warehouses.id }).from(warehouses).where(isNull(warehouses.archivedAt)).limit(1);
    const isDefault = body.isDefault ?? !any;
    if (isDefault) await clearDefault(ctx, warehouses);
    return { isDefault };
  },
  prepareUpdate: async (ctx, existing, body) => {
    if (body.useBins === false && existing.useBins) await assertBinsCanBeDisabled(ctx.db, { workspaceId: ctx.workspaceId, warehouseId: existing.id });
    if (body.isDefault === true) await clearDefault(ctx, warehouses, existing.id);
    if (body.isDefault === false && existing.isDefault) throw new AppError(422, 'default_required', 'Make another warehouse the default instead');
    return {};
  },
  beforeDelete: async (ctx, row) => {
    const [left] = await ctx.db.select({ id: stockBalances.productId }).from(stockBalances).where(and(eq(stockBalances.warehouseId, row.id), sql`${stockBalances.qty} <> 0`)).limit(1);
    if (left) throw new AppError(422, 'warehouse_not_empty', 'The warehouse still has stock: move or write it off first');
    if (row.useBins) await assertBinsCanBeDisabled(ctx.db, { workspaceId: ctx.workspaceId, warehouseId: row.id });
    if (row.isDefault) {
      const [other] = await ctx.db.select({ id: warehouses.id }).from(warehouses).where(and(ne(warehouses.id, row.id), isNull(warehouses.archivedAt))).limit(1);
      if (other) throw new AppError(422, 'default_required', 'Make another warehouse the default before archiving this one');
    }
  },
})
  .get('/:id/bins', zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    return c.json({ items: await listWarehouseBins(db, { workspaceId, warehouseId: c.req.valid('param').id }) });
  })
  .post('/:id/bins', admin, zValidator('param', idParam, validationHook), zValidator('json', warehouseBinCreate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    return c.json(await createWarehouseBin(db, { workspaceId, warehouseId: c.req.valid('param').id }, c.req.valid('json'), memberId), 201);
  })
  .patch('/:id/bins/:binId', admin, zValidator('param', z.object({ id: uuid, binId: uuid }), validationHook), zValidator('json', warehouseBinUpdate, validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    const { id, binId } = c.req.valid('param');
    return c.json(await updateWarehouseBin(db, { workspaceId, warehouseId: id }, binId, c.req.valid('json'), memberId));
  })
  .delete('/:id/bins/:binId', admin, zValidator('param', z.object({ id: uuid, binId: uuid }), validationHook), async c => {
    const { db, workspaceId, memberId } = ctxOf(c);
    const { id, binId } = c.req.valid('param');
    await updateWarehouseBin(db, { workspaceId, warehouseId: id }, binId, { active: false }, memberId, true);
    return c.json({ ok: true });
  })
  .get('/:id/bin-balances', zValidator('param', idParam, validationHook), async c => {
    const { db, workspaceId } = ctxOf(c);
    return c.json({ items: await listBinBalances(db, { workspaceId, warehouseId: c.req.valid('param').id }) });
  });

/* ---------------- банковские счета ---------------- */

type Owner = { companyId: string } | { organizationId: string };

async function setDefaultAccount(ctx: Ctx, owner: Owner, id: string) {
  const col = 'companyId' in owner ? bankAccounts.companyId : bankAccounts.organizationId;
  await ctx.db.update(bankAccounts).set({ isDefault: false }).where(and(eq(col, 'companyId' in owner ? owner.companyId : owner.organizationId), ne(bankAccounts.id, id)));
}

function assertBankAccountRequisites(country: string, input: { account?: string; bik?: string }) {
  const result = bankAccountRequisites(country).partial().safeParse(input);
  if (!result.success) {
    const issues = result.error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message }));
    throw new AppError(400, 'validation_error', issues[0]?.message ?? 'Invalid bank account details', { issues });
  }
}

/** /companies/:id/bank-accounts (member+) и /organizations/:id/bank-accounts (admin+) */
function bankAccountList(ownerTable: typeof companies | typeof organizations, kind: 'company' | 'organization', role: 'member' | 'admin') {
  const col = kind === 'company' ? bankAccounts.companyId : bankAccounts.organizationId;
  const guard = requireRole(role);
  return new Hono<AppEnv>()
    .get('/:id/bank-accounts', zValidator('param', idParam, validationHook), async c => {
      const ctx = ctxOf(c);
      const id = c.req.valid('param').id;
      const [owner] = await ctx.db.select({ id: ownerTable.id }).from(ownerTable).where(eq(ownerTable.id, id)).limit(1);
      if (!owner) throw notFound(kind);
      const hidden = kind === 'company' && (await hiddenFieldsOf(ctx)).includes('company.bankAccounts');
      const items = hidden ? [] : await ctx.db.select().from(bankAccounts).where(eq(col, id)).orderBy(desc(bankAccounts.isDefault), asc(bankAccounts.createdAt));
      return c.json({ items, total: items.length, limit: items.length, offset: 0 });
    })
    .post('/:id/bank-accounts', guard, zValidator('param', idParam, validationHook), zValidator('json', bankAccountCreate, validationHook), async c => {
      const ctx = ctxOf(c);
      const id = c.req.valid('param').id;
      const body = c.req.valid('json');
      if (kind === 'company') requireVisibleFields(assertNoHiddenFieldWrite('company', { bankAccounts: body }, await readOnlyFieldsOf(ctx)));
      const [owner] = await ctx.db.select({ id: ownerTable.id, country: ownerTable.country }).from(ownerTable).where(eq(ownerTable.id, id)).limit(1);
      if (!owner) throw notFound(kind);
      assertBankAccountRequisites(owner.country, body);
      const [first] = await ctx.db.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(col, id)).limit(1);
      const ref: Owner = kind === 'company' ? { companyId: id } : { organizationId: id };
      const isDefault = body.isDefault ?? !first;
      const [row] = await ctx.db
        .insert(bankAccounts)
        .values({ ...body, isDefault, workspaceId: ctx.workspaceId, ...ref })
        .returning();
      if (isDefault) await setDefaultAccount(ctx, ref, row!.id);
      await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'bank_account.created', entity: 'bank_account', recordId: row!.id, actorId: ctx.memberId, payload: { [`${kind}Id`]: id } });
      return c.json(row!, 201);
    });
}

export const companyBankRoutes = bankAccountList(companies, 'company', 'member');
export const organizationBankRoutes = bankAccountList(organizations, 'organization', 'admin');

/* ---------------- коды и номенклатура контрагентов ---------------- */

const companyOrgParam = z.object({ id: uuid, organizationId: uuid });
const companyProductParam = z.object({ id: uuid, productId: uuid });

/** /companies/:id/codes, /companies/:id/articles: наш код у контрагента и его артикулы товаров (чтение — любой, запись — member+) */
export const companyPartnerRoutes = new Hono<AppEnv>()
  // по каждой нашей организации: код у контрагента (null — не задан)
  .get('/:id/codes', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [co] = await ctx.db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1);
    if (!co) throw notFound('company');
    const orgs = await ctx.db.select({ id: organizations.id, name: organizations.name, isDefault: organizations.isDefault }).from(organizations).where(isNull(organizations.archivedAt)).orderBy(desc(organizations.isDefault), asc(organizations.name));
    const codes = await ctx.db.select({ organizationId: counterpartyCodes.organizationId, code: counterpartyCodes.code }).from(counterpartyCodes).where(eq(counterpartyCodes.companyId, id));
    const byOrg = new Map(codes.map(x => [x.organizationId, x.code]));
    const items = orgs.map(o => ({ organizationId: o.id, organizationName: o.name, isDefault: o.isDefault, code: byOrg.get(o.id) ?? null }));
    return c.json({ items, total: items.length, limit: items.length, offset: 0 });
  })
  // задать код (пустой — удалить)
  .put('/:id/codes/:organizationId', write, zValidator('param', companyOrgParam, validationHook), zValidator('json', counterpartyCodeSet, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, organizationId } = c.req.valid('param');
    const { code } = c.req.valid('json');
    const [co] = await ctx.db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1);
    if (!co) throw notFound('company');
    const [org] = await ctx.db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    if (!org) throw notFound('organization');
    if (!code) {
      await ctx.db.delete(counterpartyCodes).where(and(eq(counterpartyCodes.companyId, id), eq(counterpartyCodes.organizationId, organizationId)));
    } else {
      await ctx.db
        .insert(counterpartyCodes)
        .values({ workspaceId: ctx.workspaceId, companyId: id, organizationId, code })
        .onConflictDoUpdate({ target: [counterpartyCodes.workspaceId, counterpartyCodes.companyId, counterpartyCodes.organizationId], set: { code, updatedAt: new Date() } });
    }
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'counterparty_code.updated', entity: 'counterparty_code', recordId: id, actorId: ctx.memberId, payload: { companyId: id, organizationId, cleared: !code } });
    return c.json({ organizationId, code: code || null });
  })
  // артикулы товаров у контрагента (?q= по артикулу, наименованию у контрагента и нашему названию)
  .get('/:id/articles', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [co] = await ctx.db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1);
    if (!co) throw notFound('company');
    const items = await ctx.db
      .select({ id: productPartnerArticles.id, companyId: productPartnerArticles.companyId, productId: productPartnerArticles.productId, productName: products.name, productSku: products.sku, article: productPartnerArticles.article, name: productPartnerArticles.name })
      .from(productPartnerArticles)
      .innerJoin(products, eq(products.id, productPartnerArticles.productId))
      .where(eq(productPartnerArticles.companyId, id))
      .orderBy(asc(products.name))
      .limit(1000);
    return c.json({ items, total: items.length, limit: 1000, offset: 0 });
  })
  .put('/:id/articles/:productId', write, zValidator('param', companyProductParam, validationHook), zValidator('json', partnerArticleSet, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, productId } = c.req.valid('param');
    const { article, name } = c.req.valid('json');
    const [co] = await ctx.db.select({ id: companies.id }).from(companies).where(eq(companies.id, id)).limit(1);
    if (!co) throw notFound('company');
    const [pr] = await ctx.db.select({ id: products.id }).from(products).where(eq(products.id, productId)).limit(1);
    if (!pr) throw notFound('product');
    if (!article && !name) {
      await ctx.db.delete(productPartnerArticles).where(and(eq(productPartnerArticles.companyId, id), eq(productPartnerArticles.productId, productId)));
      await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product_partner_article.deleted', entity: 'product_partner_article', recordId: productId, actorId: ctx.memberId, payload: { companyId: id, productId } });
      return c.json({ companyId: id, productId, article: '', name: '', deleted: true as const });
    }
    const [row] = await ctx.db
      .insert(productPartnerArticles)
      .values({ workspaceId: ctx.workspaceId, companyId: id, productId, article, name })
      .onConflictDoUpdate({ target: [productPartnerArticles.workspaceId, productPartnerArticles.companyId, productPartnerArticles.productId], set: { article, name, updatedAt: new Date() } })
      .returning();
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product_partner_article.updated', entity: 'product_partner_article', recordId: row!.id, actorId: ctx.memberId, payload: { companyId: id, productId } });
    return c.json(row!);
  })
  .delete('/:id/articles/:productId', write, zValidator('param', companyProductParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, productId } = c.req.valid('param');
    const deleted = await ctx.db.delete(productPartnerArticles).where(and(eq(productPartnerArticles.companyId, id), eq(productPartnerArticles.productId, productId))).returning({ id: productPartnerArticles.id });
    if (!deleted.length) throw notFound('product_partner_article');
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'product_partner_article.deleted', entity: 'product_partner_article', recordId: productId, actorId: ctx.memberId, payload: { companyId: id, productId } });
    return c.json({ companyId: id, productId, deleted: true as const });
  });

/** /products/:id/articles: артикулы товара у контрагентов (для карточки товара) */
export const productPartnerRoutes = new Hono<AppEnv>().get('/:id/articles', zValidator('param', idParam, validationHook), async c => {
  const ctx = ctxOf(c);
  const id = c.req.valid('param').id;
  const [pr] = await ctx.db.select({ id: products.id }).from(products).where(eq(products.id, id)).limit(1);
  if (!pr) throw notFound('product');
  const items = await ctx.db
    .select({ id: productPartnerArticles.id, companyId: productPartnerArticles.companyId, companyName: companies.name, productId: productPartnerArticles.productId, article: productPartnerArticles.article, name: productPartnerArticles.name })
    .from(productPartnerArticles)
    .innerJoin(companies, eq(companies.id, productPartnerArticles.companyId))
    .where(eq(productPartnerArticles.productId, id))
    .orderBy(asc(companies.name));
  return c.json({ items, total: items.length, limit: items.length, offset: 0 });
});

/** Правка и удаление счёта по id: счета организаций — admin+, счета контрагентов — member+ */
export const bankAccountRoutes = new Hono<AppEnv>()
  .patch('/:id', write, zValidator('param', idParam, validationHook), zValidator('json', bankAccountUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const [acc] = await ctx.db.select().from(bankAccounts).where(eq(bankAccounts.id, c.req.valid('param').id)).limit(1).for('update');
    if (!acc) throw notFound('bank_account');
    if (acc.companyId) requireVisibleFields(assertNoHiddenFieldWrite('company', { bankAccounts: true }, await readOnlyFieldsOf(ctx)));
    if (acc.organizationId && ctx.role !== 'owner' && ctx.role !== 'admin') throw new AppError(403, 'forbidden', 'This action requires the admin role or higher');
    const body = c.req.valid('json');
    if (body.account !== undefined || body.bik !== undefined) {
      const table = acc.companyId ? companies : organizations;
      const [owner] = await ctx.db.select({ country: table.country }).from(table).where(eq(table.id, (acc.companyId ?? acc.organizationId)!)).limit(1);
      if (!owner) throw notFound(acc.companyId ? 'company' : 'organization');
      assertBankAccountRequisites(owner.country, body);
    }
    const [row] = await ctx.db.update(bankAccounts).set({ ...body, updatedAt: new Date() }).where(eq(bankAccounts.id, acc.id)).returning();
    if (body.isDefault) await setDefaultAccount(ctx, acc.companyId ? { companyId: acc.companyId } : { organizationId: acc.organizationId! }, acc.id);
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'bank_account.updated', entity: 'bank_account', recordId: acc.id, actorId: ctx.memberId, payload: { changes: Object.keys(body) } });
    return c.json(row!);
  })
  .delete('/:id', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const [acc] = await ctx.db.select().from(bankAccounts).where(eq(bankAccounts.id, c.req.valid('param').id)).limit(1).for('update');
    if (!acc) throw notFound('bank_account');
    if (acc.companyId) requireVisibleFields(assertNoHiddenFieldWrite('company', { bankAccounts: true }, await readOnlyFieldsOf(ctx)));
    if (acc.organizationId && ctx.role !== 'owner' && ctx.role !== 'admin') throw new AppError(403, 'forbidden', 'This action requires the admin role or higher');
    await ctx.db.delete(bankAccounts).where(eq(bankAccounts.id, acc.id));
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'bank_account.deleted', entity: 'bank_account', recordId: acc.id, actorId: ctx.memberId, payload: {} });
    return c.json({ id: acc.id, deleted: true as const });
  });

/* ---------------- документы ---------------- */

const SORTABLE = {
  date: documents.date,
  number: documents.number,
  total: documents.total,
  status: documents.status,
  type: documents.type,
  createdAt: documents.createdAt,
  counterparty: companies.name,
} as const;

/** Внутренний документ: без контрагента, направление движения задаёт роль строки */
const isInternal = (t: string) => DOCUMENT_META[t as DocumentType]?.party === null;

/** Карточка документа с учётом скрытых полей и видимости себестоимости составляющих комплекта */
async function respondDoc(ctx: Ctx, id: string, extra?: Record<string, unknown>) {
  const hidden = await hiddenFieldsOf(ctx);
  const detail = maskDocumentKitCosts(await documentDetail(ctx.db, id), canSeeCost(ctx.role), !hidesDocumentAmounts(hidden));
  return maskFields('document', extra ? { ...detail, ...extra } : detail, hidden);
}

/** Тип документа по id: нужен там, где поведение документа зависит от его типа */
async function documentTypeOf(ctx: Ctx, id: string): Promise<string> {
  const [doc] = await ctx.db.select({ type: documents.type }).from(documents).where(eq(documents.id, id)).limit(1);
  if (!doc) throw notFound('document');
  return doc.type;
}

/** Документы зарплаты видят и проводят только admin и owner (суммы — как себестоимость) */
async function payrollGuard(c: Parameters<typeof hasRole>[0], ctx: Ctx, id: string): Promise<void> {
  if (hasRole(c, 'admin')) return;
  const type = await documentTypeOf(ctx, id);
  if (type === 'payroll' || type === 'payroll_statement' || type === 'price_setting') throw new AppError(403, 'forbidden', 'Payroll and price setting documents require the admin role');
}

/** Склад-получатель (перемещение) — отдельным алиасом, чтобы не путать со складом шапки */
const targetWh = alias(warehouses, 'target_wh');

export const documentRoutes = new Hono<AppEnv>()
  // журнал: фильтры по типу / группе / статусу / организации / контрагенту / датам, поиск по номеру, комментарию и контрагенту, суммы по выборке
  .get('/', zValidator('query', documentQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const q = c.req.valid('query');
    const hidden = await hiddenFieldsOf(ctx);
    const scope = await recordScopeOf(ctx);
    const search = q.q ? await visibleSearchColumns(ctx, 'document', [documents.number, documents.comment]) : [];
    const conds: (SQL | undefined)[] = [
      q.type?.length ? inArray(documents.type, q.type) : undefined,
      q.group ? inArray(documents.type, documentTypesOf(q.group)) : undefined,
      q.status?.length ? inArray(documents.status, q.status) : undefined,
      q.organizationId ? eq(documents.organizationId, q.organizationId) : undefined,
      q.departmentId ? eq(documents.departmentId, q.departmentId) : undefined,
      scope.recordScope === 'department'
        ? (scope.allowedDepartmentIds?.length ? or(inArray(documents.departmentId, scope.allowedDepartmentIds), eq(documents.responsibleId, ctx.memberId)) : eq(documents.responsibleId, ctx.memberId))
        : scope.recordScope === 'own'
          ? eq(documents.responsibleId, ctx.memberId)
          : undefined,
      q.counterpartyId ? eq(documents.counterpartyId, q.counterpartyId) : undefined,
      q.contractId ? eq(documents.contractId, q.contractId) : undefined,
      q.dealId ? eq(documents.dealId, q.dealId) : undefined,
      q.warehouseId ? eq(documents.warehouseId, q.warehouseId) : undefined,
      q.basedOnId ? eq(documents.basedOnId, q.basedOnId) : undefined,
      q.from ? sql`${documents.date} >= ${q.from}` : undefined,
      q.to ? sql`${documents.date} <= ${q.to}` : undefined,
      q.q ? or(...search.map(column => ilike(column, `%${escapeLike(q.q!)}%`)), ilike(companies.name, `%${escapeLike(q.q)}%`)) : undefined,
    ];
    const where = and(...conds);
    const sortKey = (q.sort ?? '-date').replace(/^-/, '');
    const sortCol = hidesDocumentAmounts(hidden) && ['net', 'vat', 'total', 'amountNet', 'amountVat'].includes(sortKey)
      ? documents.date : SORTABLE[sortKey as keyof typeof SORTABLE];
    if (!sortCol) throw new AppError(400, 'invalid_sort', `Cannot sort by "${sortKey}". Allowed: ${Object.keys(SORTABLE).join(', ')}`);
    const order = (q.sort ?? '-date').startsWith('-') ? desc(sortCol) : asc(sortCol);
    await assertFieldFilters(ctx, 'document', where, order, desc(documents.createdAt));
    allowDocumentProjection(ctx);
    // число документов и суммы выборки — одним проходом. Суммы продаж и закупок: отменённые и внутренние документы в них не входят
    // (у внутренних своя стоимость по себестоимости). Контрагент нужен только для поиска по его названию
    const inSum = sql`${documents.status} <> 'cancelled' and ${documents.type} not in ('stock_transfer','write_off','stock_posting','opening_stock')`;
    const totalsQuery = ctx.db
      .select({
        n: count(),
        net: sql<string>`coalesce(sum(${documents.amountNet}) filter (where ${inSum}), 0)::text`,
        vat: sql<string>`coalesce(sum(${documents.vatTotal}) filter (where ${inSum}), 0)::text`,
        total: sql<string>`coalesce(sum(${documents.total}) filter (where ${inSum}), 0)::text`,
      })
      .from(documents);
    const [{ n, ...sum }] = await (q.q ? totalsQuery.leftJoin(companies, eq(companies.id, documents.counterpartyId)) : totalsQuery).where(where);
    const rows = await ctx.db
      .select({ doc: documents, counterpartyName: companies.name, organizationName: organizations.name, departmentName: departments.name, warehouseName: warehouses.name, targetWarehouseName: targetWh.name })
      .from(documents)
      .leftJoin(companies, eq(companies.id, documents.counterpartyId))
      .innerJoin(organizations, eq(organizations.id, documents.organizationId))
      .leftJoin(departments, eq(departments.id, documents.departmentId))
      .leftJoin(warehouses, eq(warehouses.id, documents.warehouseId))
      .leftJoin(targetWh, eq(targetWh.id, documents.targetWarehouseId))
      .where(where)
      .orderBy(order, desc(documents.createdAt), desc(documents.id))
      .limit(q.limit)
      .offset(q.offset);
    const items = rows.map(({ doc: { custom: _custom, ...doc }, ...r }) => ({ ...doc, ...r }));
    // внутренние документы: стоимость по себестоимости (сумма qty × cost движений) — её видят только admin и owner
    const internal = items.filter(d => isInternal(d.type));
    const costs = internal.length ? await documentCosts(ctx.db, internal.map(d => d.id)) : new Map<string, string>();
    // оплата проведённых документов продаж и закупок страницы — тем же пакетным расчётом, что и в карточке (без запроса на документ)
    const payable = items.filter(d => d.status === 'posted' && (PAYABLE_TYPES as string[]).includes(d.type) && d.type !== 'customer_return' && d.type !== 'supplier_return').map(d => d.id);
    const statuses = payable.length ? await paymentStatuses(ctx.db, payable) : {};
    const withCost = items.map(d => {
      const st = statuses[d.id];
      const payment = st ? { state: st.state, paid: st.paid, obligation: st.obligation, remaining: st.remaining, prepaid: st.prepaid } : null;
      return isInternal(d.type) ? { ...d, payment, costTotal: canSeeCost(ctx.role) ? (costs.get(d.id) ?? '0.00') : null } : { ...d, payment };
    });
    // сумма стоимости по выборке: у перемещения берётся расходная сторона (иначе приход и расход сократились бы)
    const costRows = internal.length
      ? await ctx.db.execute<{ cost: string }>(sql`
          select coalesce(sum(c), 0)::text as cost
          from (
            select documents.id,
              case when bool_or(m.qty < 0) then sum(case when m.qty < 0 then -m.qty * m.cost else 0 end)
                   else sum(m.qty * m.cost) end as c
            from stock_moves m
            join documents on documents.id = m.document_id
            left join companies on companies.id = documents.counterparty_id
            where ${where ?? sql`true`} and documents.status <> 'cancelled' and documents.type in ('stock_transfer','write_off','stock_posting','opening_stock')
            group by documents.id
          ) t`)
      : [];
    const costSum = costRows[0]?.cost ?? '0';
    return c.json({ items: maskRows('document', withCost, hidden), total: n, limit: q.limit, offset: q.offset, sum: maskFields('document', { net: sum.net, vat: sum.vat, total: sum.total, cost: canSeeCost(ctx.role) ? costSum : null }, hidden) });
  })
  .get('/:id', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    allowDocumentProjection(ctx);
    await payrollGuard(c, ctx, c.req.valid('param').id);
    const hidden = await hiddenFieldsOf(ctx);
    const detail = maskDocumentKitCosts(await documentDetail(ctx.db, c.req.valid('param').id), canSeeCost(ctx.role), !hidesDocumentAmounts(hidden));
    // заказ-наряд: добавляем вид, состояния, материалы и назначения
    if (detail.type === 'work_order') {
      const wo = await workOrderDetail(ctx.db, detail.id);
      return c.json(maskFields('document', { ...detail, ...wo }, hidden));
    }
    // производственный документ: добавляем изготовителя, позиции и состав
    if (detail.type === 'production' || detail.type === 'production_order') {
      const prod = maskProductionDetail(await productionDetail(ctx.db, detail.id), ctx.role);
      return c.json(maskFields('document', {
        ...detail,
        workCenter: prod.workCenter,
        finalWorkCenter: prod.finalWorkCenter,
        plannedStart: prod.plannedStart,
        plannedEnd: prod.plannedEnd,
        wasteValuation: prod.wasteValuation,
        materialMode: prod.materialMode,
        wasteWarehouseId: prod.wasteWarehouseId,
        defectWarehouseId: prod.defectWarehouseId,
        items: prod.items,
        components: prod.components,
        outputs: prod.outputs,
      }, hidden));
    }
    // цена оприходования и стоимость по себестоимости — member и guest их не видят
    if (isInternal(detail.type) && !canSeeCost(ctx.role)) return c.json(maskFields('document', { ...detail, lines: detail.lines.map(l => ({ ...l, price: '0.00' })), costTotal: null }, hidden));
    // себестоимость услуги переработки: у заказа на переработку — накопленная по заказу, у отчёта о переработке и акта
    // по нему — себестоимость партии; видят admin и owner
    const processingOrder = detail.type === 'customer_order' && detail.operation === 'processing';
    const processingDoc = detail.type === 'tolling_report' || (detail.type === 'act' && detail.basedOn?.type === 'tolling_report');
    if (processingOrder || processingDoc) {
      const serviceCost = canSeeCost(ctx.role) ? (processingOrder ? await processingOrderCost(ctx.db, detail.id) : await documentServiceCost(ctx.db, detail.id)) : null;
      return c.json(maskFields('document', { ...detail, serviceCost }, hidden));
    }
    return c.json(maskFields('document', detail, hidden));
  })
  .post('/', write, zValidator('json', documentCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    await assertDocumentFieldWrite(ctx, await c.req.json(), false);
    // производственные документы создаются своим сервисом: у них позиции и состав, а не строки товаров
    // производственные документы и прочие затраты создаются своим сервисом: у них позиции и состав, а не строки товаров
    if (body.type === 'production' || body.type === 'production_order' || body.type === 'other_costs' || body.type === 'material_allocation' || body.type === 'sales_plan' || body.type === 'service_day' || body.type === 'price_setting' || body.type === 'landed_cost' || isCashDocType(body.type)) throw new AppError(422, 'production_api_only', 'This document type is created in its own section of Production');
    const id = await createDocument(ctx.db, docCtx(ctx), body);
    const hidden = await hiddenFieldsOf(ctx);
    const detail = maskDocumentKitCosts(await documentDetail(ctx.db, id), canSeeCost(ctx.role), !hidesDocumentAmounts(hidden));
    // заказ-наряд: карточка сразу с видом, состояниями, материалами и назначениями
    if (detail.type === 'work_order') return c.json(maskFields('document', { ...detail, ...(await workOrderDetail(ctx.db, id)) }, hidden), 201);
    return c.json(maskFields('document', detail, hidden), 201);
  })
  .patch('/:id', write, zValidator('param', idParam, validationHook), zValidator('json', documentUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await assertDocumentFieldWrite(ctx, await c.req.json(), true);
    const patchedType = await documentTypeOf(ctx, id);
    if (patchedType === 'price_setting') throw new AppError(422, 'pricing_api_only', 'The price setting is edited through /pricing/settings');
    if (isCashDocType(patchedType)) throw new AppError(422, 'payments_api_only', 'Payment documents are edited through /payments');
    await updateDocument(ctx.db, docCtx(ctx), id, c.req.valid('json'));
    return c.json(await respondDoc(ctx, id));
  })
  .delete('/:id', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await payrollGuard(c, ctx, id);
    await deleteDocument(ctx.db, docCtx(ctx), id);
    return c.json({ id, deleted: true as const });
  })
  .post('/:id/post', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    // заказ-наряд проводит состояние «выполнен», вручную его не проводят
    assertWorkOrderPostingByState((await documentTypeOf(ctx, id)) as DocumentType);
    await payrollGuard(c, ctx, id);
    // обязательный маршрут согласования (задача 1199); заявка на расход подаётся на согласование самим проведением (хук afterPost)
    if ((await documentTypeOf(ctx, id)) !== 'payment_request') await assertApproved(ctx.db, { kind: 'document', id });
    const warnings = await postDocument(ctx.db, docCtx(ctx), id);
    return c.json(await respondDoc(ctx, id, { warnings }));
  })
  // движения склада документа: проведённого — фактические, черновика — какие сделает проведение (проведение в savepoint с откатом, данные не меняются)
  .get('/:id/stock-moves', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const [d] = await ctx.db.select({ status: documents.status }).from(documents).where(eq(documents.id, id)).limit(1);
    if (!d) throw notFound('document');
    // расчёт проведения берёт блокировки остатков и документа — как само проведение, поэтому гостю (только чтение) недоступен
    if (d.status === 'draft' && !hasRole(c, 'member')) throw new AppError(403, 'forbidden', 'Previewing the movements of a draft requires write access');
    const r = await documentMovesView(ctx.db, docCtx(ctx), id);
    // стоимость (цена и сумма) видят только admin и owner
    const seeCost = canSeeCost(ctx.role);
    const hidden = await hiddenFieldsOf(ctx);
    return c.json({ ...r, moves: maskRows('document', r.moves.map(m => (seeCost ? m : { ...m, cost: null, amount: null })), hidden), costVisible: seeCost && !hidesDocumentAmounts(hidden) });
  })
  // серийные номера строки документа или материала заказ-наряда (у товаров с учётом по номерам); список заменяется целиком
  .put('/:id/serials', write, zValidator('param', idParam, validationHook), zValidator('json', documentSerialsSave, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const body = c.req.valid('json');
    await saveSerials(ctx.db, ctx.workspaceId, id, { lineId: body.lineId, materialId: body.materialId }, body.serials);
    return c.json({ serials: await lineSerialsView(ctx.db, id) });
  })
  .get('/:id/serials', zValidator('param', idParam, validationHook), async c => c.json({ serials: await lineSerialsView(ctxOf(c).db, c.req.valid('param').id) }))
  .post('/:id/unpost', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    assertWorkOrderPostingByState((await documentTypeOf(ctx, id)) as DocumentType);
    await payrollGuard(c, ctx, id);
    await unpostDocument(ctx.db, docCtx(ctx), id);
    return c.json(await respondDoc(ctx, id));
  })
  .post('/:id/cancel', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    // тело необязательно: причина отмены (старые клиенты вызывают без тела)
    const raw = await c.req.json().catch(() => ({}));
    const parsed = documentCancel.safeParse(raw ?? {});
    if (!parsed.success) throw new AppError(422, 'validation_error', 'Invalid cancellation reason');
    await payrollGuard(c, ctx, id);
    await cancelDocument(ctx.db, docCtx(ctx), id, parsed.data.reason);
    await releaseProcessingMaterials(ctx.db, id);
    return c.json(await respondDoc(ctx, id));
  })
  .post('/:id/restore', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await payrollGuard(c, ctx, id);
    await restoreDocument(ctx.db, docCtx(ctx), id);
    return c.json(await respondDoc(ctx, id));
  })
  .post('/:id/based-on', write, zValidator('param', idParam, validationHook), zValidator('json', basedOnCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const { type, shipBy } = c.req.valid('json');
    // списание и оприходование по результатам инвентаризации: строго по разнице
    if (type === 'write_off' || type === 'stock_posting') {
      const [src] = await ctx.db.select({ type: documents.type }).from(documents).where(eq(documents.id, id)).limit(1);
      // брак выпуска списывается своей кнопкой: черновик со строками брака «на расходы»
      if (type === 'write_off' && src?.type === 'production') {
        const { id: created } = await writeOffDefects(ctx.db, docCtx(ctx), id);
        return c.json(await respondDoc(ctx, created), 201);
      }
      if (src?.type === 'inventory_count') {
        const created = await createInventoryBasedOn(ctx.db, docCtx(ctx), id, type);
        return c.json(await respondDoc(ctx, created), 201);
      }
    }
    // прочие затраты на основании заказ-наряда: черновик с заказ-нарядом в шапке (прямые затраты заказ-наряда)
    if (type === 'other_costs') {
      const created = await createOtherCostsFromWorkOrder(ctx.db, docCtx(ctx), id);
      return c.json(await respondDoc(ctx, created), 201);
    }
    // производство создаётся своим сервисом: заказ на производство и выпуск из заказа покупателя
    if (type === 'production_order') {
      const orderId = await createProductionOrderFromCustomerOrder(ctx.db, docCtx(ctx), { customerOrderId: id });
      return c.json(await respondDoc(ctx, orderId), 201);
    }
    if (type === 'production') {
      const [src] = await ctx.db.select({ type: documents.type }).from(documents).where(eq(documents.id, id)).limit(1);
      if (src?.type === 'production_order') {
        // выпуск по заказу на производство: остаток к выпуску по его позициям
        const order = await productionDetail(ctx.db, id);
        const lines = order.items.map(i => ({ orderItemId: i.id, qty: String(Math.max(0, Number(i.qty) - Number(i.produced))) })).filter(l => Number(l.qty) > 0);
        if (!lines.length) throw new AppError(422, 'nothing_to_create', 'Everything from this production order is already produced');
        const docId = await createProductionFromOrder(ctx.db, docCtx(ctx), id, { lines });
        return c.json(await respondDoc(ctx, docId), 201);
      }
      const docId = await createProductionFromCustomerOrder(ctx.db, docCtx(ctx), { customerOrderId: id, lines: [] });
      return c.json(await respondDoc(ctx, docId), 201);
    }
    const created = await createBasedOn(ctx.db, docCtx(ctx), id, type, { shipBy });
    return c.json(await respondDoc(ctx, created), 201);
  })
  // состояние документа (отдельно от проведения): переход проверяется по метаданным типа
  .post('/:id/state', write, zValidator('param', idParam, validationHook), zValidator('json', documentStateChange, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    const body = c.req.valid('json');
    await changeDocumentState(ctx.db, docCtx(ctx), id, body.state, { received: body.received, cancelReason: body.cancelReason });
    return c.json(maskFields('document', await documentDetail(ctx.db, id), await hiddenFieldsOf(ctx)));
  })
  // заполнить строки инвентаризации по остаткам склада
  .post('/:id/fill-count-sheet', write, zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await fillCountSheet(ctx.db, docCtx(ctx), id);
    return c.json(maskFields('document', await documentDetail(ctx.db, id), await hiddenFieldsOf(ctx)));
  })
  // печатная форма: готовая HTML-страница (A4); та же, что превращается в PDF в воркере
  .get('/:id/print/:form', zValidator('param', printParam, validationHook), zValidator('query', printQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    await assertDocumentPrintAccess(ctx);
    const { id, form } = c.req.valid('param');
    // формы quote и contract_*: ?template=<id> — по шаблону
    const templateId = usesTemplate(form) ? c.req.valid('query').template : undefined;
    const html = await renderDocumentHtml(ctx.db, id, form, { templateId, memberId: ctx.memberId });
    c.header('Content-Security-Policy', "default-src 'none'; img-src * data:; style-src 'unsafe-inline'");
    c.header('X-Content-Type-Options', 'nosniff');
    return c.html(html);
  })
  // варианты КП (КП и заказ покупателя, черновик): строки документа — основной вариант (docs/architecture/quotes.md)
  .post('/:id/variants', write, zValidator('param', idParam, validationHook), zValidator('json', variantCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    requireVisibleFields(assertNoHiddenFieldWrite('document', { lines: [] }, await readOnlyFieldsOf(ctx)));
    await createVariant(ctx.db, docCtx(ctx), id, c.req.valid('json'));
    return c.json(maskFields('document', await documentDetail(ctx.db, id), await hiddenFieldsOf(ctx)), 201);
  })
  .post('/:id/variants/:variantId/activate', write, zValidator('param', z.object({ id: uuid, variantId: uuid }), validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, variantId } = c.req.valid('param');
    requireVisibleFields(assertNoHiddenFieldWrite('document', { lines: [] }, await readOnlyFieldsOf(ctx)));
    await activateVariant(ctx.db, docCtx(ctx), id, variantId);
    return c.json(maskFields('document', await documentDetail(ctx.db, id), await hiddenFieldsOf(ctx)));
  })
  .patch('/:id/variants/:variantId', write, zValidator('param', z.object({ id: uuid, variantId: uuid }), validationHook), zValidator('json', variantUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, variantId } = c.req.valid('param');
    await renameVariant(ctx.db, docCtx(ctx), id, variantId, c.req.valid('json').name);
    return c.json(maskFields('document', await documentDetail(ctx.db, id), await hiddenFieldsOf(ctx)));
  })
  .delete('/:id/variants/:variantId', write, zValidator('param', z.object({ id: uuid, variantId: uuid }), validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, variantId } = c.req.valid('param');
    await deleteVariant(ctx.db, docCtx(ctx), id, variantId);
    return c.json(maskFields('document', await documentDetail(ctx.db, id), await hiddenFieldsOf(ctx)));
  })
  // PDF: задача воркеру (headless Chromium); результат читается по id файла
  .post('/:id/pdf', write, zValidator('param', idParam, validationHook), zValidator('json', pdfRequest, validationHook), async c => {
    const ctx = ctxOf(c);
    const id = c.req.valid('param').id;
    await assertDocumentPrintAccess(ctx);
    const { form, templateId } = c.req.valid('json');
    const [doc] = await ctx.db.select({ type: documents.type, contractId: documents.contractId, country: organizations.country })
      .from(documents).innerJoin(organizations, eq(organizations.id, documents.organizationId)).where(eq(documents.id, id)).limit(1);
    if (!doc) throw notFound('document');
    if (!formAllowedFor(doc.type, form, doc.country)) throw new AppError(422, 'form_not_available', `The "${form}" form is not available for this document type`);
    if (isContractForm(form) && !doc.contractId) throw new AppError(422, 'contract_required', 'The document has no contract to print');
    // шаблон КП или договора проверяется сразу (доступность автору), чтобы не ставить задачу, которая заведомо упадёт
    if (templateId && usesTemplate(form)) await getTemplate(ctx.db, docCtx(ctx), templateId);
    const [file] = await ctx.db.insert(documentFiles).values({ workspaceId: ctx.workspaceId, documentId: id, form, templateId: usesTemplate(form) ? (templateId ?? null) : null, requestedBy: ctx.memberId }).returning({ id: documentFiles.id, status: documentFiles.status, form: documentFiles.form });
    await ctx.db.insert(jobs).values({ workspaceId: ctx.workspaceId, type: 'document.pdf', payload: { fileId: file!.id } });
    return c.json(file!, 202);
  })
  .get('/:id/pdf/:fileId', zValidator('param', z.object({ id: idParam.shape.id, fileId: idParam.shape.id }), validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, fileId } = c.req.valid('param');
    const [file] = await ctx.db.select().from(documentFiles).where(and(eq(documentFiles.id, fileId), eq(documentFiles.documentId, id))).limit(1);
    if (!file) throw notFound('file');
    await assertDocumentPrintAccess(ctx);
    if (c.req.query('download') !== '1') return c.json({ id: file.id, form: file.form, status: file.status, size: file.size, error: file.error });
    if (file.status !== 'ready' || !file.data) throw new AppError(409, 'not_ready', file.status === 'failed' ? `PDF generation failed: ${file.error}` : 'The PDF is not ready yet');
    const [doc] = await ctx.db.select({ number: documents.number }).from(documents).where(eq(documents.id, id)).limit(1);
    const name = `${doc?.number ?? 'document'}-${file.form}.pdf`.replace(/[^\w.-]+/g, '_');
    return new Response(new Uint8Array(file.data), { headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${name}"`, 'content-length': String(file.data.length), 'x-content-type-options': 'nosniff' } });
  });

/* ---------------- справочник статей затрат и доходов ---------------- */

/** Статьи затрат (списание) и доходов (оприходование): чтение — любой участник, меняет admin и выше */
export const costItemRoutes = crud({
  entity: 'cost_item',
  table: costItems,
  create: costItemCreate,
  update: costItemUpdate,
  query: costItemQuery,
  sortable: { name: costItems.name, kind: costItems.kind, createdAt: costItems.createdAt },
  defaultSort: 'name',
  search: [costItems.name],
  writeRole: 'admin',
  filters: q => [q.kind ? eq(costItems.kind, q.kind) : undefined],
});

/* ---------------- склад ---------------- */

export const stockRoutes = new Hono<AppEnv>()
  .get('/depletion-forecast', requireSection('stock'), zValidator('query', aiAgentForecastQuery, validationHook), async c =>
    c.json(await stockDepletionForecast(c.var.db, c.req.valid('query'))),
  )
  // остатки партий по складам и товарам (задача 1187): номер партии, даты, количество; фильтр истекающих
  .get('/batches', zValidator('query', batchQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const q = c.req.valid('query');
    const rows = await batchBalances(ctx.db, ctx.workspaceId, { warehouseId: q.warehouseId, productId: q.productId, days: q.days, expired: q.expired, q: q.q });
    return c.json({ items: rows, total: rows.length });
  })
  // старение запасов: остаток на дату по складу и товару по возрасту поступления (0–30, 31–60, 61–90, 91–180, >180 дней)
  .get('/aging', zValidator('query', stockAgingQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const r = await stockAging(ctx.db, ctx.workspaceId, c.req.valid('query'));
    // стоимость видят только admin и owner
    if (canSeeCost(ctx.role)) return c.json({ ...r, costVisible: true });
    return c.json({
      asOf: r.asOf,
      items: r.items.map(i => ({ ...i, value: null, bucketsValue: null })),
      totals: { ...r.totals, value: null, bucketsValue: null },
      costVisible: false,
    });
  })
  // остатки по складам и товарам: количество, резерв, доступно, средняя себестоимость, стоимость
  .get('/balances', zValidator('query', stockBalanceQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const q = c.req.valid('query');
    const reserved = sql<string>`coalesce((select sum(r.qty) from ${stockReservations} r where r.warehouse_id = ${stockBalances.warehouseId} and r.product_id = ${stockBalances.productId}), 0)`;
    const conds = and(
      q.warehouseId ? eq(stockBalances.warehouseId, q.warehouseId) : undefined,
      q.productId ? eq(stockBalances.productId, q.productId) : undefined,
      q.nonZero ? sql`${stockBalances.qty} <> 0` : undefined,
      q.q ? or(ilike(products.name, `%${escapeLike(q.q)}%`), ilike(products.sku, `%${escapeLike(q.q)}%`)) : undefined,
    );
    const rows = await ctx.db
      .select({
        warehouseId: stockBalances.warehouseId,
        warehouseName: warehouses.name,
        productId: stockBalances.productId,
        name: products.name,
        sku: products.sku,
        unitCode: products.unitCode,
        qty: stockBalances.qty,
        reserved: sql<string>`${reserved}::numeric(18,3)::text`,
        available: sql<string>`(${stockBalances.qty} - ${reserved})::numeric(18,3)::text`,
        avgCost: stockBalances.avgCost,
        value: sql<string>`round(${stockBalances.qty} * ${stockBalances.avgCost}, 2)::text`,
      })
      .from(stockBalances)
      .innerJoin(products, eq(products.id, stockBalances.productId))
      .innerJoin(warehouses, eq(warehouses.id, stockBalances.warehouseId))
      .where(conds)
      .orderBy(asc(products.name), asc(warehouses.name))
      .limit(q.limit)
      .offset(q.offset);
    const [tot] = await ctx.db
      .select({ n: count(), value: sql<string>`coalesce(sum(round(${stockBalances.qty} * ${stockBalances.avgCost}, 2)), 0)::text` })
      .from(stockBalances)
      .innerJoin(products, eq(products.id, stockBalances.productId))
      .where(conds);
    // средняя себестоимость и стоимость остатка видят только admin и owner
    const seeCost = canSeeCost(ctx.role);
    const items = rows.map(r => (seeCost ? r : { ...r, avgCost: null, value: null }));
    return c.json({ items, total: tot!.n, limit: q.limit, offset: q.offset, value: seeCost ? tot!.value : null });
  })
  // карточка движений товара: документ, склад, количество со знаком, себестоимость, остаток после движения по складу
  .get('/moves', zValidator('query', stockMoveQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const q = c.req.valid('query');
    const running = sql<string>`sum(${stockMoves.qty}) over (partition by ${stockMoves.warehouseId}, ${stockMoves.productId} order by ${stockMoves.seq})::numeric(18,3)::text`;
    // остаток после движения считается по всем движениям склада и товара, поэтому окно берётся раньше фильтра по документу
    const inner = ctx.db
      .select({
        id: stockMoves.id,
        seq: stockMoves.seq,
        warehouseId: stockMoves.warehouseId,
        workspaceId: stockMoves.workspaceId,
        binId: stockMoves.binId,
        gtdNumber: stockMoves.gtdNumber,
        originCountry: stockMoves.originCountry,
        productId: stockMoves.productId,
        documentId: stockMoves.documentId,
        qty: stockMoves.qty,
        // себестоимость движения с корректировкой закрытия периода
        cost: sql<string>`(${stockMoves.cost} + coalesce(${stockCostAdjustments.deltaCost}, 0))::numeric(18,4)::text`.as('cost'),
        movedAt: stockMoves.movedAt,
        balance: running.as('balance'),
      })
      .from(stockMoves)
      .leftJoin(stockCostAdjustments, and(eq(stockCostAdjustments.workspaceId, stockMoves.workspaceId), eq(stockCostAdjustments.moveId, stockMoves.id)))
      .where(and(q.warehouseId ? eq(stockMoves.warehouseId, q.warehouseId) : undefined, q.productId ? eq(stockMoves.productId, q.productId) : undefined))
      .as('m');
    const rows = await ctx.db
      .select({
        id: inner.id,
        seq: inner.seq,
        warehouseId: inner.warehouseId,
        warehouseName: warehouses.name,
        binId: inner.binId,
        binCode: warehouseBins.code,
        gtdNumber: inner.gtdNumber,
        originCountry: inner.originCountry,
        productId: inner.productId,
        documentId: inner.documentId,
        documentType: documents.type,
        documentNumber: documents.number,
        qty: inner.qty,
        cost: inner.cost,
        movedAt: inner.movedAt,
        balance: inner.balance,
      })
      .from(inner)
      .innerJoin(documents, eq(documents.id, inner.documentId))
      .innerJoin(warehouses, eq(warehouses.id, inner.warehouseId))
      .leftJoin(warehouseBins, and(eq(warehouseBins.workspaceId, inner.workspaceId), eq(warehouseBins.id, inner.binId)))
      .where(q.documentId ? eq(inner.documentId, q.documentId) : undefined)
      .orderBy(desc(inner.seq))
      .limit(q.limit)
      .offset(q.offset);
    // себестоимость движения видят только admin и owner
    const seeCost = canSeeCost(ctx.role);
    const items = rows.map(r => (seeCost ? r : { ...r, cost: null }));
    return c.json({ items, limit: q.limit, offset: q.offset });
  })
  // средняя себестоимость товаров по организации (взвешенная остатком) — источник цены материала в производстве
  .get('/avg-costs', async c => {
    const ctx = ctxOf(c);
    // себестоимость видят только admin и owner
    if (!canSeeCost(ctx.role)) return c.json({ items: [] });
    const m = await loadAvgCosts(ctx.db);
    return c.json({ items: [...m].map(([productId, avgCost]) => ({ productId, avgCost })) });
  })
  // цена оприходования по умолчанию: текущая средняя (склад, товар), иначе последняя закупочная
  .get('/default-cost', zValidator('query', z.object({ warehouseId: uuid.optional(), productId: uuid }), validationHook), async c => {
    const ctx = ctxOf(c);
    const { warehouseId, productId } = c.req.valid('query');
    const [p] = await ctx.db.select({ id: products.id }).from(products).where(eq(products.id, productId)).limit(1);
    if (!p) throw notFound('product');
    const cost = await defaultPostingCost(ctx.db, warehouseId ?? null, productId);
    return c.json({ productId, warehouseId: warehouseId ?? null, cost: canSeeCost(ctx.role) ? cost.cost : null, source: cost.source });
  })
  // опись склада для инвентаризации: текущие остатки (учётное количество)
  .get('/count-sheet', zValidator('query', z.object({ warehouseId: uuid }), validationHook), async c => {
    const ctx = ctxOf(c);
    const { warehouseId } = c.req.valid('query');
    const [w] = await ctx.db.select({ id: warehouses.id }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
    if (!w) throw notFound('warehouse');
    const items = await countSheet(ctx.db, ctx.workspaceId, warehouseId);
    return c.json({ warehouseId, items });
  })
  // имущество в эксплуатации: у какого сотрудника или участка оно лежит
  .get('/in-use', async c => {
    const ctx = ctxOf(c);
    const rows = await ctx.db
      .select({
        productId: inUseBalances.productId,
        name: products.name,
        sku: products.sku,
        unitCode: products.unitCode,
        qty: inUseBalances.qty,
        memberId: inUseBalances.memberId,
        workCenterId: inUseBalances.workCenterId,
      })
      .from(inUseBalances)
      .innerJoin(products, eq(products.id, inUseBalances.productId))
      .where(sql`${inUseBalances.qty} <> 0`)
      .orderBy(asc(products.name));
    const memberIds = [...new Set(rows.map(r => r.memberId).filter((x): x is string => !!x))];
    const centerIds = [...new Set(rows.map(r => r.workCenterId).filter((x): x is string => !!x))];
    const memberRows = memberIds.length ? await ctx.db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, memberIds)) : [];
    const centerRows = centerIds.length ? await ctx.db.select({ id: workCenters.id, name: workCenters.name }).from(workCenters).where(inArray(workCenters.id, centerIds)) : [];
    const memberNames = new Map(memberRows.map(m => [m.id, m.name]));
    const centerNames = new Map(centerRows.map(w => [w.id, w.name]));
    const items = rows.map(r => ({ ...r, memberName: r.memberId ? (memberNames.get(r.memberId) ?? null) : null, workCenterName: r.workCenterId ? (centerNames.get(r.workCenterId) ?? null) : null }));
    return c.json({ items, total: items.length });
  })
  .get('/settings', async c => c.json(await loadInventorySettings(ctxOf(c).db, ctxOf(c).workspaceId)))
  .patch('/settings', admin, zValidator('json', inventorySettingsUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const body = c.req.valid('json');
    await ctx.db.update(workspaces).set({ settings: sql`${workspaces.settings} || ${JSON.stringify(body)}::jsonb`, updatedAt: new Date() }).where(eq(workspaces.id, ctx.workspaceId));
    await recordEvent(ctx.db, { workspaceId: ctx.workspaceId, type: 'workspace.updated', entity: 'workspace', recordId: ctx.workspaceId, actorId: ctx.memberId, payload: { changes: body } });
    return c.json(await loadInventorySettings(ctx.db, ctx.workspaceId));
  });
