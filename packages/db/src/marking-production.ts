/* Выпуск продукции: коды маркировки в строках, отчёт о нанесении и ввод в оборот (задача 1379,
   docs/plans/2026-11-07-marking.md, п. 9).

   Жизненный цикл кода в выпуске: `printed` (напечатана этикетка) → `applied` (СУЗ принял отчёт о нанесении)
   → `introduced` (True API принял ввод в оборот). Проведение выпуска не ждёт ЧЗ: склад работает независимо,
   поэтому коды можно привязать к строкам и до, и после проведения, а невведённая продукция видна отчётом
   «Не введено в оборот».

   Почему так:
   — привязка и смена статусов идут под блокировкой организации — тем же порядком, что настройки и реестр
     (`marking.ts`, `marking-orders.ts`), иначе выключение товарной группы обгоняло бы появление её кодов;
   — отчёт о нанесении подписывает браузер пользователя (CAdES-BES), сервер отправляет подпись в СУЗ;
     ввод в оборот True API принимает по токену (постоянный из ЛК или полученный подписью днём) — поэтому его
     может отправить воркер `marking.poll_document`, а ключи пользователя на сервере не хранятся;
   — коды документа ЧЗ неизменны после отправки: пока документ `draft`/`rejected`, привязку можно менять,
     после `sent` — нет (иначе ЧЗ и склад разошлись бы). Отмена проведения выпуска отвязывает коды только
     до отправки; отправленный документ надо сначала отозвать в ЧЗ (вручную, вне этой задачи) — иначе 409. */
import { createHash } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  MARKING_GROUPS, MARKING_SENT_DOCUMENT_STATUSES, parseMarkingCode,
  type MarkingDocumentStatus, type MarkingDocumentType, type MarkingGroup, type MarkingProductionAttach, type MarkingProductionSend,
  type MarkingUnintroducedQuery,
} from '@erp/shared';
import type { Db } from './client';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent, recordEvents } from './events';
import { crptConnectionOf } from './marking';
import { type CrptDocumentItem, type CrptDocumentState, type CrptMarkingDocument } from './marking/crpt';
import { documentLines, documents, jobs, markingCodes, markingDocuments, markingEvents, markingSettings, organizations, products } from './schema';
import { readSecret } from './secrets';

/** Тип задачи воркера: опрос документа ЧЗ выпуска (каталог модулей — `@erp/shared` licensing) */
export const MARKING_POLL_DOCUMENT_JOB = 'marking.poll_document';

type DocumentRow = typeof documents.$inferSelect;
type LineRow = typeof documentLines.$inferSelect;
type ProductRow = typeof products.$inferSelect;
type CodeRow = typeof markingCodes.$inferSelect;
type MarkingDocumentRow = typeof markingDocuments.$inferSelect;

/** Строка выпуска с маркируемой продукцией: товар включён в группу, группа включена у организации */
export interface ProductionMarkedLine {
  line: LineRow;
  product: ProductRow;
  /** Сколько кодов нужно строке: количество в базовых единицах, переведённое в штуки */
  required: number;
}

export interface ProductionMarkingCodeView {
  id: string;
  shortCode: string;
  fullCode: string;
  status: CodeRow['status'];
  lastError: string | null;
}

export interface ProductionMarkingLineView {
  lineId: string;
  productId: string;
  productName: string;
  sku: string;
  gtin: string | null;
  markingGroup: MarkingGroup;
  /** Нужен ли ВСД «Меркурия» (молочка) и даты партии */
  requiresVsd: boolean;
  requiresBatch: boolean;
  /** Количество строки в штуках (базовые единицы → единицы) */
  quantity: number;
  expectedCodes: number;
  attachedCodes: number;
  introducedCodes: number;
  vsdUuid: string | null;
  batchNumber: string | null;
  batchProducedAt: string | null;
  batchExpiresAt: string | null;
  codes: ProductionMarkingCodeView[];
}

export interface ProductionMarkingDocumentView {
  id: string;
  docType: MarkingDocumentType;
  markingGroup: MarkingGroup;
  status: MarkingDocumentStatus;
  externalDocId: string | null;
  codesCount: number;
  errorMessage: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductionMarkingProblem {
  lineId: string | null;
  code: string;
  message: string;
}

export interface ProductionMarkingState {
  documentId: string;
  documentStatus: DocumentRow['status'];
  organizationId: string;
  organizationName: string;
  lines: ProductionMarkingLineView[];
  documents: ProductionMarkingDocumentView[];
  /** Готово к отправке: у всех строк ровно нужное количество кодов, у молочки есть ВСД и даты партии */
  ready: boolean;
  /** Можно ли ещё менять привязку: не отправленный в ЧЗ выпуск */
  editable: boolean;
  problems: ProductionMarkingProblem[];
}

export interface ProductionMarkingPrepared {
  documentId: string;
  docType: Extract<MarkingDocumentType, 'utilisation'>;
  markingGroup: MarkingGroup;
  /** Тело документа, по которому браузер строит откреплённую подпись */
  payload: CrptMarkingDocument;
  dataBase64: string;
  simulated: boolean;
}

export interface ProductionMarkingPrepareResult {
  documents: ProductionMarkingPrepared[];
  state: ProductionMarkingState;
}

/* ---------------- загрузка и проверки ---------------- */

async function loadProductionDocument(db: Db, workspaceId: string, docId: string, lock = false): Promise<DocumentRow> {
  const query = db.select().from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId), eq(documents.type, 'production')))
    .limit(1);
  const [doc] = await (lock ? query.for('update') : query);
  if (!doc) throw new DomainError(404, 'not_found', 'Production document not found');
  return doc;
}

/** Блокировка организации: тот же порядок, что у настроек, реестра кодов и заказов — против взаимных блокировок */
async function lockOrganization(db: Db, workspaceId: string, organizationId: string): Promise<{ id: string; name: string; inn: string }> {
  const [org] = await db.select({ id: organizations.id, name: organizations.name, inn: organizations.inn }).from(organizations)
    .where(and(eq(organizations.workspaceId, workspaceId), eq(organizations.id, organizationId), isNull(organizations.archivedAt)))
    .for('no key update');
  if (!org) throw new DomainError(404, 'not_found', 'Organization not found');
  return org;
}

