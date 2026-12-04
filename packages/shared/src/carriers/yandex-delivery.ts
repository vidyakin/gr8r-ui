/* Адаптер Яндекс.Доставка (задача 1215): расчёт офферов, создание заявки, этикетка, трекинг, ПВЗ, счета. */
import type { DeliveryStatus } from '../delivery';
import {
  CarrierApiError,
  carrierMoney,
  carrierNullableMoney,
  checkCarrierReply,
  extractLabelReply,
  resolveCarrierBaseUrl,
  type CarrierAdapterConfig,
  type CarrierInvoiceLine,
  type CarrierMode,
  type CarrierPickupPoint,
  type CarrierQuoteOption,
  type DeliveryCarrierAdapter,
} from '../delivery-carriers';
import { arr, needCred, normalizeByMap, num, rec, str, weightGrams } from '../delivery-carriers-helpers';

const YANDEX_DELIVERY_STATUS_MAP: Record<string, DeliveryStatus> = {
  DRAFT: 'new',
  CREATED: 'new',
  VALIDATING: 'new',
  VALIDATING_ERROR: 'failed',
  READY_FOR_PICKUP: 'assigned',
  PERFORMER_FOUND: 'assigned',
  DELIVERY_LOADED: 'in_transit',
  SORTING_CENTER_LOADED: 'in_transit',
  SORTING_CENTER_AT_SORTING_CENTER: 'in_transit',
  SORTING_CENTER_TRANSMITTED: 'in_transit',
  DELIVERING: 'in_transit',
  DELIVERY_ARRIVED: 'in_transit',
  DELIVERY_AT_POINT: 'in_transit',
  DELIVERED: 'delivered',
  DELIVERED_FINISH: 'delivered',
  CANCELLED: 'failed',
  CANCELLED_USER: 'failed',
  RETURNED: 'failed',
  RETURNED_FINISH: 'failed',
  FAILED: 'failed',
};

export function normalizeYandexDeliveryStatus(code: string): DeliveryStatus {
  return normalizeByMap(YANDEX_DELIVERY_STATUS_MAP, code, 'in_transit');
}

