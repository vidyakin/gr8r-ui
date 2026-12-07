/* Модуль «Девелопмент» (задача 1538): лимитно-заборные карты (ЛЗК) и контроль отпуска материалов со склада. */
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { dec, fmt, mul, withPct, type FinishCalcBasis, type Role } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { assertObjectRef } from './objects';
import {
  brigades,
  finishPackageItems,
  members,
  objectMaterialLimits,
  objects,
  objectUnits,
  products,
  units,
} from './schema';

export type ObjectMaterialLimitRow = typeof objectMaterialLimits.$inferSelect;

export interface LzkListFilters {
  entrance?: string | undefined;
  floor?: number | undefined;
  unitId?: string | undefined;
  brigadeId?: string | undefined;
  overOnly?: boolean | undefined;
  q?: string | undefined;
}

export interface LzkListItem {
  id: string;
  objectId: string;
  unitId: string | null;
  unitNumber: string | null;
  entrance: string;
  floor: number | null;
  brigadeId: string | null;
  brigadeName: string | null;
  productId: string;
  productName: string;
  productSku: string;
  unitCode: string;
  unitSymbol: string;
  limitQty: string;
  extraApprovedQty: string;
  totalLimitQty: string;
  issuedQty: string;
  remainingQty: string;
  overQty: string;
  isOver: boolean;
  usagePct: number;
  extraApprovedBy: string | null;
  extraApprovedByName: string | null;
  extraReason: string;
  updatedAt: Date;
}

export interface LzkListResponse {
  items: LzkListItem[];
  summary: {
    rowCount: number;
    overCount: number;
    totalLimitQty: string;
    totalExtraQty: string;
    totalIssuedQty: string;
  };
  filters: {
    entrances: string[];
    floors: number[];
  };
}

const LZK_ISSUE_DOC_TYPES = ['write_off', 'stock_transfer', 'material_allocation'] as const;

function basisQty(unit: typeof objectUnits.$inferSelect, basis: FinishCalcBasis): bigint {
  switch (basis) {
    case 'per_total_m2': return dec(unit.totalArea);
    case 'per_floor_m2': return dec(unit.floorArea);
    case 'per_wall_m2': return dec(unit.wallArea);
    case 'per_ceiling_m2': return dec(unit.ceilingArea);
    case 'per_wet_m2': return dec(unit.wetZoneArea);
    case 'per_room': return dec(unit.roomsCount);
    case 'fixed_per_unit': return dec(1);
  }
}

