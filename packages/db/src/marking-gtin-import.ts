/* Импорт GTIN из таблиц XLSX/CSV (включая выгрузки Национального каталога ЧЗ): предпросмотр, автоподбор и применение. */
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { normalizeGtin, type MarkingImportGtinApply } from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvents } from './events';
import { products } from './schema';

const MAX_ROWS = 5_000;
const CHUNK = 2_000;

export type GtinMatchKind = 'sku' | 'gtin' | 'name' | 'ambiguous' | 'unmatched' | 'invalid_gtin';

export interface GtinPreviewRow {
  row: number;
  rawGtin: string;
  gtin: string | null;
  sku: string | null;
  name: string | null;
  brand: string | null;
  status: string | null;
  match: GtinMatchKind;
  productId: string | null;
  productSku: string | null;
  productName: string | null;
}

interface DetectedColumns {
  startIndex: number;
  gtinCol: number;
  skuCol: number;
  nameCol: number;
  brandCol: number;
  statusCol: number;
}

const GTIN_HEADERS = new Set(['gtin', 'код товара', 'штрихкод', 'баркод', 'ean', 'ean-13', 'ean13']);
const SKU_HEADERS = new Set(['артикул', 'sku', 'код артикула', 'артикул товара']);
const NAME_HEADERS = new Set(['полное наименование товара', 'наименование товара', 'наименование', 'название', 'товар', 'name']);
const BRAND_HEADERS = new Set(['бренд', 'brand']);
const STATUS_HEADERS = new Set(['статус в каталоге', 'статус', 'status']);

function detectColumns(rows: string[][]): DetectedColumns | null {
  const limit = Math.min(rows.length, 20);
  for (let i = 0; i < limit; i++) {
    const cells = rows[i]!.map(v => v.trim().toLowerCase());
    let gtinCol = cells.indexOf('gtin');
    if (gtinCol === -1) gtinCol = cells.findIndex(c => GTIN_HEADERS.has(c));
    if (gtinCol === -1) continue;
    const skuCol = cells.findIndex(c => SKU_HEADERS.has(c));
    const nameCol = cells.findIndex(c => NAME_HEADERS.has(c));
    const brandCol = cells.findIndex(c => BRAND_HEADERS.has(c));
    const statusCol = cells.findIndex(c => STATUS_HEADERS.has(c));
    return { startIndex: i + 1, gtinCol, skuCol, nameCol, brandCol, statusCol };
  }
  const first = rows.findIndex(r => r.some(v => v.trim()));
  if (first !== -1 && rows[first]!.length === 2) {
    return { startIndex: first, gtinCol: 1, skuCol: 0, nameCol: -1, brandCol: -1, statusCol: -1 };
  }
  return null;
}

type ProductHit = { id: string; sku: string; name: string; gtin: string | null };

function indexUnique(items: ProductHit[], keyOf: (p: ProductHit) => string | null): Map<string, ProductHit | null> {
  const map = new Map<string, ProductHit | null>();
  for (const item of items) {
    const key = keyOf(item);
    if (!key) continue;
    const existing = map.get(key);
    if (existing === undefined) map.set(key, item);
    else if (existing && existing.id !== item.id) map.set(key, null);
  }
  return map;
}

