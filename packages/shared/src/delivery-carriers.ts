/* Общий адаптер транспортных компаний и служб доставки (задача 1215, docs/architecture/delivery.md):
   единый интерфейс DeliveryCarrierAdapter на Fetcher (без прямой сети), реестр провайдеров, нормализация статусов и ошибок. */
import type { Fetcher, HttpReply } from './bank-api';
import { dec, fmt } from './decimal';
import type { DeliveryStatus } from './delivery';

export const CARRIER_SECRET_PREFIX = 'carrier.';
export const CARRIER_SETTING_KEY = 'carriers';
export const DELIVERY_CARRIER_TRACK_JOB = 'delivery.carrier_track';

export const CARRIER_PROVIDER_IDS = ['cdek', 'yandex_delivery', 'dellin', 'pek', 'russian_post', 'boxberry'] as const;
export type CarrierProviderId = (typeof CARRIER_PROVIDER_IDS)[number];

export type CarrierMode = 'door' | 'pickup';
export type CarrierReconcileStatus = 'pending' | 'matched' | 'mismatch';
export type CarrierInvoiceStatus = 'matched' | 'mismatch' | 'unmatched';

export interface CarrierProviderMeta {
  id: CarrierProviderId;
  name: string;
  modes: readonly CarrierMode[];
  baseUrl: string;
  sandboxUrl?: string;
  supportsSandbox: boolean;
  supportsFreight: boolean;
  secrets: {
    required: readonly string[];
    optional: readonly string[];
  };
}

export const CARRIER_PROVIDERS: Record<CarrierProviderId, CarrierProviderMeta> = {
  cdek: {
    id: 'cdek',
    name: 'СДЭК',
    modes: ['door', 'pickup'],
    baseUrl: 'https://api.cdek.ru/v2',
    sandboxUrl: 'https://api.edu.cdek.ru/v2',
    supportsSandbox: true,
    supportsFreight: false,
    secrets: { required: ['account', 'secure_password'], optional: [] },
  },
  yandex_delivery: {
    id: 'yandex_delivery',
    name: 'Яндекс.Доставка',
    modes: ['door', 'pickup'],
    baseUrl: 'https://b2b-authproxy.taxi.yandex.net/api/b2b/platform',
    sandboxUrl: 'https://b2b.taxi.tst.yandex.net/api/b2b/platform',
    supportsSandbox: true,
    supportsFreight: false,
    secrets: { required: ['token'], optional: ['platform_id'] },
  },
  dellin: {
    id: 'dellin',
    name: 'Деловые Линии',
    modes: ['door', 'pickup'],
    baseUrl: 'https://api.dellin.ru',
    supportsSandbox: false,
    supportsFreight: true,
    secrets: { required: ['appkey'], optional: ['login', 'password'] },
  },
  pek: {
    id: 'pek',
    name: 'ПЭК',
    modes: ['door', 'pickup'],
    baseUrl: 'https://kabinet.pecom.ru/api/v1',
    supportsSandbox: false,
    supportsFreight: true,
    secrets: { required: ['login', 'api_key'], optional: [] },
  },
  russian_post: {
    id: 'russian_post',
    name: 'Почта России',
    modes: ['door', 'pickup'],
    baseUrl: 'https://otpravka-api.pochta.ru',
    supportsSandbox: false,
    supportsFreight: false,
    secrets: { required: ['token', 'key'], optional: [] },
  },
  boxberry: {
    id: 'boxberry',
    name: 'Boxberry',
    modes: ['door', 'pickup'],
    baseUrl: 'https://api.boxberry.ru',
    supportsSandbox: false,
    supportsFreight: false,
    secrets: { required: ['token'], optional: [] },
  },
};

export const isCarrierProviderId = (v: unknown): v is CarrierProviderId =>
  typeof v === 'string' && (CARRIER_PROVIDER_IDS as readonly string[]).includes(v);

export const carrierSecretKey = (provider: CarrierProviderId, field: string): string =>
  `${CARRIER_SECRET_PREFIX}${provider}.${field}`;

