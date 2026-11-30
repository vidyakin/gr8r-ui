/* Сопоставление позиций PLM с каталогом и спецификациями без записи в БД. */
import { plmRefKey, type PlmExchangePackage, type PlmItem, type PlmItemRef, type PlmMapping, type PlmMatchedRule } from '@erp/shared';
import { DomainError } from './errors';
import type { manufacturedItems, plmLinks, products } from './schema';

export type CatalogProduct = Pick<typeof products.$inferSelect, 'id' | 'name' | 'sku' | 'description' | 'unitCode' | 'kind' | 'archivedAt'>;
export type Spec = Pick<typeof manufacturedItems.$inferSelect,
  'id' | 'name' | 'code' | 'revision' | 'kind' | 'mode' | 'productId' | 'unitCode' | 'batchQty' | 'productionKindId' | 'archivedAt'>;
export type Link = typeof plmLinks.$inferSelect;
export type PlmConflict = { item: PlmItemRef; code: string; message: string; details?: Record<string, unknown> };

export interface MatchedItem {
  input: PlmItem;
  mapping?: PlmMapping;
  product: CatalogProduct | undefined;
  spec: Spec | undefined;
  productId: string;
  specId: string | null;
  kind: 'product' | 'semi' | null;
  code: string;
  matchedRule: PlmMatchedRule;
  newRevision: boolean;
  /** Предыдущие ревизии этого обозначения или той же позиции PLM. */
  revisions: string[];
}

export function groupBy<T>(rows: Iterable<T>, keyOf: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = map.get(key);
    if (group) group.push(row);
    else map.set(key, [row]);
  }
  return map;
}

export const revisionOf = (item: PlmItemRef) => item.revision ?? '';
export const refOf = ({ externalId, revision }: PlmItemRef): PlmItemRef => ({ externalId, revision: revision ?? '' });
const normalized = (value: string | undefined) => (value ?? '').toLowerCase();
const linkedKey = (link: Link) => plmRefKey({ externalId: link.externalId, revision: link.externalRevision });

function bestRevision(options: Spec[], revision: string) {
  const exact = options.filter(s => normalized(s.revision) === normalized(revision));
  return exact.length || !revision ? exact : options.filter(s => !s.revision);
}

