/* Адаптер Почта России Otpravka API (задача 1225): расчёт тарифа, создание РПО, этикетка Ф7п, трекинг, ОПС, сверка счетов. */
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
import {
  arr,
  classifyCarrierErrorMessage,
  extractPostalCode,
  needCred,
  normalizeByMap,
  num,
  rec,
  str,
  weightGrams,
} from '../delivery-carriers-helpers';

const RUSSIAN_POST_STATUS_MAP: Record<string, DeliveryStatus> = {
  CREATED: 'new',
  NEW: 'new',
  BACKLOG: 'new',
  ACCEPTED: 'new',
  READY: 'assigned',
  ASSIGNED: 'assigned',
  REGISTERED: 'assigned',
  IN_TRANSIT: 'in_transit',
  PROCESSING: 'in_transit',
  DISPATCHED: 'in_transit',
  SORTING: 'in_transit',
  ARRIVED: 'in_transit',
  DELIVERED: 'delivered',
  HANDED: 'delivered',
  COMPLETED: 'delivered',
  CANCELLED: 'failed',
  CANCELED: 'failed',
  RETURNED: 'failed',
  FAILED: 'failed',
  REJECTED: 'failed',
};

export function normalizeRussianPostStatus(code: string): DeliveryStatus {
  return normalizeByMap(RUSSIAN_POST_STATUS_MAP, code, 'in_transit');
}

const kopecksToRub = (v: unknown): string | null => {
  const n = num(v);
  return n === null ? null : carrierMoney(n / 100);
};

