/* Загрузка прайсов поставщиков (docs/superpowers/specs/2026-11-11-supplier-price-upload-design.md): профили формата файла,
   загрузка строк по профилю, сопоставление по артикулам контрагента, разбор, применение цен в вид цен поставщика.
   Вызывается под контекстом арендатора (RLS). Права (admin+) проверяет маршрут API; файл читает API (readTable) и отдаёт строки сюда.
   Деньги — строки и decimal из @erp/shared. */
import { and, asc, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import { basePriceOf, convertPriceVatBase, dec, fmt, parsePriceCell } from '@erp/shared';
import type { Db } from './client';
import { archiveAttachmentsOf, createAttachment, type Actor } from './attachments';
import { DomainError } from './errors';
import { recordEvent, recordEvents } from './events';
import { recordPriceKindPrices, resolvePrices } from './pricing';
import { companies, organizations, priceKinds, productPartnerArticles, productPrices, products, supplierPriceLines, supplierPriceProfiles, supplierPrices, units } from './schema';
import { uuidv7 } from './uuid';
import { ensureProductUnits, normFactor, productUnitsOf } from './product-units';

export type SupplierPriceProfile = typeof supplierPriceProfiles.$inferSelect;
export type SupplierPrice = typeof supplierPrices.$inferSelect;
export type SupplierPriceLine = typeof supplierPriceLines.$inferSelect;

const cell = (row: string[], col: number | null | undefined): string => (col ? String(row[col - 1] ?? '').trim() : '');
const norm = (s: string) => s.trim().toLowerCase();
const hasLinePrice = (l: { priceNet: string | null; priceGross: string | null }) => l.priceNet !== null || l.priceGross !== null;

/** Цена строки в базе НДС вида цен: есть цена в той же базе — берётся как есть, иначе другая приводится по ставке товара
    (null — нужна пересчётная цена, а ставка «без НДС»; или цен в строке нет) */
export function pickSupplierLinePrice(l: { priceNet: string | null; priceGross: string | null }, kindIncludesVat: boolean, vatRate: string): string | null {
  const own = kindIncludesVat ? l.priceGross : l.priceNet;
  if (own !== null) return own;
  const other = kindIncludesVat ? l.priceNet : l.priceGross;
  return other === null ? null : convertPriceVatBase(other, !kindIncludesVat, kindIncludesVat, vatRate);
}

async function loadCompany(db: Db, workspaceId: string, companyId: string) {
  const [c] = await db.select({ id: companies.id, name: companies.name }).from(companies).where(and(eq(companies.workspaceId, workspaceId), eq(companies.id, companyId)));
  if (!c) throw new DomainError(404, 'not_found', 'company not found');
  return c;
}

/* ---------------- профили формата ---------------- */

export interface SupplierProfileInput {
  /** Есть id — обновление, иначе создание */
  id?: string | undefined;
  companyId: string;
  name: string;
  firstRow: number;
  articleCol: number;
  nameCol?: number | null | undefined;
  /** Колонки цены без НДС и с НДС: нужна хотя бы одна */
  priceNetCol?: number | null | undefined;
  priceGrossCol?: number | null | undefined;
  unitCol?: number | null | undefined;
  /** Колонка кратности: базовых единиц в единице прайса */
  factorCol?: number | null | undefined;
}

export async function listSupplierProfiles(db: Db, workspaceId: string, companyId: string): Promise<SupplierPriceProfile[]> {
  return db
    .select()
    .from(supplierPriceProfiles)
    .where(and(eq(supplierPriceProfiles.workspaceId, workspaceId), eq(supplierPriceProfiles.companyId, companyId), isNull(supplierPriceProfiles.archivedAt)))
    .orderBy(asc(supplierPriceProfiles.name));
}

function assertProfileInput(i: SupplierProfileInput): void {
  const ok = (n: number | null | undefined) => n === null || n === undefined || (Number.isInteger(n) && n >= 1);
  if (!i.name.trim() || !Number.isInteger(i.firstRow) || i.firstRow < 1 || !ok(i.articleCol) || !ok(i.priceNetCol) || !ok(i.priceGrossCol) || (i.priceNetCol == null && i.priceGrossCol == null) || !ok(i.nameCol) || !ok(i.unitCol) || !ok(i.factorCol))
    throw new DomainError(422, 'supplier_profile_invalid', 'Profile name, first row and columns must be set');
}

/** Создать или обновить профиль. Одинаковое название среди неархивных профилей поставщика — 409 */
export async function saveSupplierProfile(db: Db, actor: Actor, input: SupplierProfileInput): Promise<SupplierPriceProfile> {
  assertProfileInput(input);
  const ws = actor.workspaceId;
  await loadCompany(db, ws, input.companyId);
  const name = input.name.trim();
  const dup = await db
    .select({ id: supplierPriceProfiles.id })
    .from(supplierPriceProfiles)
    .where(and(eq(supplierPriceProfiles.workspaceId, ws), eq(supplierPriceProfiles.companyId, input.companyId), isNull(supplierPriceProfiles.archivedAt), sql`lower(${supplierPriceProfiles.name}) = ${norm(name)}`));
  if (dup.some(d => d.id !== input.id)) throw new DomainError(409, 'supplier_profile_exists', 'A format with this name already exists for the supplier');
  const values = { name, firstRow: input.firstRow, articleCol: input.articleCol, nameCol: input.nameCol ?? null, priceNetCol: input.priceNetCol ?? null, priceGrossCol: input.priceGrossCol ?? null, unitCol: input.unitCol ?? null, factorCol: input.factorCol ?? null };
  if (!input.id) {
    const [row] = await db.insert(supplierPriceProfiles).values({ workspaceId: ws, companyId: input.companyId, ...values }).returning();
    await recordEvent(db, { workspaceId: ws, type: 'supplier_price_profile.created', entity: 'supplier_price_profile', recordId: row!.id, actorId: actor.memberId, payload: { companyId: input.companyId } });
    return row!;
  }
  const [row] = await db
    .update(supplierPriceProfiles)
    .set({ ...values, updatedAt: new Date() })
    .where(and(eq(supplierPriceProfiles.workspaceId, ws), eq(supplierPriceProfiles.id, input.id), eq(supplierPriceProfiles.companyId, input.companyId), isNull(supplierPriceProfiles.archivedAt)))
    .returning();
  if (!row) throw new DomainError(404, 'not_found', 'profile not found');
  await recordEvent(db, { workspaceId: ws, type: 'supplier_price_profile.updated', entity: 'supplier_price_profile', recordId: row.id, actorId: actor.memberId, payload: { companyId: input.companyId } });
  return row;
}

/** «Удаление» профиля — архив: на него ссылаются загруженные прайсы */
export async function archiveSupplierProfile(db: Db, actor: Actor, id: string): Promise<void> {
  const [row] = await db
    .update(supplierPriceProfiles)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(supplierPriceProfiles.workspaceId, actor.workspaceId), eq(supplierPriceProfiles.id, id), isNull(supplierPriceProfiles.archivedAt)))
    .returning({ companyId: supplierPriceProfiles.companyId });
  if (!row) throw new DomainError(404, 'not_found', 'profile not found');
  await recordEvent(db, { workspaceId: actor.workspaceId, type: 'supplier_price_profile.deleted', entity: 'supplier_price_profile', recordId: id, actorId: actor.memberId, payload: { companyId: row.companyId } });
}

