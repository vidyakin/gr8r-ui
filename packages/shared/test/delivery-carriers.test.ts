/* Тесты адаптеров ТК (задача 1215): СДЭК и Яндекс.Доставка на фиктивном Fetcher —
   расчёт тарифов, отправление, этикетка, трекинг и нормализация статусов, ПВЗ, сверка счетов, ошибки 401/429/500. */
import { describe, expect, test } from 'bun:test';
import {
  CARRIER_PROVIDERS,
  CarrierApiError,
  createCarrierAdapter,
  type Fetcher,
  type HttpCall,
  type HttpReply,
} from '../src';

function mockFetcher(handler: (call: HttpCall) => HttpReply | Promise<HttpReply>): { fetch: Fetcher; calls: HttpCall[] } {
  const calls: HttpCall[] = [];
  return {
    calls,
    fetch: async call => {
      calls.push(call);
      return handler(call);
    },
  };
}

const okJson = (json: unknown, status = 200): HttpReply => ({ status, json, text: JSON.stringify(json) });

describe('delivery carrier adapters (1215)', () => {
  test('CARRIER_PROVIDERS registry contains all 6 wave 1 & 2 providers', () => {
    expect(CARRIER_PROVIDERS.cdek.secrets.required).toEqual(['account', 'secure_password']);
    expect(CARRIER_PROVIDERS.yandex_delivery.secrets.required).toEqual(['token']);
    expect(CARRIER_PROVIDERS.dellin.secrets.required).toEqual(['appkey']);
    expect(CARRIER_PROVIDERS.dellin.supportsFreight).toBe(true);
    expect(CARRIER_PROVIDERS.pek.secrets.required).toEqual(['login', 'api_key']);
    expect(CARRIER_PROVIDERS.pek.supportsFreight).toBe(true);
    expect(CARRIER_PROVIDERS.russian_post.secrets.required).toEqual(['token', 'key']);
    expect(CARRIER_PROVIDERS.russian_post.supportsFreight).toBe(false);
    expect(CARRIER_PROVIDERS.boxberry.secrets.required).toEqual(['token']);
    expect(CARRIER_PROVIDERS.boxberry.supportsFreight).toBe(false);
  });

  test('cdek: oauth, quote, createShipment, getLabel, getTracking, listPickupPoints, listInvoices', async () => {
    const { fetch, calls } = mockFetcher(call => {
      if (call.url.endsWith('/oauth/token')) return okJson({ access_token: 'tok-cdek-1' });
      if (call.url.endsWith('/calculator/tarifflist')) {
        return okJson({
          tariff_codes: [
            { tariff_code: 136, tariff_name: 'Посылка склад-склад', delivery_mode: 4, delivery_sum: 350, period_min: 2, period_max: 4 },
            { tariff_code: 137, tariff_name: 'Посылка склад-дверь', delivery_mode: 3, delivery_sum: 520, period_min: 2, period_max: 4 },
          ],
        });
      }
      if (call.url.endsWith('/orders') && call.method === 'POST') {
        return okJson({ entity: { uuid: 'cdek-uuid-1', cdek_number: '100500999', statuses: [{ code: 'CREATED' }], delivery_detail: { total_sum: 350 } } });
      }
      if (call.url.endsWith('/print/barcodes') && call.method === 'POST') {
        return okJson({ entity: { uuid: 'print-1' } });
      }
      if (call.url.endsWith('/print/barcodes/print-1')) {
        return okJson({ entity: { url: 'https://api.cdek.ru/v2/print/barcodes/print-1.pdf' } });
      }
      if (call.url.endsWith('/print/barcodes/print-1.pdf')) {
        return { status: 200, json: null, text: '%PDF-1.4\n1 0 obj' };
      }
      if (call.url.endsWith('/orders/cdek-uuid-1')) {
        return okJson({
          entity: {
            uuid: 'cdek-uuid-1',
            cdek_number: '100500999',
            statuses: [
              { code: 'DELIVERED', name: 'Вручён', date_time: '2026-11-30T12:00:00Z', city: 'Казань' },
              { code: 'IN_TRANSIT', name: 'В пути', date_time: '2026-11-29T08:00:00Z', city: 'Москва' },
            ],
          },
        });
      }
      if (call.url.includes('/deliverypoints')) {
        return okJson([
          { code: 'KZN1', name: 'ПВЗ Баумана', type: 'PVZ', work_time: '09:00-21:00', phones: [{ number: '+78430000001' }], location: { city: 'Казань', address_full: 'Казань, ул. Баумана, 10', latitude: 55.79, longitude: 49.11 } },
        ]);
      }
      if (call.url.includes('/registries')) {
        return okJson({
          registries: [{ registry_number: 'REG-1', date: '2026-11-30', orders: [{ order_uuid: 'cdek-uuid-1', cdek_number: '100500999', total_sum: 365 }] }],
        });
      }
      return okJson({}, 404);
    });

    const adapter = createCarrierAdapter({
      provider: 'cdek',
      fetch,
      credentials: { account: 'acc', secure_password: 'sec' },
      settings: { senderCity: 'Москва', senderAddress: 'Москва, ул. Тверская, 1' },
      sleep: async () => {},
    });

    const quotes = await adapter.quote({ toCity: 'Казань', toAddress: 'Казань, ул. Баумана, 10', weightKg: '2.5' });
    expect(quotes).toHaveLength(2);
    expect(quotes[0]).toMatchObject({ tariffCode: '136', mode: 'pickup', price: '350.00', minDays: 2, maxDays: 4 });
    expect(quotes[1]).toMatchObject({ tariffCode: '137', mode: 'door', price: '520.00' });

    const ship = await adapter.createShipment({ orderNumber: 'ORD-1', tariffCode: '136', pickupPointCode: 'KZN1', toAddress: 'Казань, ул. Баумана, 10', recipientName: 'Иван', recipientPhone: '+79991112233', weightKg: '2.5' });
    expect(ship).toMatchObject({ externalId: 'cdek-uuid-1', trackingNumber: '100500999', normalizedStatus: 'new', cost: '350.00' });

    const label = await adapter.getLabel({ externalId: 'cdek-uuid-1' });
    expect(label.mime).toBe('application/pdf');
    expect(label.dataBase64).toBeTruthy();

    const tr = await adapter.getTracking({ externalId: 'cdek-uuid-1' });
    expect(tr.normalizedStatus).toBe('delivered');
    expect(tr.events).toHaveLength(2);
    expect(tr.events[0]!.location).toBe('Казань');

    const pts = await adapter.listPickupPoints({ city: 'Казань' });
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({ code: 'KZN1', name: 'ПВЗ Баумана', lat: 55.79, lon: 49.11 });

    const inv = await adapter.listInvoices({ from: '2026-11-01', to: '2026-11-30' });
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ invoiceNumber: 'REG-1', trackingNumber: '100500999', billedAmount: '365.00' });
    // OAuth токен запрашивался один раз и переиспользовался
    expect(calls.filter(c => c.url.endsWith('/oauth/token'))).toHaveLength(1);
  });

  test('yandex_delivery: quote, createShipment, getLabel, getTracking, listPickupPoints, listInvoices', async () => {
    const { fetch } = mockFetcher(call => {
      if (call.url.endsWith('/offers/calculate')) {
        return okJson({ offers: [{ offer_id: 'off-1', tariff: 'self_pickup', tariff_name: 'ПВЗ Яндекса', pricing_total: '290.5', min_days: 1, max_days: 2 }] });
      }
      if (call.url.endsWith('/request/create')) {
        return okJson({ request_id: 'yd-req-1', tracking_number: 'YD-777', state: { status: 'READY_FOR_PICKUP' }, pricing: { total: 290.5 } });
      }
      if (call.url.endsWith('/request/generate-labels')) {
        return okJson({ dataBase64: Buffer.from('%PDF-1.4').toString('base64'), mime: 'application/pdf' });
      }
      if (call.url.includes('/request/info')) {
        return okJson({
          request_id: 'yd-req-1',
          tracking_number: 'YD-777',
          state: { status: 'DELIVERING' },
          state_history: [{ status: 'DELIVERING', description: 'Курьер везёт заказ', timestamp_utc: '2026-11-30T10:00:00Z' }],
        });
      }
      if (call.url.endsWith('/pickup-points/list')) {
        return okJson({ points: [{ id: 'YD-PVZ-1', name: 'Маркет ПВЗ', address: { full_address: 'Москва, Арбат, 1', locality: 'Москва' }, position: { latitude: 55.75, longitude: 37.6 } }] });
      }
      if (call.url.endsWith('/request/get-list')) {
        return okJson({ requests: [{ request_id: 'yd-req-1', tracking_number: 'YD-777', invoice_number: 'INV-YD-1', pricing_total: '310.00' }] });
      }
      return okJson({}, 404);
    });

    const adapter = createCarrierAdapter({
      provider: 'yandex_delivery',
      fetch,
      credentials: { token: 'yd-tok', platform_id: 'plat-1' },
      settings: { sandbox: true },
    });

    const quotes = await adapter.quote({ toAddress: 'Москва, Арбат, 1', weightKg: '1.2' });
    expect(quotes[0]).toMatchObject({ tariffCode: 'self_pickup', mode: 'pickup', price: '290.50' });

    const ship = await adapter.createShipment({ orderNumber: 'ORD-2', toAddress: 'Москва, Арбат, 1', pickupPointCode: 'YD-PVZ-1', recipientName: 'Анна', recipientPhone: '+79990001122', weightKg: '1.2' });
    expect(ship).toMatchObject({ externalId: 'yd-req-1', trackingNumber: 'YD-777', normalizedStatus: 'assigned', cost: '290.50' });

    const lbl = await adapter.getLabel({ externalId: 'yd-req-1' });
    expect(lbl.mime).toBe('application/pdf');

    const tr = await adapter.getTracking({ externalId: 'yd-req-1' });
    expect(tr.normalizedStatus).toBe('in_transit');

    const pts = await adapter.listPickupPoints({ city: 'Москва' });
    expect(pts[0]).toMatchObject({ code: 'YD-PVZ-1', name: 'Маркет ПВЗ' });

    const inv = await adapter.listInvoices({ from: '2026-11-01', to: '2026-11-30' });
    expect(inv[0]).toMatchObject({ invoiceNumber: 'INV-YD-1', billedAmount: '310.00' });
  });

  test('error mapping: 400 -> validation, 401 -> auth, 429 & 500 -> transient', async () => {
    for (const [status, expectedKind] of [[400, 'validation'], [401, 'auth'], [429, 'transient'], [500, 'transient']] as const) {
      const { fetch } = mockFetcher(() => okJson({ error: 'boom' }, status));
      const adapter = createCarrierAdapter({ provider: 'yandex_delivery', fetch, credentials: { token: 't' } });
      try {
        await adapter.quote({ toAddress: 'Москва', weightKg: '1' });
        throw new Error('must throw');
      } catch (e) {
        expect(e).toBeInstanceOf(CarrierApiError);
        expect((e as CarrierApiError).kind).toBe(expectedKind);
      }
    }
  });

  test('dellin: session auth, freight quote with pallets/rigidPackaging/insurance, shipment, label, tracking, terminals, invoices', async () => {
    const { fetch, calls } = mockFetcher(call => {
      const body = call.body ? JSON.parse(call.body) : {};
      if (call.url.endsWith('/v3/auth/login.json')) return okJson({ data: { sessionID: 'dl-sess-1' } });
      if (call.url.endsWith('/v2/calculator.json')) {
        expect(body.cargo.pallets).toBe(2);
        expect(body.cargo.quantity).toBe(4);
        expect(body.cargo.totalVolume).toBe(1.8);
        expect(body.cargo.oversizedWeight).toBe(120);
        expect(body.cargo.packages).toHaveLength(1);
        expect(body.cargo.insurance).toEqual({ statedValue: 50000, term: true });
        return okJson({
          data: {
            availableDeliveryTypes: {
              auto: { price: 4250.5, deliveryTime: { min: 3, max: 5 } },
              express: { price: 6900, deliveryTime: { min: 1, max: 2 } },
            },
          },
        });
      }
      if (call.url.endsWith('/v2/request.json')) {
        expect(body.sessionID).toBe('dl-sess-1');
        expect(body.delivery.arrival.terminalID).toBe('DL-TERM-1');
        return okJson({ data: { requestID: 'dl-req-1', tracker: 'DL-TRK-100', state: 'pickup', price: 4250.5 } });
      }
      if (call.url.endsWith('/v1/printable_documents.json')) {
        return okJson({ data: { url: 'https://api.dellin.ru/stickers/dl-req-1.pdf' } });
      }
      if (call.url.endsWith('/v3/orders.json')) {
        return okJson({
          orders: [{
            orderId: 'dl-req-1',
            tracker: 'DL-TRK-100',
            state: 'inway',
            history: [{ date: '2026-11-30T10:00:00Z', state: 'inway', stateName: 'В пути', city: 'Нижний Новгород' }],
          }],
        });
      }
      if (call.url.endsWith('/v3/public/terminals.json')) {
        return okJson({
          terminals: [{ id: 'DL-TERM-1', name: 'Терминал Казань', fullAddress: 'Казань, ул. Аделя Кутуя, 151', cityName: 'Казань', latitude: 55.78, longitude: 49.18 }],
        });
      }
      if (call.url.endsWith('/v1/customers/mutual_settlements.json')) {
        return okJson({ orders: [{ orderId: 'dl-req-1', tracker: 'DL-TRK-100', invoiceNumber: 'DL-INV-1', sum: 4300 }] });
      }
      return okJson({}, 404);
    });

    const adapter = createCarrierAdapter({
      provider: 'dellin',
      fetch,
      credentials: { appkey: 'dl-app', login: 'u', password: 'p' },
      settings: { senderCity: 'Москва', senderAddress: 'Москва, Дорожная, 1' },
    });

    const quotes = await adapter.quote({
      toCity: 'Казань',
      toAddress: 'Казань, ул. Аделя Кутуя, 151',
      pickupPointCode: 'DL-TERM-1',
      mode: 'pickup',
      weightKg: '120',
      volumeM3: '1.8',
      places: 4,
      pallets: 2,
      oversized: true,
      rigidPackaging: true,
      declaredValue: '50000',
    });
    expect(quotes).toHaveLength(2);
    expect(quotes[0]).toMatchObject({ tariffCode: 'auto', mode: 'pickup', price: '4250.50', minDays: 3, maxDays: 5 });

    const ship = await adapter.createShipment({
      orderNumber: 'ORD-DL-1',
      mode: 'pickup',
      pickupPointCode: 'DL-TERM-1',
      toAddress: 'Казань, ул. Аделя Кутуя, 151',
      recipientName: 'ООО Груз',
      recipientPhone: '+79991110000',
      weightKg: '120',
      pallets: 2,
      rigidPackaging: true,
    });
    expect(ship).toMatchObject({ externalId: 'dl-req-1', trackingNumber: 'DL-TRK-100', normalizedStatus: 'assigned', cost: '4250.50' });

    const lbl = await adapter.getLabel({ externalId: 'dl-req-1' });
    expect(lbl).toMatchObject({ mime: 'application/pdf', url: 'https://api.dellin.ru/stickers/dl-req-1.pdf' });

    const tr = await adapter.getTracking({ externalId: 'dl-req-1' });
    expect(tr.normalizedStatus).toBe('in_transit');
    expect(tr.events[0]!.location).toBe('Нижний Новгород');

    const pts = await adapter.listPickupPoints({ city: 'Казань' });
    expect(pts[0]).toMatchObject({ code: 'DL-TERM-1', type: 'terminal', lat: 55.78 });

    const inv = await adapter.listInvoices({ from: '2026-11-01', to: '2026-11-30' });
    expect(inv[0]).toMatchObject({ invoiceNumber: 'DL-INV-1', billedAmount: '4300.00' });
    expect(calls.filter(c => c.url.endsWith('/v3/auth/login.json'))).toHaveLength(1);
  });

  test('pek: Basic auth, freight quote, shipment, label, tracking, terminals, invoices', async () => {
    const { fetch } = mockFetcher(call => {
      expect(call.headers?.authorization).toBe(`Basic ${Buffer.from('pek-user:pek-key').toString('base64')}`);
      const body = call.body ? JSON.parse(call.body) : {};
      if (call.url.endsWith('/calculator/calculateprice/')) {
        expect(body.cargos[0]).toMatchObject({ seatingCount: 3, palletsCount: 1, isHP: true, isOversize: true });
        return okJson({
          transfers: [{ transportingTypeCode: 'auto', transportingTypeName: 'ПЭК Авто', costTotal: 3890, periods: { min: 2, max: 4 } }],
        });
      }
      if (call.url.endsWith('/preregistration/submit/')) {
        return okJson({ cargos: [{ documentId: 'pek-doc-1', cargoCode: 'PEK-777', status: 'PREREGISTERED', costTotal: 3890 }] });
      }
      if (call.url.endsWith('/cargos/stickers/')) {
        return okJson({ stickers: [{ base64: Buffer.from('%PDF-1.4 pek').toString('base64') }] });
      }
      if (call.url.endsWith('/cargos/status/')) {
        return okJson({ cargos: [{ documentId: 'pek-doc-1', cargoCode: 'PEK-777', cargoStatus: 'DELIVERED', history: [{ date: '2026-11-30T14:00:00Z', status: 'DELIVERED', statusName: 'Выдан' }] }] });
      }
      if (call.url.endsWith('/branches/all/')) {
        return okJson({ branches: [{ bitrixId: 'PEK-BR-1', title: 'Екатеринбург', divisions: [{ id: 'PEK-EKB-1', name: 'ПЭК Восток', address: 'Екатеринбург, Сибирский тракт, 12', coordinates: '56.83,60.65' }] }] });
      }
      if (call.url.endsWith('/finance/invoices/')) {
        return okJson({ invoices: [{ invoiceNumber: 'PEK-ACT-1', cargoCode: 'PEK-777', documentId: 'pek-doc-1', amount: 3950 }] });
      }
      return okJson({}, 404);
    });

    const adapter = createCarrierAdapter({ provider: 'pek', fetch, credentials: { login: 'pek-user', api_key: 'pek-key' } });
    const quotes = await adapter.quote({ toCity: 'Екатеринбург', toAddress: 'Екатеринбург, Сибирский тракт, 12', weightKg: '85', places: 3, pallets: 1, rigidPackaging: true, oversized: true, declaredValue: '20000' });
    expect(quotes[0]).toMatchObject({ tariffCode: 'auto', price: '3890.00', minDays: 2, maxDays: 4 });

    const ship = await adapter.createShipment({ orderNumber: 'ORD-PEK-1', toAddress: 'Екатеринбург', recipientName: 'Иван', recipientPhone: '+79992223344', weightKg: '85', places: 3, pallets: 1 });
    expect(ship).toMatchObject({ externalId: 'pek-doc-1', trackingNumber: 'PEK-777', normalizedStatus: 'new', cost: '3890.00' });

    const lbl = await adapter.getLabel({ externalId: 'pek-doc-1', trackingNumber: 'PEK-777' });
    expect(lbl.mime).toBe('application/pdf');
    expect(lbl.dataBase64).toBeTruthy();

    const tr = await adapter.getTracking({ trackingNumber: 'PEK-777' });
    expect(tr.normalizedStatus).toBe('delivered');

    const pts = await adapter.listPickupPoints({ city: 'Екатеринбург' });
    expect(pts[0]).toMatchObject({ code: 'PEK-EKB-1', lat: 56.83, lon: 60.65, type: 'terminal' });

    const inv = await adapter.listInvoices({ from: '2026-11-01', to: '2026-11-30' });
    expect(inv[0]).toMatchObject({ invoiceNumber: 'PEK-ACT-1', billedAmount: '3950.00' });
  });

  test('russian_post: headers, kopecks quote, PUT backlog shipment, f7pdf label, tracking, post offices, invoices', async () => {
    const { fetch } = mockFetcher(call => {
      expect(call.headers?.authorization).toBe('AccessToken rp-tok');
      expect(call.headers?.['x-user-authorization']).toBe('Basic rp-key');
      if (call.url.endsWith('/1.0/tariff')) {
        return okJson({ 'mail-type': 'POSTAL_PARCEL', 'total-rate': 34500, 'delivery-time': { 'min-days': 3, 'max-days': 6 } });
      }
      if (call.url.endsWith('/1.0/user/backlog') && call.method === 'PUT') {
        return okJson({ orders: [{ id: 9001, barcode: '80081234567890', state: 'ACCEPTED', 'total-rate': 34500 }] });
      }
      if (call.url.endsWith('/1.0/forms/9001/f7pdf')) {
        return { status: 200, json: null, text: '%PDF-1.4 f7p' };
      }
      if (call.url.endsWith('/1.0/backlog/9001')) {
        return okJson({ id: 9001, barcode: '80081234567890', state: 'DELIVERED', operations: [{ 'oper-date': '2026-11-30T11:00:00Z', 'oper-type': 'DELIVERED', 'oper-attr': 'Вручение адресату', 'index-oper': '420111' }] });
      }
      if (call.url.includes('/postoffice/1.0/by-address')) {
        return okJson([{ 'postal-code': '420111', 'address-source': 'Казань, ул. Кремлёвская, 1', settlement: 'Казань', latitude: 55.79, longitude: 49.12 }]);
      }
      if (call.url.includes('/1.0/shipment/search')) {
        return okJson([{ id: 9001, barcode: '80081234567890', 'batch-name': 'BATCH-1', 'total-rate': 34500 }]);
      }
      return okJson({}, 404);
    });

    const adapter = createCarrierAdapter({ provider: 'russian_post', fetch, credentials: { token: 'rp-tok', key: 'rp-key' } });
    const quotes = await adapter.quote({ toAddress: '420111, Казань, Кремлёвская, 1', weightKg: '1.5' });
    expect(quotes[0]).toMatchObject({ tariffCode: 'POSTAL_PARCEL', mode: 'pickup', price: '345.00', minDays: 3, maxDays: 6 });

    const ship = await adapter.createShipment({ orderNumber: 'ORD-RP-1', toAddress: '420111, Казань, Кремлёвская, 1', recipientName: 'Пётр', recipientPhone: '+79993334455', weightKg: '1.5' });
    expect(ship).toMatchObject({ externalId: '9001', trackingNumber: '80081234567890', normalizedStatus: 'new', cost: '345.00' });

    const lbl = await adapter.getLabel({ externalId: '9001' });
    expect(lbl.mime).toBe('application/pdf');

    const tr = await adapter.getTracking({ externalId: '9001' });
    expect(tr.normalizedStatus).toBe('delivered');

    const pts = await adapter.listPickupPoints({ city: 'Казань' });
    expect(pts[0]).toMatchObject({ code: '420111', name: 'ОПС 420111' });

    const inv = await adapter.listInvoices({ from: '2026-11-01', to: '2026-11-30' });
    expect(inv[0]).toMatchObject({ invoiceNumber: 'BATCH-1', trackingNumber: '80081234567890', billedAmount: '345.00' });
  });

  test('boxberry: quote, ParselCreate, label, ListStatusesFull, ListPoints, ListActs and err handling', async () => {
    const { fetch } = mockFetcher(call => {
      if (call.url.includes('method=DeliveryCosts')) {
        return okJson({ price: 280, price_base: 280, delivery_period: 3 });
      }
      if (call.method === 'POST' && call.url.endsWith('/json.php')) {
        return okJson({ track: 'BB-12345', label: 'https://api.boxberry.ru/labels/BB-12345.pdf', price: 280 });
      }
      if (call.url.includes('method=ParselCheck')) {
        return okJson({ label: 'https://api.boxberry.ru/labels/BB-12345.pdf' });
      }
      if (call.url.includes('method=ListStatusesFull')) {
        return okJson([{ Date: '2026-11-30 12:00:00', Name: 'Выдано', StatusCode: '19', Comment: 'Москва' }]);
      }
      if (call.url.includes('method=ListPoints')) {
        return okJson([{ Code: 'BB-MSK-1', Name: 'Boxberry Арбат', Address: 'Москва, Арбат, 10', CityName: 'Москва', GPS: '55.75,37.59', WorkShedule: '10:00-20:00' }]);
      }
      if (call.url.includes('method=ListActs')) {
        return okJson([{ act_number: 'ACT-BB-1', track: 'BB-12345', sum: 280 }]);
      }
      return okJson({}, 404);
    });

    const adapter = createCarrierAdapter({ provider: 'boxberry', fetch, credentials: { token: 'bb-tok' } });
    const quotes = await adapter.quote({ toAddress: 'Москва, Арбат, 10', pickupPointCode: 'BB-MSK-1', mode: 'pickup', weightKg: '1' });
    expect(quotes[0]).toMatchObject({ tariffCode: 'pvz', mode: 'pickup', price: '280.00', minDays: 3, maxDays: 3 });

    const ship = await adapter.createShipment({ orderNumber: 'ORD-BB-1', pickupPointCode: 'BB-MSK-1', mode: 'pickup', toAddress: 'Москва, Арбат, 10', recipientName: 'Ольга', recipientPhone: '+79994445566', weightKg: '1' });
    expect(ship).toMatchObject({ externalId: 'BB-12345', trackingNumber: 'BB-12345', cost: '280.00' });

    const lbl = await adapter.getLabel({ externalId: 'BB-12345' });
    expect(lbl).toMatchObject({ mime: 'application/pdf', url: 'https://api.boxberry.ru/labels/BB-12345.pdf' });

    const tr = await adapter.getTracking({ trackingNumber: 'BB-12345' });
    expect(tr.normalizedStatus).toBe('delivered');

    const pts = await adapter.listPickupPoints({ city: 'Москва' });
    expect(pts[0]).toMatchObject({ code: 'BB-MSK-1', lat: 55.75, lon: 37.59 });

    const inv = await adapter.listInvoices({ from: '2026-11-01', to: '2026-11-30' });
    expect(inv[0]).toMatchObject({ invoiceNumber: 'ACT-BB-1', billedAmount: '280.00' });

    // JSON err в ответе Boxberry с HTTP 200 маппится в CarrierApiError
    const errAdapter = createCarrierAdapter({
      provider: 'boxberry',
      fetch: async () => okJson({ err: 'Неверный токен доступа' }),
      credentials: { token: 'bad' },
    });
    await expect(errAdapter.quote({ toAddress: 'Москва', weightKg: '1' })).rejects.toMatchObject({ kind: 'auth' });
  });
});