export function createRussianPostAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const base = resolveCarrierBaseUrl(cfg);

  function headers(hasBody: boolean): Record<string, string> {
    const token = needCred(cfg.credentials, 'token', 'Russian Post');
    const key = needCred(cfg.credentials, 'key', 'Russian Post');
    return {
      authorization: `AccessToken ${token}`,
      'x-user-authorization': key.startsWith('Basic ') ? key : `Basic ${key}`,
      accept: 'application/json',
      ...(hasBody ? { 'content-type': 'application/json' } : {}),
    };
  }

  async function api(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) {
    const r = await cfg.fetch({
      method,
      url: `${base}${path}`,
      headers: headers(body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    checkCarrierReply(r, `Russian Post ${path}`);
    const b = rec(r.json);
    const errors = arr(b.errors);
    if (errors.length) {
      const first = rec(errors[0]);
      const msg = str(arr(first['error-codes'])[0] ? rec(arr(first['error-codes'])[0]).description : '') || str(first.desc) || 'Russian Post API error';
      throw new CarrierApiError(classifyCarrierErrorMessage(msg), `Russian Post: ${msg}`, r.status);
    }
    if (b['error-code']) {
      const msg = str(b.desc) || str(b['error-code']);
      throw new CarrierApiError(classifyCarrierErrorMessage(msg), `Russian Post: ${msg}`, r.status);
    }
    return r;
  }

  return {
    provider: 'russian_post',
    async quote(req) {
      const mailType = req.tariffCode || cfg.settings?.defaultTariff || 'POSTAL_PARCEL';
      const indexFrom = extractPostalCode(req.fromAddress || cfg.settings?.senderAddress || req.fromCity || cfg.settings?.senderCity) || '101000';
      const indexTo = extractPostalCode(req.pickupPointCode || req.toAddress || req.toCity) || '';
      const declaredKopecks = Math.round((Number(req.declaredValue) || 0) * 100);
      const r = await api('POST', '/1.0/tariff', {
        'index-from': indexFrom,
        ...(indexTo ? { 'index-to': indexTo } : {}),
        'address-to': req.toAddress,
        mass: weightGrams(req.weightKg),
        dimension: { length: req.lengthCm ?? 20, width: req.widthCm ?? 20, height: req.heightCm ?? 10 },
        'declared-value': declaredKopecks,
        'mail-category': declaredKopecks > 0 ? 'WITH_DECLARED_VALUE' : 'ORDINARY',
        'mail-type': mailType,
        courier: req.mode === 'door',
      });
      const b = rec(r.json);
      const items = arr(b.tariffs).length ? arr(b.tariffs) : [b];
      const out: CarrierQuoteOption[] = [];
      for (const raw of items) {
        const t = rec(raw);
        const code = str(t['mail-type']) || str(t.tariffCode) || mailType;
        const isDoor = t.courier === true || /COURIER|EMS/i.test(code);
        const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : isDoor ? 'door' : 'pickup');
        const dt = rec(t['delivery-time']);
        const price = t.price !== undefined ? carrierMoney(t.price) : (kopecksToRub(t['total-rate']) ?? '0.00');
        out.push({
          tariffCode: code,
          tariffName: str(t.name) || (mode === 'door' ? `Почта России Курьер (${code})` : `Почта России ОПС (${code})`),
          mode,
          price,
          currency: 'RUB',
          minDays: num(dt['min-days'] ?? t.minDays),
          maxDays: num(dt['max-days'] ?? t.maxDays),
          raw: t,
        });
      }
      return out;
    },
    async createShipment(req) {
      const mailType = req.tariffCode || cfg.settings?.defaultTariff || 'POSTAL_PARCEL';
      const declaredKopecks = Math.round((Number(req.declaredValue) || 0) * 100);
      const orderPayload = {
        'order-num': req.orderNumber,
        'mail-type': mailType,
        'mail-category': declaredKopecks > 0 ? 'WITH_DECLARED_VALUE' : 'ORDINARY',
        'recipient-name': req.recipientName,
        'tel-address': req.recipientPhone,
        'address-type-to': 'DEFAULT',
        'index-to': extractPostalCode(req.pickupPointCode || req.toAddress) || undefined,
        'place-to': req.toCity || undefined,
        'street-to': req.toAddress,
        mass: weightGrams(req.weightKg),
        dimension: { length: req.lengthCm ?? 20, width: req.widthCm ?? 20, height: req.heightCm ?? 10 },
        'insr-value': declaredKopecks,
        courier: req.mode === 'door',
        comment: req.comment ?? '',
      };
      const r = await api('PUT', '/1.0/user/backlog', [orderPayload]);
      const b = rec(r.json);
      const firstOrder = arr(b.orders)[0] ? rec(arr(b.orders)[0]) : b;
      const resultId = arr(b['result-ids'])[0];
      const externalId = str(firstOrder.id) || (resultId !== undefined ? String(resultId) : '');
      if (!externalId) throw new CarrierApiError('permanent', 'Russian Post did not return order id');
      const status = str(firstOrder.state) || str(firstOrder.status) || 'CREATED';
      const cost = firstOrder.price !== undefined
        ? carrierNullableMoney(firstOrder.price)
        : kopecksToRub(firstOrder['total-rate-wo-vat'] ?? firstOrder['total-rate']);
      return {
        externalId,
        trackingNumber: str(firstOrder.barcode) || str(b.barcode) || externalId,
        status,
        normalizedStatus: normalizeRussianPostStatus(status),
        cost,
        raw: r.json,
      };
    },
    async getLabel(req) {
      const id = req.externalId || req.trackingNumber;
      if (!id) throw new CarrierApiError('permanent', 'Russian Post label requires externalId');
      const r = await api('GET', `/1.0/forms/${encodeURIComponent(id)}/f7pdf`);
      const parsed = extractLabelReply(r);
      if (parsed) return parsed;
      throw new CarrierApiError('permanent', 'Russian Post label response has no PDF or URL');
    },
    async getTracking(req) {
      const id = req.externalId || req.trackingNumber || '';
      const path = req.externalId ? `/1.0/backlog/${encodeURIComponent(id)}` : `/1.0/shipment/search?query=${encodeURIComponent(id)}`;
      const r = await api('GET', path);
      const rawItem = Array.isArray(r.json) ? rec(r.json[0]) : rec(arr(rec(r.json).orders)[0] ?? r.json);
      const carrierStatus = str(rawItem.state) || str(rawItem.status) || 'CREATED';
      const hist = arr(rawItem.history).length ? arr(rawItem.history) : arr(rawItem.operations);
      return {
        externalId: str(rawItem.id) || req.externalId,
        trackingNumber: str(rawItem.barcode) || req.trackingNumber,
        carrierStatus,
        normalizedStatus: normalizeRussianPostStatus(carrierStatus),
        events: hist.map(ev => {
          const e = rec(ev);
          const code = str(e.status) || str(e['oper-type']) || str(e.code);
          return {
            at: str(e.date) || str(e['oper-date']) || new Date().toISOString(),
            code,
            description: str(e.description) || str(e['oper-attr']) || code,
            location: str(e.city) || str(e['index-oper']) || undefined,
            normalizedStatus: normalizeRussianPostStatus(code),
          };
        }),
        raw: r.json,
      };
    },
    async listPickupPoints(req) {
      const qs = new URLSearchParams();
      const address = [req.city, req.query].filter(Boolean).join(' ').trim();
      if (address) qs.set('address', address);
      qs.set('top', String(req.limit ?? 50));
      const r = await api('GET', `/postoffice/1.0/by-address?${qs}`);
      const list = Array.isArray(r.json) ? r.json : arr(rec(r.json).postoffices);
      const q = req.query?.trim().toLowerCase() ?? '';
      const out: CarrierPickupPoint[] = [];
      for (const raw of list) {
        const p = rec(raw);
        const postalCode = str(p['postal-code']) || str(p.code);
        const addr = str(p['address-source']) || str(p.address);
        const city = str(p.settlement) || str(p.city) || undefined;
        const name = str(p.name) || (postalCode ? `ОПС ${postalCode}` : addr);
        if (q && !`${name} ${addr} ${city ?? ''}`.toLowerCase().includes(q)) continue;
        out.push({
          code: postalCode,
          name,
          address: addr,
          city,
          lat: num(p.latitude),
          lon: num(p.longitude),
          workSchedule: str(p['working-hours']) || str(p.workSchedule) || undefined,
          phone: str(p.phone) || undefined,
          type: str(p['type-code']) || 'post_office',
        });
        if (req.limit && out.length >= req.limit) break;
      }
      return out;
    },
    async listInvoices(req) {
      const qs = new URLSearchParams({ dateFrom: req.from, dateTo: req.to });
      const r = await api('GET', `/1.0/shipment/search?${qs}`);
      const rows = Array.isArray(r.json) ? r.json : arr(rec(r.json).orders).length ? arr(rec(r.json).orders) : arr(rec(r.json).shipments);
      return rows.map(raw => {
        const item = rec(raw);
        const id = str(item.id);
        const amount = item.price !== undefined
          ? carrierMoney(item.price)
          : (kopecksToRub(item['total-rate'] ?? item['total-rate-wo-vat']) ?? '0.00');
        return {
          invoiceNumber: str(item['batch-name']) || str(item.invoiceNumber) || `RP-${req.from}`,
          trackingNumber: str(item.barcode) || id,
          externalId: id || undefined,
          billedAmount: amount,
          status: str(item.state) || str(item.status) || undefined,
          billedAt: str(item['created-date']) || str(item.date) || undefined,
          raw: item,
        } satisfies CarrierInvoiceLine;
      });
    },
  };
}