/* ---------------- вид цен поставщика ---------------- */

/** Неархивный вид цен с supplier_id = поставщик; нет — создаётся ручной «Цены <поставщик>» (при занятом имени «(2)», «(3)»…) */
export async function ensureSupplierPriceKind(db: Db, workspaceId: string, companyId: string): Promise<typeof priceKinds.$inferSelect> {
  const [have] = await db
    .select()
    .from(priceKinds)
    .where(and(eq(priceKinds.workspaceId, workspaceId), eq(priceKinds.supplierId, companyId), isNull(priceKinds.archivedAt)))
    .orderBy(asc(priceKinds.createdAt))
    .limit(1);
  if (have) return have;
  const company = await loadCompany(db, workspaceId, companyId);
  const taken = new Set((await db.select({ name: priceKinds.name }).from(priceKinds).where(and(eq(priceKinds.workspaceId, workspaceId), isNull(priceKinds.archivedAt)))).map(k => norm(k.name)));
  const base = `Цены ${company.name}`;
  let name = base;
  for (let n = 2; taken.has(norm(name)); n++) name = `${base} (${n})`;
  const [row] = await db.insert(priceKinds).values({ workspaceId, name, method: 'manual', supplierId: companyId, sortOrder: 100 }).returning();
  return row!;
}

/* ---------------- единицы и сопоставление ---------------- */

/** Единица текстом из файла → код ОКЕИ: по названию, символу или коду без регистра; не нашли — штука '796' */
export async function resolveUnitCodes(db: Db, workspaceId: string, texts: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const wanted = [...new Set(texts.map(norm).filter(Boolean))];
  if (!wanted.length) return out;
  const all = await db.select({ code: units.code, name: units.name, symbol: units.symbol }).from(units).where(eq(units.workspaceId, workspaceId));
  const byKey = new Map<string, string>();
  for (const u of all) for (const k of [u.name, u.symbol, u.code]) if (norm(k) && !byKey.has(norm(k))) byKey.set(norm(k), u.code);
  for (const t of wanted) out.set(t, byKey.get(t.replace(/\.$/, '')) ?? byKey.get(t) ?? '796');
  return out;
}

/** Единица цены строки прайса для товара: { unitCode: null } — базовая единица; factor null — коэффициент неизвестен.
    Единица = базовая товара — коэффициент 1 (кратность в штуках — минимальная партия, не упаковка);
    иначе кратность из файла, а без неё — упаковка товара с этой единицей */
export function supplierLineUnit(line: { unitCode: string | null; unitFactor: string | null }, baseUnit: string, packs: { unitCode: string; factor: string }[]): { unitCode: string | null; factor: string | null } {
  if (!line.unitCode || line.unitCode === baseUnit) return { unitCode: null, factor: '1.000000' };
  const factor = line.unitFactor ?? packs.find(p => p.unitCode === line.unitCode)?.factor ?? null;
  return { unitCode: line.unitCode, factor };
}

/** Упаковки, которых нет у привязанных товаров: единица прайса с известной кратностью заводится упаковкой */
async function ensureLinePacks(db: Db, workspaceId: string, binds: { line: SupplierPriceLine; productId: string }[]): Promise<void> {
  const withUnit = binds.filter(b => b.line.unitCode && b.line.unitFactor);
  if (!withUnit.length) return;
  const ids = [...new Set(withUnit.map(b => b.productId))];
  const base = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 5000) for (const p of await db.select({ id: products.id, unitCode: products.unitCode }).from(products).where(inArray(products.id, ids.slice(i, i + 5000)))) base.set(p.id, p.unitCode);
  await ensureProductUnits(
    db,
    workspaceId,
    withUnit.filter(b => b.line.unitCode !== base.get(b.productId)).map(b => ({ productId: b.productId, unitCode: b.line.unitCode!, factor: b.line.unitFactor! })),
  );
}

