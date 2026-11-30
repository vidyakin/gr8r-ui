/* Буфер и применение PLM Exchange. Запись выполняется в транзакции арендатора под RLS. */
import { isDeepStrictEqual } from 'node:util';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { plmExchangePackage, plmRefKey, type PlmExchangePackage, type PlmMapping, type PlmMappingPatch, type Role } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent, recordEvents, type NewEvent } from './events';
import { workspaceVatDefaults } from './organizations';
import { computePlmDiff, stageLinkId, type PlmDiff } from './plm-diff';
import { refOf, revisionOf } from './plm-match';
import { lockBomGraph } from './production';
import { bomLines, manufacturedItems, plmBatches, plmLinks, productionKinds, productionStages, products, productSubstitutes } from './schema';
import { uuidv7 } from './uuid';

export { computePlmDiff, type PlmDiff, type PlmSummary } from './plm-diff';

interface Actor {
  workspaceId: string;
  userId: string;
  memberId: string;
  role: Role;
}

export type PlmBatchStatus = typeof plmBatches.$inferSelect['status'];
const batchListColumns = {
  id: plmBatches.id,
  source: plmBatches.source,
  status: plmBatches.status,
  filename: plmBatches.filename,
  externalBatchId: plmBatches.externalBatchId,
  ecnNumber: plmBatches.ecnNumber,
  summary: plmBatches.summaryJson,
  createdBy: plmBatches.createdBy,
  appliedBy: plmBatches.appliedBy,
  appliedAt: plmBatches.appliedAt,
  createdAt: plmBatches.createdAt,
  updatedAt: plmBatches.updatedAt,
};

function batchView(row: typeof plmBatches.$inferSelect) {
  const { workspaceId: _workspaceId, payloadJson, diffJson, mappingsJson, summaryJson, ...rest } = row;
  return { ...rest, payload: payloadJson, diff: diffJson, mappings: mappingsJson ?? [], summary: summaryJson };
}

async function loadBatch(db: Db, workspaceId: string, id: string, lock = false) {
  const query = db.select().from(plmBatches).where(and(eq(plmBatches.workspaceId, workspaceId), eq(plmBatches.id, id))).limit(1);
  const [row] = lock ? await query.for('update') : await query;
  if (!row) throw new DomainError(404, 'not_found', 'PLM batch not found');
  return row;
}

async function pendingBatch(db: Db, actor: Actor, id: string) {
  const batch = await loadBatch(db, actor.workspaceId, id, true);
  if (batch.status !== 'pending') throw new DomainError(409, 'conflict', 'Only pending PLM batches can be changed', { status: batch.status });
  return batch;
}

function event(actor: Actor, entity: string, action: string, recordId: string, payload?: Record<string, unknown>): NewEvent {
  return { workspaceId: actor.workspaceId, actorId: actor.memberId, entity, type: `${entity}.${action}`, recordId, payload };
}

export async function stagePlmBatch(db: Db, actor: Actor, pkg: PlmExchangePackage, filename: string | null) {
  const { diff, summary } = await computePlmDiff(db, actor.workspaceId, pkg);
  const [row] = await db.insert(plmBatches).values({
    workspaceId: actor.workspaceId, source: pkg.source, filename, externalBatchId: pkg.externalBatchId, ecnNumber: pkg.ecn?.number,
    payloadJson: pkg, diffJson: diff, summaryJson: summary, mappingsJson: [], createdBy: actor.userId,
  }).returning();
  await recordEvent(db, event(actor, 'plm_batch', 'created', row!.id));
  return batchView(row!);
}

export async function listPlmBatches(db: Db, workspaceId: string, query: { limit: number; offset: number; source?: string; status?: PlmBatchStatus }) {
  const { limit, offset, source, status } = query;
  const where = and(eq(plmBatches.workspaceId, workspaceId), source ? eq(plmBatches.source, source) : undefined, status ? eq(plmBatches.status, status) : undefined);
  const [items, totals] = await Promise.all([
    db.select(batchListColumns).from(plmBatches).where(where).orderBy(desc(plmBatches.createdAt), desc(plmBatches.id)).limit(limit).offset(offset),
    db.select({ total: count() }).from(plmBatches).where(where),
  ]);
  return { items, total: totals[0]!.total, limit, offset };
}

export async function getPlmBatch(db: Db, workspaceId: string, id: string) {
  return batchView(await loadBatch(db, workspaceId, id));
}

