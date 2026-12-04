/* Подготовка и отправка исходящих документов ЭДО (УПД 5.03 и неформализованные PDF; задача #1528). */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { EDO_LOCKING_STATUSES, type EdoOutgoingPrepare, type EdoOutgoingSend, type EdoUpdFunction } from '@erp/shared';
import type { Db } from '../client';
import type { DocCtx } from '../documents';
import { DomainError } from '../errors';
import { recordEvent } from '../events';
import { getFileStore } from '../file-store';
import { exportShipmentUpdXml } from '../marking-shipment';
import { documents, edoConnections, edoCounterpartyBoxes, edoDocuments, edoEvents } from '../schema';
import { resolveEdoAdapter } from './fake-adapter';
import { checkCounterpartyEdoBox, loadEdoAuthContext } from './service';

export const edoObjectKey = (workspaceId: string, edoDocId: string, kind: 'content' | 'signature' | 'title2') =>
  `${workspaceId}/edo/${edoDocId}/${kind}`;

function requireFileStore() {
  const store = getFileStore();
  if (!store) throw new DomainError(503, 'storage_unavailable', 'File storage is not configured for EDO files');
  return store;
}

/** Запрещает отмену проведения документа, если по нему уже отправлен/подписан документ ЭДО */
export async function assertDocumentNotSentToEdo(db: Db, workspaceId: string, docId: string): Promise<void> {
  const locked = await db
    .select({ id: edoDocuments.id, status: edoDocuments.status })
    .from(edoDocuments)
    .where(
      and(
        eq(edoDocuments.workspaceId, workspaceId),
        eq(edoDocuments.sourceDocId, docId),
        inArray(edoDocuments.status, [...EDO_LOCKING_STATUSES]),
      ),
    )
    .limit(1);
  if (locked.length) {
    throw new DomainError(409, 'edo_document_sent', 'Cannot unpost document: it has already been sent via EDO');
  }
}

export interface PreparedOutgoingEdo {
  edoDocId: string;
  connectionId: string;
  provider: string;
  env: 'sandbox' | 'production';
  docType: 'upd' | 'nonformal';
  updFunction: EdoUpdFunction | null;
  fileName: string;
  toBoxId: string;
  mchdDefaultGuid: string | null;
  /** Точные байты файла (XML CP1251 или PDF) в base64 — ровно их подписывает УКЭП в браузере */
  dataBase64: string;
}