/** Количество строки в штуках: маркируемый товар учитывается целыми единицами (проверка есть и при сохранении строк) */
function unitsOf(qty: string): number {
  // qty — numeric(18,3) в базовых единицах: маркируемый товар учитывается целыми штуками
  const value = Number(qty);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new DomainError(422, 'marking_qty_not_integer', 'The marked product quantity must be a whole number');
  }
  return value;
}

/** Маркируемые строки выпуска: роль — приход продукции, товар маркируется, его группа включена у организации */
async function markedLinesOf(db: Db, doc: DocumentRow, lineIds?: string[]): Promise<ProductionMarkedLine[]> {
  const [settings] = await db.select({ groups: markingSettings.enabledGroups }).from(markingSettings)
    .where(and(eq(markingSettings.workspaceId, doc.workspaceId), eq(markingSettings.organizationId, doc.organizationId)));
  if (!settings?.groups.length) return [];
  const rows = await db.select({ line: documentLines, product: products }).from(documentLines)
    .innerJoin(products, and(eq(products.workspaceId, documentLines.workspaceId), eq(products.id, documentLines.productId)))
    .where(and(
      eq(documentLines.workspaceId, doc.workspaceId),
      eq(documentLines.documentId, doc.id),
      eq(documentLines.stockRole, 'in'),
      eq(products.markingEnabled, true),
      lineIds ? inArray(documentLines.id, lineIds) : undefined,
    ))
    .orderBy(asc(documentLines.sortOrder), asc(documentLines.createdAt));
  return rows.flatMap(({ line, product }) => {
    const group = product.markingGroup as MarkingGroup | null;
    if (!group || !MARKING_GROUPS[group] || !settings.groups.includes(group)) return [];
    return [{ line, product, required: unitsOf(line.qty) }];
  });
}

function assertEditable(doc: DocumentRow, stateDocs: MarkingDocumentRow[]) {
  if (doc.status === 'cancelled') throw new DomainError(422, 'marking_document_cancelled', 'A cancelled document cannot be marked');
  if (stateDocs.some(row => MARKING_SENT_DOCUMENT_STATUSES.some(status => status === row.status))) {
    throw new DomainError(409, 'marking_production_sent', 'The marking document has already been sent to CRPT: its codes cannot be changed');
  }
}

/** Документы ЧЗ выпуска (отчёт о нанесении и ввод в оборот) */
async function markingDocsOf(db: Db, workspaceId: string, docId: string): Promise<MarkingDocumentRow[]> {
  return db.select().from(markingDocuments)
    .where(and(eq(markingDocuments.workspaceId, workspaceId), eq(markingDocuments.sourceDocId, docId)))
    .orderBy(asc(markingDocuments.createdAt), asc(markingDocuments.id));
}

/** Коды строк выпуска: ключ — строка выпуска, значение — коды в порядке привязки */
async function codesByLine(db: Db, doc: DocumentRow): Promise<Map<string, CodeRow[]>> {
  const rows = await db.select().from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, doc.workspaceId), eq(markingCodes.productionDocId, doc.id)))
    .orderBy(asc(markingCodes.createdAt), asc(markingCodes.id));
  const map = new Map<string, CodeRow[]>();
  for (const code of rows) {
    if (!code.productionLineId) continue;
    const list = map.get(code.productionLineId) ?? [];
    list.push(code);
    map.set(code.productionLineId, list);
  }
  return map;
}

/* ---------------- состояние блока маркировки ---------------- */

