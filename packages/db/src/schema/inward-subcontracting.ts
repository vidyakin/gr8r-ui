/* Давальческое сырьё, полный цикл (задача 1386): заказ давальца на переработку, приёмка сырья с партиями
   и серийными номерами, резерв под заказ, списание в производство, возврат неиспользованного сырья и брака,
   отчёт по движениям и остаткам.

   Отличие от `customer_stock_*` (этап 8): там только количества по ключу (склад, товар, давалец, заказ на переработку)
   и движения документа. Здесь — самостоятельный заказ давальца со строками сырья и выпуска и детальный журнал:
   каждая строка журнала знает партию, серийный номер и строку заказа. Остатки `customer_stock_balances`
   по-прежнему общие для давальца (заказ давальца — не документ), поэтому количество в них меняют те же операции,
   а партии и резервы живут только в этом журнале. Физическое движение и резерв — строки одного журнала:
   приход и расход меняют остаток, `reserve`/`release_reserve` — только свободный остаток (сумма резерва). */
import { sql } from 'drizzle-orm';
import { bigint, check, date, foreignKey, index, integer, numeric, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { archivedAt, createdAt, pk, updatedAt } from './columns';
import { products } from './catalog';
import { contracts } from './billing';
import { companies } from './crm';
import { warehouses } from './documents';
import { wsCol } from './people';

/** Статусы заказа давальца: черновик → подтверждён → в работе → завершён, в любой момент до завершения — отменён */
export const INWARD_ORDER_STATUSES = ['draft', 'confirmed', 'in_progress', 'completed', 'cancelled'] as const;
export type InwardOrderStatus = (typeof INWARD_ORDER_STATUSES)[number];

/** Вид строки заказа: сырьё давальца или планируемый выпуск продукции */
export const INWARD_LINE_KINDS = ['material', 'product'] as const;
export type InwardLineKind = (typeof INWARD_LINE_KINDS)[number];

/** Вид движения журнала: физические (меняют остаток) и резервные (меняют только свободный остаток) */
export const INWARD_MOVE_KINDS = ['receipt', 'reserve', 'release_reserve', 'consume', 'return_unused', 'return_defect'] as const;
export type InwardMoveKind = (typeof INWARD_MOVE_KINDS)[number];

/** Заказ давальца на переработку: давалец, договор, склад хранения сырья и сроки */
export const inwardSubcontractOrders = pgTable(
  'inward_subcontract_orders',
  {
    id: pk(),
    workspaceId: wsCol(),
    /** Номер заказа: «ДС-2026-00001», уникален в воркспейсе */
    number: text('number').notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    /** Давалец — владелец сырья */
    companyId: uuid('company_id').notNull(),
    /** Договор на переработку (необязателен) */
    contractId: uuid('contract_id'),
    /** Склад, на котором хранится давальческое сырьё */
    warehouseId: uuid('warehouse_id').notNull(),
    status: text('status', { enum: INWARD_ORDER_STATUSES }).notNull().default('draft'),
    /** Плановый срок переработки */
    plannedFrom: date('planned_from', { mode: 'string' }),
    plannedTo: date('planned_to', { mode: 'string' }),
    comment: text('comment').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('inward_subcontract_orders_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('inward_subcontract_orders_number_uq').on(t.workspaceId, t.number),
    foreignKey({ columns: [t.workspaceId, t.companyId], foreignColumns: [companies.workspaceId, companies.id], name: 'inward_orders_company_fk' }),
    foreignKey({ columns: [t.workspaceId, t.contractId], foreignColumns: [contracts.workspaceId, contracts.id], name: 'inward_orders_contract_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'inward_orders_warehouse_fk' }),
    check('inward_orders_status_chk', sql`${t.status} in ('draft','confirmed','in_progress','completed','cancelled')`),
    index('inward_orders_company_idx').on(t.workspaceId, t.companyId),
    index('inward_orders_status_idx').on(t.workspaceId, t.status, t.date),
  ],
);

/** Строка заказа: сырьё к переработке или планируемая продукция */
export const inwardSubcontractLines = pgTable(
  'inward_subcontract_lines',
  {
    id: pk(),
    workspaceId: wsCol(),
    orderId: uuid('order_id').notNull(),
    kind: text('kind', { enum: INWARD_LINE_KINDS }).notNull(),
    productId: uuid('product_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    comment: text('comment').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('inward_subcontract_lines_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.orderId], foreignColumns: [inwardSubcontractOrders.workspaceId, inwardSubcontractOrders.id], name: 'inward_lines_order_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'inward_lines_product_fk' }),
    check('inward_lines_kind_chk', sql`${t.kind} in ('material','product')`),
    check('inward_lines_qty_chk', sql`${t.qty} > 0`),
    index('inward_lines_order_idx').on(t.workspaceId, t.orderId),
    index('inward_lines_product_idx').on(t.workspaceId, t.productId),
  ],
);

/** Партия давальческого сырья: своя, отдельная от stock_batches (своего склада) — у давальца свой номер и срок */
export const inwardStockBatches = pgTable(
  'inward_stock_batches',
  {
    id: pk(),
    workspaceId: wsCol(),
    orderId: uuid('order_id').notNull(),
    lineId: uuid('line_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    ownerCompanyId: uuid('owner_company_id').notNull(),
    /** Номер партии из документа давальца; уникален в заказе по товару */
    number: text('number').notNull(),
    producedAt: date('produced_at', { mode: 'string' }),
    expiresAt: date('expires_at', { mode: 'string' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('inward_stock_batches_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.orderId], foreignColumns: [inwardSubcontractOrders.workspaceId, inwardSubcontractOrders.id], name: 'inward_batches_order_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.lineId], foreignColumns: [inwardSubcontractLines.workspaceId, inwardSubcontractLines.id], name: 'inward_batches_line_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'inward_batches_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'inward_batches_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.ownerCompanyId], foreignColumns: [companies.workspaceId, companies.id], name: 'inward_batches_owner_fk' }),
    check('inward_batches_number_chk', sql`${t.number} <> ''`),
    uniqueIndex('inward_batches_key_uq').on(t.workspaceId, t.orderId, t.productId, t.number),
    index('inward_batches_fefo_idx').on(t.workspaceId, t.orderId, t.productId, t.expiresAt),
  ],
);

/** Серийный номер единицы давальческого сырья (номер давальца, не нашего реестра serial_numbers) */
export const inwardStockSerials = pgTable(
  'inward_stock_serials',
  {
    id: pk(),
    workspaceId: wsCol(),
    orderId: uuid('order_id').notNull(),
    lineId: uuid('line_id'),
    batchId: uuid('batch_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    ownerCompanyId: uuid('owner_company_id').notNull(),
    serial: text('serial').notNull(),
    createdAt: createdAt(),
  },
  t => [
    unique('inward_stock_serials_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.orderId], foreignColumns: [inwardSubcontractOrders.workspaceId, inwardSubcontractOrders.id], name: 'inward_serials_order_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.lineId], foreignColumns: [inwardSubcontractLines.workspaceId, inwardSubcontractLines.id], name: 'inward_serials_line_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.batchId], foreignColumns: [inwardStockBatches.workspaceId, inwardStockBatches.id], name: 'inward_serials_batch_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'inward_serials_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'inward_serials_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.ownerCompanyId], foreignColumns: [companies.workspaceId, companies.id], name: 'inward_serials_owner_fk' }),
    check('inward_serials_serial_chk', sql`${t.serial} <> ''`),
    uniqueIndex('inward_serials_serial_uq').on(t.workspaceId, t.productId, sql`lower(${t.serial})`),
    index('inward_serials_order_idx').on(t.workspaceId, t.orderId, t.productId),
  ],
);

/** Журнал движений и резервов: qty со знаком. Физические виды (receipt +, consume/return −) меняют остаток,
    reserve + / release_reserve − — только зарезервированное количество. seq задаёт порядок записей */
export const inwardStockMoves = pgTable(
  'inward_stock_moves',
  {
    id: pk(),
    workspaceId: wsCol(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    orderId: uuid('order_id').notNull(),
    lineId: uuid('line_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    ownerCompanyId: uuid('owner_company_id').notNull(),
    batchId: uuid('batch_id'),
    serialId: uuid('serial_id'),
    moveKind: text('move_kind', { enum: INWARD_MOVE_KINDS }).notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    /** Причина возврата/списания (свободный текст, для `return_*` — unused/defect продублирован видом) */
    reason: text('reason').notNull().default(''),
    movedAt: date('moved_at', { mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  t => [
    unique('inward_stock_moves_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.orderId], foreignColumns: [inwardSubcontractOrders.workspaceId, inwardSubcontractOrders.id], name: 'inward_moves_order_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.lineId], foreignColumns: [inwardSubcontractLines.workspaceId, inwardSubcontractLines.id], name: 'inward_moves_line_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'inward_moves_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'inward_moves_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.ownerCompanyId], foreignColumns: [companies.workspaceId, companies.id], name: 'inward_moves_owner_fk' }),
    foreignKey({ columns: [t.workspaceId, t.batchId], foreignColumns: [inwardStockBatches.workspaceId, inwardStockBatches.id], name: 'inward_moves_batch_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.serialId], foreignColumns: [inwardStockSerials.workspaceId, inwardStockSerials.id], name: 'inward_moves_serial_fk' }).onDelete('set null'),
    check('inward_moves_kind_chk', sql`${t.moveKind} in ('receipt','reserve','release_reserve','consume','return_unused','return_defect')`),
    check('inward_moves_qty_chk', sql`${t.qty} <> 0`),
    index('inward_moves_order_idx').on(t.workspaceId, t.orderId, t.seq),
    index('inward_moves_line_idx').on(t.workspaceId, t.lineId, t.seq),
    index('inward_moves_batch_idx').on(t.workspaceId, t.batchId),
    index('inward_moves_serial_idx').on(t.workspaceId, t.serialId),
    index('inward_moves_kind_idx').on(t.workspaceId, t.moveKind, t.movedAt),
  ],
);
