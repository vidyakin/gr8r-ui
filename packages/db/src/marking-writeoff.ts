/* Вывод из оборота при списании и браке ОТК (docs/plans/2026-11-07-marking.md, п. 10; задача 1381).

   Порядок работы пользователя и данных:
   1. Привязка (`attachWriteoffCodes`) — черновик списания получает причину вывода из оборота и коды по количеству
      маркируемых строк: коды подбираются сами (самые старые в обороте первыми) или вводятся сканером. Код привязывается
      полем `marking_codes.retire_doc_id`, шаг пишется в журнал кода (`writeoff.attached`).
   2. Подготовка (`prepareWriteoffRetire`) — для проведённого списания собирается тело документа True API по каждой
      товарной группе: ЧЗ принимает документы отдельно по группам. Тело сохраняется строкой (`marking_documents.payload.body`),
      потому что подпись покрывает ровно эти байты: jsonb переставил бы ключи и подпись не сошлась бы.
   3. Отправка (`sendWriteoffRetire`) — подписанное в браузере тело уходит в ЧЗ, коды переходят в `retired` с датой
      и причиной, документ получает внешний идентификатор.

   Отмена проведения списания до отправки откатывает привязку — по журналу `marking_events` (он и есть источник истины
   о том, какие коды привязывал документ). После отправки в ЧЗ отмена запрещена: выбывший код назад в оборот не вернуть,
   и склад разошёлся бы с ГИС МТ.

   Блокировки: документ (`for update`) → организация (`no key update`, как в `marking.ts`) → коды. Тот же порядок
   у реестра кодов, поэтому взаимных блокировок нет. */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  dec, MARKING_GROUPS, MARKING_RETIRE_REASONS, MARKING_WRITEOFF_ATTACHABLE_STATUSES, parseMarkingCode,
  type MarkingCodeStatus, type MarkingGroup, type MarkingRetireReason, type MarkingWriteoffAttach,
} from '@erp/shared';
import type { Db } from './client';
import { DOCUMENT_HOOKS } from './document-hooks';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent, recordEvents } from './events';
import { crptConnectionOf } from './marking';
import { getCrptClient } from './marking/crpt';
import { documentLines, documents, markingCodes, markingDocuments, markingEvents, markingSettings, organizations, products } from './schema';

export async function listWriteoffQueue(db: Db, workspaceId: string) {
  const docs = await db
    .select({
      documentId: documents.id,
      organizationId: documents.organizationId,
      number: documents.number,
      date: documents.date,
      status: documents.status,
      note: documents.comment,
      neededTotal: sql<string>`coalesce(sum(ceil(${documentLines.qty})), 0)::text`,
    })
    .from(documents)
    .innerJoin(documentLines, and(eq(documentLines.documentId, documents.id), eq(documentLines.workspaceId, workspaceId)))
    .innerJoin(products, and(eq(products.id, documentLines.productId), eq(products.workspaceId, workspaceId)))
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.type, 'write_off'),
        sql`${documents.status} <> 'cancelled'`,
        sql`${products.markingGroup} is not null`,
      ),
    )
    .groupBy(documents.id)
    .orderBy(sql`${documents.date} desc`, sql`${documents.createdAt} desc`)
    .limit(100);

  if (!docs.length) return [];
  const docIds = docs.map(d => d.documentId);
  const [attachedRows, mdocRows] = await Promise.all([
    db
      .select({ docId: markingCodes.retireDocId, n: sql<number>`count(*)::int` })
      .from(markingCodes)
      .where(and(eq(markingCodes.workspaceId, workspaceId), inArray(markingCodes.retireDocId, docIds)))
      .groupBy(markingCodes.retireDocId),
    db
      .select({ docId: markingDocuments.sourceDocId, status: markingDocuments.status })
      .from(markingDocuments)
      .where(and(eq(markingDocuments.workspaceId, workspaceId), inArray(markingDocuments.sourceDocId, docIds))),
  ]);

  const attachedMap = new Map(attachedRows.map(r => [r.docId!, r.n]));
  const sentSet = new Set<string>();
  const preparedSet = new Set<string>();
  for (const m of mdocRows) {
    if (!m.docId) continue;
    if (m.status === 'sent' || m.status === 'accepted') sentSet.add(m.docId);
    else preparedSet.add(m.docId);
  }

  return docs.map(d => {
    const needed = Math.max(0, Math.round(Number(d.neededTotal)));
    const attached = attachedMap.get(d.documentId) ?? 0;
    const state: 'scanning' | 'ready' | 'sent' = sentSet.has(d.documentId)
      ? 'sent'
      : preparedSet.has(d.documentId) || (needed > 0 && attached >= needed)
        ? 'ready'
        : 'scanning';
    return {
      documentId: d.documentId,
      organizationId: d.organizationId,
      number: d.number,
      date: d.date,
      docStatus: d.status,
      note: d.note,
      needed,
      attached,
      state,
    };
  });
}

/** Подтверждение упаковки/отправки заказа с телефона: публикует исходящий вебхук `marking.shipment_confirmed`
    со всеми отсканированными кодами DataMatrix, чтобы веб-магазин сам пробил 2-й чек «Полный расчёт»
    (Ozon Pay / ЮKassa / CloudKassir / АТОЛ Онлайн) без хранения ключей эквайринга в ERP. */
