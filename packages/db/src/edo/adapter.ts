/* Единый интерфейс адаптера операторов ЭДО и реестр провайдеров (задача #1526). */
import type { EdoDocType, EdoDocumentStatus, EdoEnv, EdoProvider, EdoRoamingStatus, EdoUpdFunction } from '@erp/shared';

export interface EdoAuthContext {
  connectionId: string;
  provider: EdoProvider;
  env: EdoEnv;
  boxId: string | null;
  fnsParticipantId: string | null;
  login?: string | null;
  password?: string | null;
  apiKey?: string | null;
  token?: string | null;
  developerKey?: string | null;
  /** Коллбек сохранения обновлённого токена сессии в workspace_secrets */
  onTokenRefresh?: (token: string, expiresAt: Date) => Promise<void>;
}

export interface EdoOrgBox {
  boxId: string;
  fnsParticipantId: string;
  title: string;
  inn: string;
  kpp?: string;
}

export interface EdoCounterpartyBoxResult {
  found: boolean;
  boxId: string | null;
  fnsParticipantId: string | null;
  roamingStatus: EdoRoamingStatus;
}

export interface SendFormalUpdRequest {
  toBoxId: string;
  fileName: string;
  xmlCp1251: Uint8Array;
  signatureBase64: string;
  updFunction: EdoUpdFunction;
  mchdGuid?: string | null;
  comment?: string;
}

export interface SendNonformalRequest {
  toBoxId: string;
  fileName: string;
  contentBytes: Uint8Array;
  signatureBase64: string;
  docNumber?: string;
  docDate?: string;
  mchdGuid?: string | null;
  comment?: string;
}

export interface EdoSendResult {
  externalMessageId: string;
  externalEntityId: string;
  status: EdoDocumentStatus;
}

export interface EdoRemoteEvent {
  externalEventId: string;
  externalMessageId: string;
  externalEntityId: string;
  direction: 'out' | 'in';
  docType: EdoDocType;
  status: EdoDocumentStatus;
  fileName?: string;
  docNumber?: string;
  docDate?: string;
  totalAmount?: string;
  counterpartyInn?: string;
  counterpartyKpp?: string;
  rejectionReason?: string;
  occurredAt: string;
  raw?: Record<string, unknown>;
}

export interface SendBuyerTitleRequest {
  messageId: string;
  entityId: string;
  title2XmlCp1251: Uint8Array;
  signatureBase64: string;
  mchdGuid?: string | null;
}

export interface RejectEdoRequest {
  messageId: string;
  entityId: string;
  reason: string;
  signatureBase64?: string;
}

export interface AmendmentEdoRequest {
  messageId: string;
  entityId: string;
  reason: string;
  signatureBase64?: string;
}

export interface EdoAdapter {
  readonly provider: EdoProvider;
  testConnection(ctx: EdoAuthContext): Promise<{ ok: boolean; boxes: EdoOrgBox[]; error?: string }>;
  findCounterpartyBox(ctx: EdoAuthContext, inn: string, kpp?: string): Promise<EdoCounterpartyBoxResult>;
  sendFormalUpd(ctx: EdoAuthContext, req: SendFormalUpdRequest): Promise<EdoSendResult>;
  sendNonformal(ctx: EdoAuthContext, req: SendNonformalRequest): Promise<EdoSendResult>;
  pollEvents(ctx: EdoAuthContext, cursor: string | null): Promise<{ events: EdoRemoteEvent[]; nextCursor: string | null }>;
  downloadContent(ctx: EdoAuthContext, messageId: string, entityId: string): Promise<{ bytes: Uint8Array; fileName: string }>;
  sendBuyerTitle(ctx: EdoAuthContext, req: SendBuyerTitleRequest): Promise<void>;
  rejectDocument(ctx: EdoAuthContext, req: RejectEdoRequest): Promise<void>;
  requestAmendment(ctx: EdoAuthContext, req: AmendmentEdoRequest): Promise<void>;
}