export async function updatePlmMappings(db: Db, actor: Actor, id: string, patch: PlmMappingPatch[]) {
  const batch = await pendingBatch(db, actor, id);
  const pkg = plmExchangePackage.parse(batch.payloadJson);
  const inputKeys = new Set(pkg.items.map(plmRefKey));
  const current = new Map(((batch.mappingsJson ?? []) as PlmMapping[]).map(row => [plmRefKey(row), row]));
  const seen = new Set<string>();
  for (const mapping of patch) {
    const key = plmRefKey(mapping);
    if (!inputKeys.has(key)) throw new DomainError(422, 'invalid_reference', 'PLM mapping must point to an item in this batch', refOf(mapping));
    if (seen.has(key)) throw new DomainError(400, 'validation_error', 'Duplicate PLM mapping', refOf(mapping));
    seen.add(key);
    if (mapping.action === 'auto') current.delete(key);
    else current.set(key, mapping);
  }
  const mappings = [...current.values()];
  const { diff, summary } = await computePlmDiff(db, actor.workspaceId, pkg, mappings);
  const [row] = await db.update(plmBatches).set({ mappingsJson: mappings, diffJson: diff, summaryJson: summary, updatedAt: new Date() })
    .where(eq(plmBatches.id, id)).returning();
  await recordEvent(db, event(actor, 'plm_batch', 'updated', id));
  return batchView(row!);
}

/** Блокируем известные записи ERP до пересчёта, чтобы обычная правка не затёрлась при применении. */
async function lockPreviewRows(db: Db, workspaceId: string, preview: PlmDiff) {
  const productIds = [...new Set(preview.positions.flatMap(row => row.productId ? [row.productId] : []))];
  const specIds = [...new Set(preview.positions.flatMap(row => row.specificationId ? [row.specificationId] : []))];
  if (productIds.length) {
    await db.select({ id: products.id }).from(products).where(and(eq(products.workspaceId, workspaceId), inArray(products.id, productIds))).orderBy(asc(products.id)).for('update');
  }
  if (specIds.length) {
    await db.select({ id: manufacturedItems.id }).from(manufacturedItems).where(and(eq(manufacturedItems.workspaceId, workspaceId), inArray(manufacturedItems.id, specIds))).orderBy(asc(manufacturedItems.id)).for('update');
    await db.select({ id: bomLines.id }).from(bomLines).where(and(eq(bomLines.workspaceId, workspaceId), inArray(bomLines.itemId, specIds))).orderBy(asc(bomLines.id)).for('update');
  }
}

function changedFields<T extends object>(before: T, after: T): Partial<T> {
  return Object.fromEntries(Object.entries(after).filter(([key, value]) => !Object.is(before[key as keyof T], value))) as Partial<T>;
}