export async function confirmWriteoffShipment(db: Db, ctx: DocCtx, docId: string) {
  const [doc] = await db
    .select({ id: documents.id, number: documents.number, date: documents.date, comment: documents.comment })
    .from(documents)
    .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, docId), eq(documents.type, 'write_off')))
    .limit(1);
  if (!doc) throw new DomainError(404, 'document_not_found', 'Write-off document not found');

  const rows = await db
    .select({
      codeId: markingCodes.id,
      productId: markingCodes.productId,
      markingGroup: markingCodes.markingGroup,
      gtin: markingCodes.gtin,
      shortCode: markingCodes.shortCode,
      fullCode: markingCodes.fullCode,
      sku: products.sku,
      productName: products.name,
    })
    .from(markingCodes)
    .innerJoin(products, and(eq(products.id, markingCodes.productId), eq(products.workspaceId, ctx.workspaceId)))
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.retireDocId, docId)))
    .orderBy(asc(products.name), asc(markingCodes.shortCode));

  if (!rows.length) {
    throw new DomainError(422, 'marking_codes_empty', 'Attach at least one marking code before confirming shipment');
  }

  const codes = rows.map(r => ({
    productId: r.productId,
    sku: r.sku,
    productName: r.productName,
    markingGroup: r.markingGroup,
    gtin: r.gtin,
    shortCode: r.shortCode,
    code: r.fullCode,
  }));

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    actorId: ctx.memberId,
    entity: 'document',
    recordId: doc.id,
    type: 'marking.shipment_confirmed',
    payload: {
      documentId: doc.id,
      documentNumber: doc.number,
      documentDate: doc.date,
      comment: doc.comment,
      codesCount: codes.length,
      codes,
    },
  });

  return { documentId: doc.id, codesCount: codes.length, codes };
}
const ATTACH_EVENT = 'writeoff.attached';
const DETACH_EVENT = 'writeoff.detached';
const RETIRE_EVENT = 'retire.sent';
/** Сколько кодов отдаём в подборщик на товар: больше — ввод превращается в поиск по реестру, а не в подбор */
const AVAILABLE_LIMIT = 100;

type DocRow = typeof documents.$inferSelect;
type CodeRow = typeof markingCodes.$inferSelect;
type MarkingDocRow = typeof markingDocuments.$inferSelect;

const codeScope = (workspaceId: string) => eq(markingCodes.workspaceId, workspaceId);

/** Код в ответах API: всё, что нужно вкладке маркировки, без полного GS1-кода (он нужен печати, а не списанию) */
export interface WriteoffCodeView {
  id: string;
  productId: string;
  shortCode: string;
  status: MarkingCodeStatus;
  retiredAt: Date | null;
  retireReason: string | null;
}

/** Строка списания, сведённая по товару: у одного товара может быть несколько строк — количество суммируется */
export interface WriteoffItemView {
  productId: string;
  name: string;
  markingGroup: MarkingGroup;
  /** GTIN товара из карточки; у кодов он свой — тело документа собирается по GTIN кодов */
  gtin: string | null;
  /** Сколько кодов нужно: количество строки в целых единицах */
  needed: number;
  /** Привязанные коды */
  attached: WriteoffCodeView[];
  /** Что можно подобрать: коды организации в обороте, ещё не привязанные к другому списанию */
  available: WriteoffCodeView[];
}

export interface WriteoffStateView {
  documentId: string;
  organizationId: string;
  number: string | null;
  date: string;
  status: DocRow['status'];
  reason: MarkingRetireReason | null;
  items: WriteoffItemView[];
  /** Коды, привязанные к документу, но не попавшие ни в одну маркируемую строку (товар убрали из документа) */
  orphans: WriteoffCodeView[];
  /** Документы ЧЗ по этому списанию — по одной строке на товарную группу */
  documents: {
    id: string;
    markingGroup: MarkingGroup;
    status: MarkingDocRow['status'];
    codesCount: number;
    externalDocId: string | null;
    errorMessage: string | null;
    prepared: boolean;
    updatedAt: Date;
  }[];
  /** Тестовый контур: интерфейс подписывает демо-подписью вместо КриптоПро */
  simulated: boolean;
}

function codeView(row: Pick<CodeRow, 'id' | 'productId' | 'shortCode' | 'status' | 'retiredAt' | 'retireReason'>): WriteoffCodeView {
  return {
    id: row.id,
    productId: row.productId,
    shortCode: row.shortCode,
    status: row.status,
    retiredAt: row.retiredAt,
    retireReason: row.retireReason,
  };
}

/** Документ списания и его организация. Строка документа блокируется: привязка, подготовка и отправка идут по одной. */
async function loadWriteoff(db: Db, workspaceId: string, docId: string): Promise<DocRow> {
  const [doc] = await db.select().from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId)))
    .for('update');
  if (!doc) throw new DomainError(404, 'not_found', 'Document not found');
  if (doc.type !== 'write_off') throw new DomainError(422, 'marking_writeoff_only', 'Marking withdrawal is available for write-off documents only');
  return doc;
}

/** Блокировка организации: сериализует привязку и смену статусов кодов (тот же порядок, что в реестре кодов) */
async function lockOrganization(db: Db, workspaceId: string, organizationId: string) {
  const [org] = await db.select({ id: organizations.id, name: organizations.name, inn: organizations.inn })
    .from(organizations)
    .where(and(eq(organizations.workspaceId, workspaceId), eq(organizations.id, organizationId), isNull(organizations.archivedAt)))
    .for('no key update');
  if (!org) throw new DomainError(404, 'not_found', 'Organization not found');
  return org;
}

/**
 * Маркируемые позиции документа, сведённые по товару. Количество — в базовых единицах, поэтому нужное число кодов
 * считаем целыми единицами: маркируемый товар учитывается только целыми (проверка при проведении).
 * Дробное количество в черновике — не ошибка привязки, но привязать 2.5 кода нельзя: сообщаем это явно.
 */
