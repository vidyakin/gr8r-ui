/* Интеграционный тест подключения спроса объектов (недельные планы и сметы) в Stock needs:
   недельный план объекта на кабель → GET /production/needs/calculate?includeObjects=1 видит дефицит на складе объекта →
   POST /production/needs/orders создаёт supplier_order с objectId. */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, test } from 'bun:test';
import { Client, uniq } from './helpers';

let owner: Client;
let supplier: string;
let customer: string;
let objWarehouse: string;
let cable: string;
let wire: string;

const mk = async (c: Client, path: string, body: Record<string, unknown> = {}) => {
  const r = await c.post(path, body);
  if (r.status >= 300) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};

const monday = (weeks = 0) => {
  const d = new Date();
  const day = d.getUTCDay();
  d.setUTCDate(d.getUTCDate() - (day === 0 ? 6 : day - 1) + weeks * 7);
  return d.toISOString().slice(0, 10);
};

const addDays = (iso: string, days: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ workspaceName: 'Object Needs WS' });

  supplier = (await mk(owner, '/companies', { name: `Поставщик ${uniq()}` })).id;
  customer = (await mk(owner, '/companies', { name: `Заказчик ${uniq()}` })).id;
  objWarehouse = (await mk(owner, '/warehouses', { name: `Склад объекта ${uniq()}`, kind: 'warehouse' })).id;

  cable = (await mk(owner, '/products', {
    name: `Кабель ВВГ ${uniq()}`,
    unitCode: '006',
    price: 120,
    purchasePrice: 90,
    vatRate: 'none',
    defaultSupplierId: supplier,
    leadDays: 2,
  })).id;

  wire = (await mk(owner, '/products', {
    name: `Провод ПВС ${uniq()}`,
    unitCode: '006',
    price: 60,
    purchasePrice: 40,
    vatRate: 'none',
    defaultSupplierId: supplier,
    leadDays: 1,
  })).id;
});

describe('replenishment from object plans and estimates', () => {
  test('weekly object plan on cable -> calculate?includeObjects=1 -> supplier_order with objectId', async () => {
    const start = monday(0);
    const end = addDays(start, 6);

    const obj = await mk(owner, '/objects', {
      number: `OBJ-${uniq()}`,
      name: 'Монтаж ВЛ-10кВ',
      customerId: customer,
      warehouseId: objWarehouse,
      status: 'active',
      startDate: start,
    });

    const est = await mk(owner, `/objects/${obj.id}/estimates`, { name: 'Основная смета' });
    const cableItemId = randomUUID();
    const wireItemId = randomUUID();
    const put = await owner.put(`/estimates/${est.id}/items`, {
      sections: [],
      items: [
        { id: cableItemId, kind: 'material', name: 'Кабель ВВГ', productId: cable, unitCode: '006', qty: '300', price: '120', costPrice: '90' },
        { id: wireItemId, kind: 'material', name: 'Провод ПВС', productId: wire, unitCode: '006', qty: '150', price: '60', costPrice: '40' },
      ],
    });
    expect(put.status).toBe(200);
    await mk(owner, `/estimates/${est.id}/approve`);

    // Для кабеля создаём недельный план на 100 м; для провода плана нет — он пойдёт из сметы
    await mk(owner, `/objects/${obj.id}/work-plan`, {
      planDate: start,
      planEndDate: end,
      kind: 'material',
      productId: cable,
      plannedQty: '100',
    });

    // С includeObjects=0 спроса от объекта нет
    const withoutObj = await owner.get(`/production/needs/calculate?step=week&periods=2&from=${start}&byWarehouse=true&warehouseId=${objWarehouse}&includeObjects=0`);
    expect(withoutObj.status).toBe(200);
    expect(withoutObj.body.rows.find((r: any) => r.productId === cable)).toBeUndefined();

    // С includeObjects=1 видим дефицит по кабелю (100 из недельного плана, без дубля из сметы) и по проводу (150 из сметы)
    const calc = await owner.get(`/production/needs/calculate?step=week&periods=2&from=${start}&byWarehouse=true&warehouseId=${objWarehouse}&includeObjects=1`);
    expect(calc.status).toBe(200);

    const cableRow = calc.body.rows.find((r: any) => r.productId === cable && r.warehouseId === objWarehouse);
    expect(cableRow).toBeTruthy();
    expect(cableRow.recommendation).toBe('100.000');
    expect(cableRow.objectId).toBe(obj.id);
    expect(cableRow.objectNumber).toBe(obj.number);
    expect(cableRow.demand).toHaveLength(1);
    expect(cableRow.demand[0]).toMatchObject({
      source: 'object_plan',
      qty: '100.000',
      objectId: obj.id,
      objectNumber: obj.number,
    });

    const wireRow = calc.body.rows.find((r: any) => r.productId === wire && r.warehouseId === objWarehouse);
    expect(wireRow).toBeTruthy();
    expect(wireRow.recommendation).toBe('150.000');
    expect(wireRow.objectId).toBe(obj.id);
    expect(wireRow.demand[0]).toMatchObject({
      source: 'object_estimate',
      qty: '150.000',
      objectId: obj.id,
    });

    // Создаём заказ поставщику из потребности с objectId — документ привязывается к объекту
    const orderRes = await owner.post('/production/needs/orders', {
      replenishment: 'purchase',
      lines: [
        {
          productId: cable,
          warehouseId: objWarehouse,
          qty: cableRow.recommendation,
          date: cableRow.dueDate ?? start,
          objectId: cableRow.objectId,
          supplierId: cableRow.supplierId,
        },
      ],
    });
    expect(orderRes.status).toBe(201);
    expect(orderRes.body.orders).toHaveLength(1);
    const createdOrderId = orderRes.body.orders[0].id;

    const doc = await owner.get(`/documents/${createdOrderId}`);
    expect(doc.status).toBe(200);
    expect(doc.body.type).toBe('supplier_order');
    expect(doc.body.objectId).toBe(obj.id);
    expect(doc.body.warehouseId).toBe(objWarehouse);
  });
});