export async function productionMarkingState(db: Db, workspaceId: string, docId: string): Promise<ProductionMarkingState> {
  const doc = await loadProductionDocument(db, workspaceId, docId);
  const [org] = await db.select({ name: organizations.name }).from(organizations)
    .where(and(eq(organizations.workspaceId, workspaceId), eq(organizations.id, doc.organizationId))).limit(1);
  const markable = await markedLinesOf(db, doc);
  const [codes, stateDocs] = await Promise.all([codesByLine(db, doc), markingDocsOf(db, workspaceId, docId)]);
  const problems: ProductionMarkingProblem[] = [];
  const lines: ProductionMarkingLineView[] = markable.map(({ line, product, required }) => {
    const group = product.markingGroup as MarkingGroup;
    const definition = MARKING_GROUPS[group];
    const attached = codes.get(line.id) ?? [];
    const introduced = attached.filter(code => code.status === 'introduced').length;
    if (!product.gtin) {
      problems.push({ lineId: line.id, code: 'marking_gtin_required', message: `«${product.name}»: enter the GTIN of the product` });
    }
    if (attached.some(code => code.status === 'rejected')) {
      problems.push({ lineId: line.id, code: 'marking_code_rejected', message: `«${product.name}»: some marking codes were rejected by CRPT and must be replaced` });
    }
    if (attached.length !== required) {
      problems.push({
        lineId: line.id,
        code: attached.length < required ? 'marking_codes_missing' : 'marking_codes_extra',
        message: `«${product.name}»: ${attached.length} of ${required} marking code(s) attached`,
      });
    }
    if (definition.requiresVsd && !line.vsdUuid) {
      problems.push({ lineId: line.id, code: 'marking_vsd_required', message: `«${product.name}»: enter the VSD number` });
    }
    if (definition.requiresBatch && (!line.batchProducedAt || !line.batchExpiresAt)) {
      problems.push({ lineId: line.id, code: 'marking_batch_dates_required', message: `«${product.name}»: fill in the batch production and expiry dates` });
    }
    return {
      lineId: line.id,
      productId: product.id,
      productName: product.name,
      sku: product.sku,
      gtin: product.gtin,
      markingGroup: group,
      requiresVsd: definition.requiresVsd,
      requiresBatch: definition.requiresBatch,
      quantity: required,
      expectedCodes: required,
      attachedCodes: attached.length,
      introducedCodes: introduced,
      vsdUuid: line.vsdUuid,
      batchNumber: line.batchNumber,
      batchProducedAt: line.batchProducedAt,
      batchExpiresAt: line.batchExpiresAt,
      codes: attached.map(code => ({
        id: code.id,
        shortCode: code.shortCode,
        fullCode: code.fullCode,
        status: code.status,
        lastError: code.lastError,
      })),
    };
  });
  return {
    documentId: doc.id,
    documentStatus: doc.status,
    organizationId: doc.organizationId,
    organizationName: org?.name ?? '',
    lines,
    documents: stateDocs.map(row => ({
      id: row.id,
      docType: row.docType,
      markingGroup: row.markingGroup as MarkingGroup,
      status: row.status,
      externalDocId: row.externalDocId,
      codesCount: row.codesCount,
      errorMessage: row.errorMessage,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    ready: doc.status !== 'cancelled' && markable.length > 0 && problems.length === 0,
    editable: doc.status !== 'cancelled' && !stateDocs.some(row => MARKING_SENT_DOCUMENT_STATUSES.some(status => status === row.status)),
    problems,
  };
}

/* ---------------- привязка кодов к строкам ---------------- */

/** Короткий код из ввода сканера/файла: полный GS1-код или 01+GTIN+21+серийник. Чужие строки не разбираются. */
function shortCodeOf(input: string): string {
  const parsed = parseMarkingCode(input.trim());
  if (!parsed) throw new DomainError(422, 'marking_code_invalid', 'The marking code is not a GS1 DataMatrix code of this product');
  return parsed.shortCode;
}

async function attachCodes(db: Db, ctx: DocCtx, doc: DocumentRow, line: ProductionMarkedLine, rows: CodeRow[], eventType: 'attach' | 'detach') {
  if (!rows.length) return;
  const rowIds = rows.map(row => row.id);
  for (let i = 0; i < rowIds.length; i += 5000) {
    await db.update(markingCodes).set({
      productionDocId: eventType === 'attach' ? doc.id : null,
      productionLineId: eventType === 'attach' ? line.line.id : null,
      updatedAt: new Date(),
    }).where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, rowIds.slice(i, i + 5000))));
  }
  const eventRows = rows.map(row => ({
    workspaceId: ctx.workspaceId,
    codeId: row.id,
    eventType,
    fromStatus: row.status,
    toStatus: row.status,
    documentId: doc.id,
    actorId: ctx.memberId,
    payload: { lineId: line.line.id },
  }));
  for (let i = 0; i < eventRows.length; i += 500) {
    await db.insert(markingEvents).values(eventRows.slice(i, i + 500));
  }
  await recordEvents(db, rows.map(row => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: row.id,
  })), { notify: rows.length <= 50 });
}

/**
 * Привязка кодов к строкам выпуска. Режимы строки:
 * — `codes`: точный список (сканер, вставка из файла) — количество обязано совпасть с количеством строки;
 * — `auto`: добрать недостающие из напечатанных кодов этого товара/организации;
 * — только `vsdUuid`: номер ВСД сохраняется без изменения кодов.
 * Коды должны быть напечатаны (`printed`) и не привязаны к другой строке: физически нанесённый код не может быть
 * на двух выпусках. Привязка идёт под блокировкой организации и строк кодов — та же, что у реестра.
 */
export async function attachProductionMarkingCodes(db: Db, ctx: DocCtx, docId: string, input: MarkingProductionAttach): Promise<ProductionMarkingState> {
  const doc = await loadProductionDocument(db, ctx.workspaceId, docId, true);
  await lockOrganization(db, ctx.workspaceId, doc.organizationId);
  assertEditable(doc, await markingDocsOf(db, ctx.workspaceId, docId));

  const requested = input.lines.map(item => item.lineId);
  if (new Set(requested).size !== requested.length) throw new DomainError(422, 'marking_line_duplicate', 'A line is specified twice');
  const marked = await markedLinesOf(db, doc, requested);
  const byLine = new Map(marked.map(entry => [entry.line.id, entry]));
  const invalid = requested.filter(id => !byLine.has(id));
  if (invalid.length) throw new DomainError(422, 'marking_line_not_markable', 'The line is not a marked product of an enabled group', { lines: invalid });

  for (const item of input.lines) {
    const target = byLine.get(item.lineId)!;
    const attached = (await db.select().from(markingCodes)
      .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.productionDocId, doc.id), eq(markingCodes.productionLineId, target.line.id))))
      .sort((a, b) => a.id.localeCompare(b.id));

    if (item.codes) {
      const shortCodes = item.codes.map(shortCodeOf);
      if (new Set(shortCodes).size !== shortCodes.length) throw new DomainError(422, 'marking_code_duplicate', 'A marking code is specified twice in the list');
      const rows = await db.select().from(markingCodes)
        .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.organizationId, doc.organizationId), inArray(markingCodes.shortCode, shortCodes)))
        .orderBy(asc(markingCodes.id)).for('update');
      const found = new Map(rows.map(row => [row.shortCode, row]));
      const unknown = shortCodes.filter(code => !found.has(code));
      if (unknown.length) throw new DomainError(422, 'marking_codes_not_found', 'Some marking codes are not in the registry', { codes: unknown });
      if (rows.length !== target.required) {
        throw new DomainError(422, 'marking_codes_count_mismatch', `«${target.product.name}» needs exactly ${target.required} marking code(s)`, {
          lineId: target.line.id, required: target.required, provided: rows.length,
        });
      }
      const wrongProduct = rows.find(row => row.productId !== target.product.id || row.gtin !== target.product.gtin);
      if (wrongProduct) throw new DomainError(422, 'marking_code_product_mismatch', 'A marking code belongs to another product', { code: wrongProduct.shortCode });
      const printed = rows.find(row => row.status !== 'printed');
      if (printed) throw new DomainError(422, 'marking_code_not_printable', 'Only printed marking codes can be attached to a production document', { code: printed.shortCode, status: printed.status });
      const foreign = rows.find(row => row.productionLineId && row.productionLineId !== target.line.id);
      if (foreign) throw new DomainError(422, 'marking_code_attached', 'A marking code is already attached to another line', { code: foreign.shortCode });
      const keep = new Set(rows.map(row => row.id));
      await attachCodes(db, ctx, doc, target, attached.filter(row => !keep.has(row.id)), 'detach');
      await attachCodes(db, ctx, doc, target, rows.filter(row => !attached.some(old => old.id === row.id)), 'attach');
    } else if (item.auto) {
      const need = target.required - attached.length;
      if (need > 0) {
        const picked = await db.select().from(markingCodes)
          .where(and(
            eq(markingCodes.workspaceId, ctx.workspaceId),
            eq(markingCodes.organizationId, doc.organizationId),
            eq(markingCodes.productId, target.product.id),
            eq(markingCodes.status, 'printed'),
            isNull(markingCodes.productionLineId),
          ))
          .orderBy(asc(markingCodes.createdAt), asc(markingCodes.id))
          .limit(need)
          .for('update');
        if (picked.length < need) {
          throw new DomainError(422, 'marking_codes_shortage', `«${target.product.name}»: ${picked.length + attached.length} printed code(s) of ${target.required} available`, {
            lineId: target.line.id, required: target.required, available: picked.length + attached.length, missing: need - picked.length,
          });
        }
        await attachCodes(db, ctx, doc, target, picked, 'attach');
      }
    }
    if (item.vsdUuid !== undefined) {
      await db.update(documentLines).set({ vsdUuid: item.vsdUuid }).where(and(eq(documentLines.workspaceId, ctx.workspaceId), eq(documentLines.id, target.line.id)));
    }
  }
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_production.updated', entity: 'document', recordId: doc.id,
    payload: { lines: input.lines.map(item => item.lineId) },
  });
  return productionMarkingState(db, ctx.workspaceId, docId);
}