async function markedItems(db: Db, workspaceId: string, docId: string) {
  const rows = await db.select({
    lineId: documentLines.id,
    qty: documentLines.qty,
    lineName: documentLines.name,
    productId: products.id,
    productName: products.name,
    markingGroup: products.markingGroup,
    gtin: products.gtin,
  }).from(documentLines)
    .innerJoin(products, and(eq(products.workspaceId, documentLines.workspaceId), eq(products.id, documentLines.productId)))
    .where(and(eq(documentLines.workspaceId, workspaceId), eq(documentLines.documentId, docId), eq(products.markingEnabled, true)))
    .orderBy(asc(documentLines.sortOrder), asc(documentLines.createdAt));
  const items = new Map<string, { productId: string; name: string; markingGroup: MarkingGroup; gtin: string | null; qty: bigint; needed: number }>();
  for (const row of rows) {
    if (!row.markingGroup) continue;
    const qty = dec(row.qty);
    const current = items.get(row.productId) ?? { productId: row.productId, name: row.productName, markingGroup: row.markingGroup, gtin: row.gtin, qty: 0n, needed: 0 };
    current.qty += qty;
    // целые единицы: 2.5 базовых упаковки — ошибка данных, которую видно в ответе (needed округляется вниз)
    current.needed = Number(current.qty / 1_000_000n);
    items.set(row.productId, current);
  }
  return [...items.values()];
}

/** Ошибка количества: одна и та же проверка нужна и при привязке, и при подготовке (строки могли измениться после привязки) */
function quantityError(item: { productId: string; name: string; needed: number }, entered: number) {
  return new DomainError(422, 'marking_codes_quantity',
    `"${item.name}": ${item.needed} marking code(s) required, ${entered} attached`,
    { productId: item.productId, needed: item.needed, entered });
}

/** Коды, свободные для привязки к этому списанию: не привязанные ни к чему, привязанные к нему самому (includeOwn)
    или к отменённому документу — отменённое списание код не держит. */
const attachableFree = (workspaceId: string, docId: string, includeOwn: boolean) => or(
  isNull(markingCodes.retireDocId),
  ...(includeOwn ? [eq(markingCodes.retireDocId, docId)] : []),
  sql`exists (select 1 from documents d where d.workspace_id = ${workspaceId} and d.id = ${markingCodes.retireDocId} and d.status = 'cancelled')`,
);

/**
 * Состояние вкладки маркировки в списании: строки с нужным количеством кодов, привязанные коды, что можно подобрать,
 * документы ЧЗ и признак тестового контура.
 */
export async function writeoffRetireState(db: Db, workspaceId: string, docId: string): Promise<WriteoffStateView> {
  const [doc] = await db.select().from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId)));
  if (!doc) throw new DomainError(404, 'not_found', 'Document not found');
  if (doc.type !== 'write_off') throw new DomainError(422, 'marking_writeoff_only', 'Marking withdrawal is available for write-off documents only');

  const items = await markedItems(db, workspaceId, docId);
  const attached = await db.select().from(markingCodes)
    .where(and(codeScope(workspaceId), eq(markingCodes.organizationId, doc.organizationId), eq(markingCodes.retireDocId, docId)))
    .orderBy(asc(markingCodes.createdAt), asc(markingCodes.id));
  const byProduct = new Map<string, CodeRow[]>();
  for (const code of attached) byProduct.set(code.productId, [...(byProduct.get(code.productId) ?? []), code]);

  const views: WriteoffItemView[] = [];
  for (const item of items) {
    const available = item.needed > 0 ? await db.select().from(markingCodes)
      .where(and(
        codeScope(workspaceId),
        eq(markingCodes.organizationId, doc.organizationId),
        eq(markingCodes.productId, item.productId),
        inArray(markingCodes.status, [...MARKING_WRITEOFF_ATTACHABLE_STATUSES]),
        attachableFree(workspaceId, docId, false),
      ))
      .orderBy(asc(markingCodes.createdAt), asc(markingCodes.id))
      .limit(AVAILABLE_LIMIT) : [];
    views.push({
      productId: item.productId,
      name: item.name,
      markingGroup: item.markingGroup,
      gtin: item.gtin,
      needed: item.needed,
      attached: (byProduct.get(item.productId) ?? []).map(codeView),
      available: available.map(codeView),
    });
  }
  const known = new Set(views.map(v => v.productId));
  const orphans = attached.filter(code => !known.has(code.productId)).map(codeView);

  const docs = await db.select().from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, workspaceId),
      eq(markingDocuments.sourceDocId, docId),
      eq(markingDocuments.docType, 'retire'),
    ))
    .orderBy(asc(markingDocuments.markingGroup), asc(markingDocuments.id));

  const [settings] = await db.select({ env: markingSettings.env }).from(markingSettings)
    .where(and(eq(markingSettings.workspaceId, workspaceId), eq(markingSettings.organizationId, doc.organizationId)));
  return {
    documentId: doc.id,
    organizationId: doc.organizationId,
    number: doc.number,
    date: doc.date,
    status: doc.status,
    reason: doc.markingRetireReason,
    items: views,
    orphans,
    documents: docs.map(row => ({
      id: row.id,
      markingGroup: row.markingGroup,
      status: row.status,
      codesCount: row.codesCount,
      externalDocId: row.externalDocId,
      errorMessage: row.errorMessage,
      prepared: !!(row.payload as { body?: unknown } | null)?.body,
      updatedAt: row.updatedAt,
    })),
    simulated: settings ? !!getCrptClient(settings.env).simulated : false,
  };
}