/** Подготавливает исходящий документ ЭДО, фиксирует его байты в FileStore и возвращает base64 для подписи */
export async function prepareOutgoingEdo(
  db: Db,
  ctx: DocCtx,
  input: EdoOutgoingPrepare,
  procEnv = process.env,
): Promise<PreparedOutgoingEdo> {
  const [doc] = await db
    .select({
      id: documents.id,
      type: documents.type,
      status: documents.status,
      number: documents.number,
      date: documents.date,
      organizationId: documents.organizationId,
      counterpartyId: documents.counterpartyId,
      total: documents.total,
      vatTotal: documents.vatTotal,
    })
    .from(documents)
    .where(and(eq(documents.workspaceId, ctx.workspaceId), eq(documents.id, input.sourceDocId)))
    .limit(1);
  if (!doc) throw new DomainError(404, 'not_found', 'Document not found');
  if (doc.status !== 'posted' || !doc.number) {
    throw new DomainError(422, 'edo_document_not_posted', 'Post the document before sending via EDO');
  }
  if (!doc.counterpartyId) {
    throw new DomainError(422, 'counterparty_required', 'Select a counterparty before sending via EDO');
  }

  const [conn] = input.connectionId
    ? await db
        .select()
        .from(edoConnections)
        .where(and(eq(edoConnections.workspaceId, ctx.workspaceId), eq(edoConnections.id, input.connectionId)))
        .limit(1)
    : await db
        .select()
        .from(edoConnections)
        .where(
          and(
            eq(edoConnections.workspaceId, ctx.workspaceId),
            eq(edoConnections.organizationId, doc.organizationId),
            eq(edoConnections.enabled, true),
          ),
        )
        .orderBy(desc(edoConnections.updatedAt))
        .limit(1);
  if (!conn || !conn.enabled) {
    throw new DomainError(422, 'edo_connection_not_configured', 'Configure an active EDO connection for this organization first');
  }

  // Ящик контрагента: берём из кэша или запрашиваем у оператора по ИНН/КПП
  let [cpBox] = await db
    .select()
    .from(edoCounterpartyBoxes)
    .where(
      and(
        eq(edoCounterpartyBoxes.workspaceId, ctx.workspaceId),
        eq(edoCounterpartyBoxes.counterpartyId, doc.counterpartyId),
        eq(edoCounterpartyBoxes.provider, conn.provider),
      ),
    )
    .limit(1);
  if (!cpBox?.boxId) {
    cpBox = await checkCounterpartyEdoBox(db, ctx, doc.counterpartyId, conn.id, procEnv);
  }
  if (!cpBox.boxId) {
    throw new DomainError(422, 'edo_counterparty_no_box', 'Counterparty EDO box was not found by INN/KPP');
  }

  let fileName: string;
  let bytes: Uint8Array;
  let updFunction: EdoUpdFunction | null = null;

  if (input.docType === 'upd') {
    const upd = await exportShipmentUpdXml(db, ctx, doc.id, { volumeForm: input.volumeForm });
    fileName = upd.filename;
    bytes = upd.bytes;
    updFunction = doc.vatTotal && Number(doc.vatTotal) > 0 ? 'СЧФДОП' : 'ДОП';
  } else {
    if (!input.fileName || !input.contentBase64) {
      throw new DomainError(422, 'edo_content_required', 'Nonformal EDO document requires fileName and contentBase64');
    }
    fileName = input.fileName;
    bytes = new Uint8Array(Buffer.from(input.contentBase64, 'base64'));
  }

  // Переиспользуем непосланный черновик/ошибку этого документа или создаём новый
  const [reusable] = await db
    .select()
    .from(edoDocuments)
    .where(
      and(
        eq(edoDocuments.workspaceId, ctx.workspaceId),
        eq(edoDocuments.sourceDocId, doc.id),
        eq(edoDocuments.direction, 'out'),
        eq(edoDocuments.docType, input.docType),
        inArray(edoDocuments.status, ['draft', 'prepared', 'error']),
      ),
    )
    .orderBy(desc(edoDocuments.updatedAt))
    .limit(1);

  const now = new Date();
  const edoDoc = reusable
    ? (
        await db
          .update(edoDocuments)
          .set({
            connectionId: conn.id,
            counterpartyId: doc.counterpartyId,
            updFunction,
            status: 'prepared',
            fileName,
            docNumber: doc.number,
            docDate: doc.date,
            totalAmount: doc.total,
            lastError: null,
            updatedAt: now,
          })
          .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, reusable.id)))
          .returning()
      )[0]!
    : (
        await db
          .insert(edoDocuments)
          .values({
            workspaceId: ctx.workspaceId,
            connectionId: conn.id,
            organizationId: doc.organizationId,
            counterpartyId: doc.counterpartyId,
            sourceDocId: doc.id,
            direction: 'out',
            docType: input.docType,
            updFunction,
            status: 'prepared',
            fileName,
            docNumber: doc.number,
            docDate: doc.date,
            totalAmount: doc.total,
            createdBy: ctx.memberId,
            updatedAt: now,
          })
          .returning()
      )[0]!;

  const store = requireFileStore();
  await store.put(
    edoObjectKey(ctx.workspaceId, edoDoc.id, 'content'),
    bytes,
    input.docType === 'upd' ? 'application/xml; charset=windows-1251' : 'application/pdf',
  );

  await db.insert(edoEvents).values({
    workspaceId: ctx.workspaceId,
    edoDocId: edoDoc.id,
    eventType: 'outgoing.prepared',
    statusFrom: reusable?.status ?? null,
    statusTo: 'prepared',
    actorId: ctx.memberId,
    payload: { fileName, bytes: bytes.byteLength, toBoxId: cpBox.boxId },
  });

  return {
    edoDocId: edoDoc.id,
    connectionId: conn.id,
    provider: conn.provider,
    env: conn.env,
    docType: input.docType,
    updFunction,
    fileName,
    toBoxId: cpBox.boxId,
    mchdDefaultGuid: conn.mchdDefaultGuid,
    dataBase64: Buffer.from(bytes).toString('base64'),
  };
}

