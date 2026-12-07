/** Внутренние штрихкоды: docs/architecture/barcodes.md. */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { allocateEan13 } from '@erp/shared';
import type { Db } from './client';
import { products } from './schema';
import { recordEvents } from './events';

export async function generateProductBarcodes(db: Db, workspaceId: string, actorId: string, ids: string[]) {
  if (!ids.length) return [];
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${workspaceId}, 1391))`);
  const rows: { id: string; barcode: string }[] = [];
  for (let i = 0; i < ids.length; i += 5000) {
    rows.push(
      ...(await db
        .select({ id: products.id, barcode: products.barcode })
        .from(products)
        .where(and(eq(products.workspaceId, workspaceId), inArray(products.id, ids.slice(i, i + 5000))))
        .for('update')),
    );
  }
  const existing = await db.select({ barcode: products.barcode }).from(products).where(eq(products.workspaceId, workspaceId));
  const used = new Set(existing.map(x => x.barcode));
  const result: { id: string; barcode: string }[] = [];
  const toUpdate: { id: string; barcode: string }[] = [];
  for (const row of rows) {
    let barcode = row.barcode;
    if (!barcode) {
      barcode = allocateEan13(used, () => Number(BigInt.asUintN(64, BigInt('0x' + Array.from(crypto.getRandomValues(new Uint8Array(8)), x => x.toString(16).padStart(2, '0')).join(''))) % 100_000_000_000n));
      toUpdate.push({ id: row.id, barcode });
    }
    result.push({ id: row.id, barcode });
  }
  for (let i = 0; i < toUpdate.length; i += 1000) {
    const part = toUpdate.slice(i, i + 1000);
    await db.execute(sql`
      update products p set barcode = v.barcode, updated_at = now()
      from (values ${sql.join(part.map(u => sql`(${u.id}::uuid, ${u.barcode}::text)`), sql`, `)}) as v(id, barcode)
      where p.id = v.id and p.workspace_id = ${workspaceId}`);
  }
  if (toUpdate.length) {
    await recordEvents(
      db,
      toUpdate.map(u => ({ workspaceId, actorId, type: 'product.updated', entity: 'product', recordId: u.id, payload: { changes: ['barcode'] } })),
      { notify: toUpdate.length <= 20 },
    );
  }
  return result;
}