/** Разбор введённых кодов: полный GS1 или короткий 01+21. Повторы в одном запросе схлопываются. */
function parseInputCodes(raw: readonly string[]): string[] {
  const shorts: string[] = [];
  for (const value of raw) {
    const parts = parseMarkingCode(value.trim());
    if (!parts) throw new DomainError(422, 'marking_code_invalid', 'The marking code cannot be recognized: expected a DataMatrix code 01+21', { code: value.slice(0, 64) });
    if (!shorts.includes(parts.shortCode)) shorts.push(parts.shortCode);
  }
  return shorts;
}

/**
 * Привязка кодов и причины вывода из оборота. Привязка заменяет прежний набор целиком: интерфейс отправляет
 * все коды, которые видит (привязанные плюс только что отсканированные), поэтому снятые с документа коды
 * действительно отвязываются, а не остаются висеть за ним.
 *
 * Проверки: документ — черновик (у проведённого меняют коды, снимая проведение), коды своей организации и её товаров
 * из маркируемых строк, статус допускает вывод (`printed` / `applied` / `introduced`), код не выбыл и не занят другим
 * списанием, количество по каждому товару совпадает с количеством строки.
 */
export async function attachWriteoffCodes(db: Db, ctx: DocCtx, docId: string, input: MarkingWriteoffAttach): Promise<WriteoffStateView> {
  const doc = await loadWriteoff(db, ctx.workspaceId, docId);
  if (doc.status !== 'draft') throw new DomainError(409, 'marking_writeoff_not_draft', 'The document is already posted: unpost it to change marking codes');
  await lockOrganization(db, ctx.workspaceId, doc.organizationId);

  const items = await markedItems(db, ctx.workspaceId, docId);
  if (!items.length) throw new DomainError(422, 'marking_no_marked_lines', 'The write-off has no marked products');
  const itemByProduct = new Map(items.map(item => [item.productId, item]));
  const shortCodes = parseInputCodes(input.codes);

  // 1. Введённые коды: находим в реестре и проверяем каждый
  const found = shortCodes.length ? await db.select().from(markingCodes)
    .where(and(codeScope(ctx.workspaceId), inArray(markingCodes.shortCode, shortCodes)))
    .orderBy(asc(markingCodes.createdAt), asc(markingCodes.id)) : [];
  const missing = shortCodes.filter(code => !found.some(row => row.shortCode === code));
  if (missing.length) {
    throw new DomainError(422, 'marking_codes_not_found', `Marking code(s) not found: ${missing.slice(0, 5).join(', ')}`, { codes: missing.slice(0, 20) });
  }
  for (const code of found) {
    if (code.organizationId !== doc.organizationId) throw new DomainError(422, 'marking_code_other_organization', 'The marking code belongs to another organization', { code: code.shortCode });
    if (code.status === 'retired') throw new DomainError(422, 'marking_code_retired', 'The marking code has already been withdrawn from circulation', { code: code.shortCode });
    if (code.status === 'rejected') throw new DomainError(422, 'marking_code_rejected', 'The marking code was rejected by CRPT and cannot be withdrawn', { code: code.shortCode });
    if (!MARKING_WRITEOFF_ATTACHABLE_STATUSES.some(status => status === code.status)) {
      throw new DomainError(422, 'marking_code_not_attachable', 'Only received, applied or in-circulation codes can be withdrawn', { code: code.shortCode, status: code.status });
    }
    if (code.retireDocId && code.retireDocId !== docId) {
      // привязка к отменённому документу не считается: такой код можно забрать себе
      const [other] = await db.select({ status: documents.status, number: documents.number }).from(documents)
        .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, code.retireDocId)));
      if (other && other.status !== 'cancelled') {
        throw new DomainError(422, 'marking_code_attached', 'The marking code is already attached to another write-off', { code: code.shortCode, documentNumber: other.number });
      }
    }
    if (!itemByProduct.has(code.productId)) {
      throw new DomainError(422, 'marking_code_not_in_document', 'The marking code belongs to a product that is not marked in this write-off', { code: code.shortCode });
    }
  }

  // 2. Подбор недостающих: сначала коды в обороте, затем нанесённые и напечатанные; внутри — самые старые.
  // Подбор без списка кодов дополняет уже привязанное (кнопка «Подобрать»), а со списком — заменяет набор целиком:
  // так снятый в интерфейсе код не возвращается при следующем сохранении.
  const selected = new Map<string, CodeRow>(found.map(code => [code.id, code]));
  if (input.autoPick) {
    if (!shortCodes.length) {
      const own = await db.select().from(markingCodes)
        .where(and(codeScope(ctx.workspaceId), eq(markingCodes.retireDocId, docId)))
        .orderBy(asc(markingCodes.productId), asc(markingCodes.createdAt));
      for (const code of own) selected.set(code.id, code);
    }
    for (const item of items) {
      const have = [...selected.values()].filter(code => code.productId === item.productId).length;
      // needed === 0 — дробное или нулевое количество: подбирать нечего, количество проверит шаг 3
      const need = item.needed - have;
      if (need <= 0) continue;
      const candidates = await db.select().from(markingCodes)
        .where(and(
          codeScope(ctx.workspaceId),
          eq(markingCodes.organizationId, doc.organizationId),
          eq(markingCodes.productId, item.productId),
          inArray(markingCodes.status, [...MARKING_WRITEOFF_ATTACHABLE_STATUSES]),
          attachableFree(ctx.workspaceId, docId, true),
        ))
        .orderBy(
          sql`case ${markingCodes.status} when 'introduced' then 0 when 'applied' then 1 else 2 end`,
          asc(markingCodes.createdAt),
          asc(markingCodes.id),
        )
        .for('update')
          .limit(need);
      if (candidates.length < need) {
        throw new DomainError(422, 'marking_codes_insufficient', `"${item.name}": ${need} more code(s) needed, only ${candidates.length} available`, {
          productId: item.productId, needed: item.needed, available: have + candidates.length,
        });
      }
      for (const code of candidates) selected.set(code.id, code);
    }
  }

  // 3. Количество по каждому товару: привязка не должна «терять» единицы маркируемого товара
  for (const item of items) {
    const entered = [...selected.values()].filter(code => code.productId === item.productId).length;
    if (entered !== item.needed) throw quantityError(item, entered);
  }

  // 4. Применяем набор целиком: снятые и добавленные коды, журнал кода и причина в документе
  const previous = await db.select().from(markingCodes)
    .where(and(codeScope(ctx.workspaceId), eq(markingCodes.retireDocId, docId)))
    .for('update');
  const next = [...selected.keys()];
  const toDetach = previous.filter(code => !selected.has(code.id));
  const toAttach = next.filter(id => previous.find(code => code.id === id)?.retireDocId !== docId);

  if (toDetach.length) {
    const detachIds = toDetach.map(code => code.id);
    for (let i = 0; i < detachIds.length; i += 5000) {
      await db.update(markingCodes).set({ retireDocId: null, updatedAt: new Date() })
        .where(and(codeScope(ctx.workspaceId), inArray(markingCodes.id, detachIds.slice(i, i + 5000))));
    }
    const detachEvents = toDetach.map(code => ({
      workspaceId: ctx.workspaceId, codeId: code.id, eventType: DETACH_EVENT, fromStatus: code.status, toStatus: code.status,
      documentId: docId, actorId: ctx.memberId,
    }));
    for (let i = 0; i < detachEvents.length; i += 500) {
      await db.insert(markingEvents).values(detachEvents.slice(i, i + 500));
    }
  }
  if (toAttach.length) {
    for (let i = 0; i < toAttach.length; i += 5000) {
      await db.update(markingCodes).set({ retireDocId: docId, updatedAt: new Date() })
        .where(and(codeScope(ctx.workspaceId), inArray(markingCodes.id, toAttach.slice(i, i + 5000))));
    }
    const attachEvents = toAttach.map(id => ({
      workspaceId: ctx.workspaceId,
      codeId: id,
      eventType: ATTACH_EVENT,
      fromStatus: selected.get(id)!.status,
      toStatus: selected.get(id)!.status,
      documentId: docId,
      actorId: ctx.memberId,
      payload: { reason: input.reason },
    }));
    for (let i = 0; i < attachEvents.length; i += 500) {
      await db.insert(markingEvents).values(attachEvents.slice(i, i + 500));
    }
    await recordEvents(db, toAttach.map(id => ({
      workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: id,
    })), { notify: toAttach.length <= 50 });
  }
  await db.update(documents).set({ markingRetireReason: input.reason, updatedAt: new Date() }).where(eq(documents.id, docId));
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'document.updated', entity: 'document', recordId: docId,
    payload: { changes: { markingRetireReason: { to: input.reason } }, markingCodes: next.length },
  });
  return writeoffRetireState(db, ctx.workspaceId, docId);
}

