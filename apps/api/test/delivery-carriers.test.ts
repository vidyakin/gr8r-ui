/* Интеграционные тесты ТК и перевозчиков (задача 1215):
   секреты (без утечки и резервирование carrier.* в /secrets), quote, ПВЗ, создание отправления и обновление доставки,
   этикетка, трекинг + фоновая задача воркера, сверка счетов (matched/mismatch/unmatched), права, RLS и лицензирование. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { carrierRuntime, setOperator } from '@erp/db';
import type { Fetcher, HttpReply } from '@erp/shared';
import { processJobsOnce, defaultOptions } from '../../worker/src/worker';
import { runCarrierSyncOnce } from '../../worker/src/delivery-carriers';
import { addMember, admin, Client, ddl, sql } from './helpers';

const KEY = 'b'.repeat(64);
let prevKey: string | undefined;
let prevFetch: Fetcher | null = null;

let owner: Client;
let member: Client;
let guest: Client;
let courier: Client;
let other: Client;
let ws: string;
let wh: string;
let customer: string;
let goods: string;
let svc: string;
let cdekMethodId: string;
let orderId: string;
let deliveryId: string;

const okJson = (json: unknown, status = 200): HttpReply => ({ status, json, text: JSON.stringify(json) });

beforeAll(async () => {
  prevKey = process.env.SECRETS_KEY;
  process.env.SECRETS_KEY = KEY;
  prevFetch = carrierRuntime.fetch;

  owner = new Client();
  await owner.signup({ workspaceName: 'ТК Основной' });
  ws = owner.workspaceId!;
  member = await addMember(owner, 'member');
  guest = await addMember(owner, 'guest');
  courier = await addMember(owner, 'member');
  other = new Client();
  await other.signup({ workspaceName: 'ТК Чужой' });

  const people = (await owner.get('/members')).body.items as any[];
  const courierMemberId = people.find(m => m.email === courier.user!.email).id;
  const pos = (await owner.post('/positions', { name: 'Курьер', functions: ['courier'] })).body;
  await owner.put(`/positions/by-member/${courierMemberId}`, { positionIds: [pos.id] });

  wh = (await owner.get('/warehouses')).body.items[0].id;
  customer = (await owner.post('/companies', { name: 'ООО «Покупатель ТК»', actualAddress: 'Казань, ул. Баумана, 10' })).body.id;
  await owner.post('/contacts', { name: 'Мария Сидорова', phone: '+7 917 000-00-01', companyId: customer });
  goods = (await owner.post('/products', { name: 'Товар ТК', kind: 'goods', unitCode: '796', price: 1000, vatRate: 'none', weightKg: 2 })).body.id;
  svc = (await owner.post('/products', { name: 'Услуга ТК', kind: 'service', unitCode: '876', price: 0, vatRate: 'none' })).body.id;

  const m = await owner.post('/delivery-methods', {
    name: 'СДЭК ПВЗ',
    kind: 'courier_service',
    productId: svc,
    carrierProvider: 'cdek',
    carrierTariffCode: '136',
    clientRate: { base: 300 },
    costRate: { base: 250 },
  });
  expect(m.status).toBe(201);
  cdekMethodId = m.body.id;

  const doc = await owner.post('/documents', { type: 'customer_order', counterpartyId: customer, warehouseId: wh, lines: [{ productId: goods, qty: 2, price: 1000 }] });
  orderId = doc.body.id;
  const del = await owner.put(`/deliveries/by-document/${orderId}`, { methodId: cdekMethodId });
  expect(del.status).toBe(200);
  deliveryId = del.body.id;
});

afterAll(() => {
  carrierRuntime.fetch = prevFetch;
  if (prevKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = prevKey;
});

describe('secrets & settings', () => {
  test('carrier.* prefix is reserved in /secrets', async () => {
    const res = await owner.put('/secrets/carrier.cdek.account', { value: 'hack' });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('secret_reserved');
  });

  test('admin saves carrier settings and credentials without leaking values', async () => {
    expect((await member.put('/deliveries/carriers/cdek/settings', { enabled: true })).status).toBe(403);
    const r = await owner.put('/deliveries/carriers/cdek/settings', {
      enabled: true,
      sandbox: true,
      senderCity: 'Москва',
      senderAddress: 'Москва, ул. Тверская, 1',
      defaultTariff: '136',
      credentials: { account: 'cdek-acc', secure_password: 'cdek-secret-value' },
    });
    expect(r.status).toBe(200);
    expect(r.body.configured).toBe(true);
    expect(JSON.stringify(r.body)).not.toContain('cdek-secret-value');
    expect(JSON.stringify(r.body)).not.toContain('cdek-acc');

    const list = await owner.get('/deliveries/carriers');
    expect(list.status).toBe(200);
    const cdek = list.body.items.find((x: any) => x.id === 'cdek');
    expect(cdek.configured).toBe(true);
    expect(cdek.secretFields.every((f: any) => f.configured)).toBe(true);
    // в /secrets ключи carrier.* не светятся
    const secList = await owner.get('/secrets');
    expect(secList.body.items.some((i: any) => i.key.startsWith('carrier.'))).toBe(false);
  });
});

describe('quote, pickup points, shipment, label, tracking, reconciliation', () => {
  test('quote and pickup points work via mocked fetcher; courier and guest restrictions apply', async () => {
    carrierRuntime.fetch = async call => {
      if (call.url.endsWith('/oauth/token')) return okJson({ access_token: 't1' });
      if (call.url.endsWith('/calculator/tarifflist')) {
        return okJson({ tariff_codes: [{ tariff_code: 136, tariff_name: 'СДЭК ПВЗ', delivery_mode: 4, delivery_sum: 420, period_min: 2, period_max: 3 }] });
      }
      if (call.url.includes('/deliverypoints')) {
        return okJson([{ code: 'KZN1', name: 'ПВЗ Центр', type: 'PVZ', work_time: '09-21', location: { city: 'Казань', address_full: 'Казань, Баумана, 10', latitude: 55.79, longitude: 49.11 } }]);
      }
      return okJson({}, 404);
    };

    expect((await courier.post('/deliveries/carriers/cdek/quote', { toAddress: 'Казань', weightKg: '4' })).status).toBe(403);
    expect((await guest.post('/deliveries/carriers/cdek/quote', { toAddress: 'Казань', weightKg: '4' })).status).toBe(403);

    const q = await member.post('/deliveries/carriers/cdek/quote', { toCity: 'Казань', toAddress: 'Казань, Баумана, 10', weightKg: '4' });
    expect(q.status).toBe(200);
    expect(q.body.items[0]).toMatchObject({ tariffCode: '136', price: '420.00', mode: 'pickup' });

    const pts = await member.post('/deliveries/carriers/cdek/pickup-points', { city: 'Казань' });
    expect(pts.status).toBe(200);
    expect(pts.body.items[0]).toMatchObject({ code: 'KZN1', name: 'ПВЗ Центр' });
  });

  test('create shipment updates delivery cost & shipment info, caches label, tracks status and worker sync', async () => {
    let trackPhase = 1;
    let labelCalls = 0;
    carrierRuntime.fetch = async call => {
      if (call.url.endsWith('/oauth/token')) return okJson({ access_token: 't2' });
      if (call.url.endsWith('/orders') && call.method === 'POST') {
        return okJson({ entity: { uuid: 'ext-1', cdek_number: 'TRK-1001', statuses: [{ code: 'READY_FOR_SHIPMENT_IN_SENDER_CITY' }], delivery_detail: { total_sum: 420 } } });
      }
      if (call.url.endsWith('/print/barcodes') && call.method === 'POST') {
        labelCalls++;
        return { status: 200, json: { dataBase64: Buffer.from('%PDF-1.4 label').toString('base64'), mime: 'application/pdf' }, text: '' };
      }
      if (call.url.endsWith('/orders/ext-1')) {
        const code = trackPhase === 1 ? 'IN_TRANSIT' : 'DELIVERED';
        return okJson({
          entity: {
            uuid: 'ext-1',
            cdek_number: 'TRK-1001',
            statuses: [{ code, name: code, date_time: '2026-11-30T15:00:00Z', city: 'Казань' }],
          },
        });
      }
      return okJson({}, 404);
    };

    const created = await member.post(`/deliveries/${deliveryId}/carrier/shipment`, {
      mode: 'pickup',
      pickupPointCode: 'KZN1',
      pickupPointAddress: 'Казань, Баумана, 10',
    });
    expect(created.status).toBe(201);
    expect(created.body.shipment).toMatchObject({ provider: 'cdek', externalId: 'ext-1', trackingNumber: 'TRK-1001', quotedPrice: '420.00' });
    expect(created.body.delivery.status).toBe('assigned');
    expect(created.body.delivery.ourCost).toBeNull(); // member не видит себестоимость
    expect((await owner.get(`/deliveries/${deliveryId}`)).body.ourCost).toBe('420.00');

    // повторное создание для той же доставки — 409
    expect((await member.post(`/deliveries/${deliveryId}/carrier/shipment`, {})).status).toBe(409);

    // этикетка: первый вызов идёт к ТК, второй — из кэша
    const lbl1 = await member.get(`/deliveries/${deliveryId}/carrier/label`);
    expect(lbl1.status).toBe(200);
    expect(lbl1.headers.get('content-type')).toContain('application/pdf');
    expect(new TextDecoder().decode(lbl1.bytes)).toContain('%PDF-1.4');
    const lbl2 = await member.get(`/deliveries/${deliveryId}/carrier/label`);
    expect(lbl2.status).toBe(200);
    expect(labelCalls).toBe(1);

    // ручной трекинг -> in_transit
    const tr1 = await member.post(`/deliveries/${deliveryId}/carrier/track`, {});
    expect(tr1.status).toBe(200);
    expect(tr1.body.delivery.status).toBe('in_transit');

    // фоновая синхронизация через воркер -> delivered
    trackPhase = 2;
    await admin`update delivery_shipments set last_synced_at = now() - interval '2 hours' where delivery_id = ${deliveryId}`;
    const queued = await runCarrierSyncOnce(sql);
    expect(queued).toBe(1);
    for (let i = 0; i < 10; i++) {
      const n = await processJobsOnce(sql, defaultOptions({ ddl, concurrency: 20 }));
      if (n === 0) break;
    }
    const afterWorker = await owner.get(`/deliveries/${deliveryId}`);
    expect(afterWorker.body.status).toBe('delivered');
    expect(afterWorker.body.shipment.carrierStatus).toBe('DELIVERED');
  });

  test('reconciliation computes matched, mismatch and unmatched; member is forbidden', async () => {
    expect((await member.get('/deliveries/carriers/reconciliations')).status).toBe(403);
    expect((await member.post('/deliveries/carriers/cdek/reconcile', { from: '2026-11-01', to: '2026-11-30', lines: [] })).status).toBe(403);

    const recMismatch = await owner.post('/deliveries/carriers/cdek/reconcile', {
      from: '2026-11-01',
      to: '2026-11-30',
      invoiceNumber: 'INV-1',
      lines: [
        { trackingNumber: 'TRK-1001', billedAmount: '450.00' },
        { trackingNumber: 'UNKNOWN-999', billedAmount: '120.00' },
      ],
    });
    expect(recMismatch.status, JSON.stringify(recMismatch.body)).toBe(200);
    expect(recMismatch.body.summary).toMatchObject({ total: 2, matched: 0, mismatch: 1, unmatched: 1, totalExpected: '420.00', totalBilled: '570.00', totalDiff: '150.00' });

    const recMatch = await owner.post('/deliveries/carriers/cdek/reconcile', {
      from: '2026-11-01',
      to: '2026-11-30',
      invoiceNumber: 'INV-2',
      lines: [{ trackingNumber: 'TRK-1001', billedAmount: '420.00' }],
    });
    expect(recMatch.status).toBe(200);
    expect(recMatch.body.summary).toMatchObject({ total: 1, matched: 1, mismatch: 0, unmatched: 0, totalDiff: '0.00' });

    const list = await owner.get('/deliveries/carriers/reconciliations?provider=cdek');
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(3);
  });

  test('RLS isolation and services module licensing', async () => {
    // чужой арендатор не видит отправления, этикетки и сверки основного
    expect((await other.get(`/deliveries/${deliveryId}/carrier/label`)).status).toBe(404);
    expect((await other.get('/deliveries/carriers/reconciliations')).body.total).toBe(0);
    const otherCdek = (await other.get('/deliveries/carriers')).body.items.find((x: any) => x.id === 'cdek');
    expect(otherCdek.configured).toBe(false);

    // выключение модуля services блокирует /deliveries/carriers
    const op = new Client();
    await op.signup();
    await setOperator(sql, op.user!.email, true);
    const corePlan = (await op.post('/admin/plans', { name: 'Core Only Carriers Test', modules: [] })).body.id;
    await op.put(`/admin/tenants/${other.workspaceId}/license`, { planId: corePlan, planExpiresAt: null, grants: [] });
    const blocked = await other.get('/deliveries/carriers');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('module_disabled');
  });
});