/* ---------------- сборка документа ЧЗ ---------------- */

function lineItemCodes(line: ProductionMarkedLine, codes: CodeRow[], group: MarkingGroup): CrptDocumentItem {
  return {
    gtin: line.product.gtin!,
    quantity: codes.length,
    codes: codes.map(code => code.fullCode),
    ...(MARKING_GROUPS[group].requiresVsd ? { vsdUuid: line.line.vsdUuid } : {}),
    ...(MARKING_GROUPS[group].requiresBatch
      ? { producedAt: line.line.batchProducedAt, expiresAt: line.line.batchExpiresAt }
      : {}),
  };
}

/** Проверки перед отправкой: полный набор кодов и для молочки — ВСД и даты партии. */
function assertSendable(state: ProductionMarkingState) {
  if (!state.lines.length) throw new DomainError(422, 'marking_no_marked_lines', 'The production document has no marked lines');
  if (state.problems.length) {
    throw new DomainError(422, 'marking_production_not_ready', 'Attach all marking codes and fill in the VSD number and batch dates before sending', {
      problems: state.problems,
    });
  }
}

/** Позиции документа ЧЗ по товарной группе: строки выпуска со своими кодами и данными партии. */
async function documentItemsOf(
  db: Db, doc: DocumentRow, group: MarkingGroup, statuses: CodeRow['status'][],
): Promise<{ lines: ProductionMarkedLine[]; items: CrptDocumentItem[] }> {
  const codes = await codesByLine(db, doc);
  const lines = (await markedLinesOf(db, doc)).filter(entry => entry.product.markingGroup === group);
  const items = lines.flatMap(line => {
    const list = (codes.get(line.line.id) ?? []).filter(code => statuses.some(status => status === code.status));
    return list.length ? [lineItemCodes(line, list, group)] : [];
  });
  return { lines, items };
}

/** Документ ЧЗ из позиций: отчёт о нанесении или ввод в оборот */
function crptDocument(orgInn: string, group: MarkingGroup, docType: CrptMarkingDocument['docType'], items: CrptDocumentItem[]): CrptMarkingDocument {
  return { docType, markingGroup: group, inn: orgInn, items };
}

function base64Json(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

/** Черновик документа ЧЗ: переиспользуем неотправленный, обновляя тело; отправленный не пересобираем. */
async function upsertMarkingDocument(
  db: Db,
  ctx: DocCtx,
  doc: DocumentRow,
  group: MarkingGroup,
  docType: MarkingDocumentType,
  payload: CrptMarkingDocument,
  codesCount: number,
): Promise<MarkingDocumentRow> {
  const [existing] = await db.select().from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, ctx.workspaceId),
      eq(markingDocuments.sourceDocId, doc.id),
      eq(markingDocuments.docType, docType),
      eq(markingDocuments.markingGroup, group),
      inArray(markingDocuments.status, ['draft', 'rejected']),
    ))
    .orderBy(desc(markingDocuments.createdAt), desc(markingDocuments.id))
    .limit(1)
    .for('update');
  if (existing) {
    const [updated] = await db.update(markingDocuments).set({
      payload: payload as unknown as Record<string, unknown>,
      status: 'draft',
      externalDocId: null,
      signatureHash: null,
      errorMessage: null,
      codesCount,
      updatedAt: new Date(),
    }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, existing.id))).returning();
    return updated!;
  }
  const [created] = await db.insert(markingDocuments).values({
    workspaceId: ctx.workspaceId,
    organizationId: doc.organizationId,
    docType,
    markingGroup: group,
    sourceDocId: doc.id,
    status: 'draft',
    payload: payload as unknown as Record<string, unknown>,
    codesCount,
    createdBy: ctx.memberId,
  }).returning();
  return created!;
}

/**
 * Подготовка документов ЧЗ: проверяет привязку и ВСД, собирает тело отчёта о нанесении и base64 для подписи
 * в браузере. Документ остаётся черновиком (`marking_documents`), пока пользователь не отправит подпись.
 */
