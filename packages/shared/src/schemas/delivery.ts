/* zod-схемы доставки (задача 1100, docs/architecture/delivery.md). */
import { z } from 'zod';
import { DELIVERY_KINDS, DELIVERY_NOTIFICATION_CHANNELS, DELIVERY_NOTIFICATION_EVENTS, DELIVERY_STATUSES } from '../delivery';
import { CARRIER_PROVIDER_IDS } from '../delivery-carriers';
import { isEmailAddress } from '../email';
import { decimal, hhmm, isoDate, listQuery, uuid } from './common';

const nonNeg = decimal.refine(v => Number(v) >= 0, 'Expected a non-negative number');

/** Тариф: недостающие части — 0 (при правке не затирают прежние значения) */
export const deliveryRate = z.object({ base: nonNeg.optional(), perKm: nonNeg.optional(), perKg: nonNeg.optional(), min: nonNeg.optional() });

export const deliveryMethodSave = z.object({
  name: z.string().trim().min(1).max(200),
  kind: z.enum(DELIVERY_KINDS).default('own_courier'),
  productId: uuid.nullish(),
  carrierCompanyId: uuid.nullish(),
  carrierProvider: z.enum(CARRIER_PROVIDER_IDS).nullish(),
  carrierTariffCode: z.string().trim().max(120).nullish(),
  clientRate: deliveryRate.default({}),
  costRate: deliveryRate.default({}),
  freeFrom: nonNeg.nullish(),
});
export const deliveryMethodUpdate = deliveryMethodSave.partial();
export const deliveryMethodQuery = z.object({ archived: z.enum(['exclude', 'include', 'only']).default('exclude') });

/** Доставка документа: пересчёт цены и себестоимости — сервером, если поля не заданы явно */
export const deliverySave = z.object({
  methodId: uuid.nullish(),
  address: z.string().trim().max(500).optional(),
  contactName: z.string().trim().max(200).optional(),
  contactPhone: z.string().trim().max(50).optional(),
  contactEmail: z.string().trim().max(200).refine(v => v === '' || isEmailAddress(v), 'Invalid email').optional(),
  trackingEnabled: z.boolean().optional(),
  deliveryDate: isoDate.nullish(),
  windowFrom: hhmm.nullish(),
  windowTo: hhmm.nullish(),
  distanceKm: nonNeg.optional(),
  weightKg: nonNeg.optional(),
  price: nonNeg.optional(),
  ourCost: nonNeg.optional(),
  courierMemberId: uuid.nullish(),
  carrierCompanyId: uuid.nullish(),
  comment: z.string().max(2000).optional(),
  /** Координаты адреса вручную (задача 1213); null — сбросить и геокодировать заново */
  lat: z.number().min(-90).max(90).nullish(),
  lon: z.number().min(-180).max(180).nullish(),
  /** Пересчитать цену и себестоимость по тарифу (иначе значения остаются, как заданы) */
  recalc: z.boolean().optional(),
  /** Пересчитать вес по строкам документа */
  recalcWeight: z.boolean().optional(),
});

export const deliveryStatusChange = z.object({
  status: z.enum(DELIVERY_STATUSES),
  comment: z.string().max(2000).optional(),
});

export const deliveryAssign = z.object({ courierMemberId: uuid.nullable() });

export const deliveryQuery = listQuery.extend({
  from: isoDate.optional(),
  to: isoDate.optional(),
  courierId: uuid.optional(),
  methodId: uuid.optional(),
  status: z.enum(DELIVERY_STATUSES).optional(),
});

export const deliveryReportQuery = z.object({
  from: isoDate,
  to: isoDate,
  by: z.enum(['method', 'courier', 'day', 'month']).default('method'),
});

export const deliveryTrackingUpdate = z.strictObject({
  enabled: z.boolean().optional(),
  rotate: z.boolean().optional(),
}).refine(v => v.enabled !== undefined || v.rotate === true, 'Specify enabled or rotate');

