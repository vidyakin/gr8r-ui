/* Метод оценки запасов (задача 1389): FIFO и средняя за месяц на проведении и пересчёте себестоимости.
   Проверяем главное: FIFO списывает самые ранние приходы, а средняя за месяц даёт одну цену на все расходы месяца;
   метод берётся из организации, а без него — из настроек воркспейса; скользящая средняя остаётся по умолчанию. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { recomputeStockCosts, withContext } from '@erp/db';
import { admin, Client, sql } from './helpers';

let owner: Client;
let org: string;
let wh: string;
let buyer: string;
let costItem: string;
let goods: string;

const mk = async (c: Client, path: string, body: Record<string, unknown>) => {
  const r = await c.post(path, body);
  if (r.status >= 300) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};
const doc = (type: string, date: string, body: Record<string, unknown>) => mk(owner, '/documents', { type, date, priceIncludesVat: false, ...body });
const post = (id: string) => owner.post(`/documents/${id}/post`);
const product = async (name: string) => (await mk(owner, '/products', { name, kind: 'goods', unitCode: '796', price: 100, purchasePrice: 50, vatRate: 'none' })).id as string;
const receipt = (productId: string, qty: number, price: number, date: string) =>
  doc('receipt', date, { warehouseId: wh, counterpartyId: buyer, lines: [{ productId, qty, price }] });
const writeOff = (productId: string, qty: number, date: string) =>
  doc('write_off', date, { warehouseId: wh, costItemId: costItem, lines: [{ productId, qty, price: 0 }] });
/** Цена единицы по расходным движениям документа (то, что попадает в себестоимость: цена + корректировка) */
const outCosts = async (documentId: string) => {
  const rows = await admin<{ cost: string }[]>`
    select (m.cost + coalesce(a.delta_cost, 0))::text as cost
    from stock_moves m left join stock_cost_adjustments a on a.workspace_id = m.workspace_id and a.move_id = m.id
    where m.document_id = ${documentId} and m.qty < 0 order by m.seq`;
  return rows.map(r => r.cost);
};
const avgCost = async (productId: string) => {
  const [row] = await admin<{ avg_cost: string }[]>`select avg_cost from stock_balances where warehouse_id = ${wh} and product_id = ${productId}`;
  return row!.avg_cost;
};
const setSetting = (body: Record<string, unknown>) => owner.patch('/stock/settings', body);

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ workspaceName: 'Оценка запасов' });
  wh = (await owner.get('/warehouses')).body.items[0].id;
  org = (await owner.get('/organizations')).body.items[0].id;
  buyer = (await mk(owner, '/companies', { name: 'ООО «Поставщик»', inn: '7728168971' })).id;
  costItem = ((await owner.get('/cost-items')).body.items as any[]).find(i => i.systemKey === 'brak').id;
  goods = await product('Товар оценки');
});

