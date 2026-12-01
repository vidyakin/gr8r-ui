/* Адаптер Деловые Линии (задача 1225): сборные грузы (терминалы, габариты, паллеты, обрешётка, страховка), этикетка, трекинг, счета. */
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
  cmToM,
  needCred,
  normalizeByMap,
  num,
  rec,
  resolvePlaces,
  resolveVolumeM3,
  str,
  weightKgNum,
} from '../delivery-carriers-helpers';

const DELLIN_STATUS_MAP: Record<string, DeliveryStatus> = {
  PROCESSING: 'new',
  DRAFT: 'new',
  CREATED: 'new',
  ACCEPTED: 'new',
  PICKUP: 'assigned',
  ASSIGNED: 'assigned',
  WAITING: 'assigned',
  INWAY: 'in_transit',
  IN_TRANSIT: 'in_transit',
  ARRIVAL: 'in_transit',
  ARRIVED: 'in_transit',
  ON_TERMINAL: 'in_transit',
  DELIVERING: 'in_transit',
  DELIVERY: 'in_transit',
  FINISHED: 'delivered',
  DELIVERED: 'delivered',
  ISSUED: 'delivered',
  COMPLETED: 'delivered',
  DECLINED: 'failed',
  CANCELLED: 'failed',
  CANCELED: 'failed',
  FAILED: 'failed',
  RETURNED: 'failed',
};

export function normalizeDellinStatus(code: string): DeliveryStatus {
  return normalizeByMap(DELLIN_STATUS_MAP, code, 'in_transit');
}

const DELLIN_TARIFF_NAMES: Record<string, string> = {
  auto: 'Деловые Линии — Автоперевозка',
  express: 'Деловые Линии — Экспресс',
  avia: 'Деловые Линии — Авиа',
};

