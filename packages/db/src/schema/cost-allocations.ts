/* Распределение затрат по отчёту переработчика (задача 1185, «Распределение затрат» 1С УНФ).

   Документ — обычная запись `documents` с типом `cost_allocation` (номер, дата, статус, организация, основание
   `based_on_id` — отчёт переработчика), здесь только то, чего нет у документов:
   - `cost_allocations` — шапка: отчёт-основание, способ распределения и статья затрат;
   - `cost_allocation_lines` — доли по строкам выпуска отчёта (продукция / полуфабрикаты этого выпуска).

   Движений склада документ не делает: он меняет себестоимость единицы уже оприходованной продукции. Прибавка
   читается `recomputeStockCosts` так же, как доли дополнительных расходов (задача 1385), и разносится по цепочке
   движений: дорожает остаток, вложенные выпуски и уже отгружённое. Отмена проведения возвращает прежние суммы. */
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, numeric, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { LANDED_COST_METHODS } from '@erp/shared';
import { createdAt, money, pk, updatedAt } from './columns';
import { products } from './catalog';
import { costItems, documentLines, documents } from './documents';
import { wsCol } from './people';

/** Шапка «Распределения затрат»: отчёт-основание, способ и статья затрат */
export const costAllocations = pgTable(
  'cost_allocations',
  {
    id: pk(),
    workspaceId: wsCol(),
    /** Документ-шапка (documents.type = 'cost_allocation') */
    documentId: uuid('document_id').notNull(),
    /** Отчёт переработчика — проведённый выпуск с видом операции «Переработка» (дубль documents.based_on_id) */
    processorReportId: uuid('processor_report_id').notNull(),
    /** Способ распределения суммы по строкам выпуска (общий с доп. расходами) */
    method: text('method', { enum: LANDED_COST_METHODS }).notNull().default('by_qty'),
    /** Статья затрат: природа распределяемых расходов (услуги переработчика, доставка, упаковка) */
    costItemId: uuid('cost_item_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('cost_allocations_ws_id_uq').on(t.workspaceId, t.id),
    // шапка ровно одна на документ
    uniqueIndex('cost_allocations_document_uq').on(t.workspaceId, t.documentId),
    index('cost_allocations_report_idx').on(t.workspaceId, t.processorReportId),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'cost_allocations_document_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.processorReportId], foreignColumns: [documents.workspaceId, documents.id], name: 'cost_allocations_report_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.costItemId], foreignColumns: [costItems.workspaceId, costItems.id], name: 'cost_allocations_cost_item_fk' }).onDelete('set null'),
    check('cost_allocations_method_chk', sql`${t.method} in ('by_amount','by_qty','by_weight','manual')`),
  ],
);

/** Строка распределения: сколько затрат приходится на строку выпуска отчёта.
    Снимок количества, стоимости строки и веса хранится рядом: карточка и пересчёт не зависят от того,
    что стало с отчётом, а распределение остаётся объяснимым задним числом. */
export const costAllocationLines = pgTable(
  'cost_allocation_lines',
  {
    id: pk(),
    workspaceId: wsCol(),
    /** Документ «Распределение затрат» */
    documentId: uuid('document_id').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Строка-продукция отчёта переработчика, приход которой удорожается */
    baseDocumentLineId: uuid('base_document_line_id').notNull(),
    /** Товар строки (снимок): показ распределения в разрезе номенклатуры */
    productId: uuid('product_id').notNull(),
    /** Количество выпуска по строке отчёта — база распределения «по количеству» и цены за единицу */
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull().default('0'),
    /** Стоимость строки выпуска — база распределения «по стоимости» */
    baseAmount: money('base_amount').notNull().default('0'),
    /** Вес строки (количество × вес единицы товара) — база распределения «по весу» */
    weight: numeric('weight', { precision: 18, scale: 3 }).notNull().default('0'),
    /** Доля строки в сумме затрат документа */
    amount: money('amount').notNull().default('0'),
    createdAt: createdAt(),
  },
  t => [
    unique('cost_allocation_lines_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'cost_allocation_lines_document_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.baseDocumentLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'cost_allocation_lines_base_line_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'cost_allocation_lines_product_fk' }),
    uniqueIndex('cost_allocation_lines_base_line_uq').on(t.workspaceId, t.documentId, t.baseDocumentLineId),
    check('cost_allocation_lines_qty_chk', sql`${t.qty} >= 0 and ${t.baseAmount} >= 0 and ${t.weight} >= 0`),
  ],
);
