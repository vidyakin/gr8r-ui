/* Интеграционный тест сигналов MRP (#1485, #1488):
   POST /production/mrp/run → GET /production/mrp/signals → apply / dismiss + изоляция арендаторов (RLS). */
import { beforeAll, describe, expect, test } from 'bun:test';
import { Client, uniq } from './helpers';

let owner: Client;
let other: Client;
let warehouseId: string;
let productId: string;
let supplierId: string;

const mk = async (c: Client, path: string, body: Record<string, unknown> = {}) => {
  const r = await c.post(path, body);
  if (r.status >= 300) throw new Error(`${path}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ email: `${uniq('mrp-sig-a')}@test.dev`, name: 'Owner A', workspaceName: 'MRP Signals A' });
  other = new Client();
  await other.signup({ email: `${uniq('mrp-sig-b')}@test.dev`, name: 'Owner B', workspaceName: 'MRP Signals B' });

  const wh = await mk(owner, '/warehouses', { name: 'Основной склад MRP' });
  warehouseId = wh.id;

  const sup = await mk(owner, '/companies', { name: 'Поставщик MRP' });
  supplierId = sup.id;

  const prod = await mk(owner, '/products', {
    name: 'Сталь листовая',
    kind: 'goods',
    defaultSupplierId: supplierId,
    leadDays: 5,
  });
  productId = prod.id;

  const lvlRes = await owner.put('/stock-levels', {
    productId,
    rows: [{ warehouseId, minQty: '10', maxQty: '25', replenishment: 'purchase' }],
  });
  expect(lvlRes.status).toBe(200);
});

describe('MRP signals API (#1485)', () => {
  test('POST /production/mrp/run creates shortage signal, GET lists it, other tenant sees nothing, apply creates draft, dismiss works', async () => {
    const runRes = await owner.post('/production/mrp/run', { step: 'week', periods: 4 });
    expect(runRes.status).toBe(201);
    expect(runRes.body.createdCount).toBeGreaterThanOrEqual(1);

    const listRes = await owner.get('/production/mrp/signals?status=open');
    expect(listRes.status).toBe(200);
    const items = listRes.body.items as any[];
    const shortage = items.find(i => i.productId === productId && i.kind === 'shortage');
    expect(shortage).toBeDefined();
    expect(Number(shortage.qty)).toBeGreaterThanOrEqual(25);

    // Другой арендатор не видит чужие сигналы (RLS)
    const otherList = await other.get('/production/mrp/signals?status=open');
    expect(otherList.status).toBe(200);
    expect(otherList.body.items).toEqual([]);

    // Применение сигнала shortage создаёт черновик заказа поставщику и переводит сигнал в applied
    const applyRes = await owner.post(`/production/mrp/signals/${shortage.id}/apply`, {});
    expect(applyRes.status).toBe(200);
    expect(applyRes.body.status).toBe('applied');
    expect(applyRes.body.action).toBe('created_order');
    expect(applyRes.body.createdOrderIds.length).toBeGreaterThanOrEqual(1);

    // Повторный прогон и dismiss
    const run2 = await owner.post('/production/mrp/run', { step: 'week', periods: 4 });
    expect(run2.status).toBe(201);
    const open2 = (await owner.get('/production/mrp/signals?status=open')).body.items as any[];
    if (open2.length > 0) {
      const dis = await owner.post(`/production/mrp/signals/${open2[0].id}/dismiss`, {});
      expect(dis.status).toBe(200);
      expect(dis.body.status).toBe('dismissed');
    }
  });
});