/** Расчёт лимитов ЛЗК объекта по квартирам × материалам пакетов отделки (с сохранением extra_approved_qty и issued_qty) */
export async function recalculateObjectLzk(
  db: Db,
  workspaceId: string,
  objectId: string,
  opts?: { defaultPackageId?: string | null },
): Promise<{ created: number; updated: number; totalRows: number }> {
  await assertObjectRef(db, objectId);
  const unitRows = await db
    .select()
    .from(objectUnits)
    .where(and(eq(objectUnits.workspaceId, workspaceId), eq(objectUnits.objectId, objectId)));

  const pkgIds = [...new Set(unitRows.map(u => u.finishPackageId ?? opts?.defaultPackageId ?? null).filter((x): x is string => !!x))];
  const items = pkgIds.length
    ? await db
        .select()
        .from(finishPackageItems)
        .where(
          and(
            eq(finishPackageItems.workspaceId, workspaceId),
            inArray(finishPackageItems.packageId, pkgIds),
            eq(finishPackageItems.kind, 'material'),
          ),
        )
    : [];

  const itemsByPkg = new Map<string, typeof items>();
  for (const it of items) {
    if (!it.productId) continue;
    const arr = itemsByPkg.get(it.packageId) ?? [];
    arr.push(it);
    itemsByPkg.set(it.packageId, arr);
  }

  type TargetLimit = {
    unitId: string;
    entrance: string;
    floor: number;
    productId: string;
    unitCode: string;
    qty: bigint;
  };
  const targets = new Map<string, TargetLimit>();

  for (const u of unitRows) {
    const pid = u.finishPackageId ?? opts?.defaultPackageId ?? null;
    if (!pid) continue;
    const pkgItems = itemsByPkg.get(pid);
    if (!pkgItems?.length) continue;
    for (const it of pkgItems) {
      if (!it.productId) continue;
      const base = basisQty(u, it.calcBasis);
      const qty = withPct(mul(base, dec(it.normQty)), dec(it.wastePct));
      if (qty <= 0n) continue;
      const key = `${u.id}::${it.productId}`;
      const prev = targets.get(key);
      if (prev) prev.qty += qty;
      else {
        targets.set(key, {
          unitId: u.id,
          entrance: u.entrance,
          floor: u.floor,
          productId: it.productId,
          unitCode: it.unitCode,
          qty,
        });
      }
    }
  }

  // Обновляем/создаём строки по квартирам без бригадного деления; extra_approved_qty и issued_qty сохраняются
  const existing = await db
    .select()
    .from(objectMaterialLimits)
    .where(and(eq(objectMaterialLimits.workspaceId, workspaceId), eq(objectMaterialLimits.objectId, objectId)));

  const existingByKey = new Map<string, ObjectMaterialLimitRow>();
  for (const row of existing) {
    if (!row.unitId || row.brigadeId) continue;
    existingByKey.set(`${row.unitId}::${row.productId}`, row);
  }

  let created = 0;
  let updated = 0;
  const toInsert: (typeof objectMaterialLimits.$inferInsert)[] = [];
  const toUpdate: { id: string; entrance: string; floor: number | null; unitCode: string; limitQty: string }[] = [];

  for (const [key, t] of targets) {
    const limitStr = fmt(t.qty, 3);
    const prev = existingByKey.get(key);
    if (prev) {
      existingByKey.delete(key);
      if (prev.entrance !== t.entrance || prev.floor !== t.floor || prev.unitCode !== t.unitCode || prev.limitQty !== limitStr) {
        toUpdate.push({ id: prev.id, entrance: t.entrance, floor: t.floor, unitCode: t.unitCode, limitQty: limitStr });
      }
      updated++;
    } else if (dec(limitStr) > 0n) {
      toInsert.push({
        workspaceId,
        objectId,
        unitId: t.unitId,
        entrance: t.entrance,
        floor: t.floor,
        brigadeId: null,
        productId: t.productId,
        unitCode: t.unitCode,
        limitQty: limitStr,
      });
      created++;
    }
  }

  for (let i = 0; i < toUpdate.length; i += 1000) {
    const part = toUpdate.slice(i, i + 1000);
    await db.execute(sql`
      update object_material_limits l
      set entrance = v.entrance, floor = v.floor::int, unit_code = v.unit_code, limit_qty = v.limit_qty::numeric, updated_at = now()
      from (values ${sql.join(part.map(u => sql`(${u.id}::uuid, ${u.entrance}::text, ${u.floor === null ? null : String(u.floor)}::text, ${u.unitCode}::text, ${u.limitQty}::text)`), sql`, `)}) as v(id, entrance, floor, unit_code, limit_qty)
      where l.id = v.id`);
  }

  for (let i = 0; i < toInsert.length; i += 500) {
    await db.insert(objectMaterialLimits).values(toInsert.slice(i, i + 500));
  }

  // Устаревшие строки: без выдачи и доп. лимита удаляем, с историей обнуляем только плановую норму
  const toDeleteIds: string[] = [];
  const toZeroIds: string[] = [];
  for (const obsolete of existingByKey.values()) {
    if (dec(obsolete.issuedQty) === 0n && dec(obsolete.extraApprovedQty) === 0n) {
      toDeleteIds.push(obsolete.id);
    } else if (dec(obsolete.limitQty) !== 0n) {
      toZeroIds.push(obsolete.id);
      updated++;
    }
  }
  for (let i = 0; i < toDeleteIds.length; i += 5000) {
    await db.delete(objectMaterialLimits).where(inArray(objectMaterialLimits.id, toDeleteIds.slice(i, i + 5000)));
  }
  for (let i = 0; i < toZeroIds.length; i += 5000) {
    await db.update(objectMaterialLimits).set({ limitQty: '0.000', updatedAt: new Date() }).where(inArray(objectMaterialLimits.id, toZeroIds.slice(i, i + 5000)));
  }

  return { created, updated, totalRows: targets.size };
}