interface MatchResult {
  status: 'matched' | 'unmatched' | 'conflict';
  productId: string | null;
  candidates: string[];
}

/** Артикулы поставщика → наши товары (неархивные): ключ — артикул без регистра и краёв */
async function articleIndex(db: Db, workspaceId: string, companyId: string): Promise<Map<string, string[]>> {
  const rows = await db
    .select({ article: productPartnerArticles.article, productId: productPartnerArticles.productId })
    .from(productPartnerArticles)
    .innerJoin(products, and(eq(products.workspaceId, productPartnerArticles.workspaceId), eq(products.id, productPartnerArticles.productId)))
    .where(and(eq(productPartnerArticles.workspaceId, workspaceId), eq(productPartnerArticles.companyId, companyId), isNull(products.archivedAt), sql`${productPartnerArticles.article} <> ''`));
  const idx = new Map<string, string[]>();
  for (const r of rows) {
    const k = norm(r.article);
    idx.set(k, [...(idx.get(k) ?? []), r.productId]);
  }
  return idx;
}

function matchArticle(idx: Map<string, string[]>, article: string): MatchResult {
  const hit = article ? (idx.get(norm(article)) ?? []) : [];
  if (hit.length === 1) return { status: 'matched', productId: hit[0]!, candidates: [] };
  if (hit.length > 1) return { status: 'conflict', productId: null, candidates: hit };
  return { status: 'unmatched', productId: null, candidates: [] };
}

/** Пересчёт счётчиков прайса по его строкам (total — все сохранённые строки) */
export async function recountSupplierPrice(db: Db, workspaceId: string, priceId: string): Promise<void> {
  await db.execute(sql`
    update supplier_prices p set lines_total = c.total, lines_matched = c.matched, lines_unmatched = c.unmatched, lines_conflict = c.conflict
    from (
      select count(*)::int as total,
             (count(*) filter (where status = 'matched'))::int as matched,
             (count(*) filter (where status = 'unmatched'))::int as unmatched,
             (count(*) filter (where status = 'conflict'))::int as conflict
      from supplier_price_lines where workspace_id = ${workspaceId} and price_id = ${priceId}
    ) c
    where p.workspace_id = ${workspaceId} and p.id = ${priceId}`);
}

/* ---------------- загрузка ---------------- */

export interface UploadSupplierPriceInput {
  companyId: string;
  profileId: string;
  /** Название прайса; по умолчанию — имя файла или дата */
  name?: string | undefined;
  /** Дата действия цен, YYYY-MM-DD */
  date: string;
  /** Строки файла как таблица (результат readTable), с нулевой строкой-шапкой включительно */
  rows: string[][];
  /** Загружать строки без цены (они попадут в сопоставление, а не в skipped) */
  allowEmptyPrice?: boolean | undefined;
  file?: { name: string; mime?: string | null; data: Uint8Array } | undefined;
}

/** Разбирает строки по профилю, сопоставляет по артикулам этого поставщика и сохраняет черновик прайса.
    Строки с пустыми артикулом и ценой пропускаются без записи; нечисловая цена — строка skipped (price_invalid) */