export async function previewMarkingGtinTable(db: Db, workspaceId: string, rows: string[][]) {
  const cols = detectColumns(rows);
  if (!cols) throw new DomainError(422, 'marking_csv_invalid', 'Could not find GTIN column in the uploaded file');

  const parsed: { row: number; rawGtin: string; gtin: string | null; sku: string | null; name: string | null; brand: string | null; status: string | null }[] = [];
  for (let i = cols.startIndex; i < rows.length; i++) {
    const cells = rows[i]!;
    if (!cells.some(v => v.trim())) continue;
    const rawGtin = (cells[cols.gtinCol] ?? '').trim();
    const sku = cols.skuCol >= 0 ? (cells[cols.skuCol] ?? '').trim() || null : null;
    const name = cols.nameCol >= 0 ? (cells[cols.nameCol] ?? '').trim() || null : null;
    const brand = cols.brandCol >= 0 ? (cells[cols.brandCol] ?? '').trim() || null : null;
    const status = cols.statusCol >= 0 ? (cells[cols.statusCol] ?? '').trim() || null : null;
    if (!rawGtin && !sku && !name) continue;
    parsed.push({ row: i + 1, rawGtin, gtin: normalizeGtin(rawGtin), sku, name, brand, status });
  }
  if (parsed.length > MAX_ROWS) throw new DomainError(422, 'marking_csv_limit', 'The GTIN file can contain at most 5000 rows');

  const skus = [...new Set(parsed.flatMap(r => (r.sku && r.sku.length <= 64 ? [r.sku] : [])))];
  const gtins = [...new Set(parsed.flatMap(r => (r.gtin ? [r.gtin] : [])))];
  const lowerNames = [...new Set(parsed.flatMap(r => (r.name ? [r.name.toLowerCase()] : [])))];
  const nameCountInFile = new Map<string, number>();
  for (const r of parsed) {
    if (!r.name) continue;
    const key = r.name.toLowerCase();
    nameCountInFile.set(key, (nameCountInFile.get(key) ?? 0) + 1);
  }

  const hits = new Map<string, ProductHit>();
  const baseScope = and(eq(products.workspaceId, workspaceId), eq(products.kind, 'goods'), eq(products.isKit, false), isNull(products.archivedAt));
  const collect = async (list: string[], cond: (slice: string[]) => ReturnType<typeof inArray>) => {
    for (let i = 0; i < list.length; i += CHUNK) {
      const found = await db.select({ id: products.id, sku: products.sku, name: products.name, gtin: products.gtin })
        .from(products).where(and(baseScope, cond(list.slice(i, i + CHUNK))));
      for (const p of found) hits.set(p.id, p);
    }
  };
  await collect(skus, s => inArray(products.sku, s));
  await collect(gtins, s => inArray(products.gtin, s));
  await collect(lowerNames, s => inArray(sql`lower(${products.name})`, s));

  const allHits = [...hits.values()];
  const bySku = indexUnique(allHits, p => p.sku || null);
  const byGtin = indexUnique(allHits, p => p.gtin);
  const byName = indexUnique(allHits, p => p.name.trim().toLowerCase() || null);

  let matched = 0;
  let unmatched = 0;
  let invalid = 0;
  const preview: GtinPreviewRow[] = parsed.map(item => {
    if (!item.gtin) {
      invalid++;
      return { ...item, match: 'invalid_gtin', productId: null, productSku: null, productName: null };
    }
    let hit: ProductHit | null | undefined;
    let kind: GtinMatchKind = 'unmatched';
    if (item.sku && bySku.has(item.sku)) {
      hit = bySku.get(item.sku);
      kind = hit ? 'sku' : 'ambiguous';
    } else if (byGtin.has(item.gtin)) {
      hit = byGtin.get(item.gtin);
      kind = hit ? 'gtin' : 'ambiguous';
    } else if (item.name && byName.has(item.name.toLowerCase())) {
      const key = item.name.toLowerCase();
      hit = nameCountInFile.get(key) === 1 ? byName.get(key) : null;
      kind = hit ? 'name' : 'ambiguous';
    }
    if (hit) matched++;
    else unmatched++;
    return {
      ...item,
      match: kind,
      productId: hit?.id ?? null,
      productSku: hit?.sku ?? null,
      productName: hit?.name ?? null,
    };
  });

  return { rows: preview, total: preview.length, matched, unmatched, invalid };
}

export async function applyMarkingGtin(db: Db, ctx: DocCtx, items: MarkingImportGtinApply['items']) {
  const byProduct = new Map<string, string>();
  for (const item of items) byProduct.set(item.productId.toLowerCase(), item.gtin);
  const ids = [...byProduct.keys()].sort();
  const valid: string[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const found = await db.select({ id: products.id }).from(products)
      .where(and(eq(products.workspaceId, ctx.workspaceId), inArray(products.id, ids.slice(i, i + CHUNK)), eq(products.kind, 'goods'), eq(products.isKit, false), isNull(products.archivedAt)))
      .orderBy(products.id).for('update');
    for (const row of found) valid.push(row.id);
  }
  if (valid.length !== ids.length) throw new DomainError(404, 'not_found', 'Some products were not found or cannot be marked');
  const updates = valid.map(id => ({ id, gtin: byProduct.get(id)! }));
  await db.execute(sql`update products p set gtin = imported.gtin, updated_at = now()
    from jsonb_to_recordset(${JSON.stringify(updates)}::jsonb) as imported(id uuid, gtin text)
    where p.workspace_id = ${ctx.workspaceId} and p.id = imported.id`);
  await recordEvents(db, valid.map(recordId => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'product.updated', entity: 'product', recordId,
  })), { notify: valid.length <= 50 });
  return { updated: updates.length };
}