export async function prepareProductionMarking(db: Db, ctx: DocCtx, docId: string): Promise<ProductionMarkingPrepareResult> {
  const doc = await loadProductionDocument(db, ctx.workspaceId, docId, true);
  const { client, connection } = await crptConnectionOf(db, ctx, doc.organizationId);
  assertEditable(doc, await markingDocsOf(db, ctx.workspaceId, docId));
  const state = await productionMarkingState(db, ctx.workspaceId, docId);
  assertSendable(state);
  const groups = [...new Set((await markedLinesOf(db, doc)).map(line => line.product.markingGroup as MarkingGroup))];
  const prepared: ProductionMarkingPrepared[] = [];
  for (const group of groups) {
    const { items } = await documentItemsOf(db, doc, group, ['printed']);
    if (!items.length) continue;
    const payload = crptDocument(connection.inn, group, 'utilisation', items);
    const codesCount = items.reduce((sum, item) => sum + item.codes.length, 0);
    const row = await upsertMarkingDocument(db, ctx, doc, group, 'utilisation', payload, codesCount);
    prepared.push({
      documentId: row.id,
      docType: 'utilisation',
      markingGroup: group,
      payload,
      dataBase64: base64Json(payload),
      simulated: !!client.simulated,
    });
  }
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_document.prepared', entity: 'marking_document',
    recordId: prepared[0]?.documentId ?? doc.id, payload: { documentId: doc.id, groups },
  });
  return { documents: prepared, state: await productionMarkingState(db, ctx.workspaceId, docId) };
}

/* ---------------- смена статусов кодов по документам ЧЗ ---------------- */

function payloadOf(row: MarkingDocumentRow): CrptMarkingDocument | null {
  const payload = row.payload as unknown as CrptMarkingDocument | null;
  if (!payload || !Array.isArray(payload.items)) return null;
  return payload;
}

function payloadShortCodes(row: MarkingDocumentRow): string[] {
  const payload = payloadOf(row);
  if (!payload) return [];
  return payload.items.flatMap(item => item.codes).flatMap(code => {
    const parsed = parseMarkingCode(code);
    return parsed ? [parsed.shortCode] : [];
  });
}

/** Ошибки по кодам из ответа ЧЗ: короткий код → текст ошибки */
function codeErrorsOf(state: CrptDocumentState): Map<string, string> {
  const map = new Map<string, string>();
  for (const error of state.codeErrors ?? []) {
    const parsed = parseMarkingCode(error.code);
    if (parsed) map.set(parsed.shortCode, error.message);
  }
  return map;
}

/** Переход кодов документа: только из ожидаемого статуса (повторный опрос не плодит события). */
async function transitionCodes(
  db: Db,
  ctx: DocCtx,
  doc: DocumentRow,
  row: MarkingDocumentRow,
  from: CodeRow['status'],
  to: CodeRow['status'],
  eventType: string,
  errors?: Map<string, string>,
) {
  const shortCodes = payloadShortCodes(row);
  if (!shortCodes.length) return 0;
  const codes = await db.select().from(markingCodes)
    .where(and(
      eq(markingCodes.workspaceId, ctx.workspaceId),
      eq(markingCodes.productionDocId, doc.id),
      eq(markingCodes.status, from),
      inArray(markingCodes.shortCode, shortCodes),
    ))
    .for('update');
  if (!codes.length) return 0;
  // Код, который ЧЗ отметил ошибкой в принятом документе, не переходит в следующий статус: он отклонён,
  // иначе ввод в оборот ушёл бы с заведомо непринятым кодом.
  const failed = codes.filter(code => errors?.has(code.shortCode));
  const passed = codes.filter(code => !errors?.has(code.shortCode));
  if (passed.length) {
    await db.update(markingCodes).set({ status: to, lastError: null, updatedAt: new Date() })
      .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, passed.map(code => code.id))));
    await db.insert(markingEvents).values(passed.map(code => ({
      workspaceId: ctx.workspaceId,
      codeId: code.id,
      eventType,
      fromStatus: from,
      toStatus: to,
      documentId: doc.id,
      actorId: ctx.memberId,
      payload: { markingDocumentId: row.id },
    })));
  }
  if (failed.length) {
    await db.update(markingCodes).set({ status: 'rejected', updatedAt: new Date() })
      .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, failed.map(code => code.id))));
    for (const code of failed) {
      await db.update(markingCodes).set({ lastError: (errors!.get(code.shortCode) ?? '').slice(0, 500) })
        .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.id, code.id)));
    }
    await db.insert(markingEvents).values(failed.map(code => ({
      workspaceId: ctx.workspaceId,
      codeId: code.id,
      eventType: 'rejected',
      fromStatus: from,
      toStatus: 'rejected' as const,
      documentId: doc.id,
      actorId: ctx.memberId,
      payload: { markingDocumentId: row.id, message: errors!.get(code.shortCode) ?? null },
    })));
  }
  await recordEvents(db, codes.map(code => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: code.id,
  })));
  return passed.length;
}

async function rejectCodes(db: Db, ctx: DocCtx, doc: DocumentRow, row: MarkingDocumentRow, state: CrptDocumentState, from: CodeRow['status']) {
  const errors = codeErrorsOf(state);
  const shortCodes = payloadShortCodes(row);
  const codes = shortCodes.length ? await db.select().from(markingCodes).where(and(
    eq(markingCodes.workspaceId, ctx.workspaceId),
    eq(markingCodes.productionDocId, doc.id),
    eq(markingCodes.status, from),
    inArray(markingCodes.shortCode, shortCodes),
  )).for('update') : [];
  if (codes.length) {
    await db.update(markingCodes).set({ status: 'rejected', lastError: (state.error ?? 'Rejected by CRPT').slice(0, 500), updatedAt: new Date() })
      .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, codes.map(code => code.id))));
    // Ошибка конкретного кода важнее общего текста документа: в выпуске видно, что именно не принял ЧЗ
    for (const code of codes) {
      const message = errors.get(code.shortCode);
      if (message) await db.update(markingCodes).set({ lastError: message.slice(0, 500), updatedAt: new Date() })
        .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.id, code.id)));
    }
    await db.insert(markingEvents).values(codes.map(code => ({
      workspaceId: ctx.workspaceId,
      codeId: code.id,
      eventType: 'rejected',
      fromStatus: from,
      toStatus: 'rejected' as const,
      documentId: doc.id,
      actorId: ctx.memberId,
      payload: { markingDocumentId: row.id, message: errors.get(code.shortCode) ?? state.error ?? null },
    })));
    await recordEvents(db, codes.map(code => ({
      workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: code.id,
    })));
  }
}