export async function uploadSupplierPrice(db: Db, actor: Actor, input: UploadSupplierPriceInput): Promise<{ price: SupplierPrice; lines: SupplierPriceLine[] }> {
  const ws = actor.workspaceId;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new DomainError(422, 'supplier_price_date_invalid', 'Price date must be YYYY-MM-DD');
  const [profile] = await db
    .select()
    .from(supplierPriceProfiles)
    .where(and(eq(supplierPriceProfiles.workspaceId, ws), eq(supplierPriceProfiles.id, input.profileId), eq(supplierPriceProfiles.companyId, input.companyId), isNull(supplierPriceProfiles.archivedAt)));
  if (!profile) throw new DomainError(404, 'not_found', 'profile not found');
  const company = await loadCompany(db, ws, input.companyId);

  type Draft = { rowNo: number; article: string; name: string; unitText: string; factor: string | null; net: string | null; gross: string | null; invalid: boolean };
  const drafts: Draft[] = [];
  for (let i = profile.firstRow - 1; i < input.rows.length; i++) {
    const row = input.rows[i] ?? [];
    const article = cell(row, profile.articleCol);
    const nameText = cell(row, profile.nameCol);
    const netRaw = cell(row, profile.priceNetCol);
    const grossRaw = cell(row, profile.priceGrossCol);
    if (!article && !netRaw && !grossRaw && !(input.allowEmptyPrice && nameText)) continue;
    const net = netRaw ? parsePriceCell(netRaw) : null;
    const gross = grossRaw ? parsePriceCell(grossRaw) : null;
    // без allowEmptyPrice: нечисловая цена или обе пустые — строка skipped (price_invalid); с allowEmptyPrice пустая/нечисловая цена допускается
    const invalid = input.allowEmptyPrice
      ? !article && !nameText
      : (!!netRaw && net === null) || (!!grossRaw && gross === null) || (net === null && gross === null);
    // кратность: число > 0 (запятая как разделитель); пусто или мусор — не задана
    const factorRaw = cell(row, profile.factorCol).replace(/\s/g, '').replace(',', '.');
    const factor = /^\d+(\.\d+)?$/.test(factorRaw) ? normFactor(factorRaw) : null;
    drafts.push({ rowNo: i + 1, article, name: nameText, unitText: cell(row, profile.unitCol), factor, net, gross, invalid });
  }
  if (!drafts.length) throw new DomainError(422, 'supplier_price_empty', 'The file has no data rows for this format');

  const kind = await ensureSupplierPriceKind(db, ws, input.companyId);
  const priceId = uuidv7();
  const name = (input.name?.trim() || input.file?.name || `${company.name} ${input.date}`).slice(0, 200);
  await db.insert(supplierPrices).values({
    id: priceId,
    workspaceId: ws,
    companyId: input.companyId,
    profileId: profile.id,
    name,
    kindId: kind.id,
    date: input.date,
    fileName: input.file?.name ?? '',
    fileSize: input.file?.data.length ?? 0,
    createdBy: actor.memberId,
  });
  if (input.file) {
    const { attachment } = await createAttachment(db, actor, 'supplier_price', priceId, { name: input.file.name, mime: input.file.mime ?? null, data: input.file.data });
    await db.update(supplierPrices).set({ attachmentId: attachment.id }).where(and(eq(supplierPrices.workspaceId, ws), eq(supplierPrices.id, priceId)));
  }

  const idx = await articleIndex(db, ws, input.companyId);
  const unitMap = await resolveUnitCodes(db, ws, drafts.map(d => d.unitText));
  const values = drafts.map(d => {
    // единица прайса: из колонки единицы; кратность > 1 без единицы — «упаковка» (778)
    const unitCode = d.unitText ? (unitMap.get(norm(d.unitText)) ?? '796') : d.factor && dec(d.factor) > 1_000_000n ? '778' : null;
    const unitFactor = d.factor;
    if (d.invalid) return { workspaceId: ws, priceId, rowNo: d.rowNo, article: d.article, name: d.name, unitCode, unitFactor, priceNet: null, priceGross: null, productId: null, status: 'skipped' as const, note: 'price_invalid', candidates: [] as string[] };
    const m = matchArticle(idx, d.article);
    return { workspaceId: ws, priceId, rowNo: d.rowNo, article: d.article, name: d.name, unitCode, unitFactor, priceNet: d.net, priceGross: d.gross, productId: m.productId, status: m.status, note: '', candidates: m.candidates };
  });
  for (let i = 0; i < values.length; i += 2000) await db.insert(supplierPriceLines).values(values.slice(i, i + 2000));
  await recountSupplierPrice(db, ws, priceId);
  const price = await getSupplierPrice(db, ws, priceId);
  await recordEvent(db, { workspaceId: ws, type: 'supplier_price.uploaded', entity: 'supplier_price', recordId: priceId, actorId: actor.memberId, payload: { companyId: input.companyId, lines: price.linesTotal, matched: price.linesMatched } });
  return { price, lines: await listSupplierPriceLines(db, ws, priceId) };
}

export async function getSupplierPrice(db: Db, workspaceId: string, id: string): Promise<SupplierPrice> {
  const [row] = await db.select().from(supplierPrices).where(and(eq(supplierPrices.workspaceId, workspaceId), eq(supplierPrices.id, id)));
  if (!row) throw new DomainError(404, 'not_found', 'supplier price not found');
  return row;
}

export async function listSupplierPrices(db: Db, workspaceId: string, companyId: string): Promise<SupplierPrice[]> {
  return db
    .select()
    .from(supplierPrices)
    .where(and(eq(supplierPrices.workspaceId, workspaceId), eq(supplierPrices.companyId, companyId)))
    .orderBy(sql`${supplierPrices.createdAt} desc`, sql`${supplierPrices.id} desc`);
}

export async function listSupplierPriceLines(db: Db, workspaceId: string, priceId: string, status?: SupplierPriceLine['status']): Promise<SupplierPriceLine[]> {
  return db
    .select()
    .from(supplierPriceLines)
    .where(and(eq(supplierPriceLines.workspaceId, workspaceId), eq(supplierPriceLines.priceId, priceId), status ? eq(supplierPriceLines.status, status) : undefined))
    .orderBy(asc(supplierPriceLines.rowNo));
}


/* ---------------- разбор строк (только для draft) ---------------- */

async function loadDraft(db: Db, workspaceId: string, priceId: string): Promise<SupplierPrice> {
  const price = await getSupplierPrice(db, workspaceId, priceId);
  if (price.status !== 'draft') throw new DomainError(409, 'supplier_price_applied', 'The price list is already applied and cannot be changed');
  return price;
}

async function loadLine(db: Db, workspaceId: string, priceId: string, lineId: string): Promise<SupplierPriceLine> {
  const [row] = await db.select().from(supplierPriceLines).where(and(eq(supplierPriceLines.workspaceId, workspaceId), eq(supplierPriceLines.priceId, priceId), eq(supplierPriceLines.id, lineId)));
  if (!row) throw new DomainError(404, 'not_found', 'line not found');
  return row;
}

/** Артикулы (и наименования) поставщика товаров — в product_partner_articles: в следующий раз строка найдётся сама.
    У товара одна запись на контрагента: прежний артикул заменяется (пустой — прежнее значение остаётся). Пакет: один INSERT … ON CONFLICT на пачку */