/** Тело документа True API (вывод из оборота). Собирается один раз при подготовке и сохраняется строкой:
    подпись браузера покрывает именно эти байты. Имена полей и путь сверяются в песочнице (шаг 0 плана). */
function retireBody(input: {
  doc: { number: string | null; date: string };
  inn: string;
  group: MarkingGroup;
  reason: MarkingRetireReason;
  codes: Pick<CodeRow, 'gtin' | 'shortCode'>[];
}): string {
  const byGtin = new Map<string, string[]>();
  for (const code of input.codes) byGtin.set(code.gtin, [...(byGtin.get(code.gtin) ?? []), code.shortCode]);
  return JSON.stringify({
    documentFormat: 'MANUAL',
    // косметика и бытовая химия в True API — группа chemistry (как в запросе сведений о кодах)
    productGroup: MARKING_GROUPS[input.group].crptPg,
    withdrawalReason: MARKING_RETIRE_REASONS[input.reason].crptCode,
    productDocument: input.doc.number ?? '',
    documentDate: input.doc.date,
    ownerInn: input.inn,
    products: [...byGtin].map(([gtin, sntins]) => ({ gtin, sntins })),
  });
}

/** Привязанные коды по документу: только те, что ещё можно вывести (статус не сменился ночной синхронизацией) */
async function attachedCodes(db: Db, workspaceId: string, docId: string): Promise<CodeRow[]> {
  return db.select().from(markingCodes)
    .where(and(codeScope(workspaceId), eq(markingCodes.retireDocId, docId)))
    .orderBy(asc(markingCodes.markingGroup), asc(markingCodes.createdAt), asc(markingCodes.id));
}

/**
 * Подготовка документов вывода из оборота: по одной строке `marking_documents` на товарную группу.
 * Требует проведённого списания: отправка в ЧЗ до проведения вывела бы коды из оборота, оставив их на складе.
 * Возвращает тело в base64 — браузер подписывает его откреплённой подписью УКЭП.
 */