export interface CarrierProviderSettings {
  enabled: boolean;
  sandbox: boolean;
  senderCity: string;
  senderAddress: string;
  senderName: string;
  senderPhone: string;
  defaultTariff: string;
}

export const defaultCarrierSettings = (s?: Partial<CarrierProviderSettings> | null): CarrierProviderSettings => ({
  enabled: s?.enabled ?? false,
  sandbox: s?.sandbox ?? false,
  senderCity: s?.senderCity ?? '',
  senderAddress: s?.senderAddress ?? '',
  senderName: s?.senderName ?? '',
  senderPhone: s?.senderPhone ?? '',
  defaultTariff: s?.defaultTariff ?? '',
});

export type CarrierErrorKind = 'auth' | 'transient' | 'validation' | 'provider' | 'permanent';

export class CarrierApiError extends Error {
  constructor(
    public readonly kind: CarrierErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'CarrierApiError';
  }
}

export function checkCarrierReply(r: HttpReply, what: string): void {
  if (r.status >= 200 && r.status < 300) return;
  if (r.status === 401 || r.status === 403) throw new CarrierApiError('auth', `${what}: access denied (HTTP ${r.status})`, r.status);
  if (r.status === 408 || r.status === 425 || r.status === 429 || r.status >= 500) throw new CarrierApiError('transient', `${what}: HTTP ${r.status}`, r.status);
  if (r.status === 400 || r.status === 422) throw new CarrierApiError('validation', `${what}: HTTP ${r.status}`, r.status);
  throw new CarrierApiError('provider', `${what}: HTTP ${r.status}`, r.status);
}

export interface CarrierFreightParams {
  volumeM3?: string;
  places?: number;
  pallets?: number;
  oversized?: boolean;
  rigidPackaging?: boolean;
}

export interface CarrierQuoteRequest extends CarrierFreightParams {
  fromCity?: string;
  fromAddress?: string;
  toCity?: string;
  toAddress: string;
  pickupPointCode?: string;
  weightKg: string;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  declaredValue?: string;
  mode?: CarrierMode;
  tariffCode?: string;
}

export interface CarrierQuoteOption {
  tariffCode: string;
  tariffName: string;
  mode: CarrierMode;
  price: string;
  currency: string;
  minDays: number | null;
  maxDays: number | null;
  raw?: unknown;
}

export interface CarrierCreateShipmentItem {
  name: string;
  qty: number;
  price: string;
  weightKg?: string;
}

export interface CarrierCreateShipmentRequest extends CarrierFreightParams {
  orderNumber: string;
  tariffCode?: string;
  mode?: CarrierMode;
  fromCity?: string;
  fromAddress?: string;
  senderName?: string;
  senderPhone?: string;
  toCity?: string;
  toAddress: string;
  pickupPointCode?: string;
  recipientName: string;
  recipientPhone: string;
  recipientEmail?: string;
  weightKg: string;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  declaredValue?: string;
  comment?: string;
  items?: CarrierCreateShipmentItem[];
}

export interface CarrierShipmentResult {
  externalId: string;
  trackingNumber: string;
  status: string;
  normalizedStatus: DeliveryStatus;
  cost: string | null;
  raw: unknown;
}

export interface CarrierGetLabelRequest {
  externalId?: string;
  trackingNumber?: string;
  format?: 'pdf' | 'html';
}

export interface CarrierLabelResult {
  mime: string;
  dataBase64?: string;
  url?: string;
  html?: string;
}

export interface CarrierGetTrackingRequest {
  externalId?: string;
  trackingNumber?: string;
}

export interface CarrierTrackingEvent {
  at: string;
  code: string;
  description: string;
  location?: string;
  normalizedStatus?: DeliveryStatus;
}

export interface CarrierTrackingResult {
  externalId?: string;
  trackingNumber?: string;
  carrierStatus: string;
  normalizedStatus: DeliveryStatus;
  events: CarrierTrackingEvent[];
  raw?: unknown;
}

export interface CarrierPickupPointsRequest {
  city?: string;
  query?: string;
  lat?: number;
  lon?: number;
  limit?: number;
}

