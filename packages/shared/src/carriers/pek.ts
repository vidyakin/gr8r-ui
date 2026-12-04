/* Адаптер ПЭК (задача 1225): сборные грузы (терминалы, габариты, паллеты, обрешётка, страховка), этикетка, трекинг, счета. */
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
  parseGpsPair,
  rec,
  resolvePlaces,
  resolveVolumeM3,
  str,
  weightKgNum,
} from '../delivery-carriers-helpers';

const PEK_STATUS_MAP: Record<string, DeliveryStatus> = {
  NEW: 'new',
  CREATED: 'new',
  PREREGISTERED: 'new',
  ACCEPTED: 'new',
  ASSIGNED: 'assigned',
  PICKUP_SCHEDULED: 'assigned',
  WAITING_INTAKE: 'assigned',
  IN_TRANSIT: 'in_transit',
  ON_WAY: 'in_transit',
  ARRIVED: 'in_transit',
  AT_TERMINAL: 'in_transit',
  DELIVERING: 'in_transit',
  DELIVERED: 'delivered',
  ISSUED: 'delivered',
  COMPLETED: 'delivered',
  CANCELLED: 'failed',
  CANCELED: 'failed',
  RETURNED: 'failed',
  FAILED: 'failed',
};

export function normalizePekStatus(code: string): DeliveryStatus {
  return normalizeByMap(PEK_STATUS_MAP, code, 'in_transit');
}

