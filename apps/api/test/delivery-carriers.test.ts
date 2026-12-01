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

describe('wave 2 carriers: dellin, pek, russian_post, boxberry (1225)', () => {
  test('settings and credentials for all 4 wave-2 providers without leaking secrets', async () => {
    const configs: Array<{ id: string; credentials: Record<string, string>; freight: boolean }> = [
      { id: 'dellin', credentials: { appkey: 'dl-app-secret', login: 'dl-u', password: 'dl-p' }, freight: true },
      { id: 'pek', credentials: { login: 'pek-u', api_key: 'pek-secret-key' }, freight: true },
      { id: 'russian_post', credentials: { token: 'rp-tok-secret', key: 'rp-basic-key' }, freight: false },
      { id: 'boxberry', credentials: { token: 'bb-tok-secret' }, freight: false },
    ];
    for (const cfg of configs) {
      const r = await owner.put(`/deliveries/carriers/${cfg.id}/settings`, {
        enabled: true,
        senderCity: 'Москва',
        senderAddress: '101000, Москва, ул. Тверская, 1',
        credentials: cfg.credentials,
      });
      expect(r.status).toBe(200);
      expect(r.body.configured).toBe(true);
      expect(r.body.supportsFreight).toBe(cfg.freight);
      for (const secretVal of Object.values(cfg.credentials)) {
        expect(JSON.stringify(r.body)).not.toContain(secretVal);
      }
    }
    const list = await owner.get('/deliveries/carriers');
    expect(list.body.items.map((x: any) => x.id)).toEqual(['cdek', 'yandex_delivery', 'dellin', 'pek', 'russian_post', 'boxberry']);
  });

  test('dellin & pek freight quote, shipment creation, tracking, worker sync and reconciliation', async () => {
    const makeDocDelivery = async (provider: string, tariff: string) => {
      const meth = await owner.post('/delivery-methods', {
        name: `Метод ${provider}`,
        kind: 'third_party',
        productId: svc,
        carrierProvider: provider,
        carrierTariffCode: tariff,
      });
      expect(meth.status).toBe(201);
      const doc = await owner.post('/documents', {
        type: 'customer_order',
        counterpartyId: customer,
        warehouseId: wh,
        lines: [{ productId: goods, qty: 3, price: 1000 }],
      });
      const del = await owner.put(`/deliveries/by-document/${doc.body.id}`, { methodId: meth.body.id, weightKg: '90' });
      expect(del.status).toBe(200);
      return del.body.id as string;
    };

    const dlDeliveryId = await makeDocDelivery('dellin', 'auto');
    const pekDeliveryId = await makeDocDelivery('pek', 'auto');

    carrierRuntime.fetch = async call => {
      const body = call.body ? JSON.parse(call.body) : {};
      // Деловые Линии
      if (call.url.includes('api.dellin.ru/v3/auth/login.json')) return okJson({ data: { sessionID: 'dl-s1' } });
      if (call.url.includes('api.dellin.ru/v2/calculator.json')) {
        expect(body.cargo.pallets).toBe(2);
        expect(body.cargo.quantity).toBe(5);
        return okJson({ data: { availableDeliveryTypes: { auto: { price: 5400, deliveryTime: { min: 3, max: 5 } } } } });
      }
      if (call.url.includes('api.dellin.ru/v3/public/terminals.json')) {
        return okJson({ terminals: [{ id: 'DL-KZN-1', name: 'ДЛ Казань', fullAddress: 'Казань, ул. Аделя Кутуя, 151', cityName: 'Казань' }] });
      }
      if (call.url.includes('api.dellin.ru/v2/request.json')) {
        expect(body.cargo.pallets).toBe(2);
        expect(body.cargo.packages).toHaveLength(1);
        return okJson({ data: { requestID: 'dl-ext-1', tracker: 'DL-TRK-99', state: 'pickup', price: 5400 } });
      }
      if (call.url.includes('api.dellin.ru/v1/printable_documents.json')) {
        return okJson({ data: { base64: Buffer.from('%PDF-1.4 dl').toString('base64') } });
      }
      if (call.url.includes('api.dellin.ru/v3/orders.json')) {
        return okJson({ orders: [{ orderId: 'dl-ext-1', tracker: 'DL-TRK-99', state: 'finished' }] });
      }
      if (call.url.includes('api.dellin.ru/v1/customers/mutual_settlements.json')) {
        return okJson({ orders: [{ orderId: 'dl-ext-1', tracker: 'DL-TRK-99', invoiceNumber: 'DL-INV-99', sum: 5400 }] });
      }
      // ПЭК
      if (call.url.includes('kabinet.pecom.ru/api/v1/calculator/calculateprice/')) {
        expect(body.cargos[0].isHP).toBe(true);
        return okJson({ transfers: [{ transportingTypeCode: 'auto', transportingTypeName: 'ПЭК Авто', costTotal: 4100, periods: { min: 2, max: 4 } }] });
      }
      if (call.url.includes('kabinet.pecom.ru/api/v1/branches/all/')) {
        return okJson({ branches: [{ bitrixId: 'PEK-1', title: 'Казань', divisions: [{ id: 'PEK-KZN', name: 'ПЭК Казань', address: 'Казань, Техническая, 10' }] }] });
      }
      if (call.url.includes('kabinet.pecom.ru/api/v1/preregistration/submit/')) {
        return okJson({ cargos: [{ documentId: 'pek-ext-1', cargoCode: 'PEK-TRK-99', status: 'IN_TRANSIT', costTotal: 4100 }] });
      }
      if (call.url.includes('kabinet.pecom.ru/api/v1/cargos/stickers/')) {
        return okJson({ stickers: [{ base64: Buffer.from('%PDF-1.4 pek').toString('base64') }] });
      }
      if (call.url.includes('kabinet.pecom.ru/api/v1/cargos/status/')) {
        return okJson({ cargos: [{ documentId: 'pek-ext-1', cargoCode: 'PEK-TRK-99', cargoStatus: 'DELIVERED' }] });
      }
      if (call.url.includes('kabinet.pecom.ru/api/v1/finance/invoices/')) {
        return okJson({ invoices: [{ invoiceNumber: 'PEK-INV-1', cargoCode: 'PEK-TRK-99', documentId: 'pek-ext-1', amount: 4250 }] });
      }
      return okJson({}, 404);
    };

    const dlQuote = await member.post('/deliveries/carriers/dellin/quote', {
      toCity: 'Казань',
      toAddress: 'Казань, Аделя Кутуя, 151',
      mode: 'pickup',
      weightKg: '90',
      volumeM3: '1.2',
      places: 5,
      pallets: 2,
      oversized: true,
      rigidPackaging: true,
      declaredValue: '40000',
    });
    expect(dlQuote.status).toBe(200);
    expect(dlQuote.body.items[0]).toMatchObject({ tariffCode: 'auto', price: '5400.00' });

    const dlPts = await member.post('/deliveries/carriers/dellin/pickup-points', { city: 'Казань' });
    expect(dlPts.status).toBe(200);
    expect(dlPts.body.items[0]).toMatchObject({ code: 'DL-KZN-1', type: 'terminal' });

    const dlShip = await member.post(`/deliveries/${dlDeliveryId}/carrier/shipment`, {
      mode: 'pickup',
      pickupPointCode: 'DL-KZN-1',
      pickupPointAddress: 'Казань, Аделя Кутуя, 151',
      places: 5,
      pallets: 2,
      rigidPackaging: true,
    });
    expect(dlShip.status).toBe(201);
    expect(dlShip.body.shipment).toMatchObject({ provider: 'dellin', trackingNumber: 'DL-TRK-99', quotedPrice: '5400.00' });

    const dlLbl = await member.get(`/deliveries/${dlDeliveryId}/carrier/label`);
    expect(dlLbl.status).toBe(200);
    expect(new TextDecoder().decode(dlLbl.bytes)).toContain('%PDF-1.4 dl');

    const pekQuote = await member.post('/deliveries/carriers/pek/quote', {
      toCity: 'Казань',
      toAddress: 'Казань, Техническая, 10',
      mode: 'pickup',
      weightKg: '90',
      places: 2,
      pallets: 1,
      rigidPackaging: true,
    });
    expect(pekQuote.status).toBe(200);
    expect(pekQuote.body.items[0]).toMatchObject({ tariffCode: 'auto', price: '4100.00' });

    const pekShip = await member.post(`/deliveries/${pekDeliveryId}/carrier/shipment`, {
      mode: 'pickup',
      pickupPointCode: 'PEK-KZN',
      places: 2,
      pallets: 1,
      rigidPackaging: true,
    });
    expect(pekShip.status).toBe(201);
    expect(pekShip.body.delivery.status).toBe('in_transit');

    // фоновая синхронизация воркера обновляет оба отправления до delivered
    await admin`update delivery_shipments set last_synced_at = now() - interval '2 hours' where delivery_id in (${dlDeliveryId}, ${pekDeliveryId})`;
    const queued = await runCarrierSyncOnce(sql);
    expect(queued).toBe(2);
    for (let i = 0; i < 10; i++) {
      const n = await processJobsOnce(sql, defaultOptions({ ddl, concurrency: 20 }));
      if (n === 0) break;
    }
    expect((await owner.get(`/deliveries/${dlDeliveryId}`)).body.status).toBe('delivered');
    expect((await owner.get(`/deliveries/${pekDeliveryId}`)).body.status).toBe('delivered');

    // сверка счетов по API для dellin (matched) и pek (mismatch)
    const dlRec = await owner.post('/deliveries/carriers/dellin/reconcile', { from: '2026-11-01', to: '2026-11-30' });
    expect(dlRec.status).toBe(200);
    expect(dlRec.body.summary).toMatchObject({ total: 1, matched: 1, mismatch: 0, totalDiff: '0.00' });

    const pekRec = await owner.post('/deliveries/carriers/pek/reconcile', { from: '2026-11-01', to: '2026-11-30' });
    expect(pekRec.status).toBe(200);
    expect(pekRec.body.summary).toMatchObject({ total: 1, matched: 0, mismatch: 1, totalDiff: '150.00' });
  });

  test('russian_post & boxberry quote, pickup points, shipment, label, tracking and reconciliation', async () => {
    const createDelivery = async (provider: string) => {
      const doc = await owner.post('/documents', {
        type: 'customer_order',
        counterpartyId: customer,
        warehouseId: wh,
        lines: [{ productId: goods, qty: 1, price: 1000 }],
      });
      const del = await owner.put(`/deliveries/by-document/${doc.body.id}`, { weightKg: '2' });
      expect(del.status).toBe(200);
      return { deliveryId: del.body.id as string, provider };
    };

    const rp = await createDelivery('russian_post');
    const bb = await createDelivery('boxberry');

    carrierRuntime.fetch = async call => {
      if (call.url.includes('otpravka-api.pochta.ru/1.0/tariff')) {
        return okJson({ 'mail-type': 'POSTAL_PARCEL', 'total-rate': 32000, 'delivery-time': { 'min-days': 3, 'max-days': 5 } });
      }
      if (call.url.includes('otpravka-api.pochta.ru/postoffice/1.0/by-address')) {
        return okJson([{ 'postal-code': '420111', 'address-source': 'Казань, Кремлёвская, 1', settlement: 'Казань' }]);
      }
      if (call.url.includes('otpravka-api.pochta.ru/1.0/user/backlog') && call.method === 'PUT') {
        return okJson({ orders: [{ id: 5001, barcode: 'RP-8008-1', state: 'ACCEPTED', 'total-rate': 32000 }] });
      }
      if (call.url.includes('otpravka-api.pochta.ru/1.0/forms/5001/f7pdf')) {
        return { status: 200, json: null, text: '%PDF-1.4 rp' };
      }
      if (call.url.includes('otpravka-api.pochta.ru/1.0/backlog/5001')) {
        return okJson({ id: 5001, barcode: 'RP-8008-1', state: 'DELIVERED' });
      }
      if (call.url.includes('otpravka-api.pochta.ru/1.0/shipment/search')) {
        return okJson([{ id: 5001, barcode: 'RP-8008-1', 'batch-name': 'RP-BATCH-1', 'total-rate': 32000 }]);
      }

      if (call.url.includes('api.boxberry.ru') && call.url.includes('method=DeliveryCosts')) {
        return okJson({ price: 270, delivery_period: 2 });
      }
      if (call.url.includes('api.boxberry.ru') && call.url.includes('method=ListPoints')) {
        return okJson([{ Code: 'BB-KZN-1', Name: 'Boxberry Казань', Address: 'Казань, Баумана, 5', CityName: 'Казань', GPS: '55.79,49.11' }]);
      }
      if (call.url.includes('api.boxberry.ru') && call.method === 'POST') {
        return okJson({ track: 'BB-TRK-55', price: 270 });
      }
      if (call.url.includes('api.boxberry.ru') && call.url.includes('method=ParselCheck')) {
        return okJson({ dataBase64: Buffer.from('%PDF-1.4 bb').toString('base64'), mime: 'application/pdf' });
      }
      if (call.url.includes('api.boxberry.ru') && call.url.includes('method=ListStatusesFull')) {
        return okJson([{ Date: '2026-11-30 10:00:00', Name: 'Выдано', StatusCode: '19' }]);
      }
      if (call.url.includes('api.boxberry.ru') && call.url.includes('method=ListActs')) {
        return okJson([{ act_number: 'BB-ACT-1', track: 'BB-TRK-55', sum: 270 }]);
      }
      return okJson({}, 404);
    };

    const rpQuote = await member.post('/deliveries/carriers/russian_post/quote', { toAddress: '420111, Казань, Кремлёвская, 1', weightKg: '2' });
    expect(rpQuote.status).toBe(200);
    expect(rpQuote.body.items[0]).toMatchObject({ tariffCode: 'POSTAL_PARCEL', price: '320.00' });

    const rpPts = await member.post('/deliveries/carriers/russian_post/pickup-points', { city: 'Казань' });
    expect(rpPts.body.items[0]).toMatchObject({ code: '420111', type: 'post_office' });

    const rpShip = await member.post(`/deliveries/${rp.deliveryId}/carrier/shipment`, { provider: 'russian_post', pickupPointCode: '420111' });
    expect(rpShip.status).toBe(201);
    expect(rpShip.body.shipment).toMatchObject({ provider: 'russian_post', trackingNumber: 'RP-8008-1', quotedPrice: '320.00' });

    const rpLbl = await member.get(`/deliveries/${rp.deliveryId}/carrier/label`);
    expect(rpLbl.status).toBe(200);
    expect(new TextDecoder().decode(rpLbl.bytes)).toContain('%PDF-1.4 rp');

    const rpTrack = await member.post(`/deliveries/${rp.deliveryId}/carrier/track`, {});
    expect(rpTrack.status).toBe(200);
    expect(rpTrack.body.delivery.status).toBe('delivered');

    const rpRec = await owner.post('/deliveries/carriers/russian_post/reconcile', { from: '2026-11-01', to: '2026-11-30' });
    expect(rpRec.body.summary).toMatchObject({ total: 1, matched: 1 });

    const bbQuote = await member.post('/deliveries/carriers/boxberry/quote', { toAddress: 'Казань, Баумана, 5', pickupPointCode: 'BB-KZN-1', weightKg: '2' });
    expect(bbQuote.status).toBe(200);
    expect(bbQuote.body.items[0]).toMatchObject({ tariffCode: 'pvz', price: '270.00' });

    const bbPts = await member.post('/deliveries/carriers/boxberry/pickup-points', { city: 'Казань' });
    expect(bbPts.body.items[0]).toMatchObject({ code: 'BB-KZN-1', lat: 55.79, lon: 49.11 });

    const bbShip = await member.post(`/deliveries/${bb.deliveryId}/carrier/shipment`, { provider: 'boxberry', mode: 'pickup', pickupPointCode: 'BB-KZN-1' });
    expect(bbShip.status).toBe(201);
    expect(bbShip.body.shipment).toMatchObject({ provider: 'boxberry', trackingNumber: 'BB-TRK-55', quotedPrice: '270.00' });

    const bbLbl = await member.get(`/deliveries/${bb.deliveryId}/carrier/label`);
    expect(bbLbl.status).toBe(200);
    expect(new TextDecoder().decode(bbLbl.bytes)).toContain('%PDF-1.4 bb');

    const bbTrack = await member.post(`/deliveries/${bb.deliveryId}/carrier/track`, {});
    expect(bbTrack.status).toBe(200);
    expect(bbTrack.body.delivery.status).toBe('delivered');

    const bbRec = await owner.post('/deliveries/carriers/boxberry/reconcile', { from: '2026-11-01', to: '2026-11-30' });
    expect(bbRec.body.summary).toMatchObject({ total: 1, matched: 1 });
  });
});