export async function prepareWriteoffRetire(db: Db, ctx: DocCtx, docId: string) {
  const doc = await loadWriteoff(db, ctx.workspaceId, docId);
  if (doc.status !== 'posted') throw new DomainError(422, 'marking_writeoff_not_posted', 'Post the write-off first: circulation is withdrawn for a posted document');
  const org = await lockOrganization(db, ctx.workspaceId, doc.organizationId);
  if (!doc.markingRetireReason) throw new DomainError(422, 'marking_retire_reason_required', 'Choose a withdrawal reason');

  const items = await markedItems(db, ctx.workspaceId, docId);
  const codes = await attachedCodes(db, ctx.workspaceId, docId);
  if (!codes.length) throw new DomainError(422, 'marking_codes_required', 'Attach marking codes before sending the withdrawal document');
  // Коды товаров, которых в документе больше нет (строку убрали после привязки), в документ ЧЗ не попадают:
  // вывести из оборота код товара, оставшегося на складе, — расхождение с ГИС МТ
  const itemIds = new Set(items.map(item => item.productId));
  const outside = codes.filter(code => !itemIds.has(code.productId));
  if (outside.length) {
    throw new DomainError(409, 'marking_codes_outside_lines', `${outside.length} marking code(s) belong to products that are not in the write-off: unlink them first`, {
      codes: outside.slice(0, 20).map(code => code.shortCode),
    });
  }
  const byProduct = new Map<string, number>();
  for (const code of codes) byProduct.set(code.productId, (byProduct.get(code.productId) ?? 0) + 1);
  for (const item of items) {
    const entered = byProduct.get(item.productId) ?? 0;
    if (entered !== item.needed) throw quantityError(item, entered);
  }
  // Уже отправленный документ важнее смены статусов кодов: повторная подготовка ничего не изменит в ЧЗ
  const sent = await db.select({ markingGroup: markingDocuments.markingGroup, externalDocId: markingDocuments.externalDocId })
    .from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, ctx.workspaceId),
      eq(markingDocuments.sourceDocId, docId),
      eq(markingDocuments.docType, 'retire'),
      inArray(markingDocuments.status, ['sent', 'processing', 'accepted']),
    ));
  if (sent.length) {
    throw new DomainError(409, 'marking_retire_already_sent', 'The withdrawal document has already been sent to CRPT', {
      groups: sent.map(row => row.markingGroup),
    });
  }
  const stale = codes.filter(code => !MARKING_WRITEOFF_ATTACHABLE_STATUSES.some(status => status === code.status));
  if (stale.length) {
    throw new DomainError(409, 'marking_code_changed', `The status of ${stale.length} marking code(s) has changed: check the codes before sending`, {
      codes: stale.slice(0, 20).map(code => ({ code: code.shortCode, status: code.status })),
    });
  }

  const { client, settings } = await crptConnectionOf(db, ctx, org.id);
  const groups = [...new Set(codes.map(code => code.markingGroup))].sort();
  const prepared: { markingGroup: MarkingGroup; markingDocumentId: string; codesCount: number; dataBase64: string }[] = [];
  for (const group of groups) {
    const groupCodes = codes.filter(code => code.markingGroup === group);
    const body = retireBody({ doc: { number: doc.number, date: doc.date }, inn: org.inn, group, reason: doc.markingRetireReason, codes: groupCodes });
    const [existing] = await db.select().from(markingDocuments)
      .where(and(
        eq(markingDocuments.workspaceId, ctx.workspaceId),
        eq(markingDocuments.sourceDocId, docId),
        eq(markingDocuments.docType, 'retire'),
        eq(markingDocuments.markingGroup, group),
      ))
      .limit(1);
    if (existing && (existing.status === 'sent' || existing.status === 'processing' || existing.status === 'accepted')) {
      throw new DomainError(409, 'marking_retire_already_sent', 'The withdrawal document has already been sent to CRPT', {
        markingGroup: group, externalDocId: existing.externalDocId,
      });
    }
    // payload.body — строка, а не объект: jsonb переставил бы ключи и подпись не сошлась бы при отправке
    const payload = { body, reason: doc.markingRetireReason, codes: groupCodes.map(code => code.id) };
    const row = existing
      ? (await db.update(markingDocuments).set({
        status: 'draft', payload, codesCount: groupCodes.length, signatureHash: null, externalDocId: null, errorMessage: null, updatedAt: new Date(),
      }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, existing.id))).returning())[0]!
      : (await db.insert(markingDocuments).values({
        workspaceId: ctx.workspaceId,
        organizationId: org.id,
        docType: 'retire',
        markingGroup: group,
        sourceDocId: docId,
        status: 'draft',
        payload,
        codesCount: groupCodes.length,
        createdBy: ctx.memberId,
      }).returning())[0]!;
    prepared.push({
      markingGroup: group,
      markingDocumentId: row.id,
      codesCount: groupCodes.length,
      dataBase64: Buffer.from(body, 'utf8').toString('base64'),
    });
  }
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'document.updated', entity: 'document', recordId: docId,
    payload: { changes: { markingRetire: { to: 'prepared' } }, groups: prepared.map(row => row.markingGroup) },
  });
  return {
    documentId: docId,
    reason: doc.markingRetireReason,
    simulated: !!client.simulated,
    // контур нужен интерфейсу, чтобы понять, чем подписывать: демо-подписью или КриптоПро
    env: settings.env,
    documents: prepared,
  };
}