async function savePartnerArticles(db: Db, workspaceId: string, companyId: string, items: { productId: string; article: string; name: string }[]): Promise<void> {
  // один товар в пачке дважды — ON CONFLICT не любит повторов: сводим, поздняя непустая запись перекрывает раннюю
  const merged = new Map<string, { article: string; name: string }>();
  for (const i of items) {
    const a = i.article.slice(0, 100);
    const n = i.name.slice(0, 300);
    if (!a && !n) continue;
    const prev = merged.get(i.productId);
    merged.set(i.productId, { article: a || prev?.article || '', name: n || prev?.name || '' });
  }
  const rows = [...merged].map(([productId, v]) => ({ workspaceId, companyId, productId, article: v.article, name: v.name }));
  for (let i = 0; i < rows.length; i += 1000) {
    await db
      .insert(productPartnerArticles)
      .values(rows.slice(i, i + 1000))
      .onConflictDoUpdate({
        target: [productPartnerArticles.workspaceId, productPartnerArticles.companyId, productPartnerArticles.productId],
        set: {
          article: sql`case when excluded.article <> '' then excluded.article else ${productPartnerArticles.article} end`,
          name: sql`case when excluded.name <> '' then excluded.name else ${productPartnerArticles.name} end`,
          updatedAt: new Date(),
        },
      });
  }
}

/** Привязка строк к товарам пакетом: артикулы поставщика и UPDATE … FROM (VALUES …) пачками */
async function bindLines(db: Db, price: SupplierPrice, binds: { line: SupplierPriceLine; productId: string }[]): Promise<void> {
  // единица прайса с кратностью — упаковка товара (если её ещё нет)
  await ensureLinePacks(db, price.workspaceId, binds);
  await savePartnerArticles(db, price.workspaceId, price.companyId, binds.map(b => ({ productId: b.productId, article: b.line.article, name: b.line.name })));
  for (let i = 0; i < binds.length; i += 2000) {
    const part = binds.slice(i, i + 2000);
    await db.execute(sql`
      update supplier_price_lines l set product_id = v.pid, status = 'matched', note = '', candidates = '[]'::jsonb
      from (values ${sql.join(part.map(b => sql`(${b.line.id}::uuid, ${b.productId}::uuid)`), sql`, `)}) as v(id, pid)
      where l.id = v.id and l.workspace_id = ${price.workspaceId}`);
  }
}

export interface SupplierLinePatch {
  /** Привязать товар (из кандидатов или любой) */
  productId?: string | undefined;
  /** true — пропустить строку, false — снять пропуск */
  skip?: boolean | undefined;
}

/** Ручной разбор строки: привязка товара с записью артикула / пропуск / снятие пропуска */
export async function updateSupplierPriceLine(db: Db, actor: Actor, priceId: string, lineId: string, patch: SupplierLinePatch): Promise<SupplierPriceLine> {
  const ws = actor.workspaceId;
  const price = await loadDraft(db, ws, priceId);
  const line = await loadLine(db, ws, priceId, lineId);
  if (patch.productId !== undefined) {
    if (!hasLinePrice(line)) throw new DomainError(422, 'supplier_line_price_invalid', 'The line has no valid price');
    const [p] = await db.select({ id: products.id }).from(products).where(and(eq(products.workspaceId, ws), eq(products.id, patch.productId), isNull(products.archivedAt)));
    if (!p) throw new DomainError(422, 'invalid_reference', 'The product does not exist');
    await bindLines(db, price, [{ line, productId: p.id }]);
  } else if (patch.skip === true) {
    await db.update(supplierPriceLines).set({ status: 'skipped', note: 'manual' }).where(eq(supplierPriceLines.id, line.id));
  } else if (patch.skip === false && line.status === 'skipped') {
    if (!hasLinePrice(line)) throw new DomainError(422, 'supplier_line_price_invalid', 'The line has no valid price');
    if (line.productId) await db.update(supplierPriceLines).set({ status: 'matched', note: '' }).where(eq(supplierPriceLines.id, line.id));
    else {
      const m = matchArticle(await articleIndex(db, ws, price.companyId), line.article);
      await db.update(supplierPriceLines).set({ status: m.status, productId: m.productId, candidates: m.candidates, note: '' }).where(eq(supplierPriceLines.id, line.id));
    }
  }
  await recountSupplierPrice(db, ws, priceId);
  await recordEvent(db, { workspaceId: ws, type: 'supplier_price_line.updated', entity: 'supplier_price_line', recordId: lineId, actorId: actor.memberId, payload: { priceId } });
  return loadLine(db, ws, priceId, lineId);
}

const unmatchedLines = (db: Db, ws: string, priceId: string, lineIds?: string[]) =>
  db
    .select()
    .from(supplierPriceLines)
    .where(and(eq(supplierPriceLines.workspaceId, ws), eq(supplierPriceLines.priceId, priceId), eq(supplierPriceLines.status, 'unmatched'), lineIds ? inArray(supplierPriceLines.id, lineIds) : undefined))
    .orderBy(asc(supplierPriceLines.rowNo));

/** «Найти по названиям» для unmatched-строк: точное совпадение наименования без регистра и краёв (как matchImportRows).
    Один товар — подставляется с артикулом; несколько — кандидаты для ручного выбора (статус остаётся unmatched); нет — без изменений */
