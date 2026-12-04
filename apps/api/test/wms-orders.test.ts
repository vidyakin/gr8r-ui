/* Ордерная схема WMS (задача 1219): приходные и расходные ордера отдельно от учётных документов,
   задания (приёмка/размещение/отбор/упаковка), волновой отбор (by_order / batch / zone), права, RLS и лицензирование. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { setOperator } from '@erp/db';
import { addMember, Client, sql, uniq } from './helpers';

const owner = new Client();
let memberUser: Client;
let memberId: string;
let guestUser: Client;
const otherTenant = new Client();

let warehouseId: string;
let supplierId: string;
let customerId: string;
let zoneRecId: string;
let zonePickId: string;
let zoneStorId: string;
let zoneShipId: string;
let recBinId: string;
let pickBin1Id: string;
let pickBin2Id: string;
let storBinId: string;
let shipBinId: string;
let prodA: string;
let prodB: string;
let serviceProd: string;

async function create(c: Client, path: string, body: Record<string, unknown>) {
  const res = await c.post(path, body);
  expect(res.status, `${path}: ${JSON.stringify(res.body)}`).toBe(201);
  return res.body;
}

beforeAll(async () => {
  await owner.signup({ workspaceName: 'WMS Orders Test WS' });
  memberUser = await addMember(owner, 'member');
  const mems = await owner.get('/members');
  memberId = mems.body.items.find((m: any) => m.userId === memberUser.user!.id || m.email === memberUser.user!.email).id;
  guestUser = await addMember(owner, 'guest');
  await otherTenant.signup({ workspaceName: 'WMS Orders Other WS' });

  warehouseId = (await owner.get('/warehouses')).body.items[0].id;
  await owner.patch(`/warehouses/${warehouseId}`, { useBins: true });
  supplierId = (await create(owner, '/companies', { name: 'Поставщик Ордера' })).id;
  customerId = (await create(owner, '/companies', { name: 'Покупатель Ордера' })).id;

  prodA = (await create(owner, '/products', { name: 'Товар Ордер А', sku: 'ORD-A', unitCode: '796', purchasePrice: '50', price: '100', weightKg: '1.000' })).id;
  prodB = (await create(owner, '/products', { name: 'Товар Ордер Б', sku: 'ORD-B', unitCode: '796', purchasePrice: '30', price: '60', weightKg: '2.000' })).id;
  serviceProd = (await create(owner, '/products', { name: 'Доставка', kind: 'service', unitCode: '796', price: '500' })).id;

  zoneRecId = (await create(owner, '/wms/zones', { warehouseId, code: 'REC', name: 'Приёмка', kind: 'receiving', priority: 10 })).id;
  zonePickId = (await create(owner, '/wms/zones', { warehouseId, code: 'PICK', name: 'Отбор', kind: 'picking', priority: 20 })).id;
  zoneStorId = (await create(owner, '/wms/zones', { warehouseId, code: 'STOR', name: 'Хранение', kind: 'storage', priority: 50 })).id;
  zoneShipId = (await create(owner, '/wms/zones', { warehouseId, code: 'SHIP', name: 'Отгрузка', kind: 'shipping', priority: 90 })).id;

  recBinId = (await create(owner, `/warehouses/${warehouseId}/bins`, { code: 'REC-01', name: 'Зона приёмки 1', zoneId: zoneRecId, binType: 'dock' })).id;
  pickBin1Id = (await create(owner, `/warehouses/${warehouseId}/bins`, { code: 'PICK-01', name: 'Отбор 1', zoneId: zonePickId, binType: 'cell', sortOrder: 1 })).id;
  pickBin2Id = (await create(owner, `/warehouses/${warehouseId}/bins`, { code: 'PICK-02', name: 'Отбор 2', zoneId: zonePickId, binType: 'cell', sortOrder: 2 })).id;
  storBinId = (await create(owner, `/warehouses/${warehouseId}/bins`, { code: 'STOR-01', name: 'Хранение 1', zoneId: zoneStorId, binType: 'pallet', sortOrder: 1 })).id;
  shipBinId = (await create(owner, `/warehouses/${warehouseId}/bins`, { code: 'SHIP-01', name: 'Отгрузка 1', zoneId: zoneShipId, binType: 'dock' })).id;

  await create(owner, '/wms/putaway-rules', {
    warehouseId,
    name: 'Товар А в PICK',
    priority: 10,
    productId: prodA,
    targetZoneId: zonePickId,
    strategy: 'empty_first',
  });

  // Оприходуем начальные остатки в ячейки для отбора
  const rec = await create(owner, '/documents', {
    type: 'receipt',
    warehouseId,
    counterpartyId: supplierId,
    lines: [
      { productId: prodA, qty: 20, price: 50, binId: pickBin1Id },
      { productId: prodB, qty: 15, price: 30, binId: storBinId },
    ],
  });
  expect((await owner.post(`/documents/${rec.id}/post`)).status).toBe(200);
});

describe('WMS inbound & outbound orders lifecycle', () => {
  let standaloneInboundId: string;

  test('runs standalone inbound order (receive -> putaway) and creates accounting document draft', async () => {
    const order = await create(memberUser, '/wms/orders', {
      warehouseId,
      kind: 'inbound',
      priority: 50,
      note: 'Автопоставка без УД',
      lines: [{ productId: prodA, plannedQty: '10', batchNumber: 'BATCH-01' }],
    });
    standaloneInboundId = order.id;
    expect(order.number).toBe('WO-IN-0001');
    expect(order.status).toBe('draft');
    expect(order.documentId).toBeNull();

    const gen = await memberUser.post(`/wms/orders/${order.id}/generate-tasks`);
    expect(gen.status).toBe(201);
    expect(gen.body.items.length).toBe(2);

    const receiveTask = gen.body.items.find((t: any) => t.kind === 'receive');
    const putawayTask = gen.body.items.find((t: any) => t.kind === 'putaway');
    expect(receiveTask.toBinId).toBe(recBinId);
    expect(putawayTask.fromBinId).toBe(recBinId);
    // Правило empty_first пропускает занятую PICK-01 и предлагает PICK-02
    expect(putawayTask.toBinId).toBe(pickBin2Id);

    // Назначение задания сотруднику создаёт уведомление
    const assign = await owner.post(`/wms/tasks/${receiveTask.id}/assign`, { assigneeId: memberId });
    expect(assign.status).toBe(200);
    expect(assign.body.status).toBe('assigned');
    const notifs = await memberUser.get('/notifications');
    expect(notifs.body.items.some((n: any) => n.type === 'assign' && n.text.includes('receive'))).toBe(true);

    expect((await memberUser.post(`/wms/tasks/${receiveTask.id}/start`)).status).toBe(200);
    expect((await memberUser.post(`/wms/tasks/${receiveTask.id}/complete`, { factQty: '9' })).status).toBe(200);
    expect((await memberUser.post(`/wms/tasks/${putawayTask.id}/complete`, { factQty: '9', toBinId: pickBin2Id })).status).toBe(200);

    const after = await memberUser.get(`/wms/orders/${order.id}`);
    expect(after.status).toBe(200);
    expect(after.body.status).toBe('completed');
    expect(after.body.lines[0].factQty).toBe('9.000');
    expect(after.body.lines[0].binId).toBe(pickBin2Id);

    // Создание учётного документа (черновик Поступления) из выполненного ордера
    const docRes = await memberUser.post(`/wms/orders/${order.id}/create-document`, { type: 'receipt', counterpartyId: supplierId });
    expect(docRes.status).toBe(201);
    expect(docRes.body.documentId).toBeTruthy();
    expect(docRes.body.order.documentId).toBe(docRes.body.documentId);

    const doc = await memberUser.get(`/documents/${docRes.body.documentId}`);
    expect(doc.status).toBe(200);
    expect(doc.body.type).toBe('receipt');
    expect(doc.body.lines[0].qty).toBe('9.000');
    expect(doc.body.lines[0].binId).toBe(pickBin2Id);

    // Повторное создание документа запрещено
    const dupDoc = await memberUser.post(`/wms/orders/${order.id}/create-document`, {});
    expect(dupDoc.status).toBe(409);
    expect(dupDoc.body.error.code).toBe('wms_order_already_has_document');
  });

  test('creates outbound order from customer_order skipping services, supports update and cancel', async () => {
    const co = await create(owner, '/documents', {
      type: 'customer_order',
      warehouseId,
      counterpartyId: customerId,
      lines: [
        { productId: prodA, qty: 4, price: 100 },
        { productId: serviceProd, qty: 1, price: 500 },
      ],
    });
    const ord = await create(memberUser, '/wms/orders/from-document', {
      documentId: co.id,
      autoGenerateTasks: false,
    });
    expect(ord.kind).toBe('outbound');
    expect(ord.documentId).toBe(co.id);
    expect(ord.lines.length).toBe(1);
    expect(ord.lines[0].productId).toBe(prodA);
    expect(ord.lines[0].plannedQty).toBe('4.000');

    // Обновление черновика и отмена
    const upd = await memberUser.patch(`/wms/orders/${ord.id}`, { note: 'Срочный отбор', priority: 10 });
    expect(upd.status).toBe(200);
    expect(upd.body.note).toBe('Срочный отбор');

    const cancelled = await memberUser.post(`/wms/orders/${ord.id}/cancel`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');

    const editCancelled = await memberUser.patch(`/wms/orders/${ord.id}`, { note: 'No' });
    expect(editCancelled.status).toBe(409);
    expect(standaloneInboundId).toBeTruthy();
  });
});

describe('WMS wave picking (batch and zone) and standalone tasks', () => {
  test('executes batch wave picking across multiple outbound orders', async () => {
    const o1 = await create(memberUser, '/wms/orders', {
      warehouseId,
      kind: 'outbound',
      lines: [
        { productId: prodA, plannedQty: '5' },
        { productId: prodB, plannedQty: '3' },
      ],
    });
    const o2 = await create(memberUser, '/wms/orders', {
      warehouseId,
      kind: 'outbound',
      lines: [{ productId: prodA, plannedQty: '4' }],
    });
    const inOrd = await create(memberUser, '/wms/orders', {
      warehouseId,
      kind: 'inbound',
      lines: [{ productId: prodA, plannedQty: '1' }],
    });

    // Приходный ордер нельзя включить в волну
    const badWave = await memberUser.post('/wms/waves', {
      warehouseId,
      strategy: 'batch',
      orderIds: [inOrd.id],
    });
    expect(badWave.status).toBe(422);
    expect(badWave.body.error.code).toBe('wms_wave_outbound_only');

    const wave = await create(memberUser, '/wms/waves', {
      warehouseId,
      name: 'Утренняя волна',
      strategy: 'batch',
      orderIds: [o1.id, o2.id],
    });
    expect(wave.status).toBe('draft');
    expect(wave.orders.length).toBe(2);

    const rel = await memberUser.post(`/wms/waves/${wave.id}/release`);
    expect(rel.status).toBe(200);
    expect(rel.body.status).toBe('released');

    const picks = rel.body.tasks.filter((t: any) => t.kind === 'pick');
    const packs = rel.body.tasks.filter((t: any) => t.kind === 'pack');
    // Batch объединяет 5 + 4 = 9 по prodA из pickBin1Id и 3 по prodB из storBinId
    expect(picks.length).toBe(2);
    const pickA = picks.find((t: any) => t.productId === prodA);
    expect(pickA.plannedQty).toBe('9.000');
    expect(pickA.fromBinId).toBe(pickBin1Id);
    expect(pickA.toBinId).toBe(shipBinId);
    expect(packs.length).toBe(3);

    // Нельзя завершить волну с открытыми заданиями
    const earlyComplete = await memberUser.post(`/wms/waves/${wave.id}/complete`);
    expect(earlyComplete.status).toBe(409);

    for (const task of [...picks, ...packs]) {
      expect((await memberUser.post(`/wms/tasks/${task.id}/complete`, {})).status).toBe(200);
    }

    const doneWave = await memberUser.get(`/wms/waves/${wave.id}`);
    expect(doneWave.body.status).toBe('completed');
    const doneO1 = await memberUser.get(`/wms/orders/${o1.id}`);
    const doneO2 = await memberUser.get(`/wms/orders/${o2.id}`);
    expect(doneO1.body.status).toBe('completed');
    expect(doneO2.body.status).toBe('completed');
  });

  test('cancelling released wave returns orders to draft and supports zone wave + manual task', async () => {
    const o3 = await create(memberUser, '/wms/orders', {
      warehouseId,
      kind: 'outbound',
      lines: [{ productId: prodB, plannedQty: '2' }],
    });
    const wCancel = await create(memberUser, '/wms/waves', {
      warehouseId,
      strategy: 'zone',
      orderIds: [o3.id],
    });
    expect((await memberUser.post(`/wms/waves/${wCancel.id}/release`)).status).toBe(200);
    expect((await memberUser.post(`/wms/waves/${wCancel.id}/cancel`)).status).toBe(200);

    // Ордер вернулся в draft и отвязался от волны
    const o3After = await memberUser.get(`/wms/orders/${o3.id}`);
    expect(o3After.body.status).toBe('draft');
    expect(o3After.body.waveId).toBeNull();

    // Ручное задание вне ордера
    const manualTask = await create(memberUser, '/wms/tasks', {
      warehouseId,
      kind: 'putaway',
      productId: prodB,
      plannedQty: '1',
      fromBinId: storBinId,
      toBinId: pickBin2Id,
    });
    expect((await memberUser.post(`/wms/tasks/${manualTask.id}/complete`, { factQty: '1' })).status).toBe(200);
  });
});

describe('WMS orders permissions, RLS and licensing', () => {
  test('enforces guest read-only and tenant RLS isolation', async () => {
    const list = await guestUser.get(`/wms/orders?warehouseId=${warehouseId}`);
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThan(0);

    expect((await guestUser.post('/wms/orders', { warehouseId, kind: 'inbound', lines: [{ productId: prodA, plannedQty: '1' }] })).status).toBe(403);
    expect((await guestUser.post('/wms/waves', { warehouseId, orderIds: [] })).status).toBe(403);
    expect((await guestUser.post('/wms/tasks', { warehouseId, kind: 'pick', productId: prodA, plannedQty: '1' })).status).toBe(403);

    expect((await otherTenant.get('/wms/orders')).body.items).toEqual([]);
    expect((await otherTenant.get('/wms/tasks')).body.items).toEqual([]);
    expect((await otherTenant.get('/wms/waves')).body.items).toEqual([]);
    const foreignOrderId = list.body.items[0].id;
    expect((await otherTenant.get(`/wms/orders/${foreignOrderId}`)).status).toBe(404);
  });

  test('blocks /wms/orders when wms module is disabled', async () => {
    const op = new Client();
    await op.signup({ email: `op-wms-ord-${uniq()}@test.dev` });
    await setOperator(sql, op.user!.email, true);
    const tenant = new Client();
    await tenant.signup({ workspaceName: 'No WMS Ord WS' });

    const plan = await op.post('/admin/plans', { name: `Trade only ord ${uniq()}`, modules: ['trade'] });
    await op.put(`/admin/tenants/${tenant.workspaceId}/license`, { planId: plan.body.id, planExpiresAt: null, grants: [] });

    const res = await tenant.get('/wms/orders');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('module_disabled');
  });
});
