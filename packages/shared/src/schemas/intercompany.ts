/* Zod-схемы Intercompany: правила передачи между своими организациями и помощник закрытия дефицитов. */
import { z } from 'zod';
import { isoDate, uuid } from './common';

export const INTERCOMPANY_PRICE_MODE_IDS = ['cost', 'cost_markup', 'manual'] as const;
export type IntercompanyPriceModeId = (typeof INTERCOMPANY_PRICE_MODE_IDS)[number];

export const intercompanyRuleSave = z.object({
  sellerOrganizationId: uuid,
  buyerOrganizationId: uuid,
  priceMode: z.enum(INTERCOMPANY_PRICE_MODE_IDS).default('cost_markup'),
  markupPct: z.coerce.number().min(0).max(1000).default(5),
  active: z.boolean().default(true),
}).refine(v => v.sellerOrganizationId !== v.buyerOrganizationId, {
  message: 'Seller and buyer organizations must differ',
  path: ['buyerOrganizationId'],
});

export const intercompanyGenerateSchema = z.object({
  date: isoDate.optional(),
  /** Если не передано — сгенерировать по всем дефицитам с найденным продавцом */
  items: z
    .array(
      z.object({
        sellerOrganizationId: uuid,
        buyerOrganizationId: uuid,
        warehouseId: uuid,
        productId: uuid,
        qty: z.coerce.number().positive(),
        price: z.coerce.number().min(0).optional(),
      }),
    )
    .max(500)
    .optional(),
});
