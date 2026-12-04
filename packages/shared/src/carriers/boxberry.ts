/* Адаптер Boxberry (задача 1225): расчёт тарифа, создание посылки, этикетка, трекинг, ПВЗ, акты сверки. */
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
  num,
  parseGpsPair,
  rec,
  str,
  weightGrams,
} from '../delivery-carriers-helpers';

const BOXBERRY_STATUS_MAP: Record<string, DeliveryStatus> = {
  '1': 'new',
  CREATED: 'new',
  LOADED: 'new',
  '2': 'assigned',
  READY: 'assigned',
  '5': 'in_transit',
  '10': 'in_transit',
  '11': 'in_transit',
  '12': 'in_transit',
  IN_TRANSIT: 'in_transit',
  '19': 'delivered',
  DELIVERED: 'delivered',
  '13': 'failed',
  '14': 'failed',
  '15': 'failed',
  RETURNED: 'failed',
  CANCELLED: 'failed',
  CANCELED: 'failed',
};

export function normalizeBoxberryStatus(codeOrName: string): DeliveryStatus {
  const upper = codeOrName.trim().toUpperCase();
  if (BOXBERRY_STATUS_MAP[upper]) return BOXBERRY_STATUS_MAP[upper];
  if (/выдано|доставлено/i.test(codeOrName)) return 'delivered';
  if (/возврат|отмен|утилизир/i.test(codeOrName)) return 'failed';
  if (/загружен|принято к доставке/i.test(codeOrName)) return 'new';
  if (/принято на терминале/i.test(codeOrName)) return 'assigned';
  return 'in_transit';
}