/**
 * Отправка подписанного документа в ЧЗ. После успешного ответа коды переходят в `retired` с датой и причиной —
 * это и есть шаг «вывод из оборота».
 * Отказ ЧЗ — не ошибка нашего запроса, а итог отправки: документ помечается `rejected` с текстом ошибки, привязка
 * и статусы кодов сохраняются (транзакция не откатывается), а интерфейс показывает отказ и предлагает повторить.
 * Поэтому отказ возвращается как `ok: false` в теле, а не как 4xx: иначе запись об отказе потерялась бы.
 */
export async function sendWriteoffRetire(db: Db, ctx: DocCtx, docId: string, input: { signature: string; markingGroup?: MarkingGroup }) {
  const doc = await loadWriteoff(db, ctx.workspaceId, docId);
  if (doc.status !== 'posted') throw new DomainError(422, 'marking_writeoff_not_posted', 'Post the write-off first: circulation is withdrawn for a posted document');
  const org = await lockOrganization(db, ctx.workspaceId, doc.organizationId);
  if (!doc.markingRetireReason) throw new DomainError(422, 'marking_retire_reason_required', 'Choose a withdrawal reason');

  const rows = await db.select().from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, ctx.workspaceId),
      eq(markingDocuments.sourceDocId, docId),
      eq(markingDocuments.docType, 'retire'),
    ))
    .for('update');
  const prepared = input.markingGroup ? rows.filter(row => row.markingGroup === input.markingGroup) : rows;
  if (!prepared.length) throw new DomainError(422, 'marking_retire_prepare_required', 'Prepare the withdrawal document first');
  if (!input.markingGroup && rows.length > 1) {
    // Несколько товарных групп — отдельные документы ЧЗ: неясно, какой из них подписали
    throw new DomainError(422, 'marking_retire_group_required', 'The write-off has codes of several product groups: send each document separately', {
      groups: rows.map(row => row.markingGroup),
    });
  }
  const row = prepared[0]!;
  if (row.status === 'sent' || row.status === 'processing' || row.status === 'accepted') {
    throw new DomainError(409, 'marking_retire_already_sent', 'The withdrawal document has already been sent to CRPT', { externalDocId: row.externalDocId });
  }
  const payload = row.payload as { body?: unknown; codes?: unknown } | null;
  const body = typeof payload?.body === 'string' ? payload.body : null;
  if (!body) throw new DomainError(422, 'marking_retire_prepare_required', 'Prepare the withdrawal document first');

  const codes = await attachedCodes(db, ctx.workspaceId, docId);
  const groupCodes = codes.filter(code => code.markingGroup === row.markingGroup);
  if (!groupCodes.length) throw new DomainError(422, 'marking_codes_required', 'Attach marking codes before sending the withdrawal document');
  const stale = groupCodes.filter(code => !MARKING_WRITEOFF_ATTACHABLE_STATUSES.some(status => status === code.status));
  if (stale.length) {
    throw new DomainError(409, 'marking_code_changed', `The status of ${stale.length} marking code(s) has changed: prepare the document again`, {
      codes: stale.slice(0, 20).map(code => ({ code: code.shortCode, status: code.status })),
    });
  }

  const { client, connection } = await crptConnectionOf(db, ctx, org.id);
  let externalDocId: string;
  try {
    const result = await client.submitRetireDocument(connection, {
      group: row.markingGroup,
      reason: doc.markingRetireReason,
      body,
      signature: input.signature,
      codes: groupCodes.map(code => code.shortCode),
      inn: org.inn,
    });
    externalDocId = result.docId;
  } catch {
    // Текст внешней системы в ответ не пробрасываем (в нём бывают адреса и токены): в интерфейсе — понятный код
    await db.update(markingDocuments).set({
      status: 'rejected',
      errorMessage: 'CRPT did not accept the withdrawal document',
      updatedAt: new Date(),
    }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id)));
    await recordEvent(db, {
      workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_document.updated', entity: 'marking_document', recordId: row.id,
      payload: { status: 'rejected', sourceDocId: docId, markingGroup: row.markingGroup },
    });
    return {
      ok: false as const,
      markingDocumentId: row.id,
      markingGroup: row.markingGroup,
      externalDocId: null,
      codesCount: groupCodes.length,
      errorMessage: 'CRPT did not accept the withdrawal document',
      state: await writeoffRetireState(db, ctx.workspaceId, docId),
    };
  }

  const retiredAt = new Date();
  const groupCodeIds = groupCodes.map(code => code.id);
  for (let i = 0; i < groupCodeIds.length; i += 5000) {
    await db.update(markingCodes).set({
      status: 'retired', retiredAt, retireReason: doc.markingRetireReason, updatedAt: retiredAt,
    }).where(and(codeScope(ctx.workspaceId), inArray(markingCodes.id, groupCodeIds.slice(i, i + 5000))));
  }
  const retireEvents = groupCodes.map(code => ({
    workspaceId: ctx.workspaceId,
    codeId: code.id,
    eventType: RETIRE_EVENT,
    fromStatus: code.status,
    toStatus: 'retired' as const,
    documentId: docId,
    actorId: ctx.memberId,
    payload: { markingDocumentId: row.id, externalDocId, reason: doc.markingRetireReason },
  }));
  for (let i = 0; i < retireEvents.length; i += 500) {
    await db.insert(markingEvents).values(retireEvents.slice(i, i + 500));
  }
  await recordEvents(db, groupCodes.map(code => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: code.id,
  })), { notify: groupCodes.length <= 50 });
  const [updated] = await db.update(markingDocuments).set({
    status: 'sent',
    externalDocId,
    // хэш подписи: видно, что документ подписан, без хранения самой подписи
    signatureHash: createHash('sha256').update(input.signature).digest('hex'),
    errorMessage: null,
    updatedAt: retiredAt,
  }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id))).returning();
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_document.updated', entity: 'marking_document', recordId: row.id,
    payload: { status: 'sent', sourceDocId: docId, markingGroup: row.markingGroup, externalDocId, codes: groupCodes.length },
  });
  return {
    ok: true as const,
    markingDocumentId: row.id,
    markingGroup: row.markingGroup,
    externalDocId,
    codesCount: groupCodes.length,
    errorMessage: null,
    updatedAt: updated!.updatedAt,
    state: await writeoffRetireState(db, ctx.workspaceId, docId),
  };
}