export function createDellinAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const base = resolveCarrierBaseUrl(cfg);
  const appkey = () => needCred(cfg.credentials, 'appkey', 'Dellin');
  let cachedSession: string | null = null;

  function checkDellinJsonError(json: unknown, status: number): void {
    const b = rec(json);
    const errors = arr(b.errors);
    if (!errors.length && !b.error) return;
    const first = errors[0] ? rec(errors[0]) : rec(b.error);
    const msg = str(first.detail) || str(first.title) || str(b.error) || 'Dellin API error';
    throw new CarrierApiError(classifyCarrierErrorMessage(msg), `Dellin: ${msg}`, status);
  }

  async function post(path: string, body: Record<string, unknown>) {
    const r = await cfg.fetch({
      method: 'POST',
      url: `${base}${path}`,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    checkCarrierReply(r, `Dellin ${path}`);
    checkDellinJsonError(r.json, r.status);
    return r;
  }

  async function sessionId(): Promise<string | undefined> {
    const login = cfg.credentials.login?.trim();
    const password = cfg.credentials.password?.trim();
    if (!login || !password) return undefined;
    if (cachedSession) return cachedSession;
    const r = await post('/v3/auth/login.json', { appkey: appkey(), login, password });
    const data = rec(r.json);
    const sid = str(rec(data.data).sessionID) || str(data.sessionID);
    if (!sid) throw new CarrierApiError('auth', 'Dellin login did not return sessionID');
    cachedSession = sid;
    return sid;
  }

  function buildCargo(req: { weightKg: string; lengthCm?: number; widthCm?: number; heightCm?: number; volumeM3?: string; places?: number; pallets?: number; oversized?: boolean; rigidPackaging?: boolean; declaredValue?: string }) {
    const weight = weightKgNum(req.weightKg);
    const volume = resolveVolumeM3(req);
    const statedValue = Number(req.declaredValue) || 0;
    return {
      quantity: resolvePlaces(req.places),
      length: cmToM(req.lengthCm, 40),
      width: cmToM(req.widthCm, 30),
      height: cmToM(req.heightCm, 30),
      totalWeight: weight,
      totalVolume: volume,
      ...(req.pallets ? { pallets: req.pallets } : {}),
      ...(req.oversized ? { oversizedWeight: weight, oversizedVolume: volume } : {}),
      ...(req.rigidPackaging ? { packages: [{ uid: '0x9f59d70c470b14d94c68613f47e85549', count: resolvePlaces(req.places) }] } : {}),
      ...(statedValue > 0 ? { insurance: { statedValue, term: true } } : {}),
    };
  }

  return {
    provider: 'dellin',
    async quote(req) {
      const sid = await sessionId();
      const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : 'door');
      const r = await post('/v2/calculator.json', {
        appkey: appkey(),
        ...(sid ? { sessionID: sid } : {}),
        delivery: {
          deliveryType: { type: req.tariffCode || 'auto' },
          derival: {
            variant: 'address',
            address: { search: req.fromAddress || cfg.settings?.senderAddress || req.fromCity || cfg.settings?.senderCity || 'Москва' },
          },
          arrival: req.pickupPointCode || mode === 'pickup'
            ? { variant: 'terminal', ...(req.pickupPointCode ? { terminalID: req.pickupPointCode } : { address: { search: req.toCity || req.toAddress } }) }
            : { variant: 'address', address: { search: req.toAddress || req.toCity || '' } },
        },
        cargo: buildCargo(req),
      });
      const root = rec(r.json);
      const data = rec(root.data);
      const out: CarrierQuoteOption[] = [];
      const avail = rec(data.availableDeliveryTypes);
      const entries = Object.keys(avail).length ? Object.entries(avail) : [];
      for (const [code, val] of entries) {
        if (val == null || val === false) continue;
        const item = rec(val);
        const priceVal = typeof val === 'number' || typeof val === 'string' ? val : item.price ?? item.totalSum;
        if (priceVal === undefined || priceVal === null) continue;
        const time = rec(item.deliveryTime ?? data.deliveryTime);
        out.push({
          tariffCode: code,
          tariffName: str(item.name) || DELLIN_TARIFF_NAMES[code] || `Деловые Линии (${code})`,
          mode,
          price: carrierMoney(priceVal),
          currency: 'RUB',
          minDays: num(time.min ?? time.minDays ?? item.minDays),
          maxDays: num(time.max ?? time.maxDays ?? item.maxDays),
          raw: item,
        });
      }
      if (!out.length && (data.price !== undefined || root.price !== undefined)) {
        const time = rec(data.deliveryTime);
        const code = req.tariffCode || 'auto';
        out.push({
          tariffCode: code,
          tariffName: DELLIN_TARIFF_NAMES[code] || `Деловые Линии (${code})`,
          mode,
          price: carrierMoney(data.price ?? root.price),
          currency: 'RUB',
          minDays: num(time.min ?? data.minDays),
          maxDays: num(time.max ?? data.maxDays),
          raw: data,
        });
      }
      return out;
    },
    async createShipment(req) {
      const sid = await sessionId();
      const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : 'door');
      const r = await post('/v2/request.json', {
        appkey: appkey(),
        ...(sid ? { sessionID: sid } : {}),
        delivery: {
          deliveryType: { type: req.tariffCode || cfg.settings?.defaultTariff || 'auto' },
          derival: {
            variant: 'address',
            address: { search: req.fromAddress || cfg.settings?.senderAddress || req.fromCity || cfg.settings?.senderCity || '' },
          },
          arrival: mode === 'pickup' || req.pickupPointCode
            ? { variant: 'terminal', ...(req.pickupPointCode ? { terminalID: req.pickupPointCode } : { address: { search: req.toCity || req.toAddress } }) }
            : { variant: 'address', address: { search: req.toAddress } },
        },
        members: {
          requester: { role: 'sender' },
          sender: { name: req.senderName || cfg.settings?.senderName || 'Отправитель', phone: req.senderPhone || cfg.settings?.senderPhone || '+70000000000' },
          receiver: { name: req.recipientName, phone: req.recipientPhone, ...(req.recipientEmail ? { email: req.recipientEmail } : {}) },
        },
        cargo: buildCargo(req),
        productInfo: { orderNumber: req.orderNumber, comment: req.comment ?? '' },
      });
      const root = rec(r.json);
      const data = Object.keys(rec(root.data)).length ? rec(root.data) : root;
      const externalId = str(data.requestID) || str(data.id) || str(data.orderId);
      if (!externalId) throw new CarrierApiError('permanent', 'Dellin did not return requestID');
      const status = str(data.state) || str(data.status) || 'processing';
      return {
        externalId,
        trackingNumber: str(data.tracker) || str(data.barcode) || externalId,
        status,
        normalizedStatus: normalizeDellinStatus(status),
        cost: carrierNullableMoney(data.price ?? data.totalSum),
        raw: root,
      };
    },
    async getLabel(req) {
      const requestID = req.externalId || req.trackingNumber;
      if (!requestID) throw new CarrierApiError('permanent', 'Dellin label requires externalId');
      const sid = await sessionId();
      const r = await post('/v1/printable_documents.json', { appkey: appkey(), ...(sid ? { sessionID: sid } : {}), requestID, type: 'sticker' });
      const direct = extractLabelReply(r);
      if (direct) return direct;
      const data = rec(rec(r.json).data);
      const url = str(data.url);
      if (url) return { mime: 'application/pdf', url };
      const base64 = str(data.base64) || str(data.pdf);
      if (base64) return { mime: 'application/pdf', dataBase64: base64 };
      throw new CarrierApiError('permanent', 'Dellin label response has no PDF or URL');
    },
    async getTracking(req) {
      const id = req.externalId || req.trackingNumber || '';
      const sid = await sessionId();
      const r = await post('/v3/orders.json', { appkey: appkey(), ...(sid ? { sessionID: sid } : {}), docIds: [id] });
      const root = rec(r.json);
      const list = arr(root.orders).length ? arr(root.orders) : arr(rec(root.data).orders);
      const o = rec(list[0] ?? root.data ?? root);
      const carrierStatus = str(o.state) || str(o.status) || 'processing';
      const hist = arr(o.history).length ? arr(o.history) : arr(o.stateHistory);
      return {
        externalId: str(o.orderId) || str(o.requestID) || req.externalId,
        trackingNumber: str(o.tracker) || str(o.barcode) || req.trackingNumber,
        carrierStatus,
        normalizedStatus: normalizeDellinStatus(carrierStatus),
        events: hist.map(ev => {
          const e = rec(ev);
          const code = str(e.state) || str(e.status) || str(e.code);
          return {
            at: str(e.date) || str(e.at) || new Date().toISOString(),
            code,
            description: str(e.stateName) || str(e.description) || code,
            location: str(e.city) || str(e.terminal) || undefined,
            normalizedStatus: normalizeDellinStatus(code),
          };
        }),
        raw: r.json,
      };
    },
    async listPickupPoints(req) {
      const r = await post('/v3/public/terminals.json', { appkey: appkey(), ...(req.city ? { city: req.city } : {}) });
      const root = rec(r.json);
      const rawList = arr(root.terminals).length ? arr(root.terminals) : arr(rec(root.data).terminals);
      const q = req.query?.trim().toLowerCase() ?? '';
      const cityFilter = req.city?.trim().toLowerCase() ?? '';
      const out: CarrierPickupPoint[] = [];
      for (const raw of rawList) {
        const p = rec(raw);
        const city = str(p.cityName) || str(p.city) || undefined;
        if (cityFilter && city && !city.toLowerCase().includes(cityFilter)) continue;
        const name = str(p.name) || str(p.id);
        const address = str(p.fullAddress) || str(p.address);
        if (q && !`${name} ${address} ${city ?? ''}`.toLowerCase().includes(q)) continue;
        out.push({
          code: str(p.id) || str(p.code),
          name,
          address,
          city,
          lat: num(p.latitude ?? p.lat),
          lon: num(p.longitude ?? p.lon),
          workSchedule: str(p.worktables) || str(p.workSchedule) || undefined,
          phone: str(p.phone) || undefined,
          type: 'terminal',
        });
        if (req.limit && out.length >= req.limit) break;
      }
      return out;
    },
    async listInvoices(req) {
      const sid = await sessionId();
      const r = await post('/v1/customers/mutual_settlements.json', {
        appkey: appkey(),
        ...(sid ? { sessionID: sid } : {}),
        dateStart: req.from,
        dateEnd: req.to,
      });
      const root = rec(r.json);
      const rows = arr(root.orders).length ? arr(root.orders) : arr(root.documents).length ? arr(root.documents) : arr(root.data);
      return rows.map(raw => {
        const item = rec(raw);
        const ext = str(item.orderId) || str(item.requestID);
        return {
          invoiceNumber: str(item.invoiceNumber) || str(item.docNumber) || `DL-${req.from}`,
          trackingNumber: str(item.tracker) || str(item.barcode) || ext,
          externalId: ext || undefined,
          billedAmount: carrierMoney(item.sum ?? item.totalSum ?? item.billedAmount),
          status: str(item.state) || str(item.status) || undefined,
          billedAt: str(item.date) || undefined,
          raw: item,
        } satisfies CarrierInvoiceLine;
      });
    },
  };
}
