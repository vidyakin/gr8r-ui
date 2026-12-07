/* Intercompany (передачи товаров и взаиморасчёты между своими организациями в одном воркспейсе, миграция 0196).
   Таблицы арендатора (workspace_id + RLS), связи — составные FK (workspace_id, id). */
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, numeric, pgTable, primaryKey, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, money, pk, updatedAt } from './columns';
import { products } from './catalog';
import { documents, organizations, warehouses } from './documents';
import { wsCol } from './tenant';

export const INTERCOMPANY_PRICE_MODES = ['cost', 'cost_markup', 'manual'] as const;
export type IntercompanyPriceMode = (typeof INTERCOMPANY_PRICE_MODES)[number];

/** Правила передачи товаров между своими организациями (Продавец → Покупатель) */
export const intercompanyRules = pgTable(
  'intercompany_rules',
  {
    id: pk(),
    workspaceId: wsCol(),
    sellerOrganizationId: uuid('seller_organization_id').notNull(),
    buyerOrganizationId: uuid('buyer_organization_id').notNull(),
    /** Ценообразование: по себестоимости, себестоимость + %, вручную */
    priceMode: text('price_mode', { enum: INTERCOMPANY_PRICE_MODES }).notNull().default('cost_markup'),
    /** Наценка в % при price_mode = 'cost_markup' */
    markupPct: numeric('markup_pct', { precision: 7, scale: 2 }).notNull().default('5.00'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('intercompany_rules_ws_id_uq').on(t.workspaceId, t.id),
    unique('intercompany_rules_pair_uq').on(t.workspaceId, t.sellerOrganizationId, t.buyerOrganizationId),
    foreignKey({ columns: [t.workspaceId, t.sellerOrganizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'intercompany_rules_seller_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.buyerOrganizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'intercompany_rules_buyer_fk' }).onDelete('cascade'),
    check('intercompany_rules_diff_chk', sql`${t.sellerOrganizationId} <> ${t.buyerOrganizationId}`),
    check('intercompany_rules_price_mode_chk', sql`${t.priceMode} in ('cost','cost_markup','manual')`),
    check('intercompany_rules_markup_chk', sql`${t.markupPct} >= 0`),
  ],
);

/** Движения права собственности на товары по организациям (параллельно физическому stock_moves) */
export const orgStockMoves = pgTable(
  'org_stock_moves',
  {
    id: pk(),
    workspaceId: wsCol(),
    organizationId: uuid('organization_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    documentId: uuid('document_id').notNull(),
    documentLineId: uuid('document_line_id'),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    cost: numeric('cost', { precision: 18, scale: 4 }).notNull().default('0'),
    movedAt: date('moved_at', { mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  t => [
    foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'org_stock_moves_org_fk' }),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'org_stock_moves_wh_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'org_stock_moves_prod_fk' }),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'org_stock_moves_doc_fk' }).onDelete('cascade'),
    check('org_stock_moves_qty_chk', sql`${t.qty} <> 0`),
    index('org_stock_moves_doc_idx').on(t.documentId),
    index('org_stock_moves_key_idx').on(t.workspaceId, t.organizationId, t.warehouseId, t.productId),
  ],
);

/** Текущие остатки товаров в разрезе (организация, склад, товар): qty < 0 означает дефицит под Intercompany */
export const orgStockBalances = pgTable(
  'org_stock_balances',
  {
    workspaceId: wsCol(),
    organizationId: uuid('organization_id').notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull().default('0'),
    avgCost: numeric('avg_cost', { precision: 18, scale: 4 }).notNull().default('0'),
    updatedAt: updatedAt(),
  },
  t => [
    primaryKey({ columns: [t.workspaceId, t.organizationId, t.warehouseId, t.productId] }),
    foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'org_stock_balances_org_fk' }),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'org_stock_balances_wh_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'org_stock_balances_prod_fk' }),
    index('org_stock_balances_deficit_idx').on(t.workspaceId, t.organizationId).where(sql`${t.qty} < 0`),
  ],
);

/** Взаиморасчёты между своими организациями: + при передаче товаров (buyer должен seller), − при внутренней оплате */
export const intercompanySettlements = pgTable(
  'intercompany_settlements',
  {
    id: pk(),
    workspaceId: wsCol(),
    sellerOrganizationId: uuid('seller_organization_id').notNull(),
    buyerOrganizationId: uuid('buyer_organization_id').notNull(),
    documentId: uuid('document_id').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    kind: text('kind', { enum: ['transfer', 'payment'] }).notNull(),
    amount: money('amount').notNull(),
    createdAt: createdAt(),
  },
  t => [
    foreignKey({ columns: [t.workspaceId, t.sellerOrganizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'ic_settlements_seller_fk' }),
    foreignKey({ columns: [t.workspaceId, t.buyerOrganizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'ic_settlements_buyer_fk' }),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'ic_settlements_doc_fk' }).onDelete('cascade'),
    check('ic_settlements_kind_chk', sql`${t.kind} in ('transfer','payment')`),
    check('ic_settlements_diff_chk', sql`${t.sellerOrganizationId} <> ${t.buyerOrganizationId}`),
    check('ic_settlements_amount_chk', sql`${t.amount} <> 0`),
    index('ic_settlements_pair_idx').on(t.workspaceId, t.sellerOrganizationId, t.buyerOrganizationId, t.date),
    index('ic_settlements_doc_idx').on(t.documentId),
  ],
);