/**
 * Откат привязки при отмене проведения: источник истины — журнал `marking_events` (какие коды привязывал документ),
 * а не только поле `retire_doc_id`: привязку могли снять и привязать повторно, журнал это помнит.
 * Подготовленные, но не отправленные документы ЧЗ сбрасываются: основание больше не проведено.
 */
export async function rollbackWriteoffAttachments(db: Db, ctx: DocCtx, docId: string) {
  const events = await db.select({ codeId: markingEvents.codeId }).from(markingEvents)
    .where(and(
      eq(markingEvents.workspaceId, ctx.workspaceId),
      eq(markingEvents.documentId, docId),
      eq(markingEvents.eventType, ATTACH_EVENT),
    ))
    .orderBy(asc(markingEvents.id));
  const ids = [...new Set(events.map(event => event.codeId))];
  if (ids.length) {
    // Только коды, которые ещё можно выводить: выбывший код оставляет привязку как след документа-основания
    const rows: { id: string; status: (typeof markingCodes.$inferSelect)['status'] }[] = [];
    for (let i = 0; i < ids.length; i += 5000) {
      rows.push(
        ...(await db.select({ id: markingCodes.id, status: markingCodes.status }).from(markingCodes)
          .where(and(
            codeScope(ctx.workspaceId),
            inArray(markingCodes.id, ids.slice(i, i + 5000)),
            eq(markingCodes.retireDocId, docId),
            inArray(markingCodes.status, [...MARKING_WRITEOFF_ATTACHABLE_STATUSES]),
          ))
          .for('update')),
      );
    }
    if (rows.length) {
      const rowIds = rows.map(row => row.id);
      for (let i = 0; i < rowIds.length; i += 5000) {
        await db.update(markingCodes).set({ retireDocId: null, updatedAt: new Date() })
          .where(and(codeScope(ctx.workspaceId), inArray(markingCodes.id, rowIds.slice(i, i + 5000))));
      }
      const detachEvents = rows.map(row => ({
        workspaceId: ctx.workspaceId, codeId: row.id, eventType: DETACH_EVENT, fromStatus: row.status, toStatus: row.status,
        documentId: docId, actorId: ctx.memberId, payload: { unposted: true },
      }));
      for (let i = 0; i < detachEvents.length; i += 500) {
        await db.insert(markingEvents).values(detachEvents.slice(i, i + 500));
      }
      await recordEvents(db, rows.map(row => ({
        workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: row.id,
      })), { notify: rows.length <= 50 });
    }
  }
  // Подготовленные, но не отправленные документы ЧЗ сбрасываются: основание больше не проведено.
  // Отправленные не трогаем: их наличие значит, что коды уже выбыли (штатно такую отмену блокирует
  // assertWriteoffUnpostable, но перепроведение документа из 1С идёт мимо этой проверки).
  const sent = await db.select({ id: markingDocuments.id }).from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, ctx.workspaceId),
      eq(markingDocuments.sourceDocId, docId),
      eq(markingDocuments.docType, 'retire'),
      inArray(markingDocuments.status, ['sent', 'processing', 'accepted']),
    ))
    .limit(1);
  if (!sent.length) {
    await db.update(markingDocuments).set({
      status: 'draft', payload: null, codesCount: 0, signatureHash: null, externalDocId: null, errorMessage: null, updatedAt: new Date(),
    }).where(and(
      eq(markingDocuments.workspaceId, ctx.workspaceId),
      eq(markingDocuments.sourceDocId, docId),
      eq(markingDocuments.docType, 'retire'),
      inArray(markingDocuments.status, ['draft', 'rejected']),
    ));
  }
  return ids.length;
}

/** Отмена проведения списания: отправленный документ вывода из оборота откатить нельзя — коды уже выбыли */
export async function assertWriteoffUnpostable(db: Db, workspaceId: string, docId: string) {
  const sent = await db.select({ markingGroup: markingDocuments.markingGroup, externalDocId: markingDocuments.externalDocId })
    .from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, workspaceId),
      eq(markingDocuments.sourceDocId, docId),
      eq(markingDocuments.docType, 'retire'),
      inArray(markingDocuments.status, ['sent', 'processing', 'accepted']),
    ));
  if (sent.length) {
    throw new DomainError(409, 'marking_retire_sent',
      'The withdrawal document has already been sent to CRPT: the codes are out of circulation, the write-off cannot be unposted',
      { groups: sent.map(row => row.markingGroup) });
  }
}

/* Хуки типа документа: у списания нет собственного проведения, но перед отменой нужно проверить отправку,
   а после отмены — снять привязку кодов и неотправленные документы ЧЗ (п. 10 плана). */
DOCUMENT_HOOKS.write_off = {
  beforeUnpost: async (db, ctx, doc) => {
    await assertWriteoffUnpostable(db, ctx.workspaceId, doc.id);
  },
  afterUnpost: async (db, ctx, doc) => {
    await rollbackWriteoffAttachments(db, ctx, doc.id);
  },
};