export function matchPlmItems(
  pkg: PlmExchangePackage, mappings: PlmMapping[], products: CatalogProduct[], specs: Spec[], links: Link[], conflicts: PlmConflict[],
) {
  const inputs = new Map(pkg.items.map(item => [plmRefKey(item), item]));
  const hasRef = (ref: PlmItemRef) => {
    if (!inputs.has(plmRefKey(ref))) throw new DomainError(422, 'invalid_reference', 'PLM reference is missing from items', refOf(ref));
  };
  const specRefs = new Set<string>();
  const semiRefs = new Set<string>();
  for (const bom of pkg.boms) {
    hasRef(bom.item);
    specRefs.add(plmRefKey(bom.item));
    for (const line of bom.lines) {
      hasRef(line.component);
      if (line.kind === 'semi') semiRefs.add(plmRefKey(line.component));
    }
  }
  for (const routing of pkg.routings) {
    hasRef(routing.item);
    specRefs.add(plmRefKey(routing.item));
  }
  for (const entry of pkg.substitutes) {
    hasRef(entry.product);
    hasRef(entry.substitute);
  }
  for (const entry of pkg.attachments) hasRef(entry.item);
  for (const mapping of mappings) hasRef(mapping);

  const mappingByKey = new Map(mappings.map(m => [plmRefKey(m), m]));
  const activeProducts = products.filter(p => !p.archivedAt && p.kind === 'goods');
  const productById = new Map(activeProducts.map(p => [p.id, p]));
  const bySku = groupBy(activeProducts, p => normalized(p.sku));
  const productNames = groupBy(activeProducts, p => p.name);
  const activeSpecs = specs.filter(s => !s.archivedAt);
  const specById = new Map(activeSpecs.map(s => [s.id, s]));
  const byCode = groupBy(activeSpecs, s => normalized(s.code));
  const byProduct = groupBy(activeSpecs.filter(s => s.productId), s => s.productId!);
  const specNames = groupBy(activeSpecs, s => s.name);
  const catalogLinks = links.filter(l => l.entityType === 'product');
  const specLinks = links.filter(l => l.entityType === 'manufactured_item');
  const productLinkByKey = new Map(catalogLinks.map(l => [linkedKey(l), l]));
  const specLinkByKey = new Map(specLinks.map(l => [linkedKey(l), l]));
  const productFamilies = groupBy(catalogLinks, l => l.externalId);
  const specFamilies = groupBy(specLinks, l => l.externalId);
  const plannedFamily = new Map<string, MatchedItem>();
  const usedSpecs = new Set<string>();
  const allSkuOwners = new Map(products.filter(p => p.sku).map(p => [normalized(p.sku), p.id]));
  const allCodeOwners = new Map(specs.filter(s => s.code).map(s => [JSON.stringify([normalized(s.code), normalized(s.revision)]), s.id]));
  const matched: MatchedItem[] = [];
  const priorities: PlmMatchedRule[] = ['plm_link', 'code', 'sku', 'name', 'none'];

  // Сначала точные ревизии (и явные привязки), чтобы автоимпорт новой ревизии не занял их спецификацию.
  const ordered = [...pkg.items.entries()].sort(([, a], [, b]) => {
    const priority = (item: PlmItem) => mappingByKey.has(plmRefKey(item)) || specLinkByKey.has(plmRefKey(item)) || !revisionOf(item) ? 0 : 1;
    return priority(a) - priority(b);
  });
  for (const [index, input] of ordered) {
    const key = plmRefKey(input);
    const mapping = mappingByKey.get(key);
    const revision = revisionOf(input);
    const code = normalized(input.code);
    const sku = normalized(input.sku);
    const wantsSpec = input.kind === 'product' || input.kind === 'semi' || specRefs.has(key) || semiRefs.has(key);
    let kind: MatchedItem['kind'] = wantsSpec ? input.kind === 'semi' || (input.kind !== 'product' && semiRefs.has(key)) ? 'semi' : 'product' : null;
    const conflict = (message: string, details?: Record<string, unknown>) =>
      conflicts.push({ item: refOf(input), code: 'conflict', message, ...(details && { details }) });
    if (input.kind === 'material' && wantsSpec) conflict('A material cannot have a manufactured specification');

    const codeSpecs = code ? byCode.get(code) ?? [] : [];
    const skuProducts = sku ? bySku.get(sku) ?? [] : [];
    const skuSpecs = skuProducts.flatMap(p => byProduct.get(p.id) ?? []);
    const nameSpecs = specNames.get(input.name) ?? [];
    const relatedSpecs = [
      ...(specFamilies.get(input.externalId) ?? []).flatMap(l => specById.get(l.entityId) ?? []),
      ...codeSpecs, ...skuSpecs,
    ];
    const directProduct = productById.get(productLinkByKey.get(key)?.entityId ?? '');
    const directSpec = specById.get(specLinkByKey.get(key)?.entityId ?? '');
    const familyProducts = (productFamilies.get(input.externalId) ?? []).flatMap(l => productById.get(l.entityId) ?? []);
    const productsOf = (rows: Spec[]) => rows.flatMap(s => productById.get(s.productId ?? '') ?? []);

    function choose<T extends { id: string }>(candidates: [PlmMatchedRule, T[]][], entityType: string): [T | undefined, PlmMatchedRule] {
      for (const [rule, rows] of candidates) {
        const distinct = [...new Map(rows.map(r => [r.id, r])).values()];
        if (distinct.length === 1) return [distinct[0], rule];
        if (distinct.length > 1) {
          conflict('Multiple matching ERP records', { entityType, matchedRule: rule, entityIds: distinct.map(r => r.id).sort() });
          return [undefined, rule];
        }
      }
      return [undefined, 'none'];
    }

    let product: CatalogProduct | undefined;
    let spec: Spec | undefined;
    let productRule: PlmMatchedRule = 'none';
    let specRule: PlmMatchedRule = 'none';
    if (mapping?.action === 'link') {
      spec = specById.get(mapping.entityId);
      product = productById.get(mapping.entityId) ?? productById.get(spec?.productId ?? '');
      if ((input.kind === 'material' && spec) || (!spec && !product)) {
        throw new DomainError(422, 'invalid_reference', 'PLM mapping must point to an available goods product or compatible specification', refOf(input));
      }
      if (spec && revision && spec.revision && normalized(revision) !== normalized(spec.revision)) {
        conflict('The selected specification belongs to a different revision', { entityId: spec.id, revision: spec.revision });
      }
      if (wantsSpec && !spec && product) {
        [spec] = choose([['code', bestRevision((byProduct.get(product.id) ?? []).filter(s => !code || normalized(s.code) === code), revision)]], 'manufactured_item');
      }
    } else if (!mapping) {
      if (wantsSpec || (!input.kind && directSpec)) {
        const withoutOtherRevision = (options: Spec[]) => bestRevision(options.filter(s => !usedSpecs.has(s.id)), revision);
        const allowed = (options: Spec[]) => directProduct ? options.filter(s => !s.productId || s.productId === directProduct.id) : options;
        [spec, specRule] = choose([
          ['plm_link', directSpec ? [directSpec] : []],
          ['code', withoutOtherRevision(allowed(codeSpecs))],
          ['sku', withoutOtherRevision(allowed(skuSpecs))],
          ['name', withoutOtherRevision(allowed(nameSpecs))],
        ], 'manufactured_item');
      }
      const specProduct = productById.get(spec?.productId ?? '');
      if (spec && spec.productId && !specProduct && !directProduct) conflict('The specification links to an unavailable catalog product', { entityId: spec.productId });
      if (directProduct && specProduct && specProduct.id !== directProduct.id) conflict('PLM product and specification links disagree', { productId: directProduct.id, specId: spec?.id });
      [product, productRule] = choose([
        ['plm_link', directProduct ? [directProduct] : specRule === 'plm_link' && specProduct ? [specProduct] : familyProducts],
        ['code', specRule === 'code' && specProduct ? [specProduct] : productsOf(codeSpecs).concat(code ? bySku.get(code) ?? [] : [])],
        ['sku', specRule === 'sku' && specProduct ? [specProduct] : skuProducts],
        ['name', specProduct ? [specProduct] : productNames.get(input.name) ?? []],
      ], 'product');
      // Сопоставленная спецификация всегда остаётся на своём складском товаре.
      if (specProduct && product && specProduct.id !== product.id) conflict('The specification and catalog matches point to different products', { specId: spec?.id, productId: product.id });
    }

    if (!input.kind && spec) kind = spec.kind;
    if (spec && usedSpecs.has(spec.id)) conflict('Multiple PLM items resolve to the same specification', { entityId: spec.id });
    if (spec) usedSpecs.add(spec.id);
    const family = mapping ? undefined : plannedFamily.get(input.externalId);
    product ??= family?.product;
    const productId = product?.id ?? family?.productId ?? `new:product:${index}`;
    const specId = kind ? spec?.id ?? `new:spec:${index}` : null;

    if (sku && (!product || !product.sku)) {
      const owner = allSkuOwners.get(sku);
      if (owner && owner !== productId) conflict('SKU already belongs to another catalog product', { sku: input.sku, entityId: owner });
      else allSkuOwners.set(sku, productId);
    }
    const relatedCodes = [...new Set(relatedSpecs.map(s => s.code).filter(Boolean))];
    const specCode = input.code ?? spec?.code ?? family?.code ?? (relatedCodes.length === 1 ? relatedCodes[0]! : '');
    const specRevision = revision || spec?.revision || '';
    if (specId && specCode) {
      const codeKey = JSON.stringify([normalized(specCode), normalized(specRevision)]);
      const owner = allCodeOwners.get(codeKey);
      if (owner && owner !== specId) conflict('Specification code and revision already exist', { code: specCode, revision: specRevision, entityId: owner });
      else allCodeOwners.set(codeKey, specId);
    }

    const revisions = [...new Set(relatedSpecs.map(s => s.revision).concat(family ? revisionOf(family.input) : []))].sort();
    const row: MatchedItem = {
      input, mapping, product, spec, productId, specId, kind, code: specCode,
      matchedRule: priorities[Math.min(priorities.indexOf(productRule), priorities.indexOf(specRule))]!,
      newRevision: !!kind && !!revision && ((!spec && revisions.length > 0) || (spec?.revision === '')),
      revisions,
    };
    matched[index] = row;
    if (mapping?.action !== 'create') plannedFamily.set(input.externalId, row);
  }
  return matched;
}