/** Список строк ЛЗК объекта с фильтрами и агрегированной сводкой */
export async function listObjectLzk(
  db: Db,
  workspaceId: string,
  objectId: string,
  filters: LzkListFilters = {},
): Promise<LzkListResponse> {
  await assertObjectRef(db, objectId);
  const conds: (SQL | undefined)[] = [
    eq(objectMaterialLimits.workspaceId, workspaceId),
    eq(objectMaterialLimits.objectId, objectId),
  ];
  if (filters.entrance !== undefined && filters.entrance !== '') conds.push(eq(objectMaterialLimits.entrance, filters.entrance));
  if (filters.floor !== undefined) conds.push(eq(objectMaterialLimits.floor, filters.floor));
  if (filters.unitId) conds.push(eq(objectMaterialLimits.unitId, filters.unitId));
  if (filters.brigadeId) conds.push(eq(objectMaterialLimits.brigadeId, filters.brigadeId));
  if (filters.overOnly) {
    conds.push(sql`${objectMaterialLimits.issuedQty} > ${objectMaterialLimits.limitQty} + ${objectMaterialLimits.extraApprovedQty}`);
  }

  const [rows, metaRows, unitRows] = await Promise.all([
    db
      .select({
        row: objectMaterialLimits,
        productName: products.name,
        productSku: products.sku,
        unitNumber: objectUnits.number,
        brigadeName: brigades.name,
        extraApprovedByName: members.name,
      })
      .from(objectMaterialLimits)
      .innerJoin(products, and(eq(products.workspaceId, objectMaterialLimits.workspaceId), eq(products.id, objectMaterialLimits.productId)))
      .leftJoin(objectUnits, and(eq(objectUnits.workspaceId, objectMaterialLimits.workspaceId), eq(objectUnits.id, objectMaterialLimits.unitId)))
      .leftJoin(brigades, and(eq(brigades.workspaceId, objectMaterialLimits.workspaceId), eq(brigades.id, objectMaterialLimits.brigadeId)))
      .leftJoin(members, and(eq(members.workspaceId, objectMaterialLimits.workspaceId), eq(members.id, objectMaterialLimits.extraApprovedBy)))
      .where(and(...conds))
      .orderBy(
        asc(objectMaterialLimits.entrance),
        asc(objectMaterialLimits.floor),
        asc(objectUnits.number),
        asc(products.name),
      ),
    db
      .select({
        entrance: objectMaterialLimits.entrance,
        floor: objectMaterialLimits.floor,
      })
      .from(objectMaterialLimits)
      .where(and(eq(objectMaterialLimits.workspaceId, workspaceId), eq(objectMaterialLimits.objectId, objectId))),
    db.select({ code: units.code, symbol: units.symbol }).from(units).where(eq(units.workspaceId, workspaceId)),
  ]);

  const unitSymbolMap = new Map(unitRows.map(u => [u.code, u.symbol]));
  const q = filters.q?.trim().toLowerCase();

  let totalLimit = 0n;
  let totalExtra = 0n;
  let totalIssued = 0n;
  let overCount = 0;
  const items: LzkListItem[] = [];

  for (const r of rows) {
    if (q) {
      const hay = `${r.productName} ${r.productSku} ${r.unitNumber ?? ''} ${r.brigadeName ?? ''}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    const lim = dec(r.row.limitQty);
    const extra = dec(r.row.extraApprovedQty);
    const issued = dec(r.row.issuedQty);
    const total = lim + extra;
    const rem = total - issued;
    const isOver = issued > total;
    const over = isOver ? issued - total : 0n;
    const usagePct = total > 0n ? Math.min(999, Math.round((Number(issued) / Number(total)) * 100)) : issued > 0n ? 100 : 0;

    totalLimit += lim;
    totalExtra += extra;
    totalIssued += issued;
    if (isOver) overCount++;

    items.push({
      id: r.row.id,
      objectId: r.row.objectId,
      unitId: r.row.unitId,
      unitNumber: r.unitNumber,
      entrance: r.row.entrance,
      floor: r.row.floor,
      brigadeId: r.row.brigadeId,
      brigadeName: r.brigadeName,
      productId: r.row.productId,
      productName: r.productName,
      productSku: r.productSku,
      unitCode: r.row.unitCode,
      unitSymbol: unitSymbolMap.get(r.row.unitCode) ?? r.row.unitCode,
      limitQty: fmt(lim, 3),
      extraApprovedQty: fmt(extra, 3),
      totalLimitQty: fmt(total, 3),
      issuedQty: fmt(issued, 3),
      remainingQty: fmt(rem, 3),
      overQty: fmt(over, 3),
      isOver,
      usagePct,
      extraApprovedBy: r.row.extraApprovedBy,
      extraApprovedByName: r.extraApprovedByName,
      extraReason: r.row.extraReason,
      updatedAt: r.row.updatedAt,
    });
  }

  const entrances = [...new Set(metaRows.map(m => m.entrance).filter(Boolean))].sort();
  const floors = [...new Set(metaRows.map(m => m.floor).filter((f): f is number => f !== null))].sort((a, b) => a - b);

  return {
    items,
    summary: {
      rowCount: items.length,
      overCount,
      totalLimitQty: fmt(totalLimit, 3),
      totalExtraQty: fmt(totalExtra, 3),
      totalIssuedQty: fmt(totalIssued, 3),
    },
    filters: { entrances, floors },
  };
}

/** Согласование дополнительного лимита материалов (только owner, admin или ответственный менеджер объекта, с обязательной причиной) */
export async function approveExtraLzk(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null; role: Role },
  lzkId: string,
  extraQty: string,
  reason: string,
): Promise<ObjectMaterialLimitRow> {
  const cleanReason = reason.trim();
  if (!cleanReason) {
    throw new DomainError(422, 'lzk_reason_required', 'Specify a reason for approving extra material limit');
  }
  const extra = dec(extraQty);
  if (extra < 0n) {
    throw new DomainError(422, 'invalid_qty', 'Extra approved quantity cannot be negative');
  }

  const [existing] = await db
    .select()
    .from(objectMaterialLimits)
    .where(and(eq(objectMaterialLimits.workspaceId, ctx.workspaceId), eq(objectMaterialLimits.id, lzkId)))
    .limit(1);
  if (!existing) throw new DomainError(404, 'not_found', 'LZK limit record not found');

  const [obj] = await db
    .select({ id: objects.id, managerId: objects.managerId })
    .from(objects)
    .where(and(eq(objects.workspaceId, ctx.workspaceId), eq(objects.id, existing.objectId)))
    .limit(1);
  if (!obj) throw new DomainError(404, 'not_found', 'Object not found');

  const isPrivileged = ctx.role === 'owner' || ctx.role === 'admin' || (!!ctx.memberId && obj.managerId === ctx.memberId);
  if (!isPrivileged) {
    throw new DomainError(403, 'forbidden', 'Only an admin or object manager can approve extra material limits');
  }

  const [updated] = await db
    .update(objectMaterialLimits)
    .set({
      extraApprovedQty: fmt(extra, 3),
      extraApprovedBy: ctx.memberId,
      extraReason: cleanReason,
      updatedAt: new Date(),
    })
    .where(eq(objectMaterialLimits.id, lzkId))
    .returning();

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'object_lzk.extra_approved',
    entity: 'object_material_limit',
    recordId: lzkId,
    actorId: ctx.memberId,
    payload: {
      objectId: existing.objectId,
      unitId: existing.unitId,
      productId: existing.productId,
      extraApprovedQty: fmt(extra, 3),
      reason: cleanReason,
    },
  });

  return updated!;
}

/** Агрегация товарных строк складского документа по productId (исключая услуги и комплекты) */
async function docMaterialQtyByProduct(
  db: Db,
  workspaceId: string,
  doc: { type: string; operation: string | null; objectId: string | null },
  lines: { productId: string; qty: string; name: string }[],
): Promise<Map<string, { qty: bigint; name: string }>> {
  const out = new Map<string, { qty: bigint; name: string }>();
  if (!doc.objectId || !lines.length) return out;
  if (!(LZK_ISSUE_DOC_TYPES as readonly string[]).includes(doc.type)) return out;
  if (doc.type === 'stock_transfer' && doc.operation === 'from_operation') return out;

  const prodRows = await db
    .select({ id: products.id, kind: products.kind, isKit: products.isKit })
    .from(products)
    .where(and(eq(products.workspaceId, workspaceId), inArray(products.id, [...new Set(lines.map(l => l.productId))])));
  const isMaterial = new Map(prodRows.map(p => [p.id, p.kind === 'goods' && !p.isKit]));

  for (const l of lines) {
    if (!isMaterial.get(l.productId)) continue;
    const q = dec(l.qty);
    if (q <= 0n) continue;
    const prev = out.get(l.productId);
    if (prev) prev.qty += q;
    else out.set(l.productId, { qty: q, name: l.name });
  }
  return out;
}

/** Контроль ЛЗК и обновление issued_qty при проведении складского документа списания/выдачи на объект */
export async function applyLzkOnPost(
  db: Db,
  ctx: { workspaceId: string; memberId: string | null },
  doc: { id: string; type: string; operation: string | null; objectId: string | null; objectUnitId: string | null },
  lines: { productId: string; qty: string; name: string }[],
): Promise<string[]> {
  const qtyByProduct = await docMaterialQtyByProduct(db, ctx.workspaceId, doc, lines);
  if (!qtyByProduct.size || !doc.objectId) return [];

  const [obj] = await db
    .select({ id: objects.id, lzkPolicy: objects.lzkPolicy })
    .from(objects)
    .where(and(eq(objects.workspaceId, ctx.workspaceId), eq(objects.id, doc.objectId)))
    .limit(1);
  if (!obj) return [];

  const productIds = [...qtyByProduct.keys()];
  const limits = await db
    .select()
    .from(objectMaterialLimits)
    .where(
      and(
        eq(objectMaterialLimits.workspaceId, ctx.workspaceId),
        eq(objectMaterialLimits.objectId, doc.objectId),
        inArray(objectMaterialLimits.productId, productIds),
      ),
    )
    .orderBy(asc(objectMaterialLimits.id));

  if (!limits.length) return [];

  const warnings: string[] = [];
  const exceededProducts: { productId: string; name: string; limit: string; issued: string }[] = [];

  for (const [productId, { qty: docQty, name }] of qtyByProduct) {
    const prodLimits = limits.filter(r => r.productId === productId);
    if (!prodLimits.length) continue;

    let targetRow: ObjectMaterialLimitRow | undefined;
    if (doc.objectUnitId) {
      targetRow =
        prodLimits.find(r => r.unitId === doc.objectUnitId && !r.brigadeId) ??
        prodLimits.find(r => r.unitId === doc.objectUnitId) ??
        prodLimits.find(r => r.unitId === null && !r.brigadeId);
    } else {
      targetRow = prodLimits.find(r => r.unitId === null && !r.brigadeId) ?? prodLimits.find(r => r.unitId === null);
    }

    if (targetRow) {
      const totalLimit = dec(targetRow.limitQty) + dec(targetRow.extraApprovedQty);
      const nextIssued = dec(targetRow.issuedQty) + docQty;
      if (nextIssued > totalLimit) {
        const limitStr = fmt(totalLimit, 3);
        const issuedStr = fmt(nextIssued, 3);
        if (obj.lzkPolicy === 'block') {
          throw new DomainError(
            422,
            'lzk_limit_exceeded',
            `«${name}»: material limit exceeded (${issuedStr} of ${limitStr})`,
            { productId, limit: limitStr, issued: issuedStr, unitId: targetRow.unitId },
          );
        }
        if (obj.lzkPolicy === 'warn') {
          exceededProducts.push({ productId, name, limit: limitStr, issued: issuedStr });
        }
      }
      await db
        .update(objectMaterialLimits)
        .set({ issuedQty: fmt(nextIssued, 3), updatedAt: new Date() })
        .where(eq(objectMaterialLimits.id, targetRow.id));
    } else if (!doc.objectUnitId) {
      // Документ на весь объект без привязки к квартире: проверяем суммарный лимит объекта по материалу
      let sumLimit = 0n;
      let sumIssued = 0n;
      for (const r of prodLimits) {
        sumLimit += dec(r.limitQty) + dec(r.extraApprovedQty);
        sumIssued += dec(r.issuedQty);
      }
      const nextIssued = sumIssued + docQty;
      if (nextIssued > sumLimit) {
        const limitStr = fmt(sumLimit, 3);
        const issuedStr = fmt(nextIssued, 3);
        if (obj.lzkPolicy === 'block') {
          throw new DomainError(
            422,
            'lzk_limit_exceeded',
            `«${name}»: material limit exceeded (${issuedStr} of ${limitStr})`,
            { productId, limit: limitStr, issued: issuedStr, unitId: null },
          );
        }
        if (obj.lzkPolicy === 'warn') {
          exceededProducts.push({ productId, name, limit: limitStr, issued: issuedStr });
        }
      }
    }
  }

  if (exceededProducts.length) {
    warnings.push('lzk_limit_exceeded');
    await recordEvent(db, {
      workspaceId: ctx.workspaceId,
      type: 'object.lzk_exceeded',
      entity: 'object',
      recordId: doc.objectId,
      actorId: ctx.memberId,
      payload: { documentId: doc.id, unitId: doc.objectUnitId, items: exceededProducts },
    });
  }

  return warnings;
}

/** Откат issued_qty при отмене проведения складского документа */
export async function revertLzkOnUnpost(
  db: Db,
  ctx: { workspaceId: string },
  doc: { id: string; type: string; operation: string | null; objectId: string | null; objectUnitId: string | null },
  lines: { productId: string; qty: string; name: string }[],
): Promise<void> {
  const qtyByProduct = await docMaterialQtyByProduct(db, ctx.workspaceId, doc, lines);
  if (!qtyByProduct.size || !doc.objectId) return;

  const limits = await db
    .select()
    .from(objectMaterialLimits)
    .where(
      and(
        eq(objectMaterialLimits.workspaceId, ctx.workspaceId),
        eq(objectMaterialLimits.objectId, doc.objectId),
        inArray(objectMaterialLimits.productId, [...qtyByProduct.keys()]),
      ),
    )
    .orderBy(asc(objectMaterialLimits.id));

  if (!limits.length) return;

  for (const [productId, { qty: docQty }] of qtyByProduct) {
    const prodLimits = limits.filter(r => r.productId === productId);
    if (!prodLimits.length) continue;

    const targetRow = doc.objectUnitId
      ? (prodLimits.find(r => r.unitId === doc.objectUnitId && !r.brigadeId) ??
        prodLimits.find(r => r.unitId === doc.objectUnitId) ??
        prodLimits.find(r => r.unitId === null && !r.brigadeId))
      : (prodLimits.find(r => r.unitId === null && !r.brigadeId) ?? prodLimits.find(r => r.unitId === null));

    if (!targetRow) continue;
    const prev = dec(targetRow.issuedQty);
    const next = prev > docQty ? prev - docQty : 0n;
    await db
      .update(objectMaterialLimits)
      .set({ issuedQty: fmt(next, 3), updatedAt: new Date() })
      .where(eq(objectMaterialLimits.id, targetRow.id));
  }
}
