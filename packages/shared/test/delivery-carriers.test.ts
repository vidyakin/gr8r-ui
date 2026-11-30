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
  test('CARRIER_PROVIDERS registry contains cdek and yandex_delivery', () => {
    expect(CARRIER_PROVIDERS.cdek.secrets.required).toEqual(['account', 'secure_password']);
    expect(CARRIER_PROVIDERS.yandex_delivery.secrets.required).toEqual(['token']);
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

  test('error mapping: 401 -> auth, 429 & 500 -> transient', async () => {
    for (const [status, expectedKind] of [[401, 'auth'], [429, 'transient'], [500, 'transient']] as const) {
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
});