/** Вызывается внутри tenant()/withContext. Изменения справочников, спецификаций и статуса коммитятся вместе. */
export async function applyPlmBatch(db: Db, actor: Actor, id: string) {
  const workspaceId = actor.workspaceId;
  const batch = await pendingBatch(db, actor, id);
  await lockBomGraph(db, workspaceId);
  const pkg = plmExchangePackage.parse(batch.payloadJson);
  if (batch.diffJson) await lockPreviewRows(db, workspaceId, batch.diffJson as PlmDiff);
  const plan = await computePlmDiff(db, workspaceId, pkg, (batch.mappingsJson ?? []) as PlmMapping[]);
  if (!isDeepStrictEqual(batch.diffJson, plan.diff)) {
    throw new DomainError(409, 'plm_preview_changed', 'The PLM preview has changed. Refresh the mappings before applying the batch.', { diff: plan.diff, summary: plan.summary });
  }
  if (plan.diff.conflicts.length) {
    const first = plan.diff.conflicts[0]!;
    throw new DomainError(422, first.code, first.message, { conflicts: plan.diff.conflicts });
  }
  if (actor.role !== 'admin' && actor.role !== 'owner' && [...plan.routingsPlan.values()].some(route => route.create)) {
    throw new DomainError(403, 'forbidden', 'Creating production stages requires an administrator');
  }

  const allocated = new Map<string, string>();
  function resolve(key: string): string;
  function resolve(key: string | null): string | null;
  function resolve(key: string | null) {
    if (key === null || !key.startsWith('new:')) return key;
    const existing = allocated.get(key);
    if (existing) return existing;
    const id = uuidv7();
    allocated.set(key, id);
    return id;
  }
  const now = new Date();
  const events: NewEvent[] = [];
  const createdProducts: (typeof products.$inferInsert)[] = [];
  for (const change of plan.productsPlan.values()) {
    const productId = resolve(change.id);
    if (!change.before) {
      createdProducts.push({ id: productId, workspaceId, ...change.after });
      events.push(event(actor, 'product', 'created', productId, { plmBatchId: id }));
    } else if (!isDeepStrictEqual(change.before, change.after)) {
      await db.update(products).set({ ...changedFields(change.before, change.after), updatedAt: now }).where(eq(products.id, productId));
      events.push(event(actor, 'product', 'updated', productId, { plmBatchId: id }));
    }
  }
  if (createdProducts.length) {
    const { defaultVatRate } = await workspaceVatDefaults(db);
    for (let i = 0; i < createdProducts.length; i += 300) {
      await db.insert(products).values(createdProducts.slice(i, i + 300).map(row => ({ ...row, vatRate: defaultVatRate })));
    }
  }

  const kindRows: (typeof productionKinds.$inferInsert)[] = [];
  const stageRows: (typeof productionStages.$inferInsert)[] = [];
  for (const match of plan.matches) {
    const route = plan.routingsPlan.get(plmRefKey(match.input));
    if (!route?.create) continue;
    const kindId = resolve(route.kindId);
    const kindName = `PLM · ${(match.code || match.input.name).slice(0, 145)} · ${kindId}`;
    kindRows.push({ id: kindId, workspaceId, name: kindName });
    stageRows.push(...route.stages.map(stage => ({ ...stage, id: resolve(stage.id), kindId, workspaceId })));
    events.push(event(actor, 'production_kind', 'created', kindId, { name: kindName, plmBatchId: id }));
  }
  for (let i = 0; i < kindRows.length; i += 300) await db.insert(productionKinds).values(kindRows.slice(i, i + 300));
  for (let i = 0; i < stageRows.length; i += 300) await db.insert(productionStages).values(stageRows.slice(i, i + 300));

  const createdSpecs: (typeof manufacturedItems.$inferInsert)[] = [];
  for (const change of plan.specsPlan) {
    const specId = resolve(change.id);
    const values = { ...change.after, productId: resolve(change.after.productId), productionKindId: resolve(change.after.productionKindId) };
    if (!change.before) {
      createdSpecs.push({ ...values, id: specId, workspaceId });
      events.push(event(actor, 'manufactured_item', 'created', specId, { plmBatchId: id }));
    } else if (!isDeepStrictEqual(change.before, values)) {
      await db.update(manufacturedItems).set({ ...changedFields(change.before, values), updatedAt: now }).where(eq(manufacturedItems.id, specId));
      events.push(event(actor, 'manufactured_item', 'updated', specId, { plmBatchId: id }));
    }
  }
  for (let i = 0; i < createdSpecs.length; i += 300) await db.insert(manufacturedItems).values(createdSpecs.slice(i, i + 300));

  const addedLines: (typeof bomLines.$inferInsert)[] = [];
  const removedLineIds: string[] = [];
  const changedBomItems: string[] = [];
  for (const bom of plan.bomsPlan) {
    const itemId = resolve(bom.itemId);
    if (bom.diff.added.length || bom.diff.changed.length || bom.diff.removed.length) changedBomItems.push(itemId);
    const resolveLine = <T extends { productId: string | null; childItemId: string | null; stageId: string | null }>(line: T) => ({
      ...line, productId: resolve(line.productId), childItemId: resolve(line.childItemId), stageId: resolve(line.stageId),
    });
    for (const line of bom.diff.added) {
      const lineId = uuidv7();
      addedLines.push({ ...resolveLine(line), id: lineId, workspaceId, itemId });
      events.push(event(actor, 'bom_line', 'created', lineId, { item: itemId, plmBatchId: id }));
    }
    for (const line of bom.diff.changed) {
      await db.update(bomLines).set({ ...changedFields(line.before, resolveLine(line.after)), updatedAt: now }).where(eq(bomLines.id, line.id));
      events.push(event(actor, 'bom_line', 'updated', line.id, { item: itemId, plmBatchId: id }));
    }
    for (const line of bom.diff.removed) {
      removedLineIds.push(line.id);
      events.push(event(actor, 'bom_line', 'deleted', line.id, { item: itemId, plmBatchId: id }));
    }
  }
  if (removedLineIds.length) await db.delete(bomLines).where(and(eq(bomLines.workspaceId, workspaceId), inArray(bomLines.id, removedLineIds)));
  for (let i = 0; i < addedLines.length; i += 300) await db.insert(bomLines).values(addedLines.slice(i, i + 300));
  if (changedBomItems.length) {
    await db.update(manufacturedItems).set({ updatedAt: now }).where(and(eq(manufacturedItems.workspaceId, workspaceId), inArray(manufacturedItems.id, changedBomItems)));
  }

  const replacements: (typeof productSubstitutes.$inferInsert)[] = [];
  for (const change of plan.substitutesPlan.values()) {
    const values = { ...change.after, productId: resolve(change.after.productId), substituteProductId: resolve(change.after.substituteProductId) };
    if (isDeepStrictEqual(change.before, values)) continue;
    const substituteId = resolve(change.id);
    replacements.push({ ...values, id: substituteId, workspaceId, updatedAt: now });
    events.push(event(actor, 'product', 'updated', values.productId, { substituteId, plmBatchId: id }));
  }
  for (let i = 0; i < replacements.length; i += 300) {
    await db.insert(productSubstitutes).values(replacements.slice(i, i + 300)).onConflictDoUpdate({
      target: [productSubstitutes.workspaceId, productSubstitutes.productId, productSubstitutes.substituteProductId],
      set: { ratio: sql`excluded.ratio`, priority: sql`excluded.priority`, note: sql`excluded.note`, updatedAt: now },
    });
  }

  const linkRows: (typeof plmLinks.$inferInsert)[] = [];
  const incomingRoutings = new Map(pkg.routings.map(row => [plmRefKey(row.item), row]));
  for (const match of plan.matches) {
    const { input, mapping } = match;
    const base = {
      workspaceId, source: pkg.source, externalId: input.externalId, externalRevision: revisionOf(input), externalName: input.name,
      matchedBy: mapping ? 'manual' as const : 'auto' as const, matchedRule: match.matchedRule,
    };
    linkRows.push({ ...base, entityType: 'product', entityId: resolve(match.productId) });
    if (match.specId) linkRows.push({ ...base, entityType: 'manufactured_item', entityId: resolve(match.specId) });
    const route = plan.routingsPlan.get(plmRefKey(input));
    const routing = incomingRoutings.get(plmRefKey(input));
    if (route && routing) {
      linkRows.push(...routing.stages.map((stage, i) => ({
        ...base, externalId: stageLinkId(input, stage.externalId), externalName: stage.name, entityType: 'production_stage', entityId: resolve(route.stages[i]!.id),
      })));
    }
  }
  const preserveManual = sql`excluded.matched_by = 'auto' and ${plmLinks.matchedBy} = 'manual' and ${plmLinks.entityId} = excluded.entity_id`;
  for (let i = 0; i < linkRows.length; i += 300) {
    await db.insert(plmLinks).values(linkRows.slice(i, i + 300)).onConflictDoUpdate({
      target: [plmLinks.workspaceId, plmLinks.source, plmLinks.externalId, plmLinks.externalRevision, plmLinks.entityType],
      set: {
        entityId: sql`excluded.entity_id`, externalName: sql`excluded.external_name`, updatedAt: now,
        matchedBy: sql`case when ${preserveManual} then ${plmLinks.matchedBy} else excluded.matched_by end`,
        matchedRule: sql`case when ${preserveManual} then ${plmLinks.matchedRule} else excluded.matched_rule end`,
      },
    });
  }

  const [row] = await db.update(plmBatches).set({ status: 'applied', appliedBy: actor.userId, appliedAt: now, updatedAt: now })
    .where(eq(plmBatches.id, id)).returning();
  events.push(event(actor, 'plm_batch', 'applied', id, { summary: plan.summary }));
  await recordEvents(db, events);
  return batchView(row!);
}

