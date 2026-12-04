/* Чистые функции маппинга структур REST API Контур.Диадока (задача #1527). */
import type { EdoDocType, EdoDocumentStatus } from '@erp/shared';
import type { EdoRemoteEvent } from './adapter';

export interface DiadocBoxEvent {
  EventId?: string;
  TimestampTicks?: number;
  MessageId?: string;
  Message?: {
    MessageId?: string;
    FromBoxId?: string;
    ToBoxId?: string;
    Entities?: DiadocEntity[];
  };
  Patch?: {
    MessageId?: string;
    Entities?: DiadocEntity[];
  };
}

export interface DiadocEntity {
  EntityId?: string;
  ParentEntityId?: string;
  EntityType?: string;
  AttachmentType?: string;
  FileName?: string;
  DocumentInfo?: {
    TypeNamedId?: string;
    DocumentNumber?: string;
    DocumentDate?: string;
    CounteragentBoxId?: string;
    TotalSum?: string;
    DocflowStatus?: {
      PrimaryStatus?: {
        Severity?: string;
        StatusText?: string;
      };
    };
    UniversalTransferDocumentMetadata?: {
      Total?: string;
      Buyer?: string;
      Seller?: string;
    };
  };
}

/** Версия формата УПД 5.03 (приказ ФНС № ЕД-7-26/970@) в реестре типов Диадока */
export const DIADOC_UPD_503_VERSION = 'utd970_05_03_01';

export function buildMchdPayload(mchdGuid?: string | null) {
  const clean = mchdGuid?.trim();
  if (!clean) return undefined;
  return { FullId: { RegistrationNumber: clean } };
}

/** Преобразует текстовый/системный статус документооборота Диадока в EdoDocumentStatus */
export function mapDiadocStatus(statusText: string | undefined, direction: 'out' | 'in'): EdoDocumentStatus {
  const s = (statusText ?? '').toLowerCase();
  if (s.includes('аннулирован') || s.includes('revoked')) return 'revoked';
  if (s.includes('отказ') || s.includes('отклонен') || s.includes('rejected')) return 'rejected';
  if (s.includes('уточнен') || s.includes('amendment')) return 'amendment_requested';
  if (s.includes('документооборот завершен') || s.includes('подписан') || s.includes('signed')) return 'signed';
  if (s.includes('требуется подпись') || s.includes('ожидается подпись') || s.includes('awaiting')) {
    return direction === 'in' ? 'awaiting_sign' : 'delivered';
  }
  if (s.includes('доставлен') || s.includes('delivered')) return 'delivered';
  return direction === 'in' ? 'awaiting_sign' : 'sent';
}

export function mapDiadocDocType(typeNamedId?: string, attachmentType?: string): EdoDocType {
  const t = (typeNamedId || attachmentType || '').toLowerCase();
  if (t.includes('universalcorrection') || t.includes('укд')) return 'ukd';
  if (t.includes('universaltransfer') || t.includes('invoice') || t.includes('упд')) return 'upd';
  return 'nonformal';
}

/** Конвертирует .NET TimestampTicks (100 нс от 0001-01-01) в ISO-строку */
export function ticksToIso(ticks?: number): string {
  if (!ticks || !Number.isFinite(ticks)) return new Date().toISOString();
  const epochDiffMs = 62135596800000;
  const ms = Math.floor(ticks / 10_000) - epochDiffMs;
  if (!Number.isFinite(ms) || ms <= 0) return new Date().toISOString();
  return new Date(ms).toISOString();
}

/** Разбирает события GET /V7/GetNewEvents в унифицированный список EdoRemoteEvent */
export function mapDiadocEvents(events: DiadocBoxEvent[], myBoxId: string): EdoRemoteEvent[] {
  const out: EdoRemoteEvent[] = [];
  for (const ev of events) {
    const eventId = ev.EventId ?? '';
    const messageId = ev.MessageId ?? ev.Message?.MessageId ?? ev.Patch?.MessageId ?? '';
    if (!eventId || !messageId) continue;

    const occurredAt = ticksToIso(ev.TimestampTicks);
    const isIncomingMsg = Boolean(ev.Message && ev.Message.ToBoxId === myBoxId && ev.Message.FromBoxId !== myBoxId);
    const entities = ev.Message?.Entities ?? ev.Patch?.Entities ?? [];

    for (const ent of entities) {
      if (ent.EntityType !== 'Attachment' || !ent.EntityId) continue;
      if (!ent.DocumentInfo && !ent.ParentEntityId) continue;

      const direction: 'out' | 'in' = isIncomingMsg ? 'in' : 'out';
      const statusText = ent.DocumentInfo?.DocflowStatus?.PrimaryStatus?.StatusText;
      const entityId = ent.DocumentInfo ? ent.EntityId : (ent.ParentEntityId ?? ent.EntityId);
      const docType = mapDiadocDocType(ent.DocumentInfo?.TypeNamedId, ent.AttachmentType);

      out.push({
        externalEventId: eventId,
        externalMessageId: messageId,
        externalEntityId: entityId,
        direction,
        docType,
        status: mapDiadocStatus(statusText, direction),
        fileName: ent.FileName,
        docNumber: ent.DocumentInfo?.DocumentNumber,
        docDate: ent.DocumentInfo?.DocumentDate,
        totalAmount: ent.DocumentInfo?.TotalSum ?? ent.DocumentInfo?.UniversalTransferDocumentMetadata?.Total,
        occurredAt,
        raw: ent as unknown as Record<string, unknown>,
      });
    }
  }
  return out;
}

/** Извлекает имя файла из заголовка Content-Disposition */
export function parseContentDispositionFileName(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = header.match(/filename\*=UTF-8''([^;\s]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      /* fallback ниже */
    }
  }
  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch?.[1]?.trim() || fallback;
}
