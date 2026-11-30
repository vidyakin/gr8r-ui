/* План импорта: Diff и запись используют одни и те же рассчитанные строки. */
import { isDeepStrictEqual } from 'node:util';
import { and, asc, eq, inArray, ne, or, sql } from 'drizzle-orm';
import { dec, fmt, mul, plmRefKey, roundDiv, wouldCreateCycle, type PlmExchangePackage, type PlmItemRef, type PlmMapping } from '@erp/shared';
import type { Db } from './client';
import { groupBy, matchPlmItems, refOf, revisionOf, type MatchedItem, type PlmConflict } from './plm-match';
import { bomLines, documents, manufacturedItems, plmLinks, productionItems, productionStages, products, productSubstitutes, units, workCenters } from './schema';

type ProductValues = Pick<typeof products.$inferSelect, 'name' | 'sku' | 'description' | 'unitCode'>;
type SpecValues = Pick<typeof manufacturedItems.$inferSelect, 'name' | 'code' | 'revision' | 'kind' | 'productId' | 'unitCode' | 'batchQty' | 'productionKindId'>;
type LineRow = typeof bomLines.$inferSelect;
type LineValues = Pick<LineRow, 'kind' | 'productId' | 'childItemId' | 'semiMode' | 'qty' | 'unitFactor' | 'unitCode' | 'scrapPct' |
  'operation' | 'workCenterId' | 'hours' | 'setupHours' | 'stageId' | 'sortOrder' | 'note'>;
type Stage = Pick<typeof productionStages.$inferSelect, 'id' | 'name' | 'sortOrder' | 'isFinal'>;
type SubstituteValues = Pick<typeof productSubstitutes.$inferSelect, 'productId' | 'substituteProductId' | 'ratio' | 'priority' | 'note'>;

interface EntityChange<T> {
  id: string;
  before: T | null;
  after: T;
}

interface LineChange {
  id: string;
  before: LineValues;
  after: LineValues;
}

interface LineDiff {
  added: LineValues[];
  removed: (LineValues & { id: string })[];
  changed: LineChange[];
}

interface RoutingChange {
  kindId: string;
  stages: Stage[];
  create: boolean;
  previous: Stage[];
}

export const stageLinkId = (item: PlmItemRef, stageExternalId: string) => JSON.stringify([item.externalId, stageExternalId]);

const productValues = ({ name, sku, description, unitCode }: ProductValues): ProductValues => ({ name, sku, description, unitCode });
const specValues = ({ name, code, revision, kind, productId, unitCode, batchQty, productionKindId }: SpecValues): SpecValues =>
  ({ name, code, revision, kind, productId, unitCode, batchQty: fmt(dec(batchQty), 3), productionKindId });
const lineValues = (row: LineValues): LineValues => ({
  kind: row.kind, productId: row.productId, childItemId: row.childItemId, semiMode: row.semiMode, qty: fmt(dec(row.qty), 3),
  unitFactor: fmt(dec(row.unitFactor), 6), unitCode: row.unitCode, scrapPct: fmt(dec(row.scrapPct), 2), operation: row.operation,
  workCenterId: row.workCenterId, hours: fmt(dec(row.hours), 3), setupHours: fmt(dec(row.setupHours), 3), stageId: row.stageId,
  sortOrder: row.sortOrder, note: row.note,
});
const lineDefaults = {
  productId: null, childItemId: null, semiMode: null, qty: '0.000', unitFactor: '1.000000', unitCode: null, scrapPct: '0.00', operation: '',
  workCenterId: null, hours: '0.000', setupHours: '0.000', stageId: null, note: '',
};

function diffLines(before: LineRow[], desired: LineValues[], untouched: { row: LineRow; after: LineValues }[]): LineDiff {
  const lineKey = (row: LineValues) => row.kind === 'work' ? JSON.stringify([row.kind, row.operation]) : JSON.stringify([row.kind, row.productId, row.childItemId]);
  const groups = groupBy(before, lineKey);
  const diff: LineDiff = { added: [], removed: [], changed: [] };
  for (const row of desired) {
    const candidates = groups.get(lineKey(row));
    const same = candidates?.findIndex(old => isDeepStrictEqual(lineValues(old), row)) ?? -1;
    const old = candidates?.splice(same < 0 ? 0 : same, 1)[0];
    if (!old) diff.added.push(row);
    else {
      const previous = lineValues(old);
      if (!isDeepStrictEqual(previous, row)) diff.changed.push({ id: old.id, before: previous, after: row });
    }
  }
  for (const group of groups.values()) for (const row of group) diff.removed.push({ ...lineValues(row), id: row.id });
  for (const { row, after } of untouched) {
    const previous = lineValues(row);
    if (!isDeepStrictEqual(previous, after)) diff.changed.push({ id: row.id, before: previous, after });
  }
  return diff;
}