export async function rejectPlmBatch(db: Db, actor: Actor, id: string) {
  await pendingBatch(db, actor, id);
  const [row] = await db.update(plmBatches).set({ status: 'rejected', updatedAt: new Date() }).where(eq(plmBatches.id, id)).returning();
  await recordEvent(db, event(actor, 'plm_batch', 'rejected', id));
  return batchView(row!);
}

export async function listPlmLinks(db: Db, workspaceId: string, query: { limit: number; offset: number; source?: string }) {
  const { limit, offset, source } = query;
  const where = and(eq(plmLinks.workspaceId, workspaceId), source ? eq(plmLinks.source, source) : undefined);
  const [items, totals] = await Promise.all([
    db.select().from(plmLinks).where(where).orderBy(desc(plmLinks.createdAt), desc(plmLinks.id)).limit(limit).offset(offset),
    db.select({ total: count() }).from(plmLinks).where(where),
  ]);
  return { items, total: totals[0]!.total, limit, offset };
}

export async function deletePlmLink(db: Db, actor: Actor, id: string) {
  await lockBomGraph(db, actor.workspaceId);
  const [row] = await db.delete(plmLinks).where(and(eq(plmLinks.workspaceId, actor.workspaceId), eq(plmLinks.id, id))).returning({ id: plmLinks.id });
  if (!row) throw new DomainError(404, 'not_found', 'PLM link not found');
  await recordEvent(db, event(actor, 'plm_link', 'deleted', id));
  return { id, deleted: true as const };
}