/** Отправляет подписанный в браузере документ через адаптер оператора ЭДО */
export async function sendOutgoingEdo(
  db: Db,
  ctx: DocCtx,
  edoDocId: string,
  input: EdoOutgoingSend,
  procEnv = process.env,
) {
  const [edoDoc] = await db
    .select()
    .from(edoDocuments)
    .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDocId)))
    .limit(1);
  if (!edoDoc || edoDoc.direction !== 'out') {
    throw new DomainError(404, 'edo_document_not_found', 'Outgoing EDO document not found');
  }
  if (edoDoc.status !== 'prepared' && edoDoc.status !== 'error') {
    throw new DomainError(409, 'edo_invalid_status', `Cannot send EDO document in status "${edoDoc.status}"`);
  }
  if (!edoDoc.counterpartyId || !edoDoc.fileName) {
    throw new DomainError(422, 'edo_not_prepared', 'Prepare the EDO document before sending');
  }

  const { conn, auth } = await loadEdoAuthContext(db, ctx.workspaceId, edoDoc.connectionId, procEnv);
  const adapter = resolveEdoAdapter(conn.provider, conn.env, procEnv);
  if (!adapter) {
    throw new DomainError(422, 'edo_provider_unavailable', `EDO adapter "${conn.provider}" is not registered yet`);
  }

  const [cpBox] = await db
    .select({ boxId: edoCounterpartyBoxes.boxId })
    .from(edoCounterpartyBoxes)
    .where(
      and(
        eq(edoCounterpartyBoxes.workspaceId, ctx.workspaceId),
        eq(edoCounterpartyBoxes.counterpartyId, edoDoc.counterpartyId),
        eq(edoCounterpartyBoxes.provider, conn.provider),
      ),
    )
    .limit(1);
  if (!cpBox?.boxId) {
    throw new DomainError(422, 'edo_counterparty_no_box', 'Counterparty EDO box is missing');
  }

  const store = requireFileStore();
  const contentBytes = await store.get(edoObjectKey(ctx.workspaceId, edoDoc.id, 'content'));
  if (!contentBytes) {
    throw new DomainError(422, 'edo_content_missing', 'Prepared file bytes are missing; please prepare again');
  }

  const sigBytes = new Uint8Array(Buffer.from(input.signatureBase64, 'base64'));
  await store.put(edoObjectKey(ctx.workspaceId, edoDoc.id, 'signature'), sigBytes, 'application/pkcs7-signature');
  const mchdGuid = input.mchdGuid !== undefined ? input.mchdGuid : conn.mchdDefaultGuid;

  try {
    const sent =
      edoDoc.docType === 'upd'
        ? await adapter.sendFormalUpd(auth, {
            toBoxId: cpBox.boxId,
            fileName: edoDoc.fileName,
            xmlCp1251: contentBytes,
            signatureBase64: input.signatureBase64,
            updFunction: edoDoc.updFunction ?? 'ДОП',
            mchdGuid,
            comment: input.comment,
          })
        : await adapter.sendNonformal(auth, {
            toBoxId: cpBox.boxId,
            fileName: edoDoc.fileName,
            contentBytes,
            signatureBase64: input.signatureBase64,
            docNumber: edoDoc.docNumber ?? undefined,
            docDate: edoDoc.docDate ?? undefined,
            mchdGuid,
            comment: input.comment,
          });

    const now = new Date();
    const [updated] = await db
      .update(edoDocuments)
      .set({
        status: sent.status,
        externalMessageId: sent.externalMessageId,
        externalEntityId: sent.externalEntityId,
        mchdGuid: mchdGuid ?? null,
        lastError: null,
        sentAt: now,
        updatedAt: now,
      })
      .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDoc.id)))
      .returning();

    await db.insert(edoEvents).values({
      workspaceId: ctx.workspaceId,
      edoDocId: edoDoc.id,
      eventType: 'outgoing.sent',
      statusFrom: edoDoc.status,
      statusTo: sent.status,
      actorId: ctx.memberId,
      payload: { externalMessageId: sent.externalMessageId, externalEntityId: sent.externalEntityId, mchdGuid },
    });

    await recordEvent(db, {
      workspaceId: ctx.workspaceId,
      type: 'edo.document_sent',
      entity: 'edo_document',
      actorId: ctx.memberId,
      payload: { edoDocId: edoDoc.id, sourceDocId: edoDoc.sourceDocId, provider: conn.provider, status: sent.status },
    });

    return updated!;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await db
      .update(edoDocuments)
      .set({ status: 'error', lastError: msg.slice(0, 500), updatedAt: new Date() })
      .where(and(eq(edoDocuments.workspaceId, ctx.workspaceId), eq(edoDocuments.id, edoDoc.id)));
    throw err;
  }
}