export const deliveryNotifySend = z.strictObject({
  channel: z.enum(DELIVERY_NOTIFICATION_CHANNELS).optional(),
  eventKind: z.enum(DELIVERY_NOTIFICATION_EVENTS).optional(),
});

/* ---------------- ТК и перевозчики (задача 1215) ---------------- */

export const carrierProviderParam = z.object({ provider: z.enum(CARRIER_PROVIDER_IDS) });

export const carrierSettingsSave = z.object({
  enabled: z.boolean().optional(),
  sandbox: z.boolean().optional(),
  senderCity: z.string().trim().max(200).optional(),
  senderAddress: z.string().trim().max(500).optional(),
  senderName: z.string().trim().max(200).optional(),
  senderPhone: z.string().trim().max(50).optional(),
  defaultTariff: z.string().trim().max(120).optional(),
  credentials: z.record(z.string().trim().min(1).max(64), z.string().max(4096)).optional(),
});

export const carrierQuoteRequest = z.object({
  deliveryId: uuid.optional(),
  fromCity: z.string().trim().max(200).optional(),
  fromAddress: z.string().trim().max(500).optional(),
  toCity: z.string().trim().max(200).optional(),
  toAddress: z.string().trim().min(1).max(500),
  pickupPointCode: z.string().trim().max(120).optional(),
  weightKg: nonNeg.default('1'),
  lengthCm: z.coerce.number().positive().max(1000).optional(),
  widthCm: z.coerce.number().positive().max(1000).optional(),
  heightCm: z.coerce.number().positive().max(1000).optional(),
  volumeM3: nonNeg.optional(),
  places: z.coerce.number().int().min(1).max(1000).optional(),
  pallets: z.coerce.number().int().min(0).max(500).optional(),
  oversized: z.boolean().optional(),
  rigidPackaging: z.boolean().optional(),
  declaredValue: nonNeg.optional(),
  mode: z.enum(['door', 'pickup']).optional(),
  tariffCode: z.string().trim().max(120).optional(),
});

export const carrierPickupPointsRequest = z.object({
  city: z.string().trim().max(200).optional(),
  query: z.string().trim().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lon: z.number().min(-180).max(180).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const carrierCreateShipmentRequest = z.object({
  provider: z.enum(CARRIER_PROVIDER_IDS).optional(),
  tariffCode: z.string().trim().max(120).optional(),
  mode: z.enum(['door', 'pickup']).optional(),
  pickupPointCode: z.string().trim().max(120).optional(),
  pickupPointAddress: z.string().trim().max(500).optional(),
  lengthCm: z.coerce.number().positive().max(1000).optional(),
  widthCm: z.coerce.number().positive().max(1000).optional(),
  heightCm: z.coerce.number().positive().max(1000).optional(),
  volumeM3: nonNeg.optional(),
  places: z.coerce.number().int().min(1).max(1000).optional(),
  pallets: z.coerce.number().int().min(0).max(500).optional(),
  oversized: z.boolean().optional(),
  rigidPackaging: z.boolean().optional(),
  updateOurCost: z.boolean().optional(),
  declaredValue: nonNeg.optional(),
  comment: z.string().max(2000).optional(),
});

export const carrierReconcileRequest = z.object({
  from: isoDate,
  to: isoDate,
  invoiceNumber: z.string().trim().max(120).optional(),
  lines: z.array(z.object({
    invoiceNumber: z.string().trim().max(120).optional(),
    trackingNumber: z.string().trim().min(1).max(120),
    externalId: z.string().trim().max(120).optional(),
    billedAmount: nonNeg,
    billedAt: isoDate.optional(),
  })).max(2000).optional(),
});

export const carrierReconciliationsQuery = listQuery.extend({
  provider: z.enum(CARRIER_PROVIDER_IDS).optional(),
  status: z.enum(['matched', 'mismatch', 'unmatched']).optional(),
});

