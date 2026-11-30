/* Адресное хранение WMS (задача 1218): зоны, стеллажи, правила размещения и ABC/XYZ-классы товаров.
   Таблицы арендатора (workspace_id + RLS); все связи внутри арендатора — составные внешние ключи. */
import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, index, integer, numeric, pgTable, primaryKey, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { ABC_CLASSES, WMS_PUTAWAY_STRATEGIES, WMS_ZONE_KINDS, XYZ_CLASSES } from '@erp/shared';
import { productCategories, products } from './catalog';
import { createdAt, money, pk, ts, updatedAt } from './columns';
import { warehouseBins, warehouses } from './documents';
import { wsCol } from './people';

/** Зоны склада (приёмка, хранение, отбор, отгрузка, карантин, холод, крупногабарит) */
export const wmsZones = pgTable(
  'wms_zones',
  {
    id: pk(),
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    kind: text('kind', { enum: WMS_ZONE_KINDS }).notNull().default('storage'),
    priority: integer('priority').notNull().default(100),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('wms_zones_ws_id_uq').on(t.workspaceId, t.id),
    unique('wms_zones_wh_id_uq').on(t.workspaceId, t.warehouseId, t.id),
    uniqueIndex('wms_zones_code_uq').on(t.workspaceId, t.warehouseId, sql`lower(${t.code})`),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'wms_zones_warehouse_fk' }).onDelete('cascade'),
    check('wms_zones_kind_chk', sql`${t.kind} in ('receiving','storage','picking','shipping','quarantine','cold','bulk')`),
    check('wms_zones_code_chk', sql`length(btrim(${t.code})) between 1 and 64`),
    index('wms_zones_wh_idx').on(t.workspaceId, t.warehouseId, t.priority),
  ],
);

/** Стеллажи (ряды/секции) внутри зоны склада для массовой генерации ячеек */
export const wmsRacks = pgTable(
  'wms_racks',
  {
    id: pk(),
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    zoneId: uuid('zone_id'),
    code: text('code').notNull(),
    name: text('name').notNull().default(''),
    aisle: text('aisle').notNull().default(''),
    levels: integer('levels').notNull().default(1),
    cellsPerLevel: integer('cells_per_level').notNull().default(1),
    sortOrder: integer('sort_order').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('wms_racks_ws_id_uq').on(t.workspaceId, t.id),
    unique('wms_racks_wh_id_uq').on(t.workspaceId, t.warehouseId, t.id),
    uniqueIndex('wms_racks_code_uq').on(t.workspaceId, t.warehouseId, sql`lower(${t.code})`),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'wms_racks_warehouse_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.zoneId], foreignColumns: [wmsZones.workspaceId, wmsZones.id], name: 'wms_racks_zone_fk' }).onDelete('set null'),
    check('wms_racks_code_chk', sql`length(btrim(${t.code})) between 1 and 64`),
    check('wms_racks_dims_chk', sql`${t.levels} >= 1 and ${t.cellsPerLevel} >= 1`),
    index('wms_racks_wh_idx').on(t.workspaceId, t.warehouseId, t.sortOrder),
  ],
);

/** Правила размещения товаров по приоритету: товар → категория → ABC/XYZ → общее правило склада */
export const wmsPutawayRules = pgTable(
  'wms_putaway_rules',
  {
    id: pk(),
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    name: text('name').notNull(),
    priority: integer('priority').notNull().default(100),
    productId: uuid('product_id'),
    categoryId: uuid('category_id'),
    abcClass: text('abc_class', { enum: ABC_CLASSES }),
    xyzClass: text('xyz_class', { enum: XYZ_CLASSES }),
    targetZoneId: uuid('target_zone_id'),
    targetRackId: uuid('target_rack_id'),
    targetBinId: uuid('target_bin_id'),
    strategy: text('strategy', { enum: WMS_PUTAWAY_STRATEGIES }).notNull().default('empty_first'),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'wms_putaway_rules_warehouse_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'wms_putaway_rules_product_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.categoryId], foreignColumns: [productCategories.workspaceId, productCategories.id], name: 'wms_putaway_rules_category_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.targetZoneId], foreignColumns: [wmsZones.workspaceId, wmsZones.id], name: 'wms_putaway_rules_zone_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.targetRackId], foreignColumns: [wmsRacks.workspaceId, wmsRacks.id], name: 'wms_putaway_rules_rack_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.targetBinId], foreignColumns: [warehouseBins.workspaceId, warehouseBins.id], name: 'wms_putaway_rules_bin_fk' }).onDelete('set null'),
    check('wms_putaway_rules_abc_chk', sql`${t.abcClass} is null or ${t.abcClass} in ('A','B','C')`),
    check('wms_putaway_rules_xyz_chk', sql`${t.xyzClass} is null or ${t.xyzClass} in ('X','Y','Z')`),
    check('wms_putaway_rules_strategy_chk', sql`${t.strategy} in ('empty_first','consolidate','nearest_exit','max_capacity')`),
    index('wms_putaway_rules_wh_idx').on(t.workspaceId, t.warehouseId, t.priority),
  ],
);

/** Сохранённые классы ABC/XYZ товаров склада для использования в правилах размещения */
export const wmsProductClasses = pgTable(
  'wms_product_classes',
  {
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    abcClass: text('abc_class', { enum: ABC_CLASSES }).notNull(),
    xyzClass: text('xyz_class', { enum: XYZ_CLASSES }).notNull(),
    demandQty: numeric('demand_qty', { precision: 18, scale: 3 }).notNull().default('0'),
    demandAmount: money('demand_amount').notNull().default('0'),
    cv: numeric('cv', { precision: 10, scale: 4 }).notNull().default('0'),
    recommendedZoneKind: text('recommended_zone_kind', { enum: WMS_ZONE_KINDS }).notNull().default('storage'),
    calculatedAt: ts('calculated_at').notNull().defaultNow(),
  },
  t => [
    primaryKey({ name: 'wms_product_classes_pkey', columns: [t.workspaceId, t.warehouseId, t.productId] }),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'wms_product_classes_warehouse_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'wms_product_classes_product_fk' }).onDelete('cascade'),
    check('wms_product_classes_abc_chk', sql`${t.abcClass} in ('A','B','C')`),
    check('wms_product_classes_xyz_chk', sql`${t.xyzClass} in ('X','Y','Z')`),
    check('wms_product_classes_zone_kind_chk', sql`${t.recommendedZoneKind} in ('receiving','storage','picking','shipping','quarantine','cold','bulk')`),
  ],
);