export interface CarrierPickupPoint {
  code: string;
  name: string;
  address: string;
  city?: string;
  lat: number | null;
  lon: number | null;
  workSchedule?: string;
  phone?: string;
  type?: string;
}

export interface CarrierListInvoicesRequest {
  from: string;
  to: string;
}

export interface CarrierInvoiceLine {
  invoiceNumber: string;
  trackingNumber: string;
  externalId?: string;
  billedAmount: string;
  status?: string;
  billedAt?: string;
  raw?: unknown;
}

export interface DeliveryCarrierAdapter {
  readonly provider: CarrierProviderId;
  quote(req: CarrierQuoteRequest): Promise<CarrierQuoteOption[]>;
  createShipment(req: CarrierCreateShipmentRequest): Promise<CarrierShipmentResult>;
  getLabel(req: CarrierGetLabelRequest): Promise<CarrierLabelResult>;
  getTracking(req: CarrierGetTrackingRequest): Promise<CarrierTrackingResult>;
  listPickupPoints(req: CarrierPickupPointsRequest): Promise<CarrierPickupPoint[]>;
  listInvoices(req: CarrierListInvoicesRequest): Promise<CarrierInvoiceLine[]>;
}

export interface CarrierAdapterConfig {
  provider: CarrierProviderId;
  fetch: Fetcher;
  credentials: Record<string, string>;
  settings?: Partial<CarrierProviderSettings>;
  baseUrl?: string;
  sleep?: (ms: number) => Promise<void>;
}

export function resolveCarrierBaseUrl(cfg: CarrierAdapterConfig): string {
  if (cfg.baseUrl) return cfg.baseUrl.replace(/\/+$/, '');
  const meta = CARRIER_PROVIDERS[cfg.provider];
  return (cfg.settings?.sandbox && meta.sandboxUrl ? meta.sandboxUrl : meta.baseUrl).replace(/\/+$/, '');
}

export function carrierMoney(v: unknown): string {
  if (typeof v === 'number' && Number.isFinite(v)) return fmt(dec(v), 2);
  if (typeof v === 'string' && v.trim() !== '') {
    const clean = v.trim().replace(/\s+/g, '').replace(',', '.');
    if (/^-?\d+(\.\d+)?$/.test(clean)) return fmt(dec(clean), 2);
  }
  return '0.00';
}

export function carrierNullableMoney(v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return fmt(dec(v), 2);
  if (typeof v === 'string' && v.trim() !== '') {
    const clean = v.trim().replace(/\s+/g, '').replace(',', '.');
    if (/^-?\d+(\.\d+)?$/.test(clean)) return fmt(dec(clean), 2);
  }
  return null;
}

export function extractLabelReply(r: HttpReply): CarrierLabelResult | null {
  const bytes = (r as { bytes?: Uint8Array }).bytes;
  if (bytes && bytes.byteLength > 0) {
    return { mime: 'application/pdf', dataBase64: Buffer.from(bytes).toString('base64') };
  }
  const b = r.json && typeof r.json === 'object' && !Array.isArray(r.json) ? (r.json as Record<string, unknown>) : null;
  if (b) {
    const dataBase64 = typeof b.dataBase64 === 'string' ? b.dataBase64 : typeof b.base64 === 'string' ? b.base64 : typeof b.pdf === 'string' ? b.pdf : typeof b.content === 'string' ? b.content : undefined;
    const url = typeof b.url === 'string' ? b.url : typeof b.label === 'string' && /^https?:\/\//i.test(b.label) ? b.label : undefined;
    const html = typeof b.html === 'string' ? b.html : undefined;
    if (dataBase64) return { mime: typeof b.mime === 'string' ? b.mime : 'application/pdf', dataBase64 };
    if (url) return { mime: 'application/pdf', url };
    if (html) return { mime: 'text/html', html };
  }
  if (r.text.startsWith('%PDF')) {
    return { mime: 'application/pdf', dataBase64: Buffer.from(r.text, 'latin1').toString('base64') };
  }
  if (r.text.trim().startsWith('<')) {
    return { mime: 'text/html', html: r.text };
  }
  return null;
}