function addConflict(conflicts: PlmConflict[], item: PlmItemRef, code: string, message: string, details?: Record<string, unknown>) {
  conflicts.push({ item: refOf(item), code, message, ...(details && { details }) });
}

/** Сверка с текущей БД. Виртуальные ключи позволяют пересчитать тот же Diff без выделения UUID. */
export async function computePlmDiff(db: Db, workspaceId: string, pkg: PlmExchangePackage, mappings: PlmMapping[] = []) {
  const [catalog, specs, links, unitRows, workCenterRows] = await Promise.all([
    db.select({ id: products.id, name: products.name, sku: products.sku, description: products.description, unitCode: products.unitCode, kind: products.kind, archivedAt: products.archivedAt })
      .from(products).where(eq(products.workspaceId, workspaceId)),
    db.select({
      id: manufacturedItems.id, name: manufacturedItems.name, code: manufacturedItems.code, revision: manufacturedItems.revision,
      kind: manufacturedItems.kind, unitCode: manufacturedItems.unitCode, productId: manufacturedItems.productId,
      batchQty: manufacturedItems.batchQty, productionKindId: manufacturedItems.productionKindId, archivedAt: manufacturedItems.archivedAt, mode: manufacturedItems.mode,
    }).from(manufacturedItems).where(eq(manufacturedItems.workspaceId, workspaceId)),
    db.select().from(plmLinks).where(and(eq(plmLinks.workspaceId, workspaceId), eq(plmLinks.source, pkg.source))),
    db.select({ code: units.code }).from(units).where(eq(units.workspaceId, workspaceId)),
    db.select({ id: workCenters.id }).from(workCenters).where(and(eq(workCenters.workspaceId, workspaceId), sql`${workCenters.archivedAt} is null`)),
  ]);
  const conflicts: PlmConflict[] = [];
  const matches = matchPlmItems(pkg, mappings, catalog, specs, links, conflicts);
  const byRef = new Map(matches.map(row => [plmRefKey(row.input), row]));
  const byBom = new Map(pkg.boms.map(bom => [plmRefKey(bom.item), bom]));
  const byRouting = new Map(pkg.routings.map(routing => [plmRefKey(routing.item), routing]));
  const specIds = [...new Set(matches.flatMap(row => row.spec ? [row.spec.id] : []))];
  const kindIds = [...new Set(matches.flatMap(row => row.spec?.productionKindId ? [row.spec.productionKindId] : []))];
  const productIds = [...new Set(matches.flatMap(row => row.product ? [row.product.id] : []))];
  const [currentLines, stages, baseEdges, currentSubs, openOrders] = await Promise.all([
    specIds.length ? db.select().from(bomLines).where(and(eq(bomLines.workspaceId, workspaceId), inArray(bomLines.itemId, specIds)))
      .orderBy(asc(bomLines.sortOrder), asc(bomLines.id)) : [],
    kindIds.length ? db.select({
      id: productionStages.id, kindId: productionStages.kindId, name: productionStages.name, sortOrder: productionStages.sortOrder, isFinal: productionStages.isFinal,
    }).from(productionStages).where(and(eq(productionStages.workspaceId, workspaceId), inArray(productionStages.kindId, kindIds)))
      .orderBy(asc(productionStages.sortOrder), asc(productionStages.id)) : [],
    pkg.boms.length ? db.select({ itemId: bomLines.itemId, childItemId: bomLines.childItemId }).from(bomLines)
      .where(and(eq(bomLines.workspaceId, workspaceId), eq(bomLines.kind, 'semi'))) : [],
    pkg.substitutes.length && productIds.length ? db.select().from(productSubstitutes)
      .where(and(eq(productSubstitutes.workspaceId, workspaceId), inArray(productSubstitutes.productId, productIds))) : [],
    pkg.routings.length && specIds.length ? db.selectDistinct({ itemId: productionItems.itemId }).from(productionItems)
      .innerJoin(documents, eq(documents.id, productionItems.documentId))
      .where(and(eq(productionItems.workspaceId, workspaceId), inArray(productionItems.itemId, specIds), eq(documents.type, 'production_order'),
        ne(documents.status, 'cancelled'), or(sql`${documents.state} is null`, sql`${documents.state} not in ('done', 'closed')`))) : [],
  ]);
  const unitCodes = new Set(unitRows.map(row => row.code));
  const availableCenters = new Set(workCenterRows.map(row => row.id));
  const linesByItem = groupBy(currentLines, row => row.itemId);
  const stagesByKind = groupBy(stages, row => row.kindId);
  const openOrderItems = new Set(openOrders.map(row => row.itemId));
  const stageLinks = new Map(links.filter(link => link.entityType === 'production_stage')
    .map(link => [JSON.stringify([link.externalId, link.externalRevision]), link.entityId]));

  const productsPlan = new Map<string, EntityChange<ProductValues>>();
  for (const [productId, group] of groupBy(matches, row => row.productId)) {
    const { input, product } = group[0]!;
    const skus = [...new Set(group.flatMap(row => row.input.sku ? [row.input.sku.toLowerCase()] : []))];
    const sameExternalId = group.every(row => row.input.externalId === input.externalId);
    // Ревизии могут иметь разные наименования спецификаций при общей складской карточке.
    const after = {
      name: input.name, sku: product?.sku || group.find(row => row.input.sku)?.input.sku || '',
      unitCode: product?.unitCode ?? input.unitCode,
      description: group.find(row => row.input.description !== undefined)?.input.description ?? product?.description ?? '',
    };
    if (!product?.sku && skus.length > 1) {
      addConflict(conflicts, input, 'conflict', 'PLM items mapped to the same product define multiple SKUs', { entityId: product?.id ?? null, skus });
    }
    if (!sameExternalId && group.some(row => row.input.name !== after.name || (row.input.description !== undefined && row.input.description !== after.description))) {
      addConflict(conflicts, input, 'conflict', 'PLM items mapped to the same product define different catalog values', { entityId: product?.id ?? null });
    }
    productsPlan.set(productId, { id: productId, before: product ? productValues(product) : null, after });
  }

  const specsPlan: EntityChange<SpecValues>[] = [];
  const bomsPlan: { itemId: string; item: PlmItemRef; diff: LineDiff }[] = [];
  const routingsPlan = new Map<string, RoutingChange>();
  const positions: Array<{
    item: PlmItemRef; name: string; matchedRule: MatchedItem['matchedRule']; matchedBy: 'manual' | 'auto'; entityId: string | null;
    productId: string | null; specificationId: string | null; productKey: string; specificationKey: string | null;
    product: EntityChange<ProductValues>; specification: EntityChange<SpecValues> | null;
  }> = [];
  const newRevisions: { item: PlmItemRef; previousRevisions: string[] }[] = [];

  for (const row of matches) {
    const { input, product, spec, productId, specId, kind, mapping } = row;
    const key = plmRefKey(input);
    const itemRef = refOf(input);
    const suppliedUnitFactor = mapping?.unitFactor;
    const productChange = productsPlan.get(productId)!;
    const checkUnit = (unitCode: string, expected: string, unitFactor?: string, details?: Record<string, unknown>) => {
      if (!unitCodes.has(unitCode)) addConflict(conflicts, input, 'invalid_reference', 'Unit code is not in the workspace catalog', { unitCode, ...details });
      else if (unitCode !== expected && !unitFactor) addConflict(conflicts, input, 'plm_unit_conflict', 'Specify a factor to convert the PLM unit to the ERP unit', { unitCode, expectedUnitCode: expected, ...details });
    };
    checkUnit(input.unitCode, spec?.unitCode ?? productChange.after.unitCode, suppliedUnitFactor);

    let specification: EntityChange<SpecValues> | null = null;
    if (kind && specId) {
      const bom = byBom.get(key);
      const routing = byRouting.get(key);
      const current = linesByItem.get(specId) ?? [];
      const previousStages = (stagesByKind.get(spec?.productionKindId ?? '') ?? [])
        .map(({ id, name, sortOrder, isFinal }) => ({ id, name, sortOrder, isFinal }));
      let nextStages = previousStages;
      let productionKindId = spec?.productionKindId ?? null;
      const stageByExternalId = (externalId: string) => stageLinks.get(JSON.stringify([stageLinkId(input, externalId), revisionOf(input)]));
      if (routing) {
        const sameStages = previousStages.length === routing.stages.length
          && previousStages.every((stage, i) => stage.name === routing.stages[i]?.name && stage.isFinal === (i === previousStages.length - 1)
            && (!stageByExternalId(routing.stages[i]!.externalId) || stageByExternalId(routing.stages[i]!.externalId) === stage.id));
        if (!(sameStages && productionKindId)) {
          if (openOrderItems.has(specId)) addConflict(conflicts, input, 'stage_mismatch', 'Changing the routing of a specification with open production orders requires a new revision');
          productionKindId = `new:kind:${specId}`;
          nextStages = routing.stages.map((stage, i) => ({
            id: `new:stage:${specId}:${i}`, name: stage.name, sortOrder: i, isFinal: i === routing.stages.length - 1,
          }));
        }
        routingsPlan.set(key, { kindId: productionKindId, create: !sameStages, stages: nextStages, previous: previousStages });
      }

      const unitCode = spec?.unitCode ?? productChange.after.unitCode;
      const batchQty = bom?.batchQty ?? (!spec ? '1' : undefined);
      const convertedBatchQty = batchQty ? fmt(mul(dec(batchQty), dec(suppliedUnitFactor ?? '1')), 3) : spec!.batchQty;
      if (dec(convertedBatchQty) <= 0n || dec(convertedBatchQty) >= dec('1000000000000000')) {
        addConflict(conflicts, input, 'plm_unit_conflict', 'Converted batch quantity is outside the supported range');
      }
      specification = {
        id: specId,
        before: spec ? specValues(spec) : null,
        after: specValues({
          name: input.name, code: row.code, revision: revisionOf(input) || spec?.revision || '', kind,
          productId, unitCode, batchQty: convertedBatchQty, productionKindId,
        }),
      };
      specsPlan.push(specification);
      if (row.newRevision) newRevisions.push({ item: itemRef, previousRevisions: row.revisions });

      if ((bom || routing) && spec?.mode === 'disassembly') {
        addConflict(conflicts, input, 'spec_kind_forbidden', 'PLM assembly cannot overwrite a disassembly specification');
      }
      if (bom || routing) {
        const incomingStages = new Map(routing?.stages.map((stage, i) => [stage.externalId, nextStages[i]!.id]));
        const movedStages = new Map<string, string>();
        for (const [externalId, id] of incomingStages) {
          const oldId = stageByExternalId(externalId);
          if (oldId) movedStages.set(oldId, id);
        }
        const stageIds = new Set(nextStages.map(stage => stage.id));
        const nextStageByName = new Map(nextStages.map(stage => [stage.name, stage.id]));
        const oldStageNames = new Map(previousStages.map(stage => [stage.id, stage.name]));
        const finalStage = nextStages.find(stage => stage.isFinal)?.id ?? null;
        const defaultStage = nextStages[0]?.id ?? null;
        const resolveStage = (externalId?: string, previous?: string | null) => {
          if (externalId) {
            const id = routing ? incomingStages.get(externalId) : stageByExternalId(externalId);
            if (id && stageIds.has(id)) return id;
            addConflict(conflicts, input, 'invalid_reference', 'Stage reference is not part of the routing', { stageExternalId: externalId });
          }
          if (previous && stageIds.has(previous)) return previous;
          if (previous && movedStages.has(previous)) return movedStages.get(previous)!;
          if (previous && oldStageNames.has(previous)) return nextStageByName.get(oldStageNames.get(previous)!) ?? finalStage;
          return defaultStage;
        };
        const managed = current.filter(line => (bom && (line.kind === 'material' || line.kind === 'semi')) || (routing && line.kind === 'work'));
        const currentByComponent = groupBy(managed.filter(line => line.kind !== 'work'), line => line.childItemId ?? line.productId ?? '');
        const currentByOperation = groupBy(managed.filter(line => line.kind === 'work'), line => line.operation);
        const desired: LineValues[] = [];
        bom?.lines.forEach((line, i) => {
          const component = byRef.get(plmRefKey(line.component))!;
          const lineKind = line.kind ?? (component.specId ? 'semi' : 'material');
          const childItemId = lineKind === 'semi' ? component.specId : null;
          if (lineKind === 'semi' && !childItemId) addConflict(conflicts, input, 'invalid_reference', 'Semi-finished component needs a manufactured specification', { component: refOf(line.component) });
          if (lineKind === 'material' && line.semiMode) addConflict(conflicts, input, 'invalid_reference', 'Semi-finished mode is only valid for a semi-finished component', { component: refOf(line.component) });
          if (lineKind === 'semi' && dec(line.scrapPct) !== 0n) addConflict(conflicts, input, 'invalid_reference', 'Scrap percentage is only supported on material lines', { component: refOf(line.component) });
          const componentUnit = childItemId ? component.spec?.unitCode : component.product?.unitCode;
          const expectedUnit = componentUnit ?? productsPlan.get(component.productId)!.after.unitCode;
          const incomingUnit = line.unitCode ?? component.input.unitCode;
          const unitFactor = line.unitFactor ?? (incomingUnit === component.input.unitCode ? component.mapping?.unitFactor : undefined);
          checkUnit(incomingUnit, expectedUnit, unitFactor, { component: refOf(line.component) });
          const old = currentByComponent.get(childItemId ?? component.productId)?.shift();
          const normalizedFactor = fmt(dec(unitFactor ?? '1'), 6);
          const converted = dec(fmt(mul(dec(line.qty), dec(normalizedFactor)), 3));
          if (converted <= 0n || converted >= dec('1000000000000000')) {
            addConflict(conflicts, input, 'plm_unit_conflict', 'Converted BOM quantity is outside the supported range', { component: refOf(line.component) });
          }
          desired.push({
            ...lineDefaults, kind: lineKind, productId: lineKind === 'material' ? component.productId : null, childItemId,
            semiMode: lineKind === 'semi' ? line.semiMode ?? old?.semiMode ?? 'explode' : null,
            qty: fmt(dec(line.qty), 3), unitFactor: normalizedFactor, unitCode: expectedUnit,
            scrapPct: fmt(dec(line.scrapPct), 2), stageId: resolveStage(line.stageExternalId, old?.stageId), sortOrder: i, note: line.note ?? old?.note ?? '',
          });
        });
        const workOffset = bom ? bom.lines.length : current.reduce((max, line) => line.kind === 'work' ? max : Math.max(max, line.sortOrder + 1), 0);
        routing?.operations.forEach((op, i) => {
          if (op.workCenterId && !availableCenters.has(op.workCenterId)) addConflict(conflicts, input, 'invalid_reference', 'Work center does not exist or is archived', { workCenterId: op.workCenterId });
          const old = currentByOperation.get(op.name)?.shift();
          desired.push({
            ...lineDefaults, kind: 'work', operation: op.name, hours: fmt(dec(op.hours), 3), setupHours: fmt(dec(op.setupHours), 3),
            qty: old?.qty ?? '1.000', productId: old?.productId ?? null,
            workCenterId: op.workCenterId ?? old?.workCenterId ?? null, stageId: resolveStage(op.stageExternalId, old?.stageId), sortOrder: workOffset + i, note: op.note ?? old?.note ?? '',
          });
        });
        const managedIds = new Set(managed.map(line => line.id));
        const untouched = current.filter(line => !managedIds.has(line.id)).map(row => ({
          row, after: {
            ...lineValues(row),
            stageId: routing && row.kind !== 'waste' ? resolveStage(undefined, row.stageId) : row.stageId,
          },
        }));
        bomsPlan.push({ itemId: specId, item: itemRef, diff: diffLines(managed, desired, untouched) });
      }
    }
    positions.push({
      item: itemRef, name: input.name, matchedRule: row.matchedRule, matchedBy: mapping ? 'manual' : 'auto', entityId: spec?.id ?? product?.id ?? null,
      productId: product?.id ?? null, specificationId: spec?.id ?? null, productKey: productId, specificationKey: specId,
      product: productChange, specification,
    });
  }

  // В графе заменяем только явно переданный состав. Остальные спецификации участвуют в проверке цикла.
  const replaced = new Set(pkg.boms.map(bom => byRef.get(plmRefKey(bom.item))!.specId));
  const edges = new Map<string, string[]>();
  const addEdge = (parent: string, child: string) => {
    const children = edges.get(parent);
    if (children) children.push(child);
    else edges.set(parent, [child]);
  };
  for (const edge of baseEdges) if (edge.childItemId && !replaced.has(edge.itemId)) addEdge(edge.itemId, edge.childItemId);
  for (const bom of pkg.boms) {
    const parent = byRef.get(plmRefKey(bom.item))!.specId!;
    for (const line of bom.lines) {
      const child = byRef.get(plmRefKey(line.component))!.specId;
      if (!child || line.kind === 'material') continue;
      if (wouldCreateCycle(edges, parent, child)) addConflict(conflicts, bom.item, 'bom_cycle', 'A product cannot include itself through its BOM', { component: refOf(line.component) });
      else addEdge(parent, child);
    }
  }

  const subKey = (row: Pick<SubstituteValues, 'productId' | 'substituteProductId'>) => JSON.stringify([row.productId, row.substituteProductId]);
  const substitutions = new Map(currentSubs.map(row => [subKey(row), row]));
  const substitutesPlan = new Map<string, EntityChange<SubstituteValues>>();
  for (const entry of pkg.substitutes) {
    const main = byRef.get(plmRefKey(entry.product))!;
    const alt = byRef.get(plmRefKey(entry.substitute))!;
    const mainProduct = productsPlan.get(main.productId)!.after;
    const altProduct = productsPlan.get(alt.productId)!.after;
    if (main.productId === alt.productId) addConflict(conflicts, entry.product, 'substitute_self', 'A product cannot be a substitute for itself');
    for (const [row, product] of [[main, mainProduct], [alt, altProduct]] as const) {
      if (row.input.unitCode !== product.unitCode && !row.mapping?.unitFactor) {
        addConflict(conflicts, row.input, 'plm_unit_conflict', 'Specify a factor to convert the substitute ratio to catalog units', { unitCode: row.input.unitCode, expectedUnitCode: product.unitCode });
      }
    }
    const ratio = roundDiv(dec(entry.ratio) * dec(alt.mapping?.unitFactor ?? '1'), dec(main.mapping?.unitFactor ?? '1'));
    if (ratio <= 0n || ratio >= dec('1000000000000')) addConflict(conflicts, entry.product, 'plm_unit_conflict', 'Converted substitute ratio is outside the supported range');
    const key = subKey({ productId: main.productId, substituteProductId: alt.productId });
    const previous = substitutions.get(key);
    const after = { productId: main.productId, substituteProductId: alt.productId, ratio: fmt(ratio, 6), priority: entry.priority, note: entry.note ?? previous?.note ?? '' };
    if (substitutesPlan.has(key)) addConflict(conflicts, entry.product, 'conflict', 'Multiple PLM entries define the same substitute');
    substitutesPlan.set(key, {
      id: previous?.id ?? `new:substitute:${key}`,
      before: previous ? { productId: previous.productId, substituteProductId: previous.substituteProductId, ratio: fmt(dec(previous.ratio), 6), priority: previous.priority, note: previous.note } : null,
      after,
    });
  }

  const additions = new Set(positions.filter(row => !row.product.before || (row.specification && !row.specification.before)));
  const changedBoms = new Set(bomsPlan.filter(({ diff }) => diff.added.length || diff.removed.length || diff.changed.length).map(row => row.itemId));
  const changedSubstitutes = new Set([...substitutesPlan.values()].filter(change => !isDeepStrictEqual(change.before, change.after)).map(change => change.after.productId));
  const updates = positions.filter(row => !additions.has(row)
    && (!isDeepStrictEqual(row.product.before, row.product.after) || changedSubstitutes.has(row.productKey)
      || row.specification && (changedBoms.has(row.specification.id) || !isDeepStrictEqual(row.specification.before, row.specification.after))));
  const diff = {
    positions, newItems: [...additions].map(row => row.item), updatedItems: updates.map(row => row.item), newRevisions,
    boms: bomsPlan.map(({ item, diff }) => ({ item, ...diff })),
    routings: pkg.routings.map(route => {
      const change = routingsPlan.get(plmRefKey(route.item))!;
      return { item: refOf(route.item), before: change.previous, after: change.stages, operations: route.operations };
    }),
    substitutes: [...substitutesPlan.values()], conflicts,
  };
  const summary = {
    items: positions.length, newItems: additions.size, updatedItems: updates.length, newRevisions: newRevisions.length,
    bomLines: bomsPlan.reduce((sum, row) => ({
      added: sum.added + row.diff.added.length, removed: sum.removed + row.diff.removed.length, changed: sum.changed + row.diff.changed.length,
    }), { added: 0, removed: 0, changed: 0 }),
    routings: pkg.routings.length, substitutes: pkg.substitutes.length, attachments: pkg.attachments.length, conflicts: conflicts.length,
  };
  return { diff, summary, matches, productsPlan, specsPlan, bomsPlan, routingsPlan, substitutesPlan };
}

export type PlmDiff = Awaited<ReturnType<typeof computePlmDiff>>['diff'];
export type PlmSummary = Awaited<ReturnType<typeof computePlmDiff>>['summary'];