/**
 * Ввод в оборот после принятого отчёта о нанесении. Подписи нет: True API авторизуется токеном
 * (постоянный из ЛК или полученный подписью днём). Если токен истёк, документ остаётся черновиком с понятной
 * ошибкой — пользователь обновляет подключение в настройках и отправляет снова.
 */
async function submitIntroduction(db: Db, ctx: DocCtx, doc: DocumentRow, group: MarkingGroup) {
  // Повторный ввод не создаёт второй документ: отправленный или принятый уже несёт коды этого выпуска
  const [existing] = await db.select().from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, ctx.workspaceId),
      eq(markingDocuments.sourceDocId, doc.id),
      eq(markingDocuments.docType, 'introduce'),
      eq(markingDocuments.markingGroup, group),
      inArray(markingDocuments.status, ['sent', 'processing', 'accepted']),
    ))
    .orderBy(desc(markingDocuments.createdAt), desc(markingDocuments.id))
    .limit(1);
  if (existing) return existing;
  const { settings, org, client, connection } = await crptConnectionOf(db, ctx, doc.organizationId);
  const { items } = await documentItemsOf(db, doc, group, ['applied']);
  if (!items.length) return null;
  const payload = crptDocument(org.inn, group, 'introduce', items);
  const codesCount = items.reduce((sum, item) => sum + item.codes.length, 0);
  const row = await upsertMarkingDocument(db, ctx, doc, group, 'introduce', payload, codesCount);
  const token = settings.trueTokenSecret ? await readSecret(db, ctx.workspaceId, settings.trueTokenSecret).catch(() => null) : null;
  const expired = !token || !settings.trueTokenExpiresAt || settings.trueTokenExpiresAt.getTime() <= Date.now();
  if (expired) {
    await db.update(markingDocuments).set({
      status: 'draft',
      errorMessage: 'The True API token has expired: renew the CRPT connection, then send the introduction again',
      updatedAt: new Date(),
    }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id)));
    return row;
  }
  let result;
  try {
    result = await client.submitIntroduce(connection, payload, token);
  } catch {
    await db.update(markingDocuments).set({
      status: 'draft',
      errorMessage: 'The CRPT connection check failed',
      updatedAt: new Date(),
    }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id)));
    return row;
  }
  await applyDocumentState(db, ctx, doc, { ...row, externalDocId: result.documentId }, result.state);
  // ЧЗ обрабатывает документ не сразу — следующий опрос сделает воркер (или кнопка «Опросить»)
  if (result.state.status === 'processing') await scheduleMarkingDocumentPoll(db, ctx.workspaceId, row.id);
  return row;
}

/** Применяет состояние документа ЧЗ: статус в `marking_documents` и переход кодов. */
async function applyDocumentState(db: Db, ctx: DocCtx, doc: DocumentRow, row: MarkingDocumentRow, state: CrptDocumentState) {
  const scope = and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id));
  if (state.status === 'processing') {
    await db.update(markingDocuments).set({ status: 'processing', errorMessage: null, updatedAt: new Date() }).where(scope);
    return;
  }
  if (state.status === 'rejected') {
    await db.update(markingDocuments).set({
      status: 'rejected',
      errorMessage: (state.error ?? 'The CRPT rejected the document').slice(0, 500),
      updatedAt: new Date(),
    }).where(scope);
    await rejectCodes(db, ctx, doc, row, state, row.docType === 'utilisation' ? 'printed' : 'applied');
    return;
  }
  await db.update(markingDocuments).set({ status: 'accepted', errorMessage: null, updatedAt: new Date() }).where(scope);
  if (row.docType === 'utilisation') {
    await transitionCodes(db, ctx, doc, row, 'printed', 'applied', 'apply', codeErrorsOf(state));
    await submitIntroduction(db, ctx, doc, row.markingGroup as MarkingGroup);
  } else {
    await transitionCodes(db, ctx, doc, row, 'applied', 'introduced', 'introduce', codeErrorsOf(state));
  }
}

/** Поставить задачу опроса документа ЧЗ: воркер повторит, если ЧЗ ещё обрабатывает документ */
export async function scheduleMarkingDocumentPoll(db: Db, workspaceId: string, documentId: string) {
  await db.insert(jobs).values({ workspaceId, type: MARKING_POLL_DOCUMENT_JOB, payload: { documentId }, maxAttempts: 5 });
}

/**
 * Отправка подписанного отчёта о нанесении и (после его принятия) ввода в оборот.
 * Повторный вызов для отправленного документа — опрос статуса; для принятого отчёта — повтор ввода в оборот.
 */
