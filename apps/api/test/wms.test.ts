/* Адресное хранение WMS (задача 1218): зоны, стеллажи, генератор ячеек, расширенные остатки,
   правила размещения и suggestPutaway (empty_first / consolidate / вес), ABC/XYZ-анализ, права, RLS и лицензирование. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { setOperator } from '@erp/db';
import { addMember, admin, Client, sql, uniq } from './helpers';

const owner = new Client();
let adminUser: Client;
let memberUser: Client;
let guestUser: Client;
const otherTenant = new Client();

let warehouseId: string;
let supplierId: string;
let customerId: string;
let categoryId: string;
let zonePickId: string;
let zoneStorId: string;
let rackAId: string;
let rackBId: string;
let pickBins: { id: string; code: string }[] = [];
let storBins: { id: string; code: string }[] = [];
let prodA: string;
let prodB: string;
let prodC: string;

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

async function create(c: Client, path: string, body: Record<string, unknown>) {
  const res = await c.post(path, body);
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(201);
  return res.body;
}

beforeAll(async () => {
  await owner.signup({ workspaceName: 'WMS Test WS' });
  adminUser = await addMember(owner, 'admin');
  memberUser = await addMember(owner, 'member');
  guestUser = await addMember(owner, 'guest');
  await otherTenant.signup({ workspaceName: 'WMS Other WS' });

  warehouseId = (await owner.get('/warehouses')).body.items[0].id;
  await owner.patch(`/warehouses/${warehouseId}`, { useBins: true });
  supplierId = (await create(owner, '/companies', { name: 'Поставщик WMS' })).id;
  customerId = (await create(owner, '/companies', { name: 'Покупатель WMS' })).id;
  categoryId = (await create(owner, '/product-categories', { name: 'Электроника' })).id;

  prodA = (await create(owner, '/products', { name: 'Товар А быстрый', sku: 'SKU-A', unitCode: '796', categoryId, weightKg: '2.000' })).id;
  prodB = (await create(owner, '/products', { name: 'Товар Б средний', sku: 'SKU-B', unitCode: '796', weightKg: '10.000' })).id;
  prodC = (await create(owner, '/products', { name: 'Товар В редкий', sku: 'SKU-C', unitCode: '796', weightKg: '30.000' })).id;
});

describe('WMS zones, racks and bin generator', () => {
  test('creates zones, racks and generates bins with structural fields and weight limits', async () => {
    const zPick = await create(adminUser, '/wms/zones', { warehouseId, code: 'PICK', name: 'Зона отбора', kind: 'picking', priority: 10 });
    const zStor = await create(adminUser, '/wms/zones', { warehouseId, code: 'STOR', name: 'Зона хранения', kind: 'storage', priority: 50 });
    zonePickId = zPick.id;
    zoneStorId = zStor.id;

    // дубль кода зоны (case-insensitive)
    const dup = await adminUser.post('/wms/zones', { warehouseId, code: 'pick', name: 'Дубль', kind: 'picking' });
    expect(dup.status).toBe(409);

    const rA = await create(adminUser, '/wms/racks', { warehouseId, zoneId: zonePickId, code: 'P1', name: 'Стеллаж отбора 1', aisle: 'A1', levels: 2, cellsPerLevel: 2, sortOrder: 1 });
    const rB = await create(adminUser, '/wms/racks', { warehouseId, zoneId: zoneStorId, code: 'S1', name: 'Стеллаж хранения 1', aisle: 'B1', levels: 2, cellsPerLevel: 2, sortOrder: 2 });
    rackAId = rA.id;
    rackBId = rB.id;

    const genA = await create(adminUser, `/wms/racks/${rackAId}/generate-bins`, {
      rackId: rackAId, levels: 2, cellsPerLevel: 2, binType: 'cell', maxWeightKg: '50.000',
    });
    expect(genA.created).toBe(4);
    expect(genA.skipped).toBe(0);
    pickBins = genA.items;
    expect(pickBins.map(b => b.code)).toEqual(['P1-L01-C01', 'P1-L01-C02', 'P1-L02-C01', 'P1-L02-C02']);
    expect(pickBins[0]).toMatchObject({ zoneId: zonePickId, rackId: rackAId, zone: 'PICK', rack: 'P1', shelf: 'L01', cell: 'C01', binType: 'cell', maxWeightKg: '50.000' });

    // повторная генерация с большим числом ярусов пропускает существующие
    const genA2 = await create(adminUser, `/wms/racks/${rackAId}/generate-bins`, {
      rackId: rackAId, levels: 2, cellsPerLevel: 3, binType: 'cell', maxWeightKg: '50.000',
    });
    expect(genA2.created).toBe(2);
    expect(genA2.skipped).toBe(4);
    pickBins = [...pickBins, ...genA2.items];

    const genB = await create(adminUser, `/wms/racks/${rackBId}/generate-bins`, {
      rackId: rackBId, levels: 1, cellsPerLevel: 3, binType: 'pallet', maxWeightKg: '100.000',
    });
    expect(genB.created).toBe(3);
    storBins = genB.items;

    const zonesList = await guestUser.get(`/wms/zones?warehouseId=${warehouseId}`);
    expect(zonesList.status).toBe(200);
    expect(zonesList.body.items.find((z: any) => z.id === zonePickId).binCount).toBe(6);
  });
});

describe('WMS stock balances, ABC/XYZ analysis and putaway rules', () => {
  test('computes ABC/XYZ from outgoing stock_moves, applies classes, filters balances and prevents deleting non-empty zone/rack', async () => {
    // Поступление в ячейку хранения S1-L01-C01 и отборную P1-L01-C01
    const rec = await create(owner, '/documents', {
      type: 'receipt',
      warehouseId,
      counterpartyId: supplierId,
      date: daysAgo(85),
      lines: [
        { productId: prodA, qty: 100, price: 100, binId: pickBins[0]!.id }, // 200 кг -> но проверим вес: 100 * 2 кг, а лимит 50 -> оставим в pickBins 10 шт = 20 кг!
        { productId: prodB, qty: 20, price: 50, binId: storBins[0]!.id },
        { productId: prodC, qty: 5, price: 10, binId: storBins[1]!.id },
      ],
    });
    expect((await owner.post(`/documents/${rec.id}/post`)).status).toBe(200);

    // Запрет удаления/деактивации непустых зон и стеллажей
    expect((await adminUser.del(`/wms/zones/${zonePickId}`)).status).toBe(422);
    expect((await adminUser.patch(`/wms/zones/${zonePickId}`, { active: false })).body.error.code).toBe('warehouse_bin_not_empty');
    expect((await adminUser.del(`/wms/racks/${rackAId}`)).status).toBe(422);

    // Расходы для ABC/XYZ по 3 месяцам:
    // prodA: ровный расход в 3 месяцах -> A (высокая сумма 90*100=9000) и X (CV=0)
    for (const d of [75, 45, 15]) {
      const r = await create(owner, '/documents', {
        type: 'realization',
        warehouseId,
        counterpartyId: customerId,
        date: daysAgo(d),
        lines: [{ productId: prodA, qty: 30, price: 150, binId: pickBins[0]!.id }],
      });
      expect((await owner.post(`/documents/${r.id}/post`)).status).toBe(200);
    }
    // prodB: 2, 4, 6 -> разный расход -> B/C и Z
    for (const [d, q] of [[75, 2], [45, 4], [15, 6]] as const) {
      const r = await create(owner, '/documents', {
        type: 'realization',
        warehouseId,
        counterpartyId: customerId,
        date: daysAgo(d),
        lines: [{ productId: prodB, qty: q, price: 80, binId: storBins[0]!.id }],
      });
      expect((await owner.post(`/documents/${r.id}/post`)).status).toBe(200);
    }
    // prodC: 1 расход за период -> C и Z
    const rC = await create(owner, '/documents', {
      type: 'realization',
      warehouseId,
      counterpartyId: customerId,
      date: daysAgo(10),
      lines: [{ productId: prodC, qty: 1, price: 20, binId: storBins[1]!.id }],
    });
    expect((await owner.post(`/documents/${rC.id}/post`)).status).toBe(200);

    // Расчёт и сохранение ABC/XYZ
    const calc = await owner.get(`/wms/abc-xyz?warehouseId=${warehouseId}&days=90&basis=amount`);
    expect(calc.status).toBe(200);
    const byProd = Object.fromEntries(calc.body.items.map((i: any) => [i.productId, i]));
    expect(byProd[prodA]!.abcClass).toBe('A');
    expect(byProd[prodA]!.xyzClass).toBe('X');
    expect(byProd[prodA]!.recommendedZoneKind).toBe('picking');
    expect(byProd[prodC]!.abcClass).toBe('C');
    expect(byProd[prodC]!.xyzClass).toBe('Z');
    expect(byProd[prodC]!.recommendedZoneKind).toBe('bulk'); // weightKg = 30 >= 25

    const applied = await adminUser.post('/wms/abc-xyz/apply', { warehouseId, days: 90, basis: 'amount' });
    expect(applied.status).toBe(200);
    expect(applied.body.savedCount).toBe(3);

    // Расширенные остатки по ячейкам: фильтры по зоне, ABC/XYZ, загрузка %
    const balAll = await guestUser.get(`/wms/balances?warehouseId=${warehouseId}&zoneId=${zonePickId}&abcClass=A&xyzClass=X`);
    expect(balAll.status).toBe(200);
    expect(balAll.body.items.length).toBe(1);
    expect(balAll.body.items[0]).toMatchObject({
      binId: pickBins[0]!.id,
      productId: prodA,
      qty: '10.000',
      itemWeightKg: '20.000',
      binWeightKg: '20.000',
      maxWeightKg: '50.000',
      loadPct: '40.00',
      abcClass: 'A',
      xyzClass: 'X',
    });
  });

  test('putaway rules and suggestPutaway handle priority, empty_first, consolidate and maxWeightKg', async () => {
    // 1. Правило для ABC=A, XYZ=X → зона PICK, стратегия consolidate (должно выбрать pickBins[0], где уже лежит prodA, если влезает по весу!)
    await create(adminUser, '/wms/putaway-rules', {
      warehouseId,
      name: 'AX в отбор (объединение)',
      priority: 50,
      abcClass: 'A',
      xyzClass: 'X',
      targetZoneId: zonePickId,
      strategy: 'consolidate',
    });
    // 2. Правило для категории Электроника → зона STOR, стратегия empty_first (должно выбрать пустую storBins[2], т.к. storBins[0] и [1] заняты)
    await create(adminUser, '/wms/putaway-rules', {
      warehouseId,
      name: 'Категория Электроника в хранение (пустые)',
      priority: 100,
      categoryId,
      targetZoneId: zoneStorId,
      strategy: 'empty_first',
    });

    // Подбор для prodA (qty 5 * 2kg = 10kg): в pickBins[0] уже 20kg из 50kg → влезает, стратегия consolidate выбирает pickBins[0]
    const sugConsolidate = await memberUser.post('/wms/putaway/suggest', {
      warehouseId,
      items: [{ productId: prodA, qty: '5' }],
    });
    expect(sugConsolidate.status).toBe(200);
    expect(sugConsolidate.body.items[0]).toMatchObject({
      recommendedBinId: pickBins[0]!.id,
      ruleName: 'AX в отбор (объединение)',
      zoneName: 'Зона отбора',
      strategy: 'consolidate',
    });

    // Подбор для prodA (qty 20 * 2kg = 40kg): в pickBins[0] уже 20kg -> 20+40 = 60 > 50kg! Выберет следующую пустую ячейку в PICK (pickBins[1])
    const sugWeightSkip = await memberUser.post('/wms/putaway/suggest', {
      warehouseId,
      items: [{ productId: prodA, qty: '20' }],
    });
    expect(sugWeightSkip.status).toBe(200);
    expect(sugWeightSkip.body.items[0].recommendedBinId).toBe(pickBins[1]!.id);

    // Если товар весит 60кг (> 50kg у всех ячеек PICK), правило AX в PICK не даст подходящих ячеек, и сработает следующее по приоритету правило (категория Электроника -> STOR, где лимит 100kg и пустая storBins[2])!
    const sugFallbackToCat = await memberUser.post('/wms/putaway/suggest', {
      warehouseId,
      items: [{ productId: prodA, qty: '30' }], // 30 * 2 = 60 кг
    });
    expect(sugFallbackToCat.status).toBe(200);
    expect(sugFallbackToCat.body.items[0]).toMatchObject({
      recommendedBinId: storBins[2]!.id,
      ruleName: 'Категория Электроника в хранение (пустые)',
      zoneName: 'Зона хранения',
      strategy: 'empty_first',
    });

    // Специфическое правило на конкретный товар (при равном приоритете или более высоком) побеждает остальные
    const ruleProd = await create(adminUser, '/wms/putaway-rules', {
      warehouseId,
      name: 'Товар А строго в P1-L02-C01',
      priority: 10,
      productId: prodA,
      targetBinId: pickBins[2]!.id,
      strategy: 'empty_first',
    });
    const sugProd = await memberUser.post('/wms/putaway/suggest', {
      warehouseId,
      items: [{ productId: prodA, qty: '2' }],
    });
    expect(sugProd.body.items[0].recommendedBinId).toBe(pickBins[2]!.id);
    expect(sugProd.body.items[0].ruleName).toBe('Товар А строго в P1-L02-C01');

    // Удаление правила возвращает прежнюю логику
    expect((await adminUser.del(`/wms/putaway-rules/${ruleProd.id}`)).status).toBe(200);
  });
});

describe('WMS permissions, RLS isolation and licensing', () => {
  test('enforces admin/member/guest role boundaries and masks amounts for non-admins', async () => {
    expect((await guestUser.get(`/wms/zones?warehouseId=${warehouseId}`)).status).toBe(200);
    expect((await guestUser.post('/wms/zones', { warehouseId, code: 'G1', name: 'Guest', kind: 'storage' })).status).toBe(403);
    expect((await guestUser.post('/wms/putaway/suggest', { warehouseId, items: [{ productId: prodA, qty: '1' }] })).status).toBe(403);

    expect((await memberUser.post('/wms/zones', { warehouseId, code: 'M1', name: 'Member', kind: 'storage' })).status).toBe(403);
    expect((await memberUser.post('/wms/racks', { warehouseId, code: 'M1', name: 'Member' })).status).toBe(403);
    expect((await memberUser.post('/wms/abc-xyz/apply', { warehouseId, days: 90, basis: 'amount' })).status).toBe(403);
    expect((await memberUser.post('/wms/putaway/suggest', { warehouseId, items: [{ productId: prodA, qty: '1' }] })).status).toBe(200);

    const memberAbc = await memberUser.get(`/wms/abc-xyz?warehouseId=${warehouseId}&days=90&basis=amount`);
    expect(memberAbc.status).toBe(200);
    expect(memberAbc.body.costVisible).toBe(false);
    expect(memberAbc.body.items[0].demandAmount).toBeNull();
  });

  test('isolates WMS data across tenants (RLS)', async () => {
    expect((await otherTenant.get('/wms/zones')).body.items).toEqual([]);
    expect((await otherTenant.get('/wms/racks')).body.items).toEqual([]);
    expect((await otherTenant.get('/wms/balances')).body.items).toEqual([]);
    expect((await otherTenant.get('/wms/putaway-rules')).body.items).toEqual([]);
    expect((await otherTenant.patch(`/wms/zones/${zonePickId}`, { name: 'Hacked' })).status).toBe(404);
    expect((await otherTenant.del(`/wms/racks/${rackAId}`)).status).toBe(404);
  });

  test('returns 403 module_disabled when wms module is off', async () => {
    const op = new Client();
    await op.signup({ email: `op-wms-${uniq()}@test.dev` });
    await setOperator(sql, op.user!.email, true);
    const tenant = new Client();
    await tenant.signup({ workspaceName: 'No WMS WS' });

    const plan = await op.post('/admin/plans', { name: `Trade only ${uniq()}`, modules: ['trade'] });
    expect(plan.status).toBe(201);
    const setLic = await op.put(`/admin/tenants/${tenant.workspaceId}/license`, { planId: plan.body.id, planExpiresAt: null, grants: [] });
    expect(setLic.status).toBe(200);

    const res = await tenant.get('/wms/zones');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('module_disabled');

    // После выдачи доп. модуля wms — 200
    const grantLic = await op.put(`/admin/tenants/${tenant.workspaceId}/license`, {
      planId: plan.body.id,
      planExpiresAt: null,
      grants: [{ module: 'wms', expiresAt: null }],
    });
    expect(grantLic.status).toBe(200);
    expect((await tenant.get('/wms/zones')).status).toBe(200);
  });
});