export async function matchSupplierLinesByName(db: Db, actor: Actor, priceId: string, lineIds?: string[]): Promise<{ matched: number; ambiguous: number; notFound: number }> {
  const ws = actor.workspaceId;
  const price = await loadDraft(db, ws, priceId);
  const lines = (await unmatchedLines(db, ws, priceId, lineIds)).filter(l => l.name.trim());
  const all = await db.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.workspaceId, ws), isNull(products.archivedAt)));
  const byName = new Map<string, string[]>();
  for (const p of all) byName.set(norm(p.name), [...(byName.get(norm(p.name)) ?? []), p.id]);
  const res = { matched: 0, ambiguous: 0, notFound: 0 };
  const binds: { line: SupplierPriceLine; productId: string }[] = [];
  const cands: { id: string; hit: string[] }[] = [];
  for (const l of lines) {
    const hit = byName.get(norm(l.name)) ?? [];
    if (hit.length === 1) {
      binds.push({ line: l, productId: hit[0]! });
      res.matched++;
    } else if (hit.length > 1) {
      cands.push({ id: l.id, hit });
      res.ambiguous++;
    } else res.notFound++;
  }
  await bindLines(db, price, binds);
  for (let i = 0; i < cands.length; i += 2000) {
    await db.execute(sql`
      update supplier_price_lines l set candidates = v.c::jsonb
      from (values ${sql.join(cands.slice(i, i + 2000).map(c => sql`(${c.id}::uuid, ${JSON.stringify(c.hit)}::text)`), sql`, `)}) as v(id, c)
      where l.id = v.id and l.workspace_id = ${ws}`);
  }
  await recountSupplierPrice(db, ws, priceId);
  if (res.matched) await recordEvent(db, { workspaceId: ws, type: 'supplier_price_line.updated', entity: 'supplier_price_line', actorId: actor.memberId, payload: { priceId, matchedByName: res.matched } });
  return res;
}

/** «Создать товар» для выбранных (или всех) unmatched-строк: наименование и единица из файла, цена продажи 0, НДС по умолчанию
    организации, артикул поставщика сразу. Строки без наименования и артикула пропускаются; одинаковый артикул в файле — один товар */
export async function createProductsForSupplierLines(db: Db, actor: Actor, priceId: string, lineIds?: string[], opts: { quiet?: boolean } = {}): Promise<{ created: number; skipped: number }> {
  const ws = actor.workspaceId;
  const price = await loadDraft(db, ws, priceId);
  const lines = await unmatchedLines(db, ws, priceId, lineIds);
  const [org] = await db.select({ vat: organizations.defaultVatRate }).from(organizations).where(and(eq(organizations.workspaceId, ws), isNull(organizations.archivedAt))).orderBy(desc(organizations.isDefault), asc(organizations.createdAt)).limit(1);
  const vatRate = org?.vat ?? '20';
  // предзаполняем уже известные артикулы поставщика — при пакетном создании по lineIds одинаковый артикул в разных пачках не создаст дубль
  const existingIdx = await articleIndex(db, ws, price.companyId);
  const byArticle = new Map<string, string>();
  for (const [k, ids] of existingIdx) {
    if (ids.length === 1) byArticle.set(k, ids[0]!);
  }
  const res = { created: 0, skipped: 0 };
  const newRows: (typeof products.$inferInsert)[] = [];
  const binds: { line: SupplierPriceLine; productId: string }[] = [];
  for (const l of lines) {
    const name = (l.name || l.article).trim();
    if (!name) {
      res.skipped++;
      continue;
    }
    const key = norm(l.article);
    let productId = key ? byArticle.get(key) : undefined;
    if (!productId) {
      productId = uuidv7();
      // единица прайса с кратностью > 1 — упаковка, базовая единица тогда штука; иначе единица прайса и есть базовая
      const packed = !!l.unitCode && l.unitCode !== '796' && !!l.unitFactor && dec(l.unitFactor) > 1_000_000n;
      newRows.push({ id: productId, workspaceId: ws, kind: 'goods', name: name.slice(0, 300), unitCode: packed ? '796' : (l.unitCode ?? '796'), price: '0', vatRate });
      if (key) byArticle.set(key, productId);
      res.created++;
    }
    binds.push({ line: l, productId });
  }
  // товары пачками; событие product.created — по одному на товар (на него подписаны автоматизации), но вставкой пачки и без
  // рассылки по WebSocket: загрузка прайса тихая, клиенты перечитают списки по одному итоговому событию ниже
  for (let i = 0; i < newRows.length; i += 1000) {
    const made = await db.insert(products).values(newRows.slice(i, i + 1000)).returning();
    await recordEvents(db, made.map(p => ({ workspaceId: ws, type: 'product.created', entity: 'product', recordId: p.id, actorId: actor.memberId, payload: { record: p } })), { notify: false });
  }
  await bindLines(db, price, binds);
  await recountSupplierPrice(db, ws, priceId);
  if (res.created && !opts.quiet) await recordEvent(db, { workspaceId: ws, type: 'supplier_price_line.updated', entity: 'supplier_price_line', actorId: actor.memberId, payload: { priceId, createdProducts: res.created } });
  return res;
}

/* ---------------- применение ---------------- */

export interface SupplierApplyItem {
  lineId: string;
  rowNo: number;
  productId: string;
  productName: string;
  article: string;
  /** Цена вида на дату действия до применения; null — цены ещё нет */
  current: string | null;
  /** Цена, которая будет записана (в базе НДС вида цен), за единицу прайса; null — строка не пишется (см. warning) */
  next: string | null;
  /** Единица прайса (null — базовая единица товара) и её коэффициент */
  unitCode: string | null;
  unitFactor: string | null;
  /** Базовая единица товара */
  baseUnitCode: string;
  /** Справочно: цена за базовую единицу (1500 за ящик по 100 → 15.00) — с ней сравнивается current */
  nextBase: string | null;
  /** vat_rate_none — ставка товара «без НДС» при разных базах: привести цену нельзя; unit_unknown — единица прайса без кратности и упаковки */
  warning: 'vat_rate_none' | 'unit_unknown' | null;
}