export function createPekAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const base = resolveCarrierBaseUrl(cfg);

  function authHeader(): string {
    const login = needCred(cfg.credentials, 'login', 'PEK');
    const apiKey = needCred(cfg.credentials, 'api_key', 'PEK');
    return `Basic ${Buffer.from(`${login}:${apiKey}`).toString('base64')}`;
  }

  async function post(path: string, body: unknown) {
    const r = await cfg.fetch({
      method: 'POST',
      url: `${base}${path}`,
      headers: { authorization: authHeader(), 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(body),
    });
    checkCarrierReply(r, `PEK ${path}`);
    const b = rec(r.json);
    const errMsg = str(b.error) || str(rec(b.error).message);
    if (b.error && errMsg) {
      throw new CarrierApiError(classifyCarrierErrorMessage(errMsg), `PEK: ${errMsg}`, r.status);
    }
    return r;
  }

  function buildCargos(req: { weightKg: string; lengthCm?: number; widthCm?: number; heightCm?: number; volumeM3?: string; places?: number; pallets?: number; oversized?: boolean; rigidPackaging?: boolean }) {
    const l = cmToM(req.lengthCm, 40);
    const w = cmToM(req.widthCm, 30);
    const h = cmToM(req.heightCm, 30);
    return [{
      length: l,
      width: w,
      height: h,
      volume: resolveVolumeM3(req),
      weight: weightKgNum(req.weightKg),
      maxSize: Math.max(l, w, h),
      seatingCount: resolvePlaces(req.places),
      palletsCount: req.pallets ?? 0,
      isHP: !!req.rigidPackaging,
      isOversize: !!req.oversized,
    }];
  }

  return {
    provider: 'pek',
    async quote(req) {
      const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : 'door');
      const r = await post('/calculator/calculateprice/', {
        senderCityName: req.fromCity || cfg.settings?.senderCity || '',
        senderAddress: req.fromAddress || cfg.settings?.senderAddress || '',
        receiverCityName: req.toCity || '',
        receiverAddress: req.toAddress,
        isPickUp: false,
        isDelivery: mode === 'door',
        ...(req.pickupPointCode ? { receiverWarehouseId: req.pickupPointCode } : {}),
        insuranceCost: Number(req.declaredValue) || 0,
        cargos: buildCargos(req),
      });
      const b = rec(r.json);
      const out: CarrierQuoteOption[] = [];
      for (const raw of arr(b.transfers)) {
        const t = rec(raw);
        if (t.hasError) continue;
        const code = str(t.transportingTypeCode) || str(t.transportType) || 'auto';
        out.push({
          tariffCode: code,
          tariffName: str(t.transportingTypeName) || `ПЭК (${code})`,
          mode,
          price: carrierMoney(t.costTotal ?? t.costDelivery ?? t.price),
          currency: 'RUB',
          minDays: num(t.minDays ?? rec(t.periods).min),
          maxDays: num(t.maxDays ?? rec(t.periods).max),
          raw: t,
        });
      }
      if (!out.length && (b.costTotal !== undefined || b.price !== undefined)) {
        out.push({
          tariffCode: req.tariffCode || 'auto',
          tariffName: 'ПЭК — Сборный груз',
          mode,
          price: carrierMoney(b.costTotal ?? b.price),
          currency: 'RUB',
          minDays: num(b.minDays),
          maxDays: num(b.maxDays),
          raw: b,
        });
      }
      return out;
    },
    async createShipment(req) {
      const mode: CarrierMode = req.mode ?? (req.pickupPointCode ? 'pickup' : 'door');
      const r = await post('/preregistration/submit/', {
        orderNumber: req.orderNumber,
        tariffCode: req.tariffCode || cfg.settings?.defaultTariff || 'auto',
        sender: {
          title: req.senderName || cfg.settings?.senderName || 'Отправитель',
          phone: req.senderPhone || cfg.settings?.senderPhone || '+70000000000',
          city: req.fromCity || cfg.settings?.senderCity || '',
          address: req.fromAddress || cfg.settings?.senderAddress || '',
        },
        receiver: {
          title: req.recipientName,
          phone: req.recipientPhone,
          ...(req.recipientEmail ? { email: req.recipientEmail } : {}),
          city: req.toCity || '',
          address: req.toAddress,
          ...(req.pickupPointCode ? { warehouseId: req.pickupPointCode } : {}),
        },
        isDelivery: mode === 'door',
        insuranceCost: Number(req.declaredValue) || 0,
        comment: req.comment ?? '',
        cargos: buildCargos(req),
      });
      const b = rec(r.json);
      const first = arr(b.cargos)[0] ? rec(arr(b.cargos)[0]) : b;
      const externalId = str(first.documentId) || str(first.cargoCode) || str(b.id);
      if (!externalId) throw new CarrierApiError('permanent', 'PEK did not return cargoCode');
      const status = str(first.status) || str(b.status) || 'PREREGISTERED';
      return {
        externalId,
        trackingNumber: str(first.cargoCode) || str(first.trackingNumber) || externalId,
        status,
        normalizedStatus: normalizePekStatus(status),
        cost: carrierNullableMoney(first.costTotal ?? first.cost ?? b.costTotal),
        raw: b,
      };
    },
    async getLabel(req) {
      const cargoCode = req.trackingNumber || req.externalId;
      if (!cargoCode) throw new CarrierApiError('permanent', 'PEK label requires cargoCode');
      const r = await post('/cargos/stickers/', { cargoCodes: [cargoCode], format: req.format ?? 'pdf' });
      const direct = extractLabelReply(r);
      if (direct) return direct;
      const b = rec(r.json);
      const first = arr(b.stickers)[0] ? rec(arr(b.stickers)[0]) : b;
      const url = str(first.url);
      if (url) return { mime: 'application/pdf', url };
      const dataBase64 = str(first.base64) || str(first.pdf);
      if (dataBase64) return { mime: 'application/pdf', dataBase64 };
      throw new CarrierApiError('permanent', 'PEK label response has no PDF or URL');
    },
    async getTracking(req) {
      const cargoCode = req.trackingNumber || req.externalId || '';
      const r = await post('/cargos/status/', { cargoCodes: [cargoCode] });
      const b = rec(r.json);
      const first = arr(b.cargos)[0] ? rec(arr(b.cargos)[0]) : b;
      const carrierStatus = str(first.cargoStatus) || str(first.status) || 'PREREGISTERED';
      const hist = arr(first.history).length ? arr(first.history) : arr(first.events);
      return {
        externalId: str(first.documentId) || req.externalId,
        trackingNumber: str(first.cargoCode) || req.trackingNumber,
        carrierStatus,
        normalizedStatus: normalizePekStatus(carrierStatus),
        events: hist.map(ev => {
          const e = rec(ev);
          const code = str(e.status) || str(e.code);
          return {
            at: str(e.date) || str(e.at) || new Date().toISOString(),
            code,
            description: str(e.statusName) || str(e.description) || code,
            location: str(e.city) || str(e.branch) || undefined,
            normalizedStatus: normalizePekStatus(code),
          };
        }),
        raw: r.json,
      };
    },
    async listPickupPoints(req) {
      const r = await post('/branches/all/', req.city ? { city: req.city } : {});
      const b = rec(r.json);
      const branches = arr(b.branches).length ? arr(b.branches) : arr(r.json);
      const q = req.query?.trim().toLowerCase() ?? '';
      const cityFilter = req.city?.trim().toLowerCase() ?? '';
      const out: CarrierPickupPoint[] = [];
      for (const raw of branches) {
        const br = rec(raw);
        const city = str(br.city) || str(br.title) || undefined;
        if (cityFilter && city && !city.toLowerCase().includes(cityFilter)) continue;
        const divs = arr(br.divisions).length ? arr(br.divisions) : [br];
        for (const dRaw of divs) {
          const d = rec(dRaw);
          const name = str(d.name) || str(br.title) || str(d.id);
          const address = str(d.address) || str(br.address);
          if (q && !`${name} ${address} ${city ?? ''}`.toLowerCase().includes(q)) continue;
          const gps = parseGpsPair(d.coordinates ?? br.coordinates);
          out.push({
            code: str(d.id) || str(d.code) || str(br.bitrixId),
            name,
            address,
            city,
            lat: num(d.latitude) ?? gps.lat,
            lon: num(d.longitude) ?? gps.lon,
            workSchedule: str(d.schedule) || str(br.schedule) || undefined,
            phone: str(d.phone) || str(br.phone) || undefined,
            type: 'terminal',
          });
          if (req.limit && out.length >= req.limit) return out;
        }
      }
      return out;
    },
    async listInvoices(req) {
      const r = await post('/finance/invoices/', { dateFrom: req.from, dateTo: req.to });
      const b = rec(r.json);
      const rows = arr(b.invoices).length ? arr(b.invoices) : arr(b.cargos).length ? arr(b.cargos) : arr(r.json);
      return rows.map(raw => {
        const item = rec(raw);
        const cargoCode = str(item.cargoCode) || str(item.trackingNumber);
        return {
          invoiceNumber: str(item.invoiceNumber) || str(item.number) || `PEK-${req.from}`,
          trackingNumber: cargoCode || str(item.documentId),
          externalId: str(item.documentId) || undefined,
          billedAmount: carrierMoney(item.amount ?? item.costTotal ?? item.sum),
          status: str(item.status) || undefined,
          billedAt: str(item.date) || undefined,
          raw: item,
        } satisfies CarrierInvoiceLine;
      });
    },
  };
}
