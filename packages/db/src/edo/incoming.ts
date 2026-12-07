/* Входящие документы ЭДО: предпросмотр УПД 5.03, 2-й титул, подписание/отказ и создание «Поступления» (задача #1530). */
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  buildUpdBuyerTitleXml, parseUpdXml,
  type EdoIncomingCreatePurchase, type EdoIncomingReject, type EdoIncomingSign, type ParsedUpdXml, type VatRate,
} from '@erp/shared';
import type { Db } from '../client';
import { createDocument, type DocCtx } from '../documents';
import { DomainError } from '../errors';
import { recordEvent } from '../events';
import { getFileStore } from '../file-store';
import { companies, edoDocuments, edoEvents, organizations, products, warehouses } from '../schema';
import { resolveEdoAdapter } from './fake-adapter';
import { edoObjectKey } from './outgoing';
import { loadEdoAuthContext } from './service';

function requireStore() {
  const store = getFileStore();
  if (!store) throw new DomainError(503, 'storage_unavailable', 'File storage is not configured for EDO files');
  return store;
}

function splitDirectorFio(fullName: string | null | undefined) {
  const parts = (fullName ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return null;
  return { last: parts[0]!, first: parts[1]!, ...(parts[2] ? { middle: parts.slice(2).join(' ') } : {}) };
}

async function ensureIncomingBytes(
  db: Db,
  workspaceId: string,
  edoDoc: typeof edoDocuments.$inferSelect,
  procEnv = process.env,
): Promise<Uint8Array> {
  const store = requireStore();
  const key = edoObjectKey(workspaceId, edoDoc.id, 'content');
  const cached = await store.get(key);
  if (cached) return cached;

  if (!edoDoc.externalMessageId || !edoDoc.externalEntityId) {
    throw new DomainError(422, 'edo_content_missing', 'Incoming document has no external reference to download');
  }
  const { conn, auth } = await loadEdoAuthContext(db, workspaceId, edoDoc.connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered`);

  const downloaded = await adapter.downloadContent(auth, edoDoc.externalMessageId, edoDoc.externalEntityId);
  await store.put(key, downloaded.bytes, edoDoc.docType === 'upd' ? 'application/xml' : 'application/pdf');
  return downloaded.bytes;
}

/** Предпросмотр входящего документа ЭДО + парсинг УПД 5.03 и автосопоставление товаров каталога */
export async function previewIncomingEdo(db: Db, ctx: DocCtx, edoDocId: string, procEnv = process.env) {
  const [edoDoc] = await db
    .select()
    .from(edoDocuments)
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDocId)))
    .limit(1);
  if (!edoDoc || edoDoc.direction !== 'in') {
    throw new DomainError(404, 'edo_document_not_found', 'Incoming EDO document not found');
  }

  const bytes = await ensureIncomingBytes(db, ctx.workspaceId, edoDoc, procEnv);
  let parsedUpd: ParsedUpdXml | null = null;
  const suggestedMatches: Record<string, { productId: string; productName: string; sku: string }> = {};

  if (edoDoc.docType === 'upd') {
    parsedUpd = parseUpdXml(bytes);
    const gtins = [...new Set(parsedUpd.lines.map(l => l.gtin).filter((x): x is string => !!x))];
    const skus = [...new Set(parsedUpd.lines.map(l => l.code?.toLowerCase()).filter((x): x is string => !!x))];
    const names = [...new Set(parsedUpd.lines.map(l => l.name.toLowerCase()).filter(Boolean))];
    const catalog: { id: string; name: string; sku: string; gtin: string | null }[] = [];
    const seen = new Set<string>();
    const addRows = (rows: typeof catalog) => {
      for (const r of rows) {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          catalog.push(r);
        }
      }
    };
    const matchers = [
      ...(gtins.length ? [{ list: gtins, build: (p: string[]) => inArray(products.gtin, p) }] : []),
      ...(skus.length ? [{ list: skus, build: (p: string[]) => inArray(sql`lower(${products.sku})`, p) }] : []),
      ...(names.length ? [{ list: names, build: (p: string[]) => inArray(sql`lower(${products.name})`, p) }] : []),
    ];
    for (const m of matchers) {
      for (let i = 0; i < m.list.length; i += 2000) {
        addRows(
          await db
            .select({ id: products.id, name: products.name, sku: products.sku, gtin: products.gtin })
            .from(products)
            .where(and(eq(products.workspaceId, ctx.workspaceId), isNull(products.archivedAt), or(m.build(m.list.slice(i, i + 2000))))),
        );
      }
    }

    const byGtin = new Map(catalog.filter(p => p.gtin).map(p => [p.gtin!, p]));
    const bySku = new Map(catalog.filter(p => p.sku).map(p => [p.sku.toLowerCase(), p]));
    const byName = new Map(catalog.map(p => [p.name.toLowerCase(), p]));

    for (const line of parsedUpd.lines) {
      const hit =
        (line.gtin ? byGtin.get(line.gtin) : undefined) ??
        (line.code ? bySku.get(line.code.toLowerCase()) : undefined) ??
        byName.get(line.name.toLowerCase());
      if (hit) {
        suggestedMatches[String(line.n)] = { productId: hit.id, productName: hit.name, sku: hit.sku };
      }
    }
  }

  return {
    edoDoc,
    parsedUpd,
    suggestedMatches,
    isPdf: (edoDoc.fileName ?? '').toLowerCase().endsWith('.pdf'),
  };
}

/** Подготавливает XML 2-го титула покупателя (КНД 1115132) и возвращает base64 для подписи УКЭП в браузере */
export async function prepareIncomingBuyerTitle(db: Db, ctx: DocCtx, edoDocId: string, procEnv = process.env) {
  const [edoDoc] = await db
    .select()
    .from(edoDocuments)
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDocId)))
    .limit(1);
  if (!edoDoc || edoDoc.direction !== 'in') {
    throw new DomainError(404, 'edo_document_not_found', 'Incoming EDO document not found');
  }
  if (edoDoc.status !== 'awaiting_sign' && edoDoc.status !== 'error') {
    throw new DomainError(409, 'edo_invalid_status', `Cannot sign incoming document in status "${edoDoc.status}"`);
  }

  const [org] = await db
    .select({ inn: organizations.inn, kpp: organizations.kpp, directorName: organizations.directorName })
    .from(organizations)
    .where(and(eq(organizations.workspaceId, ctx.workspaceId), eq(organizations.id, edoDoc.organizationId)))
    .limit(1);
  if (!org) throw new DomainError(404, 'organization_not_found', 'Organization not found');
  const fio = splitDirectorFio(org.directorName);
  if (!fio) throw new DomainError(422, 'upd_signer_required', 'Enter the signatory first and last name in organization settings');

  const { conn } = await loadEdoAuthContext(db, ctx.workspaceId, edoDoc.connectionId, procEnv);
  const bytes = await ensureIncomingBytes(db, ctx.workspaceId, edoDoc, procEnv);
  const parsed = edoDoc.docType === 'upd' ? parseUpdXml(bytes) : null;
  const sellerFileId = parsed?.fileId || (edoDoc.fileName ?? '').replace(/\.xml$/i, '') || edoDoc.id;

  const title2 = buildUpdBuyerTitleXml({
    sellerFileId,
    buyerInn: org.inn,
    buyerKpp: org.kpp || undefined,
    acceptedDate: new Date().toISOString().slice(0, 10),
    signer: { position: 'Генеральный директор', fio },
  });

  const store = requireStore();
  await store.put(edoObjectKey(ctx.workspaceId, edoDoc.id, 'title2'), title2.bytes, 'application/xml; charset=windows-1251');

  return {
    edoDocId: edoDoc.id,
    provider: conn.provider,
    env: conn.env,
    fileName: title2.fileName,
    mchdDefaultGuid: conn.mchdDefaultGuid,
    dataBase64: Buffer.from(title2.bytes).toString('base64'),
  };
}

/** Отправляет подписанный 2-й титул покупателя оператору ЭДО */
export async function signIncomingEdo(db: Db, ctx: DocCtx, edoDocId: string, input: EdoIncomingSign, procEnv = process.env) {
  const [edoDoc] = await db
    .select()
    .from(edoDocuments)
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDocId)))
    .limit(1);
  if (!edoDoc || edoDoc.direction !== 'in') {
    throw new DomainError(404, 'edo_document_not_found', 'Incoming EDO document not found');
  }
  if (!edoDoc.externalMessageId || !edoDoc.externalEntityId) {
    throw new DomainError(422, 'edo_missing_external_id', 'External message/entity ID is missing');
  }

  const store = requireStore();
  const title2Bytes = await store.get(edoObjectKey(ctx.workspaceId, edoDoc.id, 'title2'));
  if (!title2Bytes) throw new DomainError(422, 'edo_title2_not_prepared', 'Prepare Buyer Title 2 before signing');

  const { conn, auth } = await loadEdoAuthContext(db, ctx.workspaceId, edoDoc.connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered`);

  const mchdGuid = input.mchdGuid !== undefined ? input.mchdGuid : conn.mchdDefaultGuid;
  await adapter.sendBuyerTitle(auth, {
    messageId: edoDoc.externalMessageId,
    entityId: edoDoc.externalEntityId,
    title2XmlCp1251: title2Bytes,
    signatureBase64: input.signatureBase64,
    mchdGuid,
  });

  const now = new Date();
  const [updated] = await db
    .update(edoDocuments)
    .set({ status: 'signed', mchdGuid: mchdGuid ?? null, signedAt: now, lastError: null, updatedAt: now })
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDoc.id)))
    .returning();

  await db.insert(edoEvents).values({
    workspaceId: ctx.workspaceId,
    edoDocId: edoDoc.id,
    eventType: 'incoming.signed',
    statusFrom: edoDoc.status,
    statusTo: 'signed',
    actorId: ctx.memberId,
    payload: { mchdGuid },
  });
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'edo.document_signed',
    entity: 'edo_document',
    actorId: ctx.memberId,
    payload: { edoDocId: edoDoc.id, sourceDocId: edoDoc.sourceDocId },
  });
  return updated!;
}

