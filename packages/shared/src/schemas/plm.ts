/* Канонический PLM Exchange: ссылки однозначны в пределах источника и ревизии. */
import { z } from 'zod';
import { dec } from '../decimal';
import { decimal, listQuery, uuid } from './common';

const id = z.string().trim().min(1).max(200);
const revision = z.string().trim().max(64);
const unit = z.string().trim().min(1).max(24);
const name = z.string().trim().min(1).max(200);
const note = z.string().trim().max(2000);
const rows = <T extends z.ZodType>(row: T) => z.array(row).max(5000);

function quantity(integerDigits: number, scale: number, positive = false) {
  const pattern = new RegExp(`^\\d{1,${integerDigits}}(?:\\.\\d{1,${scale}})?$`);
  return decimal.refine(v => pattern.test(v) && (!positive || dec(v) > 0n), 'Invalid decimal or precision');
}
const qty = quantity(15, 3, true);
const hours = quantity(7, 3);
const factor = quantity(12, 6, true);

export const plmItemRef = z.strictObject({
  externalId: id,
  revision: revision.optional(),
});
export type PlmItemRef = z.infer<typeof plmItemRef>;
export const plmRefKey = (ref: PlmItemRef) => JSON.stringify([ref.externalId, ref.revision ?? '']);

const item = plmItemRef.extend({
  name,
  code: id.max(32).optional(),
  sku: id.max(64).optional(),
  unitCode: unit,
  kind: z.enum(['material', 'product', 'semi']).optional(),
  description: note.optional(),
});

const line = z.strictObject({
  component: plmItemRef,
  kind: z.enum(['material', 'semi']).optional(),
  qty,
  unitCode: unit.optional(),
  unitFactor: factor.optional(),
  scrapPct: quantity(5, 2).default('0'),
  semiMode: z.enum(['stock', 'explode']).optional(),
  stageExternalId: id.optional(),
  note: note.optional(),
});

const stage = z.strictObject({ externalId: id, name });
const operation = z.strictObject({
  name,
  hours: hours.default('0'),
  setupHours: hours.default('0'),
  stageExternalId: id.optional(),
  workCenterId: uuid.optional(),
  note: note.optional(),
}).refine(v => dec(v.hours) > 0n || dec(v.setupHours) > 0n, { path: ['hours'], message: 'Set hours or setup hours' });

export const plmExchangePackage = z.strictObject({
  source: id,
  externalBatchId: id.optional(),
  ecn: z.union([id.transform(number => ({ number })), z.strictObject({ number: id, title: name.optional() })]).optional(),
  items: rows(item).min(1),
  /** Присланная спецификация заменяет материалы и полуфабрикаты. Отсутствующая сохраняет состав. */
  boms: rows(z.strictObject({ item: plmItemRef, batchQty: qty.optional(), lines: rows(line) })).default([]),
  /** Присланный маршрут задаёт этапы и работы изделия. */
  routings: rows(z.strictObject({ item: plmItemRef, stages: z.array(stage).min(1).max(20), operations: rows(operation).default([]) })).default([]),
  substitutes: rows(z.strictObject({
    product: plmItemRef, substitute: plmItemRef,
    ratio: factor.default('1'), priority: z.number().int().min(1).max(2147483647).default(1), note: note.optional(),
  })).default([]),
  attachments: rows(z.strictObject({
    item: plmItemRef, filename: name, externalId: id.optional(),
    url: z.url({ protocol: /^https?$/ }).max(2000).optional(),
  })).default([]),
}).superRefine((pkg, ctx) => {
  const unique = (keys: string[], path: (string | number)[]) => {
    const seen = new Set<string>();
    keys.forEach((key, i) => {
      if (seen.has(key)) ctx.addIssue({ code: 'custom', path: [...path, i], message: 'Duplicate PLM reference' });
      seen.add(key);
    });
  };
  unique(pkg.items.map(plmRefKey), ['items']);
  unique(pkg.boms.map(bom => plmRefKey(bom.item)), ['boms']);
  unique(pkg.routings.map(routing => plmRefKey(routing.item)), ['routings']);
  unique(pkg.substitutes.map(v => JSON.stringify([plmRefKey(v.product), plmRefKey(v.substitute)])), ['substitutes']);
  pkg.routings.forEach((routing, i) => unique(routing.stages.map(v => v.externalId), ['routings', i, 'stages']));
  if (pkg.boms.reduce((n, v) => n + v.lines.length, 0) + pkg.routings.reduce((n, v) => n + v.stages.length + v.operations.length, 0) > 5000) {
    ctx.addIssue({ code: 'custom', path: ['boms'], message: 'Expected at most 5000 BOM lines, stages and operations in total' });
  }
});

export type PlmExchangePackage = z.infer<typeof plmExchangePackage>;
export type PlmItem = PlmExchangePackage['items'][number];
export type PlmRouting = PlmExchangePackage['routings'][number];

export const plmMappingsPatch = z.strictObject({
  mappings: rows(z.discriminatedUnion('action', [
    plmItemRef.extend({ action: z.literal('link'), entityId: uuid, unitFactor: factor.optional() }),
    plmItemRef.extend({ action: z.literal('create'), unitFactor: factor.optional() }),
    plmItemRef.extend({ action: z.literal('auto') }),
  ])),
});
export type PlmMappingPatch = z.infer<typeof plmMappingsPatch>['mappings'][number];
export type PlmMapping = Exclude<PlmMappingPatch, { action: 'auto' }>;
export type PlmMatchedRule = 'plm_link' | 'code' | 'sku' | 'name' | 'none';

export const plmBatchesQuery = listQuery.pick({ limit: true, offset: true }).extend({
  status: z.enum(['pending', 'applied', 'rejected', 'error']).optional(),
  source: id.optional(),
});
export const plmLinksQuery = listQuery.pick({ limit: true, offset: true }).extend({ source: id.optional() });
export const plmTemplateQuery = z.object({ format: z.enum(['json', 'xlsx']).default('xlsx') });

/** Создание новой ревизии спецификации (копирование изделия и строк BOM) */
export const plmNewRevisionBody = z.strictObject({
  revision: z.string().trim().min(1).max(64),
  ecnNumber: z.string().trim().max(120).default(''),
  ecnNote: z.string().trim().max(2000).default(''),
  revisionStatus: z.enum(['draft', 'review', 'approved']).default('draft'),
  copyAttachments: z.boolean().default(false),
});
export type PlmNewRevisionBody = z.infer<typeof plmNewRevisionBody>;

/** Сравнение двух ревизий спецификации */
export const plmCompareQuery = z.object({
  otherId: uuid,
});

/** Обратный Read-API для внешних PLM/CAD: материалы, остатки, цены и аналоги */
export const plmMaterialsQuery = z.object({
  q: z.string().trim().max(200).optional(),
  sku: z.string().trim().max(100).optional(),
  warehouseId: uuid.optional(),
  inStockOnly: z.coerce.boolean().default(false),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type PlmMaterialsQuery = z.infer<typeof plmMaterialsQuery>;
