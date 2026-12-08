/* Жизненный цикл ревизий спецификации: выпуск новой ревизии и сравнение двух ревизий BOM. */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { dec, type PlmNewRevisionBody } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { bomLines, manufacturedItems, productionKinds, productionStages, products, workCenters } from './schema';

export interface RevisionActor {
  workspaceId: string;
  memberId: string;
}

/** Выпустить новую ревизию спецификации: копирует изделие и все строки BOM с новой ревизией и ECN. */
export async function createItemRevision(db: Db, actor: RevisionActor, sourceItemId: string, body: PlmNewRevisionBody) {
  const [src] = await db
    .select()
    .from(manufacturedItems)
    .where(and(eq(manufacturedItems.workspaceId, actor.workspaceId), eq(manufacturedItems.id, sourceItemId), isNull(manufacturedItems.archivedAt)))
    .limit(1);
  if (!src) throw new DomainError(404, 'not_found', 'Manufactured item not found');

  const rev = body.revision.trim();
  if (src.code) {
    const [dup] = await db
      .select({ id: manufacturedItems.id })
      .from(manufacturedItems)
      .where(and(
        eq(manufacturedItems.workspaceId, actor.workspaceId),
        sql`lower(${manufacturedItems.code}) = lower(${src.code})`,
        sql`lower(${manufacturedItems.revision}) = lower(${rev})`,
      ))
      .limit(1);
    if (dup) throw new DomainError(409, 'conflict', `Revision "${rev}" already exists for code "${src.code}"`);
  }

  const [created] = await db
    .insert(manufacturedItems)
    .values({
      workspaceId: actor.workspaceId,
      code: src.code,
      revision: rev,
      revisionStatus: body.revisionStatus,
      ecnNumber: body.ecnNumber,
      ecnNote: body.ecnNote,
      name: src.name,
      kind: src.kind,
      mode: src.mode,
      unitCode: src.unitCode,
      productId: src.productId,
      batchQty: src.batchQty,
      overheadPct: src.overheadPct,
      productionKindId: src.productionKindId,
      params: src.params,
      isInvalid: false,
      validFrom: src.validFrom,
      validTo: src.validTo,
      leadDays: src.leadDays,
    })
    .returning();

  const srcLines = await db
    .select()
    .from(bomLines)
    .where(and(eq(bomLines.workspaceId, actor.workspaceId), eq(bomLines.itemId, src.id)))
    .orderBy(asc(bomLines.sortOrder), asc(bomLines.createdAt));

  for (let i = 0; i < srcLines.length; i += 500) {
    const chunk = srcLines.slice(i, i + 500);
    await db.insert(bomLines).values(
      chunk.map(l => ({
        workspaceId: actor.workspaceId,
        itemId: created!.id,
        sortOrder: l.sortOrder,
        kind: l.kind,
        qty: l.qty,
        unitFactor: l.unitFactor,
        productId: l.productId,
        scrapPct: l.scrapPct,
        overlapPct: l.overlapPct,
        costShare: l.costShare,
        childItemId: l.childItemId,
        semiMode: l.semiMode,
        qtyExpr: l.qtyExpr,
        condition: l.condition,
        stageId: l.stageId,
        operation: l.operation,
        workCenterId: l.workCenterId,
        hours: l.hours,
        setupHours: l.setupHours,
        rate: l.rate,
        fixedCost: l.fixedCost,
        note: l.note,
      })),
    );
  }

  await recordEvent(db, {
    workspaceId: actor.workspaceId,
    type: 'manufactured_item.created',
    entity: 'manufactured_item',
    recordId: created!.id,
    actorId: actor.memberId,
    payload: { sourceItemId: src.id, revision: rev, ecnNumber: body.ecnNumber, linesCopied: srcLines.length },
  });

  return { item: created!, linesCopied: srcLines.length };
}

export interface RevisionHeaderChange {
  field: string;
  before: string | null;
  after: string | null;
}

export interface RevisionLineDiff {
  status: 'added' | 'removed' | 'changed';
  kind: string;
  title: string;
  stageName: string | null;
  before: Record<string, string | null> | null;
  after: Record<string, string | null> | null;
  changedFields: string[];
}