export async function sendProductionMarking(db: Db, ctx: DocCtx, docId: string, input: MarkingProductionSend): Promise<ProductionMarkingState> {
  const doc = await loadProductionDocument(db, ctx.workspaceId, docId, true);
  const [row] = await db.select().from(markingDocuments)
    .where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, input.documentId), eq(markingDocuments.sourceDocId, doc.id)))
    .limit(1)
    .for('update');
  if (!row) throw new DomainError(404, 'not_found', 'Marking document not found');
  // Ввод в оборот подписью не отправляется: его место занимает токен True API (см. submitIntroduction)
  if (row.docType !== 'utilisation') throw new DomainError(422, 'marking_document_not_signable', 'Only the application report is signed');
  // Отклонённый документ повторно не отправляем: коды получили конечный статус `rejected`,
  // для строки нужно новое нанесение и новые коды из реестра (подготовка соберёт новый документ)
  if (row.status === 'rejected') {
    throw new DomainError(422, 'marking_document_rejected', 'The marking document was rejected: attach new printed codes and prepare it again', {
      error: row.errorMessage,
    });
  }
  if (row.status === 'sent' || row.status === 'processing') {
    await pollProductionMarkingDocument(db, ctx, docId, row.id);
    return productionMarkingState(db, ctx.workspaceId, docId);
  }
  if (row.status === 'accepted') {
    await submitIntroduction(db, ctx, doc, row.markingGroup as MarkingGroup);
    return productionMarkingState(db, ctx.workspaceId, docId);
  }
  if (!input.signature) throw new DomainError(422, 'marking_signature_required', 'Sign the application report in the browser before sending');

  const { client, connection } = await crptConnectionOf(db, ctx, doc.organizationId);
  const payload = payloadOf(row);
  if (!payload) throw new DomainError(422, 'marking_document_invalid', 'The marking document has no payload: prepare it again');
  // Тело документа собирается в момент подготовки: если после этого коды заменили или отвязали,
  // отправлять старый набор нельзя — подпись удостоверила бы коды, которых уже нет в выпуске.
  const state = await productionMarkingState(db, ctx.workspaceId, docId);
  assertSendable(state);
  const attached = new Set(state.lines.flatMap(line => line.codes.map(code => code.shortCode)));
  const stale = payloadShortCodes(row).filter(code => !attached.has(code));
  if (stale.length) throw new DomainError(422, 'marking_document_stale', 'The codes changed after the marking document was prepared: prepare it again', { codes: stale });
  let result;
  try {
    result = await client.submitUtilisation(connection, payload, input.signature);
  } catch {
    await db.update(markingDocuments).set({ errorMessage: 'The CRPT connection check failed', updatedAt: new Date() })
      .where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id)));
    throw new DomainError(422, 'marking_document_send_failed', 'The CRPT did not accept the marking document');
  }
  const signed = {
    ...row,
    externalDocId: result.documentId,
    signatureHash: createHash('sha256').update(input.signature).digest('hex'),
  };
  await db.update(markingDocuments).set({ externalDocId: result.documentId, signatureHash: signed.signatureHash }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id)));
  await applyDocumentState(db, ctx, doc, signed, result.state);
  if (result.state.status === 'processing') await scheduleMarkingDocumentPoll(db, ctx.workspaceId, row.id);
  await recordEvent(db, {
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_document.sent', entity: 'marking_document', recordId: row.id,
    payload: { documentId: doc.id, docType: row.docType, status: result.state.status },
  });
  return productionMarkingState(db, ctx.workspaceId, docId);
}

/** Опрос документа ЧЗ по его id (маршрут `POST /marking/documents/:id/poll`): выпуск находим по документу-основанию. */
export async function pollMarkingDocumentById(db: Db, ctx: DocCtx, documentId: string): Promise<ProductionMarkingState> {
  const [row] = await db.select({ sourceDocId: markingDocuments.sourceDocId }).from(markingDocuments)
    .where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, documentId))).limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'Marking document not found');
  if (!row.sourceDocId) throw new DomainError(422, 'marking_document_without_source', 'The marking document has no source production document');
  return pollProductionMarkingDocument(db, ctx, row.sourceDocId, documentId);
}

/** Опрос статуса документа ЧЗ (воркер `marking.poll_document` и кнопка «Опросить»). */
export async function pollProductionMarkingDocument(db: Db, ctx: DocCtx, docId: string, documentId: string): Promise<ProductionMarkingState> {
  const doc = await loadProductionDocument(db, ctx.workspaceId, docId);
  const [row] = await db.select().from(markingDocuments)
    .where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, documentId), eq(markingDocuments.sourceDocId, doc.id)))
    .limit(1)
    .for('update');
  if (!row) throw new DomainError(404, 'not_found', 'Marking document not found');
  if (row.status === 'draft' || row.status === 'rejected' || row.status === 'accepted' || !row.externalDocId) {
    return productionMarkingState(db, ctx.workspaceId, docId);
  }
  const { settings, client, connection } = await crptConnectionOf(db, ctx, doc.organizationId);
  let state: CrptDocumentState;
  try {
    // Ввод в оборот опрашиваем тем же токеном True API, которым он отправлялся
    const token = row.docType === 'introduce' && settings.trueTokenSecret
      ? await readSecret(db, ctx.workspaceId, settings.trueTokenSecret).catch(() => null)
      : null;
    state = await client.getDocumentStatus(connection, row.externalDocId, row.docType === 'utilisation' ? 'utilisation' : 'introduce', token);
  } catch {
    await db.update(markingDocuments).set({ errorMessage: 'The CRPT connection check failed', updatedAt: new Date() })
      .where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, row.id)));
    return productionMarkingState(db, ctx.workspaceId, docId);
  }
  await applyDocumentState(db, ctx, doc, row, state);
  return productionMarkingState(db, ctx.workspaceId, docId);
}

/* ---------------- отмена проведения выпуска ---------------- */

/** Отмена проведения: отвязать коды, если документ ещё не отправлен в ЧЗ. Отправленный — 409 до отзыва в ЧЗ. */
export async function assertProductionMarkingUnsent(db: Db, ctx: DocCtx, docId: string): Promise<void> {
  const docs = await markingDocsOf(db, ctx.workspaceId, docId);
  if (docs.some(row => MARKING_SENT_DOCUMENT_STATUSES.some(status => status === row.status))) {
    throw new DomainError(409, 'marking_production_sent', 'The marking document has been sent to CRPT: unpost is impossible until it is withdrawn');
  }
}

