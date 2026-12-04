/* Реестр адаптеров ТК и служб доставки (задачи 1215, 1225):
   СДЭК, Яндекс.Доставка, Деловые Линии, ПЭК, Почта России, Boxberry. */
import { createBoxberryAdapter, normalizeBoxberryStatus } from './carriers/boxberry';
import { createCdekAdapter, normalizeCdekStatus } from './carriers/cdek';
import { createDellinAdapter, normalizeDellinStatus } from './carriers/dellin';
import { createPekAdapter, normalizePekStatus } from './carriers/pek';
import { createRussianPostAdapter, normalizeRussianPostStatus } from './carriers/russian-post';
import { createYandexDeliveryAdapter, normalizeYandexDeliveryStatus } from './carriers/yandex-delivery';
import {
  CarrierApiError,
  type CarrierAdapterConfig,
  type CarrierProviderId,
  type DeliveryCarrierAdapter,
} from './delivery-carriers';

export {
  createBoxberryAdapter,
  createCdekAdapter,
  createDellinAdapter,
  createPekAdapter,
  createRussianPostAdapter,
  createYandexDeliveryAdapter,
  normalizeBoxberryStatus,
  normalizeCdekStatus,
  normalizeDellinStatus,
  normalizePekStatus,
  normalizeRussianPostStatus,
  normalizeYandexDeliveryStatus,
};

export const CARRIER_ADAPTERS: Record<CarrierProviderId, (cfg: CarrierAdapterConfig) => DeliveryCarrierAdapter> = {
  cdek: createCdekAdapter,
  yandex_delivery: createYandexDeliveryAdapter,
  dellin: createDellinAdapter,
  pek: createPekAdapter,
  russian_post: createRussianPostAdapter,
  boxberry: createBoxberryAdapter,
};

export function createCarrierAdapter(cfg: CarrierAdapterConfig): DeliveryCarrierAdapter {
  const factory = CARRIER_ADAPTERS[cfg.provider];
  if (!factory) throw new CarrierApiError('permanent', `Unknown carrier provider: ${String(cfg.provider)}`);
  return factory(cfg);
}