const sameDec = (a: string | null | undefined, b: string | null | undefined) => dec(a ?? '0') === dec(b ?? '0');

/** Сравнение двух ревизий спецификации: отличия в шапке и строках BOM. */
export async function compareItemRevisions(db: Db, workspaceId: string, leftId: string, rightId: string) {
  const items = await db
    .select()
    .from(manufacturedItems)
    .where(and(eq(manufacturedItems.workspaceId, workspaceId), inArray(manufacturedItems.id, [leftId, rightId])));
  const left = items.find(i => i.id === leftId);
  const right = items.find(i => i.id === rightId);
  if (!left || !right) throw new DomainError(404, 'not_found', 'Manufactured item not found');

  const allLines = await db
    .select()
    .from(bomLines)
    .where(and(eq(bomLines.workspaceId, workspaceId), inArray(bomLines.itemId, [leftId, rightId])))
    .orderBy(asc(bomLines.sortOrder), asc(bomLines.createdAt));

  const leftLines = allLines.filter(l => l.itemId === leftId);
  const rightLines = allLines.filter(l => l.itemId === rightId);

  const prodIds = [...new Set(allLines.map(l => l.productId).filter((x): x is string => !!x))];
  const childIds = [...new Set(allLines.map(l => l.childItemId).filter((x): x is string => !!x))];
  const stageIds = [...new Set(allLines.map(l => l.stageId).filter((x): x is string => !!x))];
  const wcIds = [...new Set(allLines.map(l => l.workCenterId).filter((x): x is string => !!x))];
  const kindIds = [...new Set([left.productionKindId, right.productionKindId].filter((x): x is string => !!x))];

  const [prodRows, childRows, stageRows, wcRows, kindRows] = await Promise.all([
    prodIds.length ? db.select({ id: products.id, name: products.name, sku: products.sku }).from(products).where(inArray(products.id, prodIds)) : [],
    childIds.length ? db.select({ id: manufacturedItems.id, name: manufacturedItems.name, code: manufacturedItems.code, revision: manufacturedItems.revision }).from(manufacturedItems).where(inArray(manufacturedItems.id, childIds)) : [],
    stageIds.length ? db.select({ id: productionStages.id, name: productionStages.name }).from(productionStages).where(inArray(productionStages.id, stageIds)) : [],
    wcIds.length ? db.select({ id: workCenters.id, name: workCenters.name }).from(workCenters).where(inArray(workCenters.id, wcIds)) : [],
    kindIds.length ? db.select({ id: productionKinds.id, name: productionKinds.name }).from(productionKinds).where(inArray(productionKinds.id, kindIds)) : [],
  ]);

  const prodMap = new Map(prodRows.map(r => [r.id, r]));
  const childMap = new Map(childRows.map(r => [r.id, r]));
  const stageMap = new Map(stageRows.map(r => [r.id, r.name]));
  const wcMap = new Map(wcRows.map(r => [r.id, r.name]));
  const kindMap = new Map(kindRows.map(r => [r.id, r.name]));

  const headerChanges: RevisionHeaderChange[] = [];
  const checkHeader = (field: string, a: string | null, b: string | null, isDec = false) => {
    if (isDec ? !sameDec(a, b) : (a ?? '') !== (b ?? '')) headerChanges.push({ field, before: a, after: b });
  };
  checkHeader('name', left.name, right.name);
  checkHeader('batchQty', left.batchQty, right.batchQty, true);
  checkHeader('overheadPct', left.overheadPct, right.overheadPct, true);
  checkHeader('leadDays', String(left.leadDays), String(right.leadDays));
  checkHeader('productionKind', left.productionKindId ? (kindMap.get(left.productionKindId) ?? left.productionKindId) : null, right.productionKindId ? (kindMap.get(right.productionKindId) ?? right.productionKindId) : null);
  checkHeader('validFrom', left.validFrom, right.validFrom);
  checkHeader('validTo', left.validTo, right.validTo);

  const lineKey = (l: typeof bomLines.$inferSelect) =>
    `${l.kind}:${l.productId ?? l.childItemId ?? (l.operation ?? '').toLowerCase()}:${l.stageId ?? ''}`;
  const lineTitle = (l: typeof bomLines.$inferSelect) => {
    if (l.productId) {
      const p = prodMap.get(l.productId);
      return p ? (p.sku ? `${p.name} (${p.sku})` : p.name) : l.productId;
    }
    if (l.childItemId) {
      const c = childMap.get(l.childItemId);
      return c ? (c.revision ? `${c.name} [${c.revision}]` : c.name) : l.childItemId;
    }
    return l.operation || l.kind;
  };
  const snapLine = (l: typeof bomLines.$inferSelect): Record<string, string | null> => ({
    qty: l.qty,
    unitFactor: l.unitFactor,
    scrapPct: l.scrapPct,
    hours: l.hours,
    setupHours: l.setupHours,
    rate: l.rate,
    fixedCost: l.fixedCost,
    semiMode: l.semiMode,
    workCenter: l.workCenterId ? (wcMap.get(l.workCenterId) ?? l.workCenterId) : null,
    qtyExpr: l.qtyExpr,
    condition: l.condition,
    note: l.note || null,
  });

  const leftByKey = new Map<string, (typeof bomLines.$inferSelect)[]>();
  for (const l of leftLines) {
    const k = lineKey(l);
    leftByKey.set(k, [...(leftByKey.get(k) ?? []), l]);
  }
  const rightByKey = new Map<string, (typeof bomLines.$inferSelect)[]>();
  for (const l of rightLines) {
    const k = lineKey(l);
    rightByKey.set(k, [...(rightByKey.get(k) ?? []), l]);
  }

  const lines: RevisionLineDiff[] = [];
  let added = 0;
  let removed = 0;
  let changed = 0;
  let unchanged = 0;

  const allKeys = new Set([...leftByKey.keys(), ...rightByKey.keys()]);
  for (const k of allKeys) {
    const ls = leftByKey.get(k) ?? [];
    const rs = rightByKey.get(k) ?? [];
    const maxLen = Math.max(ls.length, rs.length);
    for (let i = 0; i < maxLen; i++) {
      const a = ls[i];
      const b = rs[i];
      if (!a && b) {
        added++;
        lines.push({ status: 'added', kind: b.kind, title: lineTitle(b), stageName: b.stageId ? (stageMap.get(b.stageId) ?? null) : null, before: null, after: snapLine(b), changedFields: [] });
      } else if (a && !b) {
        removed++;
        lines.push({ status: 'removed', kind: a.kind, title: lineTitle(a), stageName: a.stageId ? (stageMap.get(a.stageId) ?? null) : null, before: snapLine(a), after: null, changedFields: [] });
      } else if (a && b) {
        const sa = snapLine(a);
        const sb = snapLine(b);
        const decFields = new Set(['qty', 'unitFactor', 'scrapPct', 'hours', 'setupHours', 'rate', 'fixedCost']);
        const diffFields = Object.keys(sa).filter(f => (decFields.has(f) ? !sameDec(sa[f], sb[f]) : (sa[f] ?? '') !== (sb[f] ?? '')));
        if (diffFields.length) {
          changed++;
          lines.push({ status: 'changed', kind: b.kind, title: lineTitle(b), stageName: b.stageId ? (stageMap.get(b.stageId) ?? null) : null, before: sa, after: sb, changedFields: diffFields });
        } else {
          unchanged++;
        }
      }
    }
  }

  const brief = (it: typeof manufacturedItems.$inferSelect) => ({
    id: it.id,
    code: it.code,
    revision: it.revision,
    revisionStatus: it.revisionStatus,
    ecnNumber: it.ecnNumber,
    ecnNote: it.ecnNote,
    name: it.name,
  });

  return {
    left: brief(left),
    right: brief(right),
    headerChanges,
    lines,
    summary: { added, removed, changed, unchanged, headerChanged: headerChanges.length },
  };
}