/** Отвязка кодов при отмене проведения: до отправки документа ЧЗ склад и привязка должны разойтись без следа. */
export async function releaseProductionMarking(db: Db, ctx: DocCtx, docId: string): Promise<number> {
  const codes = await db.select().from(markingCodes)
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), eq(markingCodes.productionDocId, docId)))
    .for('update');
  if (!codes.length) return 0;
  const codeIds = codes.map(code => code.id);
  for (let i = 0; i < codeIds.length; i += 5000) {
    await db.update(markingCodes).set({ productionDocId: null, productionLineId: null, updatedAt: new Date() })
      .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, codeIds.slice(i, i + 5000))));
  }
  const eventRows = codes.map(code => ({
    workspaceId: ctx.workspaceId,
    codeId: code.id,
    eventType: 'detach',
    fromStatus: code.status,
    toStatus: code.status,
    documentId: docId,
    actorId: ctx.memberId,
    payload: { reason: 'unpost' },
  }));
  for (let i = 0; i < eventRows.length; i += 500) {
    await db.insert(markingEvents).values(eventRows.slice(i, i + 500));
  }
  await recordEvents(db, codes.map(code => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: code.id,
  })), { notify: codes.length <= 50 });
  return codes.length;
}

/* ---------------- отчёт «Не введено в оборот» ---------------- */

export interface UnintroducedRow {
  documentId: string;
  number: string | null;
  date: string;
  organizationId: string;
  organizationName: string;
  lineId: string;
  productId: string;
  productName: string;
  sku: string;
  gtin: string | null;
  markingGroup: MarkingGroup;
  /** Количество в штуках */
  quantity: number;
  codes: number;
  introduced: number;
  pending: number;
  /** Статус последнего документа ЧЗ (нет документа — `no_codes`/`attached`) */
  status: MarkingDocumentStatus | 'no_codes' | 'attached';
  error: string | null;
}

/**
 * Проведённые выпуски с маркируемыми товарами, коды которых ещё не в статусе `introduced`.
 * Проведение выпуска не ждёт ЧЗ — этот отчёт показывает, что нанесено и не введено в оборот,
 * чтобы доделать ввод или увидеть ошибку ЧЗ (план, п. 9).
 */
export async function listUnintroduced(db: Db, workspaceId: string, query: MarkingUnintroducedQuery) {
  // Ручной SQL: в подзапросе документ, строка и товар дают одинаковые id/name, и ORM-сборка
  // теряет псевдонимы. Здесь они заданы явно — отчёт читается одним запросом с группировкой по строке выпуска.
  const filter = sql`d.workspace_id = ${workspaceId}
    and d.type = 'production'
    and d.status = 'posted'
    and dl.stock_role = 'in'
    and p.marking_enabled = true
    ${query.organizationId ? sql`and d.organization_id = ${query.organizationId}` : sql``}`;
  const grouped = sql`
    select d.id as document_id, d.number, d.date::text as date,
      d.organization_id, o.name as organization_name,
      dl.id as line_id, p.id as product_id, p.name as product_name, p.sku, p.gtin, p.marking_group,
      dl.qty::text as qty,
      count(mc.id) as codes,
      count(mc.id) filter (where mc.status = 'introduced') as introduced
    from documents d
    join document_lines dl on dl.workspace_id = d.workspace_id and dl.document_id = d.id
    join products p on p.workspace_id = d.workspace_id and p.id = dl.product_id
    join organizations o on o.workspace_id = d.workspace_id and o.id = d.organization_id
    join marking_settings ms on ms.workspace_id = d.workspace_id and ms.organization_id = d.organization_id
      and p.marking_group = any(ms.enabled_groups)
    left join marking_codes mc on mc.workspace_id = d.workspace_id and mc.production_line_id = dl.id
    where ${filter}
    group by d.id, d.number, d.date, d.organization_id, o.name, dl.id, dl.qty, p.id, p.name, p.sku, p.gtin, p.marking_group
    having count(mc.id) filter (where mc.status = 'introduced') < dl.qty`;
  const rows = await db.execute(sql`
    select * from (${grouped}) u
    order by u.date desc, u.document_id desc, u.line_id asc
    limit ${query.limit} offset ${query.offset}`) as unknown as UnintroducedQueryRow[];
  const [{ total }] = await db.execute(sql`select count(*)::int as total from (${grouped}) u`) as unknown as { total: number }[];
  const docIds = [...new Set(rows.map(row => row.document_id))];
  const docs = docIds.length ? await db.select().from(markingDocuments)
    .where(and(
      eq(markingDocuments.workspaceId, workspaceId),
      inArray(markingDocuments.sourceDocId, docIds),
      eq(markingDocuments.docType, 'utilisation'),
    ))
    .orderBy(desc(markingDocuments.createdAt), desc(markingDocuments.id)) : [];
  const lastUtilisation = new Map<string, MarkingDocumentRow>();
  for (const doc of docs) if (doc.sourceDocId && !lastUtilisation.has(doc.sourceDocId)) lastUtilisation.set(doc.sourceDocId, doc);

  const items: UnintroducedRow[] = rows.map(row => {
    const quantity = Number(row.qty);
    const last = lastUtilisation.get(row.document_id);
    const codes = Number(row.codes);
    const introduced = Number(row.introduced);
    const status: UnintroducedRow['status'] = last?.status === 'accepted' ? 'accepted'
      : last?.status === 'rejected' ? 'rejected'
        : last?.status === 'sent' || last?.status === 'processing' ? last.status
          : codes === 0 ? 'no_codes' : 'attached';
    return {
      documentId: row.document_id,
      number: row.number,
      date: row.date,
      organizationId: row.organization_id,
      organizationName: row.organization_name,
      lineId: row.line_id,
      productId: row.product_id,
      productName: row.product_name,
      sku: row.sku,
      gtin: row.gtin,
      markingGroup: row.marking_group as MarkingGroup,
      quantity,
      codes,
      introduced,
      pending: Math.max(0, quantity - introduced),
      status,
      error: last?.errorMessage ?? null,
    };
  });
  return { items, total: Number(total), limit: query.limit, offset: query.offset };
}

/** Строка отчёта «Не введено в оборот»: счётчики приходят из PostgreSQL строками (bigint/numeric) */
interface UnintroducedQueryRow {
  document_id: string;
  number: string | null;
  date: string;
  organization_id: string;
  organization_name: string;
  line_id: string;
  product_id: string;
  product_name: string;
  sku: string;
  gtin: string | null;
  marking_group: string;
  qty: string;
  codes: string | number;
  introduced: string | number;
}
