/* Помощник закрытия месяца Intercompany: формирует черновики intercompany_transfer по дефицитам org_stock_balances. */
import { inArray } from 'drizzle-orm';
import { dec, fmt, type VatRate } from '@erp/shared';
import type { Db } from './client';
import { createDocument, type DocCtx } from './documents';
import { assertDifferentLegalEntities, listOrgStockDeficits } from './intercompany';
import { organizations, products } from './schema';

export interface GenerateTransferItem {
  sellerOrganizationId: string;
  buyerOrganizationId: string;
  warehouseId: string;
  productId: string;
  qty: number;
  price?: number;
}

export async function generateIntercompanyTransfers(
  db: Db,
  ctx: DocCtx,
  opts: { date?: string; items?: GenerateTransferItem[] },
): Promise<{ createdIds: string[]; skipped: number }> {
  let rows: GenerateTransferItem[] = opts.items ?? [];
  let skipped = 0;

  if (!opts.items) {
    const deficits = await listOrgStockDeficits(db, ctx.workspaceId);
    for (const d of deficits) {
      if (!d.suggestedSellerOrganizationId) {
        skipped++;
        continue;
      }
      rows.push({
        sellerOrganizationId: d.suggestedSellerOrganizationId,
        buyerOrganizationId: d.buyerOrganizationId,
        warehouseId: d.warehouseId,
        productId: d.productId,
        qty: Number(d.deficitQty),
        price: Number(d.suggestedPrice),
      });
    }
  }

  if (!rows.length) return { createdIds: [], skipped };

  const productIds = [...new Set(rows.map(r => r.productId))];
  const sellerIds = [...new Set(rows.map(r => r.sellerOrganizationId))];
  const [prodRows, orgRows] = await Promise.all([
    db.select({ id: products.id, name: products.name, sku: products.sku, unitCode: products.unitCode }).from(products).where(inArray(products.id, productIds)),
    db.select({ id: organizations.id, defaultVatRate: organizations.defaultVatRate }).from(organizations).where(inArray(organizations.id, sellerIds)),
  ]);
  const prodMap = new Map(prodRows.map(p => [p.id, p]));
  const vatMap = new Map(orgRows.map(o => [o.id, o.defaultVatRate]));

  // Группируем строки по (seller, buyer, warehouse) — один документ на пару организаций и склад
  const groups = new Map<string, GenerateTransferItem[]>();
  for (const r of rows) {
    const key = `${r.sellerOrganizationId}:${r.buyerOrganizationId}:${r.warehouseId}`;
    const arr = groups.get(key) ?? [];
    arr.push(r);
    groups.set(key, arr);
  }

  const createdIds: string[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    await assertDifferentLegalEntities(db, first.sellerOrganizationId, first.buyerOrganizationId);
    const vatRate = (vatMap.get(first.sellerOrganizationId) ?? 'none') as VatRate;
    const docId = await createDocument(db, ctx, {
      type: 'intercompany_transfer',
      organizationId: first.sellerOrganizationId,
      targetOrganizationId: first.buyerOrganizationId,
      warehouseId: first.warehouseId,
      isIntercompany: true,
      date: opts.date,
      comment: 'Сформировано помощником Intercompany по дефицитам',
      lines: group.map(item => {
        const p = prodMap.get(item.productId);
        return {
          productId: item.productId,
          name: p?.name ?? '',
          sku: p?.sku ?? '',
          unitCode: p?.unitCode ?? '796',
          qty: fmt(dec(item.qty.toFixed(3)), 3),
          price: fmt(dec((item.price ?? 0).toFixed(2)), 2),
          discountPct: '0',
          vatRate,
        };
      }),
    });
    createdIds.push(docId);
  }

  return { createdIds, skipped };
}
