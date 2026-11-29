import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { companies, contacts, productCategories, products, queueAutomationEmail, stockBalances, stockReservations, units, warehouses, type Db } from '@erp/db';
import { EMAIL_MAX_ATTACH_BYTES, isEmailAddress, type EventVia, type NodeRuntime } from '@erp/shared';
import { buildXlsx, toCsv } from '@erp/shared/spreadsheet-export';

type ReportParams = Parameters<NodeRuntime['sendStockReport']>[0];

async function reportRecipients(db: Db, ws: string, p: ReportParams) {
  const recipients = new Map<string, { email: string; companyId?: string }>();
  for (const email of p.addresses) recipients.set(email.toLowerCase(), { email });

  const filter = or(
    p.companyIds.length ? inArray(companies.id, p.companyIds) : undefined,
    p.segment === 'customers' || p.segment === 'customers_and_suppliers' ? eq(companies.isCustomer, true) : undefined,
    p.segment === 'suppliers' || p.segment === 'customers_and_suppliers' ? eq(companies.isSupplier, true) : undefined,
  );
  if (!filter) return recipients;
  const rows = await db
    .select({ email: contacts.email, companyId: companies.id })
    .from(companies)
    .innerJoin(contacts, and(eq(contacts.workspaceId, companies.workspaceId), eq(contacts.companyId, companies.id)))
    .where(and(eq(companies.workspaceId, ws), isNull(companies.archivedAt), isNull(contacts.archivedAt), sql`${contacts.email} <> ''`, filter))
    .orderBy(companies.id, contacts.id);
  for (const row of rows) {
    const email = row.email.trim();
    const key = email.toLowerCase();
    if (isEmailAddress(email) && !recipients.get(key)?.companyId) {
      recipients.set(key, { email: recipients.get(key)?.email ?? email, companyId: row.companyId });
    }
  }
  return recipients;
}

// Предел строк удерживает формирование XLSX в памяти даже для очень больших складов.
const MAX_ROWS = 50_000;

async function reportRows(db: Db, ws: string, p: ReportParams) {
  const selected = alias(productCategories, 'selected_category');
  const reserved = sql<string>`coalesce((select sum(r.qty) from ${stockReservations} r
    where r.workspace_id = ${stockBalances.workspaceId} and r.warehouse_id = ${stockBalances.warehouseId}
      and r.product_id = ${stockBalances.productId}), 0::numeric(18,3))`;
  const available = sql<string>`(${stockBalances.qty} - ${reserved})`;
  return db
    .select({
      warehouse: warehouses.name,
      sku: products.sku,
      product: products.name,
      category: productCategories.name,
      unit: sql<string>`coalesce(${units.symbol}, ${products.unitCode})`,
      qty: stockBalances.qty,
      reserved: sql<string>`${reserved}::text`,
      available: sql<string>`${available}::text`,
    })
    .from(stockBalances)
    .innerJoin(warehouses, and(eq(warehouses.workspaceId, stockBalances.workspaceId), eq(warehouses.id, stockBalances.warehouseId)))
    .innerJoin(products, and(eq(products.workspaceId, stockBalances.workspaceId), eq(products.id, stockBalances.productId)))
    .leftJoin(productCategories, and(eq(productCategories.workspaceId, products.workspaceId), eq(productCategories.id, products.categoryId)))
    .leftJoin(units, and(eq(units.workspaceId, products.workspaceId), eq(units.code, products.unitCode)))
    .where(and(
      eq(stockBalances.workspaceId, ws),
      isNull(warehouses.archivedAt),
      isNull(products.archivedAt),
      p.warehouseIds.length ? inArray(stockBalances.warehouseId, p.warehouseIds) : undefined,
      p.categoryIds.length ? sql`exists (
        select 1 from ${productCategories} as ${selected}
        where ${selected.workspaceId} = ${stockBalances.workspaceId} and ${inArray(selected.id, p.categoryIds)}
          and (${productCategories.path} = ${selected.path} or starts_with(${productCategories.path}, ${selected.path} || '/'))
      )` : undefined,
      p.availableOnly ? sql`${available} > 0` : sql`(${stockBalances.qty} <> 0 or ${reserved} > 0)`,
    ))
    .orderBy(asc(warehouses.name), asc(warehouses.id), asc(products.name), asc(products.id))
    .limit(MAX_ROWS + 1);
}

/** Текст из справочника не должен запускать формулы при открытии CSV. */
const csvText = (text: string) => /^[\s\uFEFF]*[=+@-]|^[\t\n\r]/.test(text) ? `'${text}` : text;

export async function queueStockReport(db: Db, ws: string, via: EventVia, p: ReportParams) {
  const recipients = await reportRecipients(db, ws, p);
  if (!recipients.size) throw new Error('No eligible email recipients found for the stock report');

  const rows = await reportRows(db, ws, p);
  if (rows.length > MAX_ROWS) throw new Error('The stock report has too many rows: narrow the warehouse or category filters');

  const table = [['Warehouse', 'SKU', 'Product', 'Category', 'Unit', ...(p.availableOnly ? ['Available'] : ['On hand', 'Reserved', 'Available'])]];
  for (const r of rows) {
    const labels = [r.warehouse, r.sku, r.product, r.category ?? '', r.unit];
    const quantities = p.availableOnly ? [r.available] : [r.qty, r.reserved, r.available];
    table.push([...(p.format === 'csv' ? labels.map(csvText) : labels), ...quantities]);
  }
  const data = p.format === 'csv' ? new TextEncoder().encode(toCsv(table)) : buildXlsx('Stock report', table);
  if (data.byteLength > EMAIL_MAX_ATTACH_BYTES) throw new Error('The stock report attachment is too large: narrow the warehouse or category filters');
  const attachment = {
    name: `stock-report.${p.format}`,
    mime: p.format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    data,
  };
  for (const { email, companyId } of recipients.values()) {
    await queueAutomationEmail(db, ws, via, { mailbox: 'shared', to: [email], subject: p.subject, text: p.text, link: { companyId }, attachment });
  }
  return { rowCount: rows.length, recipientCount: recipients.size };
}