export interface SupplierApplyPreview {
  priceId: string;
  kindId: string;
  kindName: string;
  date: string;
  writableCount: number;
  warningsCount: number;
  warnings: SupplierApplyItem[];
  items: SupplierApplyItem[];
}

/** План записи: только matched-строки; товар в файле дважды — действует последняя строка. skipped/unmatched/conflict не пишутся */
async function planApply(db: Db, price: SupplierPrice, opts: { includeCurrent?: boolean } = {}): Promise<SupplierApplyPreview> {
  const includeCurrent = opts.includeCurrent ?? true;
  const ws = price.workspaceId;
  const [kind] = await db.select().from(priceKinds).where(and(eq(priceKinds.workspaceId, ws), eq(priceKinds.id, price.kindId)));
  if (!kind) throw new DomainError(404, 'not_found', 'price kind not found');
  const matched = await db
    .select()
    .from(supplierPriceLines)
    .where(and(eq(supplierPriceLines.workspaceId, ws), eq(supplierPriceLines.priceId, price.id), eq(supplierPriceLines.status, 'matched')))
    .orderBy(asc(supplierPriceLines.rowNo));
  const last = new Map<string, SupplierPriceLine>();
  for (const l of matched) if (l.productId && hasLinePrice(l)) last.set(l.productId, l);
  const ids = [...last.keys()];
  // пачки по 5000 id — предел параметров запроса; «было» — resolvePrices только когда нужны текущие цены (не при summary/apply)
  const info = new Map<string, { id: string; name: string; vatRate: string; unitCode: string }>();
  const current = new Map<string, { price: string | null }>();
  for (let i = 0; i < ids.length; i += 5000) {
    const part = ids.slice(i, i + 5000);
    for (const p of await db.select({ id: products.id, name: products.name, vatRate: products.vatRate, unitCode: products.unitCode }).from(products).where(and(eq(products.workspaceId, ws), inArray(products.id, part)))) info.set(p.id, p);
    if (includeCurrent) for (const [k, v] of await resolvePrices(db, ws, kind.id, part, price.date)) current.set(k, v);
  }
  const packs = await productUnitsOf(db, ids);
  const items: SupplierApplyItem[] = [];
  const warnings: SupplierApplyItem[] = [];
  for (const l of [...last.values()].sort((a, b) => a.rowNo - b.rowNo)) {
    const p = info.get(l.productId!);
    if (!p) continue;
    const u = supplierLineUnit(l, p.unitCode, packs.get(p.id) ?? []);
    const picked = pickSupplierLinePrice(l, kind.includesVat, p.vatRate);
    const next = u.factor === null ? null : picked;
    const warning = picked === null ? 'vat_rate_none' : u.factor === null ? 'unit_unknown' : null;
    const row: SupplierApplyItem = { lineId: l.id, rowNo: l.rowNo, productId: p.id, productName: p.name, article: l.article, current: current.get(p.id)?.price ?? null, next, unitCode: u.unitCode, unitFactor: u.factor, baseUnitCode: p.unitCode, nextBase: next !== null && u.factor ? basePriceOf(next, u.factor) : null, warning };
    items.push(row);
    if (warning) warnings.push(row);
  }
  return { priceId: price.id, kindId: kind.id, kindName: kind.name, date: price.date, writableCount: items.length - warnings.length, warningsCount: warnings.length, warnings: warnings.slice(0, 20), items };
}

/** Сводка «было → стало» по сопоставленным строкам черновика; при summaryOnly=true не шлёт десятки тысяч строк на клиент */
export async function previewSupplierPriceApply(db: Db, workspaceId: string, priceId: string, opts: { summaryOnly?: boolean } = {}): Promise<SupplierApplyPreview> {
  const plan = await planApply(db, await loadDraft(db, workspaceId, priceId), { includeCurrent: !opts.summaryOnly });
  return opts.summaryOnly ? { ...plan, items: [] } : plan;
}

/** Применяет цены: запись product_prices по виду цен поставщика на дату действия (document_id NULL; прежняя ручная запись
    той же даты, вида и товара заменяется — recordPriceKindPrices). Товары вне прайса не меняются. Прайс становится applied */
export async function applySupplierPrice(db: Db, actor: Actor, priceId: string, opts: { date?: string | undefined } = {}): Promise<{ price: SupplierPrice; applied: number; skipped: SupplierApplyItem[] }> {
  const ws = actor.workspaceId;
  await db.select({ id: supplierPrices.id }).from(supplierPrices).where(and(eq(supplierPrices.workspaceId, ws), eq(supplierPrices.id, priceId))).for('update');
  const current = await loadDraft(db, ws, priceId);
  if (opts.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(opts.date)) throw new DomainError(422, 'supplier_price_date_invalid', 'Price date must be YYYY-MM-DD');
  const price = opts.date ? { ...current, date: opts.date } : current;
  const plan = await planApply(db, price, { includeCurrent: false });
  const skipped = plan.items.filter(i => i.next === null);
  // строки, сопоставленные при загрузке по артикулу, упаковку ещё не завели: единица прайса с коэффициентом — упаковка товара
  await ensureProductUnits(db, ws, plan.items.flatMap(i => (i.next !== null && i.unitCode && i.unitFactor ? [{ productId: i.productId, unitCode: i.unitCode, factor: i.unitFactor }] : [])));
  // цена пишется за единицу прайса (упаковку) с её коэффициентом
  await recordPriceKindPrices(db, ws, plan.kindId, plan.items.flatMap(i => (i.next !== null ? [{ productId: i.productId, price: i.next, unitCode: i.unitCode, unitFactor: i.unitFactor }] : [])), price.date);
  for (const note of ['vat_rate_none', 'unit_unknown'] as const) {
    const ids = skipped.filter(s => s.warning === note).map(s => s.lineId);
    for (let i = 0; i < ids.length; i += 5000) await db.update(supplierPriceLines).set({ status: 'skipped', note }).where(inArray(supplierPriceLines.id, ids.slice(i, i + 5000)));
  }
  await recountSupplierPrice(db, ws, priceId);
  const [done] = await db.update(supplierPrices).set({ status: 'applied', appliedAt: new Date(), date: price.date }).where(and(eq(supplierPrices.workspaceId, ws), eq(supplierPrices.id, priceId))).returning();
  const applied = plan.items.length - skipped.length;
  await recordEvent(db, { workspaceId: ws, type: 'supplier_price.applied', entity: 'supplier_price', recordId: priceId, actorId: actor.memberId, payload: { companyId: price.companyId, kindId: plan.kindId, date: price.date, applied, skipped: skipped.length } });
  return { price: done!, applied, skipped };
}

