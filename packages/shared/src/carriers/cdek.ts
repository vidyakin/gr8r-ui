/* Адаптер СДЭК API v2 (задача 1215): расчёт тарифов, отправление, этикетка, трекинг, ПВЗ, реестры. */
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

const CDEK_STATUS_MAP: Record<string, DeliveryStatus> = {
  CREATED: 'new',
  ACCEPTED: 'new',
  READY_FOR_SHIPMENT_IN_SENDER_CITY: 'assigned',
  TAKEN_BY_TRANSPORTER_FROM_SENDER_CITY: 'in_transit',
  SENT_TO_TRANSIT_CITY: 'in_transit',
  ACCEPTED_AT_TRANSIT_WAREHOUSE: 'in_transit',
  ACCEPTED_AT_PICK_UP_POINT: 'in_transit',
  IN_TRANSIT: 'in_transit',
  DELIVERED: 'delivered',
  NOT_DELIVERED: 'failed',
  RETURNED: 'failed',
  INVALID: 'failed',
  REMOVED: 'failed',
};

export function normalizeCdekStatus(code: string): DeliveryStatus {
  return normalizeByMap(CDEK_STATUS_MAP, code, 'in_transit');
}

export function createCdekAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const base = resolveCarrierBaseUrl(cfg);
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  let cachedToken: string | null = null;

  async function token(): Promise<string> {
    if (cachedToken) return cachedToken;
    const id = needCred(cfg.credentials, 'account', 'CDEK');
    const secret = needCred(cfg.credentials, 'secure_password', 'CDEK');
    const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret });
    const r = await cfg.fetch({
      method: 'POST',
      url: `${base}/oauth/token`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
    });
    if (r.status === 400 || r.status === 401) throw new CarrierApiError('auth', `CDEK OAuth failed (HTTP ${r.status})`, r.status);
    checkCarrierReply(r, 'CDEK OAuth');
    const tok = str(rec(r.json).access_token);
    if (!tok) throw new CarrierApiError('auth', 'CDEK OAuth did not return access_token');
    cachedToken = tok;
    return tok;
  }

  async function api(method: 'GET' | 'POST', path: string, body?: unknown) {
    const tok = await token();
    const r = await cfg.fetch({
      method,
      url: `${base}${path}`,
      headers: { authorization: `Bearer ${tok}`, accept: 'application/json', ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    checkCarrierReply(r, `CDEK ${path}`);
    return r;
  }

  return {
    provider: 'cdek',
    async quote(req) {
      const fromLoc = { city: req.fromCity || cfg.settings?.senderCity || '', address: req.fromAddress || cfg.settings?.senderAddress || '' };
      const toLoc = { city: req.toCity || '', address: req.toAddress };
      const r = await api('POST', '/calculator/tarifflist', {
        from_location: fromLoc,
        to_location: toLoc,
        packages: [{ weight: weightGrams(req.weightKg), length: req.lengthCm ?? 20, width: req.widthCm ?? 20, height: req.heightCm ?? 10 }],
      });
      const out: CarrierQuoteOption[] = [];
      for (const raw of arr(rec(r.json).tariff_codes)) {
        const t = rec(raw);
        const dm = num(t.delivery_mode);
        const mode: CarrierMode = dm === 2 || dm === 4 || dm === 7 ? 'pickup' : 'door';
        if (req.mode && req.mode !== mode) continue;
        out.push({
          tariffCode: str(t.tariff_code),
          tariffName: str(t.tariff_name) || `Тариф ${str(t.tariff_code)}`,
          mode,
          price: carrierMoney(t.delivery_sum),
          currency: 'RUB',
          minDays: num(t.period_min),
          maxDays: num(t.period_max),
          raw: t,
        });
      }
      return out;
    },
    async createShipment(req) {
      const tariffCode = Number(req.tariffCode || cfg.settings?.defaultTariff || 136);
      const payload = {
        type: 1,
        number: req.orderNumber,
        tariff_code: Number.isFinite(tariffCode) ? tariffCode : 136,
        comment: req.comment ?? '',
        from_location: { city: req.fromCity || cfg.settings?.senderCity || '', address: req.fromAddress || cfg.settings?.senderAddress || '' },
        ...(req.pickupPointCode ? { delivery_point: req.pickupPointCode } : { to_location: { city: req.toCity || '', address: req.toAddress } }),
        sender: { name: req.senderName || cfg.settings?.senderName || 'Отправитель', phones: [{ number: req.senderPhone || cfg.settings?.senderPhone || '+70000000000' }] },
        recipient: { name: req.recipientName, phones: [{ number: req.recipientPhone }], ...(req.recipientEmail ? { email: req.recipientEmail } : {}) },
        packages: [{
          number: req.orderNumber,
          weight: weightGrams(req.weightKg),
          length: req.lengthCm ?? 20,
          width: req.widthCm ?? 20,
          height: req.heightCm ?? 10,
          items: (req.items?.length ? req.items : [{ name: 'Товар', qty: 1, price: req.declaredValue ?? '0', weightKg: req.weightKg }]).map((it, idx) => ({
            name: it.name,
            ware_key: `item-${idx + 1}`,
            payment: { value: 0 },
            cost: Number(it.price) || 0,
            weight: weightGrams(it.weightKg ?? req.weightKg),
            amount: it.qty,
          })),
        }],
      };
      const r = await api('POST', '/orders', payload);
      const b = rec(r.json);
      const entity = rec(b.entity);
      const uuid = str(entity.uuid);
      if (!uuid) throw new CarrierApiError('permanent', 'CDEK did not return order uuid');
      const status = str(arr(entity.statuses)[0] ? rec(arr(entity.statuses)[0]).code : '') || 'CREATED';
      const trackingNumber = str(entity.cdek_number) || uuid;
      return {
        externalId: uuid,
        trackingNumber,
        status,
        normalizedStatus: normalizeCdekStatus(status),
        cost: carrierNullableMoney(rec(entity.delivery_detail).total_sum ?? b.total_sum),
        raw: b,
      };
    },
    async getLabel(req) {
      const uuid = req.externalId || req.trackingNumber;
      if (!uuid) throw new CarrierApiError('permanent', 'CDEK label requires externalId');
      const createRes = await api('POST', '/print/barcodes', { orders: [{ order_uuid: uuid }], copy_count: 1 });
      const direct = extractLabelReply(createRes);
      if (direct) return direct;
      const printUuid = str(rec(rec(createRes.json).entity).uuid);
      if (!printUuid) throw new CarrierApiError('permanent', 'CDEK did not return barcode print uuid');
      for (let i = 0; i < 3; i++) {
        const info = await api('GET', `/print/barcodes/${encodeURIComponent(printUuid)}`);
        const parsed = extractLabelReply(info);
        if (parsed) return parsed;
        const entity = rec(rec(info.json).entity);
        const url = str(entity.url);
        if (url) {
          const tok = await token();
          const pdf = await cfg.fetch({ method: 'GET', url, headers: { authorization: `Bearer ${tok}` } });
          checkCarrierReply(pdf, 'CDEK barcode PDF');
          const lbl = extractLabelReply(pdf);
          if (lbl) return lbl;
          return { mime: 'application/pdf', url };
        }
        await sleep(200);
      }
      throw new CarrierApiError('transient', 'CDEK barcode PDF is not ready yet');
    },
    async getTracking(req) {
      const path = req.externalId ? `/orders/${encodeURIComponent(req.externalId)}` : `/orders?cdek_number=${encodeURIComponent(req.trackingNumber ?? '')}`;
      const r = await api('GET', path);
      const entity = rec(rec(r.json).entity);
      const statuses = arr(entity.statuses).map(s => rec(s));
      const latest = statuses[0] ?? {};
      const carrierStatus = str(latest.code) || str(latest.name) || 'CREATED';
      return {
        externalId: str(entity.uuid) || req.externalId,
        trackingNumber: str(entity.cdek_number) || req.trackingNumber,
        carrierStatus,
        normalizedStatus: normalizeCdekStatus(carrierStatus),
        events: statuses.map(s => ({
          at: str(s.date_time) || new Date().toISOString(),
          code: str(s.code),
          description: str(s.name) || str(s.code),
          location: str(s.city) || undefined,
          normalizedStatus: normalizeCdekStatus(str(s.code)),
        })),
        raw: r.json,
      };
    },
    async listPickupPoints(req) {
      const qs = new URLSearchParams({ type: 'PVZ' });
      if (req.city) qs.set('city', req.city);
      const r = await api('GET', `/deliverypoints?${qs}`);
      const items = arr(r.json);
      const q = req.query?.trim().toLowerCase() ?? '';
      const out: CarrierPickupPoint[] = [];
      for (const raw of items) {
        const p = rec(raw);
        const loc = rec(p.location);
        const address = str(loc.address_full) || str(loc.address);
        const name = str(p.name) || str(p.code);
        if (q && !`${name} ${address} ${str(loc.city)}`.toLowerCase().includes(q)) continue;
        out.push({
          code: str(p.code),
          name,
          address,
          city: str(loc.city) || undefined,
          lat: num(loc.latitude),
          lon: num(loc.longitude),
          workSchedule: str(p.work_time) || undefined,
          phone: str(rec(arr(p.phones)[0]).number) || undefined,
          type: str(p.type) || undefined,
        });
        if (req.limit && out.length >= req.limit) break;
      }
      return out;
    },
    async listInvoices(req) {
      const qs = new URLSearchParams({ date_beg: req.from, date_end: req.to });
      const r = await api('GET', `/registries?${qs}`);
      const rows = arr(rec(r.json).registries).length ? arr(rec(r.json).registries) : arr(r.json);
      const out: CarrierInvoiceLine[] = [];
      for (const raw of rows) {
        const reg = rec(raw);
        const invNum = str(reg.registry_number) || str(reg.invoice_number) || str(reg.number);
        const billedAt = str(reg.date) || undefined;
        const orders = arr(reg.orders);
        if (orders.length) {
          for (const oRaw of orders) {
            const o = rec(oRaw);
            out.push({
              invoiceNumber: invNum,
              trackingNumber: str(o.cdek_number) || str(o.tracking_number) || str(o.order_uuid),
              externalId: str(o.order_uuid) || undefined,
              billedAmount: carrierMoney(o.total_sum ?? o.delivery_sum ?? o.sum),
              status: str(o.status) || undefined,
              billedAt,
              raw: o,
            });
          }
        } else {
          out.push({
            invoiceNumber: invNum,
            trackingNumber: str(reg.cdek_number) || str(reg.tracking_number),
            externalId: str(reg.order_uuid) || undefined,
            billedAmount: carrierMoney(reg.total_sum ?? reg.sum),
            status: str(reg.status) || undefined,
            billedAt,
            raw: reg,
          });
        }
      }
      return out;
    },
  };
}