export function createYandexDeliveryAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const base = resolveCarrierBaseUrl(cfg);
  const tok = () => needCred(cfg.credentials, 'token', 'Yandex Delivery');

  async function api(method: 'GET' | 'POST', path: string, body?: unknown) {
    const r = await cfg.fetch({
      method,
      url: `${base}${path}`,
      headers: {
        authorization: `Bearer ${tok()}`,
        accept: 'application/json',
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    checkCarrierReply(r, `Yandex Delivery ${path}`);
    return r;
  }

  const platformId = () => cfg.credentials.platform_id?.trim() || undefined;

  return {
    provider: 'yandex_delivery',
    async quote(req) {
      const r = await api('POST', '/offers/calculate', {
        source: platformId()
          ? { platform_station: { platform_id: platformId() } }
          : { address: req.fromAddress || cfg.settings?.senderAddress || cfg.settings?.senderCity || '' },
        destination: req.pickupPointCode
          ? { platform_station: { platform_id: req.pickupPointCode } }
          : { address: req.toAddress },
        places: [{
          physical_dims: {
            weight_gross: weightGrams(req.weightKg),
            dx: req.lengthCm ?? 20,
            dy: req.widthCm ?? 20,
            dz: req.heightCm ?? 10,
          },
        }],
        tariff: req.mode === 'pickup' ? 'self_pickup' : req.mode === 'door' ? 'time_interval' : undefined,
      });
      const out: CarrierQuoteOption[] = [];
      for (const raw of arr(rec(r.json).offers)) {
        const o = rec(raw);
        const det = rec(o.offer_details);
        const interval = rec(det.delivery_interval);
        const minTs = str(interval.min);
        const maxTs = str(interval.max);
        const daysBetween = (iso: string) => {
          const ms = Date.parse(iso) - Date.now();
          return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 86_400_000)) : null;
        };
        const isPickup = str(o.tariff).includes('pickup') || !!req.pickupPointCode;
        const mode: CarrierMode = isPickup ? 'pickup' : 'door';
        if (req.mode && req.mode !== mode) continue;
        out.push({
          tariffCode: str(o.tariff) || str(o.offer_id) || 'time_interval',
          tariffName: str(o.tariff_name) || (mode === 'pickup' ? 'Яндекс.Доставка в ПВЗ' : 'Яндекс.Доставка курьером'),
          mode,
          price: carrierMoney(det.pricing_total ?? o.pricing_total ?? o.price),
          currency: str(o.currency) || 'RUB',
          minDays: num(o.min_days) ?? (minTs ? daysBetween(minTs) : null),
          maxDays: num(o.max_days) ?? (maxTs ? daysBetween(maxTs) : null),
          raw: o,
        });
      }
      return out;
    },
    async createShipment(req) {
      const r = await api('POST', '/request/create', {
        info: { operator_request_id: req.orderNumber, comment: req.comment ?? '' },
        source: platformId()
          ? { platform_station: { platform_id: platformId() } }
          : { custom_location: { details: { full_address: req.fromAddress || cfg.settings?.senderAddress || '' } } },
        destination: req.pickupPointCode
          ? { type: 'platform_station', platform_station: { platform_id: req.pickupPointCode } }
          : { type: 'custom_location', custom_location: { details: { full_address: req.toAddress } } },
        recipient_info: {
          first_name: req.recipientName,
          phone: req.recipientPhone,
          ...(req.recipientEmail ? { email: req.recipientEmail } : {}),
        },
        places: [{
          barcode: req.orderNumber,
          physical_dims: {
            weight_gross: weightGrams(req.weightKg),
            dx: req.lengthCm ?? 20,
            dy: req.widthCm ?? 20,
            dz: req.heightCm ?? 10,
          },
        }],
        items: (req.items?.length ? req.items : [{ name: 'Товар', qty: 1, price: req.declaredValue ?? '0' }]).map((it, idx) => ({
          count: it.qty,
          name: it.name,
          article: `item-${idx + 1}`,
          billing_details: { unit_price: Math.round((Number(it.price) || 0) * 100), assessed_unit_price: Math.round((Number(it.price) || 0) * 100) },
          place_barcode: req.orderNumber,
        })),
        billing_info: { payment_method: 'already_paid' },
      });
      const b = rec(r.json);
      const externalId = str(b.request_id) || str(b.id);
      if (!externalId) throw new CarrierApiError('permanent', 'Yandex Delivery did not return request_id');
      const status = str(rec(b.state).status) || str(b.status) || 'CREATED';
      const trackingNumber = str(b.tracking_number) || str(b.barcode) || externalId;
      return {
        externalId,
        trackingNumber,
        status,
        normalizedStatus: normalizeYandexDeliveryStatus(status),
        cost: carrierNullableMoney(b.price ?? rec(b.pricing).total),
        raw: b,
      };
    },
    async getLabel(req) {
      const requestId = req.externalId || req.trackingNumber;
      if (!requestId) throw new CarrierApiError('permanent', 'Yandex Delivery label requires externalId');
      const r = await api('POST', '/request/generate-labels', { request_ids: [requestId], generate_type: 'many' });
      const parsed = extractLabelReply(r);
      if (parsed) return parsed;
      throw new CarrierApiError('permanent', 'Yandex Delivery label response has no PDF or URL');
    },
    async getTracking(req) {
      const requestId = req.externalId || req.trackingNumber || '';
      const r = await api('GET', `/request/info?request_id=${encodeURIComponent(requestId)}`);
      const b = rec(r.json);
      const st = rec(b.state);
      const carrierStatus = str(st.status) || str(b.status) || 'CREATED';
      const hist = arr(b.state_history).length ? arr(b.state_history) : arr(b.history);
      return {
        externalId: str(b.request_id) || req.externalId,
        trackingNumber: str(b.tracking_number) || str(rec(b.request).barcode) || req.trackingNumber,
        carrierStatus,
        normalizedStatus: normalizeYandexDeliveryStatus(carrierStatus),
        events: hist.map(ev => {
          const e = rec(ev);
          const code = str(e.status);
          return {
            at: str(e.timestamp_utc) || str(e.timestamp) || new Date().toISOString(),
            code,
            description: str(e.description) || code,
            location: str(e.location) || undefined,
            normalizedStatus: normalizeYandexDeliveryStatus(code),
          };
        }),
        raw: b,
      };
    },
    async listPickupPoints(req) {
      const r = await api('POST', '/pickup-points/list', {
        available_for_dropoff: false,
        ...(req.city ? { geo_id_query: req.city } : {}),
        ...(req.lat != null && req.lon != null ? { latitude: { from: req.lat - 0.2, to: req.lat + 0.2 }, longitude: { from: req.lon - 0.2, to: req.lon + 0.2 } } : {}),
      });
      const q = req.query?.trim().toLowerCase() ?? '';
      const out: CarrierPickupPoint[] = [];
      for (const raw of arr(rec(r.json).points)) {
        const p = rec(raw);
        const addr = rec(p.address);
        const pos = rec(p.position);
        const address = str(addr.full_address) || str(addr.short_address);
        const name = str(p.name) || str(p.id);
        const city = str(addr.locality) || undefined;
        if (q && !`${name} ${address} ${city ?? ''}`.toLowerCase().includes(q)) continue;
        out.push({
          code: str(p.id),
          name,
          address,
          city,
          lat: num(pos.latitude),
          lon: num(pos.longitude),
          workSchedule: str(p.instruction) || str(rec(p.schedule).time_from) || undefined,
          phone: str(rec(p.contact).phone) || undefined,
          type: str(p.type) || undefined,
        });
        if (req.limit && out.length >= req.limit) break;
      }
      return out;
    },
    async listInvoices(req) {
      const r = await api('POST', '/request/get-list', {
        from: `${req.from}T00:00:00Z`,
        to: `${req.to}T23:59:59Z`,
      });
      const rows = arr(rec(r.json).requests).length ? arr(rec(r.json).requests) : arr(rec(r.json).charges);
      return rows.map(raw => {
        const item = rec(raw);
        const requestId = str(item.request_id) || str(item.id);
        return {
          invoiceNumber: str(item.invoice_number) || `YD-${req.from}`,
          trackingNumber: str(item.tracking_number) || str(item.barcode) || requestId,
          externalId: requestId || undefined,
          billedAmount: carrierMoney(item.billed_amount ?? item.pricing_total ?? item.price),
          status: str(rec(item.state).status) || str(item.status) || undefined,
          billedAt: str(item.created_at) || undefined,
          raw: item,
        } satisfies CarrierInvoiceLine;
      });
    },
  };
}