/* ---------------- удаление, карточка, поставщики товара ---------------- */

/** Удаление черновика: строки каскадом, файл-вложение — в архив (общий сервис вложений). Применённый прайс не удаляется */
export async function deleteSupplierPrice(db: Db, actor: Actor, priceId: string): Promise<void> {
  const ws = actor.workspaceId;
  const price = await loadDraft(db, ws, priceId);
  await archiveAttachmentsOf(db, ws, 'supplier_price', priceId);
  await db.delete(supplierPrices).where(and(eq(supplierPrices.workspaceId, ws), eq(supplierPrices.id, priceId)));
  await recordEvent(db, { workspaceId: ws, type: 'supplier_price.deleted', entity: 'supplier_price', recordId: priceId, actorId: actor.memberId, payload: { companyId: price.companyId } });
}

export interface SupplierPriceProductRef {
  id: string;
  name: string;
  sku: string;
}

/** Прайс со строками (фильтр по статусу) и справочником товаров: привязанные и кандидаты — для экрана разбора */
export async function supplierPriceDetail(db: Db, workspaceId: string, id: string, status?: SupplierPriceLine['status']): Promise<{ price: SupplierPrice; lines: SupplierPriceLine[]; products: SupplierPriceProductRef[] }> {
  const price = await getSupplierPrice(db, workspaceId, id);
  const lines = await listSupplierPriceLines(db, workspaceId, id, status);
  const ids = [...new Set(lines.flatMap(l => [...(l.productId ? [l.productId] : []), ...l.candidates]))];
  const prods: SupplierPriceProductRef[] = [];
  for (let i = 0; i < ids.length; i += 5000) {
    prods.push(
      ...(await db
        .select({ id: products.id, name: products.name, sku: products.sku })
        .from(products)
        .where(and(eq(products.workspaceId, workspaceId), inArray(products.id, ids.slice(i, i + 5000))))),
    );
  }
  return { price, lines, products: prods };
}

export interface ProductSupplierRow {
  companyId: string;
  companyName: string;
  article: string;
  name: string;
  kindId: string | null;
  /** Цена вида цен поставщика на дату за базовую единицу; null — вида или цены нет */
  price: string | null;
  /** Цена последней записи за единицу прайса (упаковку): unitCode null — за базовую */
  unitPrice: string | null;
  unitCode: string | null;
  unitFactor: string | null;
}

/** Поставщики товара (контрагенты с его артикулом) с ценой вида цен поставщика на дату — блок карточки товара */
export async function productSupplierPrices(db: Db, workspaceId: string, productId: string, date: string): Promise<ProductSupplierRow[]> {
  const rows = await db
    .select({ companyId: productPartnerArticles.companyId, companyName: companies.name, article: productPartnerArticles.article, name: productPartnerArticles.name })
    .from(productPartnerArticles)
    .innerJoin(companies, and(eq(companies.workspaceId, productPartnerArticles.workspaceId), eq(companies.id, productPartnerArticles.companyId)))
    .where(and(eq(productPartnerArticles.workspaceId, workspaceId), eq(productPartnerArticles.productId, productId)))
    .orderBy(asc(companies.name));
  const out: ProductSupplierRow[] = [];
  for (const r of rows) {
    const [kind] = await db
      .select({ id: priceKinds.id })
      .from(priceKinds)
      .where(and(eq(priceKinds.workspaceId, workspaceId), eq(priceKinds.supplierId, r.companyId), isNull(priceKinds.archivedAt)))
      .orderBy(asc(priceKinds.createdAt))
      .limit(1);
    const price = kind ? ((await resolvePrices(db, workspaceId, kind.id, [productId], date)).get(productId)?.price ?? null) : null;
    const [raw] = kind
      ? await db
          .select({ price: productPrices.price, unitCode: productPrices.unitCode, unitFactor: productPrices.unitFactor })
          .from(productPrices)
          .where(and(eq(productPrices.workspaceId, workspaceId), eq(productPrices.priceKindId, kind.id), eq(productPrices.productId, productId), lte(productPrices.date, date)))
          .orderBy(desc(productPrices.date), desc(productPrices.id))
          .limit(1)
      : [];
    out.push({ ...r, kindId: kind?.id ?? null, price, unitPrice: raw?.unitCode ? raw.price : null, unitCode: raw?.unitCode ?? null, unitFactor: raw?.unitCode ? fmt(dec(raw.unitFactor), 6) : null });
  }
  return out;
}