describe('метод оценки запасов', () => {
  test('по умолчанию — скользящая средняя, даже если организация ничего не выбрала', async () => {
    const id = await product('Средняя по умолчанию');
    expect((await post((await receipt(id, 10, 100, '2026-05-10')).id)).status).toBe(200);
    const out = await writeOff(id, 5, '2026-05-11');
    expect((await post(out.id)).status).toBe(200);
    expect(await outCosts(out.id)).toEqual(['100.0000']);
    expect(await avgCost(id)).toBe('100.0000');
  });

  test('FIFO: расход снимает самые ранние партии, остаток остаётся по поздней', async () => {
    const id = await product('ФИФО товар');
    expect((await owner.patch(`/organizations/${org}`, { valuationMethod: 'fifo' })).status).toBe(200);
    expect((await post((await receipt(id, 10, 100, '2026-06-01')).id)).status).toBe(200);
    expect((await post((await receipt(id, 10, 200, '2026-06-02')).id)).status).toBe(200);
    const out = await writeOff(id, 15, '2026-06-03');
    expect((await post(out.id)).status).toBe(200);
    // 10 × 100 + 5 × 200 = 2000 за 15 единиц → 133.3333
    expect(await outCosts(out.id)).toEqual(['133.3333']);
    expect(await avgCost(id)).toBe('200.0000');
    // следующий расход забирает остаток второй партии
    const second = await writeOff(id, 5, '2026-06-04');
    expect((await post(second.id)).status).toBe(200);
    expect(await outCosts(second.id)).toEqual(['200.0000']);
    expect((await owner.patch(`/organizations/${org}`, { valuationMethod: null })).status).toBe(200);
  });

  test('настройка воркспейса задаёт метод по умолчанию для организаций', async () => {
    const id = await product('ФИФО из настроек');
    expect((await setSetting({ valuationMethod: 'fifo' })).status).toBe(200);
    expect((await owner.get('/stock/settings')).body.valuationMethod).toBe('fifo');
    expect((await post((await receipt(id, 2, 10, '2026-07-01')).id)).status).toBe(200);
    expect((await post((await receipt(id, 2, 30, '2026-07-02')).id)).status).toBe(200);
    const out = await writeOff(id, 3, '2026-07-03');
    expect((await post(out.id)).status).toBe(200);
    // 2 × 10 + 1 × 30 = 50 за 3 единицы
    expect(await outCosts(out.id)).toEqual(['16.6667']);
    expect((await setSetting({ valuationMethod: 'moving_average' })).status).toBe(200);
  });

  test('средняя за месяц: все расходы месяца получают одну цену, включая расход до позднего прихода', async () => {
    const id = await product('Средняя за месяц');
    expect((await owner.patch(`/organizations/${org}`, { valuationMethod: 'monthly_average' })).status).toBe(200);
    // сентябрь: 10 по 100 — остаток на начало октября
    expect((await post((await receipt(id, 10, 100, '2026-09-20')).id)).status).toBe(200);
    const first = await writeOff(id, 4, '2026-10-02');
    expect((await post(first.id)).status).toBe(200);
    expect((await post((await receipt(id, 10, 200, '2026-10-15')).id)).status).toBe(200);
    // после прихода месяца пересчёт проводит расход по (10 × 100 + 10 × 200) / 20 = 150
    expect(await outCosts(first.id)).toEqual(['150.0000']);
    const second = await writeOff(id, 4, '2026-10-16');
    expect((await post(second.id)).status).toBe(200);
    expect(await outCosts(second.id)).toEqual(['150.0000']);
    expect(await avgCost(id)).toBe('150.0000');
    // явный пересчёт себестоимости месяца ничего не меняет
    const ctx = { workspaceId: owner.workspaceId!, userId: owner.user!.id };
    await withContext(sql, ctx, db => recomputeStockCosts(db, ctx.workspaceId));
    expect(await outCosts(second.id)).toEqual(['150.0000']);
    // ноябрь: цена считается от остатка (12 по 150)
    const third = await writeOff(id, 2, '2026-11-05');
    expect((await post(third.id)).status).toBe(200);
    expect(await outCosts(third.id)).toEqual(['150.0000']);
    expect((await owner.patch(`/organizations/${org}`, { valuationMethod: null })).status).toBe(200);
  });

  test('возврат поставщику по FIFO списывает те же ранние партии', async () => {
    const id = await product('Возврат по FIFO');
    expect((await owner.patch(`/organizations/${org}`, { valuationMethod: 'fifo' })).status).toBe(200);
    expect((await post((await receipt(id, 3, 100, '2026-12-01')).id)).status).toBe(200);
    expect((await post((await receipt(id, 3, 300, '2026-12-02')).id)).status).toBe(200);
    const back = await doc('supplier_return', '2026-12-03', { warehouseId: wh, counterpartyId: buyer, lines: [{ productId: id, qty: 4, price: 0 }] });
    expect((await post(back.id)).status).toBe(200);
    // 3 × 100 + 1 × 300 = 600 за 4 единицы
    expect(await outCosts(back.id)).toEqual(['150.0000']);
    expect(goods).toBeTruthy();
    expect((await owner.patch(`/organizations/${org}`, { valuationMethod: null })).status).toBe(200);
  });
});