/** Отклоняет входящий документ ЭДО или отправляет запрос уточнения */
export async function rejectIncomingEdo(
  db: Db,
  ctx: DocCtx,
  edoDocId: string,
  mode: 'reject' | 'amendment',
  input: EdoIncomingReject,
  procEnv = process.env,
) {
  const [edoDoc] = await db
    .select()
    .from(edoDocuments)
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDocId)))
    .limit(1);
  if (!edoDoc || edoDoc.direction !== 'in') {
    throw new DomainError(404, 'edo_document_not_found', 'Incoming EDO document not found');
  }
  if (!edoDoc.externalMessageId || !edoDoc.externalEntityId) {
    throw new DomainError(422, 'edo_missing_external_id', 'External message/entity ID is missing');
  }

  const { conn, auth } = await loadEdoAuthContext(db, ctx.workspaceId, edoDoc.connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered`);

  const req = {
    messageId: edoDoc.externalMessageId,
    entityId: edoDoc.externalEntityId,
    reason: input.reason,
    signatureBase64: input.signatureBase64,
  };
  if (mode === 'reject') await adapter.rejectDocument(auth, req);
  else await adapter.requestAmendment(auth, req);

  const nextStatus = mode === 'reject' ? 'rejected' : 'amendment_requested';
  const [updated] = await db
    .update(edoDocuments)
    .set({ status: nextStatus, rejectionReason: input.reason, updatedAt: new Date() })
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDoc.id)))
    .returning();

  await db.insert(edoEvents).values({
    workspaceId: ctx.workspaceId,
    edoDocId: edoDoc.id,
    eventType: mode === 'reject' ? 'incoming.rejected' : 'incoming.amendment_requested',
    statusFrom: edoDoc.status,
    statusTo: nextStatus,
    actorId: ctx.memberId,
    payload: { reason: input.reason },
  });
  return updated!;
}

const VALID_VAT_RATES = new Set<string>(['none', '0', '5', '7', '10', '20', '22']);

/** Создаёт черновик документа «Поступление» (receipt) на основании входящего УПД 5.03 */
export async function createPurchaseFromIncomingEdo(
  db: Db,
  ctx: DocCtx,
  edoDocId: string,
  input: EdoIncomingCreatePurchase,
  procEnv = process.env,
) {
  const { edoDoc, parsedUpd, suggestedMatches } = await previewIncomingEdo(db, ctx, edoDocId, procEnv);
  if (edoDoc.sourceDocId) {
    return { documentId: edoDoc.sourceDocId, alreadyCreated: true };
  }
  if (!parsedUpd || !parsedUpd.lines.length) {
    throw new DomainError(422, 'edo_upd_no_lines', 'Incoming document has no parsed UPD lines to create a receipt');
  }

  let counterpartyId = edoDoc.counterpartyId;
  if (!counterpartyId && parsedUpd.seller.inn) {
    const [cp] = await db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.workspaceId, ctx.workspaceId), eq(companies.inn, parsedUpd.seller.inn)))
      .limit(1);
    counterpartyId = cp?.id ?? null;
  }

  let warehouseId = input.warehouseId ?? null;
  if (!warehouseId) {
    const [wh] = await db
      .select({ id: warehouses.id })
      .from(warehouses)
      .where(and(eq(warehouses.workspaceId, ctx.workspaceId), isNull(warehouses.archivedAt)))
      .limit(1);
    warehouseId = wh?.id ?? null;
  }

  const lines = parsedUpd.lines.map(line => {
    const mappedProductId = input.lineProductIds?.[String(line.n)] ?? suggestedMatches[String(line.n)]?.productId ?? null;
    const vatRate: VatRate = VALID_VAT_RATES.has(line.vatRate) ? (line.vatRate as VatRate) : 'none';
    return {
      productId: mappedProductId,
      name: line.name || `Строка ${line.n}`,
      qty: line.qty || '1',
      unitCode: line.unitCode || '796',
      price: line.price || '0.00',
      vatRate,
    };
  });

  const documentId = await createDocument(db, ctx, {
    type: 'receipt',
    organizationId: edoDoc.organizationId,
    counterpartyId,
    warehouseId,
    date: parsedUpd.date || new Date().toISOString().slice(0, 10),
    comment: `Создано из входящего УПД ЭДО № ${parsedUpd.number || edoDoc.docNumber || ''}`.trim(),
    lines,
  });

  await db
    .update(edoDocuments)
    .set({ sourceDocId: documentId, counterpartyId, updatedAt: new Date() })
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDoc.id)));

  await db.insert(edoEvents).values({
    workspaceId: ctx.workspaceId,
    edoDocId: edoDoc.id,
    eventType: 'incoming.purchase_created',
    statusFrom: edoDoc.status,
    statusTo: edoDoc.status,
    actorId: ctx.memberId,
    payload: { documentId },
  });

  return { documentId, alreadyCreated: false };
}