export function createBoxberryAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const base = resolveCarrierBaseUrl(cfg);
  const token = () => needCred(cfg.credentials, 'token', 'Boxberry');

  function checkBoxberryError(json: unknown, status: number): void {
    const b = rec(json);
    const err = str(b.err);
    if (err) {
      throw new CarrierApiError(classifyCarrierErrorMessage(err), `Boxberry: ${err}`, status);
    }
  }

  async function getMethod(method: string, params: Record<string, string> = {}) {
    const qs = new URLSearchParams({ token: token(), method, ...params });
    const r = await cfg.fetch({
      method: 'GET',
      url: `${base}/json.php?${qs}`,
      headers: { accept: 'application/json' },
    });
    checkCarrierReply(r, `Boxberry ${method}`);
    checkBoxberryError(r.json, r.status);
    return r;
  }

  async function postMethod(method: string, payload: Record<string, unknown>) {
    const r = await cfg.fetch({
      method: 'POST',
      url: `${base}/json.php`,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ token: token(), method, ...payload }),
    });
    checkCarrierReply(r, `Boxberry ${method}`);
    checkBoxberryError(r.json, r.status);
    return r;
  }

  return {
    provider: 'boxberry',
    async quote(req) {
      const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : 'door');
      const zip = extractPostalCode(req.toAddress);
      const r = await getMethod('DeliveryCosts', {
        weight: String(weightGrams(req.weightKg)),
        height: String(req.heightCm ?? 10),
        width: String(req.widthCm ?? 20),
        depth: String(req.lengthCm ?? 20),
        ordersum: req.declaredValue ?? '0',
        ...(req.pickupPointCode ? { target: req.pickupPointCode } : {}),
        ...(zip ? { zip } : {}),
        ...(req.fromCity || cfg.settings?.senderCity ? { targetstart: req.fromCity || cfg.settings?.senderCity || '' } : {}),
      });
      const b = rec(r.json);
      const items = arr(b.tariffs).length ? arr(b.tariffs) : [b];
      const out: CarrierQuoteOption[] = [];
      for (const raw of items) {
        const t = rec(raw);
        if (t.price === undefined && t.price_base === undefined) continue;
        const optMode: CarrierMode = str(t.mode) === 'door' ? 'door' : str(t.mode) === 'pickup' ? 'pickup' : mode;
        const days = num(t.delivery_period);
        out.push({
          tariffCode: str(t.tariffCode) || (optMode === 'pickup' ? 'pvz' : 'kd'),
          tariffName: str(t.tariffName) || (optMode === 'pickup' ? 'Boxberry до ПВЗ' : 'Boxberry Курьер'),
          mode: optMode,
          price: carrierMoney(t.price ?? t.price_base),
          currency: 'RUB',
          minDays: num(t.min_days) ?? days,
          maxDays: num(t.max_days) ?? days,
          raw: t,
        });
      }
      return out;
    },
    async createShipment(req) {
      const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : 'door');
      const r = await postMethod('ParselCreate', {
        sdata: {
          order_id: req.orderNumber,
          price: Number(req.declaredValue) || 0,
          payment_sum: 0,
          vid: mode === 'pickup' || req.pickupPointCode ? 1 : 2,
          shop: { name: req.pickupPointCode || '' },
          customer: {
            fio: req.recipientName,
            phone: req.recipientPhone,
            ...(req.recipientEmail ? { email: req.recipientEmail } : {}),
            address: req.toAddress,
          },
          weights: {
            weight: weightGrams(req.weightKg),
            x: req.lengthCm ?? 20,
            y: req.widthCm ?? 20,
            z: req.heightCm ?? 10,
          },
          notice: req.comment ?? '',
          items: (req.items?.length ? req.items : [{ name: 'Товар', qty: 1, price: req.declaredValue ?? '0' }]).map(it => ({
            name: it.name,
            quantity: it.qty,
            price: Number(it.price) || 0,
          })),
        },
      });
      const b = rec(r.json);
      const track = str(b.track) || str(b.ImId);
      if (!track) throw new CarrierApiError('permanent', 'Boxberry did not return track');
      const status = str(b.status) || 'CREATED';
      return {
        externalId: track,
        trackingNumber: track,
        status,
        normalizedStatus: normalizeBoxberryStatus(status),
        cost: carrierNullableMoney(b.price ?? b.delivery_sum),
        raw: b,
      };
    },
    async getLabel(req) {
      const imId = req.externalId || req.trackingNumber;
      if (!imId) throw new CarrierApiError('permanent', 'Boxberry label requires ImId');
      const r = await getMethod('ParselCheck', { ImId: imId });
      const parsed = extractLabelReply(r);
      if (parsed) return parsed;
      throw new CarrierApiError('permanent', 'Boxberry label response has no PDF or URL');
    },
    async getTracking(req) {
      const imId = req.trackingNumber || req.externalId || '';
      const r = await getMethod('ListStatusesFull', { ImId: imId });
      const b = rec(r.json);
      const rawList = Array.isArray(r.json) ? r.json : arr(b.statuses);
      const list = rawList.map(ev => rec(ev));
      const latest = list[list.length - 1] ?? {};
      const carrierStatus = str(latest.StatusCode) || str(latest.Name) || 'CREATED';
      return {
        externalId: req.externalId || imId,
        trackingNumber: req.trackingNumber || imId,
        carrierStatus,
        normalizedStatus: normalizeBoxberryStatus(carrierStatus),
        events: list.map(e => {
          const code = str(e.StatusCode) || str(e.Name);
          return {
            at: str(e.Date) || new Date().toISOString(),
            code,
            description: str(e.Name) || str(e.Comment) || code,
            location: str(e.Comment) || undefined,
            normalizedStatus: normalizeBoxberryStatus(code),
          };
        }),
        raw: r.json,
      };
    },
    async listPickupPoints(req) {
      const r = await getMethod('ListPoints', { prepaid: '1', ...(req.city ? { CityName: req.city } : {}) });
      const list = Array.isArray(r.json) ? r.json : arr(rec(r.json).points);
      const cityFilter = req.city?.trim().toLowerCase() ?? '';
      const q = req.query?.trim().toLowerCase() ?? '';
      const out: CarrierPickupPoint[] = [];
      for (const raw of list) {
        const p = rec(raw);
        const city = str(p.CityName) || str(p.City) || undefined;
        if (cityFilter && city && !city.toLowerCase().includes(cityFilter)) continue;
        const name = str(p.Name) || str(p.Code);
        const address = str(p.Address) || str(p.AddressReduce);
        if (q && !`${name} ${address} ${city ?? ''}`.toLowerCase().includes(q)) continue;
        const gps = parseGpsPair(p.GPS);
        out.push({
          code: str(p.Code),
          name,
          address,
          city,
          lat: num(p.Latitude) ?? gps.lat,
          lon: num(p.Longitude) ?? gps.lon,
          workSchedule: str(p.WorkShedule) || str(p.WorkSchedule) || undefined,
          phone: str(p.Phone) || undefined,
          type: str(p.TypeOfOffice) || 'pvz',
        });
        if (req.limit && out.length >= req.limit) break;
      }
      return out;
    },
    async listInvoices(req) {
      const r = await getMethod('ListActs', { from: req.from, to: req.to });
      const rows = Array.isArray(r.json) ? r.json : arr(rec(r.json).acts).length ? arr(rec(r.json).acts) : arr(rec(r.json).items);
      return rows.map(raw => {
        const item = rec(raw);
        const track = str(item.track) || str(item.ImId) || str(item.trackingNumber);
        return {
          invoiceNumber: str(item.act_number) || str(item.invoiceNumber) || `BB-${req.from}`,
          trackingNumber: track,
          externalId: str(item.ImId) || track || undefined,
          billedAmount: carrierMoney(item.sum ?? item.price ?? item.billedAmount),
          status: str(item.status) || undefined,
          billedAt: str(item.date) || undefined,
          raw: item,
        } satisfies CarrierInvoiceLine;
      });
    },
  };
}
