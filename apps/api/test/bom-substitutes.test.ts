/* Версии спецификаций по датам (valid_from / valid_to) и аналоги / замены материалов (product_substitutes). */
import { beforeAll, describe, expect, test } from 'bun:test';
import { Client } from './helpers';

let owner: Client;
let other: Client;
let warehouseId: string;
let productOut: string;
let matMain: string;
let matSub1: string;
let matSub2: string;
let bomSummer: string;
let bomAutumn: string;

const mk = async (c: Client, path: string, body: Record<string, unknown>) => {
  const r = await c.post(path, body);
  if (r.status !== 201) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ workspaceName: 'BOM Subst WS' });
  other = new Client();
  await other.signup({ workspaceName: 'Other BOM Subst WS' });

  const whList = await owner.get('/warehouses');
  warehouseId = ((whList.body as any).items[0] ?? (await mk(owner, '/warehouses', { name: 'Склад 1', isDefault: true }))).id;
  const orgList = await owner.get('/organizations');
  const organizationId = (orgList.body as any).items[0].id;
  const supplierId = (await mk(owner, '/companies', { name: 'Поставщик ДСП', isSupplier: true })).id;
  productOut = (await mk(owner, '/products', { name: 'Шкаф', price: 10000 })).id;
  matMain = (await mk(owner, '/products', { name: 'ДСП Белый', purchasePrice: 500 })).id;
  matSub1 = (await mk(owner, '/products', { name: 'ДСП Светлый', purchasePrice: 520 })).id;
  matSub2 = (await mk(owner, '/products', { name: 'ДСП Кремовый', purchasePrice: 540 })).id;

  // Оприходуем аналоги на склад (основного материала нет -> дефицит)
  const receipt = await mk(owner, '/documents', {
    type: 'receipt',
    date: '2026-06-01',
    organizationId,
    counterpartyId: supplierId,
    warehouseId,
    lines: [
      { productId: matSub1, qty: '3', price: '520' },
      { productId: matSub2, qty: '10', price: '540' },
    ],
  });
  const postRes = await owner.post(`/documents/${receipt.id}/post`, {});
  expect(postRes.status).toBe(200);

  // Две версии BOM по датам
  bomSummer = (await mk(owner, '/manufactured-items', {
    name: 'Шкаф (лето)',
    productId: productOut,
    validFrom: '2026-06-01',
    validTo: '2026-08-31',
  })).id;
  await mk(owner, `/manufactured-items/${bomSummer}/lines`, { kind: 'material', productId: matMain, qty: '2' });

  bomAutumn = (await mk(owner, '/manufactured-items', {
    name: 'Шкаф (осень)',
    productId: productOut,
    validFrom: '2026-09-01',
  })).id;
  await mk(owner, `/manufactured-items/${bomAutumn}/lines`, { kind: 'material', productId: matSub1, qty: '2' });
});

describe('BOM versions by date', () => {
  test('rejects invalid date range validTo < validFrom', async () => {
    const res = await owner.post('/manufactured-items', {
      name: 'Bad dates',
      validFrom: '2026-08-10',
      validTo: '2026-08-01',
    });
    expect(res.status).toBe(422);
    expect((res.body as any).error.code).toBe('invalid_date_range');
  });

  test('selects BOM version by date in explode', async () => {
    const summer = await owner.get(`/manufactured-items/${bomAutumn}/explode?qty=5&date=2026-07-15`);
    expect(summer.status).toBe(200);
    expect((summer.body as any).itemId).toBe(bomSummer);

    const autumn = await owner.get(`/manufactured-items/${bomSummer}/explode?qty=5&date=2026-09-15`);
    expect(autumn.status).toBe(200);
    expect((autumn.body as any).itemId).toBe(bomAutumn);
  });
});

describe('product substitutes CRUD, RLS & MRP deficit check', () => {
  let sub1RowId: string;

  test('validates self-substitute and creates substitutes', async () => {
    const selfRes = await owner.post(`/products/${matMain}/substitutes`, { substituteProductId: matMain });
    expect(selfRes.status).toBe(422);

    const s1 = await mk(owner, `/products/${matMain}/substitutes`, { substituteProductId: matSub1, ratio: '1', priority: 1, note: 'Первый аналог' });
    sub1RowId = s1.id;
    await mk(owner, `/products/${matMain}/substitutes`, { substituteProductId: matSub2, ratio: '2', priority: 2, note: 'Второй аналог' });

    const dupRes = await owner.post(`/products/${matMain}/substitutes`, { substituteProductId: matSub1 });
    expect(dupRes.status).toBe(409);

    const list = await owner.get(`/products/${matMain}/substitutes`);
    expect(list.status).toBe(200);
    expect((list.body as any).items).toHaveLength(2);
    expect((list.body as any).items[0].priority).toBe(1);
  });

  test('checks free stock of substitutes on deficit in BOM explode', async () => {
    // 5 шкафов * 2 ДСП = 10 ДСП Белый в дефиците.
    // matSub1 (priority 1, ratio 1) имеет 3 -> закрывает 3.
    // matSub2 (priority 2, ratio 2) имеет 10 -> закрывает 5 (использует 10).
    // Итого закрыто 8.000, остаток дефицита 2.000.
    const res = await owner.get(`/manufactured-items/${bomSummer}/explode?qty=5&date=2026-07-15`);
    expect(res.status).toBe(200);
    const mat = (res.body as any).materials.find((m: any) => m.productId === matMain);
    expect(mat.deficit).toBe('10.000');
    expect(mat.substitutes.covered).toBe('8.000');
    expect(mat.substitutes.remainingDeficit).toBe('2.000');
    expect(mat.substitutes.allocations).toHaveLength(2);
  });

  test('enforces tenant isolation (RLS) and updates/deletes substitute', async () => {
    const otherList = await other.get(`/products/${matMain}/substitutes`);
    expect(otherList.status).toBe(404);

    const upd = await owner.patch(`/products/${matMain}/substitutes/${sub1RowId}`, { priority: 5, note: 'Обновлено' });
    expect(upd.status).toBe(200);
    expect((upd.body as any).priority).toBe(5);

    const del = await owner.del(`/products/${matMain}/substitutes/${sub1RowId}`);
    expect(del.status).toBe(200);
  });
});
