/* Схема таблиц модуля ЭДО (задача #1526, docs/architecture/edo.md). */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import {
  EDO_DIRECTIONS, EDO_DOC_TYPES, EDO_DOCUMENT_STATUSES, EDO_ENVS, EDO_PROVIDERS, EDO_ROAMING_STATUSES,
  EDO_SYNC_STATUSES, EDO_SYNC_TRIGGERS, EDO_UPD_FUNCTIONS,
} from '@erp/shared';
import { attachments } from './attachments';
import { createdAt, pk, ts, updatedAt } from './columns';
import { companies } from './crm';
import { documents, organizations } from './documents';
import { members, wsCol } from './people';

export const edoConnections = pgTable('edo_connections', {
  id: pk(),
  workspaceId: wsCol(),
  organizationId: uuid('organization_id').notNull(),
  provider: text('provider', { enum: EDO_PROVIDERS }).notNull(),
  env: text('env', { enum: EDO_ENVS }).notNull().default('sandbox'),
  enabled: boolean('enabled').notNull().default(true),
  boxId: text('box_id'),
  fnsParticipantId: text('fns_participant_id'),
  mchdDefaultGuid: text('mchd_default_guid'),
  loginSecret: text('login_secret'),
  passwordSecret: text('password_secret'),
  apiKeySecret: text('api_key_secret'),
  tokenSecret: text('token_secret'),
  tokenExpiresAt: ts('token_expires_at'),
  syncEnabled: boolean('sync_enabled').notNull().default(true),
  syncIntervalMin: integer('sync_interval_min').notNull().default(5),
  lastEventCursor: text('last_event_cursor'),
  lastSyncAt: ts('last_sync_at'),
  lastError: text('last_error'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('edo_connections_ws_id_uq').on(t.workspaceId, t.id),
  unique('edo_connections_ws_org_provider_uq').on(t.workspaceId, t.organizationId, t.provider),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'edo_connections_org_fk' }).onDelete('cascade'),
  check('edo_connections_provider_chk', sql`${t.provider} in ('diadoc','sbis','edo_lite','fake')`),
  check('edo_connections_env_chk', sql`${t.env} in ('sandbox','production')`),
  check('edo_connections_sync_interval_chk', sql`${t.syncIntervalMin} between 1 and 1440`),
]);

export const edoCounterpartyBoxes = pgTable('edo_counterparty_boxes', {
  id: pk(),
  workspaceId: wsCol(),
  counterpartyId: uuid('counterparty_id').notNull(),
  provider: text('provider', { enum: EDO_PROVIDERS }).notNull(),
  boxId: text('box_id'),
  fnsParticipantId: text('fns_participant_id'),
  roamingStatus: text('roaming_status', { enum: EDO_ROAMING_STATUSES }).notNull().default('not_found'),
  checkedAt: ts('checked_at').notNull().defaultNow(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('edo_counterparty_boxes_ws_id_uq').on(t.workspaceId, t.id),
  unique('edo_counterparty_boxes_ws_cp_provider_uq').on(t.workspaceId, t.counterpartyId, t.provider),
  foreignKey({ columns: [t.workspaceId, t.counterpartyId], foreignColumns: [companies.workspaceId, companies.id], name: 'edo_counterparty_boxes_cp_fk' }).onDelete('cascade'),
  check('edo_counterparty_boxes_provider_chk', sql`${t.provider} in ('diadoc','sbis','edo_lite','fake')`),
  check('edo_counterparty_boxes_roaming_chk', sql`${t.roamingStatus} in ('active','invited','not_found','rejected')`),
]);

export const edoDocuments = pgTable('edo_documents', {
  id: pk(),
  workspaceId: wsCol(),
  connectionId: uuid('connection_id').notNull(),
  organizationId: uuid('organization_id').notNull(),
  counterpartyId: uuid('counterparty_id'),
  sourceDocId: uuid('source_doc_id'),
  direction: text('direction', { enum: EDO_DIRECTIONS }).notNull(),
  docType: text('doc_type', { enum: EDO_DOC_TYPES }).notNull(),
  updFunction: text('upd_function', { enum: EDO_UPD_FUNCTIONS }),
  status: text('status', { enum: EDO_DOCUMENT_STATUSES }).notNull().default('draft'),
  externalMessageId: text('external_message_id'),
  externalEntityId: text('external_entity_id'),
  fileName: text('file_name'),
  docNumber: text('doc_number'),
  docDate: date('doc_date', { mode: 'string' }),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }),
  contentAttachmentId: uuid('content_attachment_id'),
  signatureAttachmentId: uuid('signature_attachment_id'),
  title2AttachmentId: uuid('title2_attachment_id'),
  mchdGuid: text('mchd_guid'),
  rejectionReason: text('rejection_reason'),
  lastError: text('last_error'),
  sentAt: ts('sent_at'),
  signedAt: ts('signed_at'),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('edo_documents_ws_id_uq').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.connectionId], foreignColumns: [edoConnections.workspaceId, edoConnections.id], name: 'edo_documents_conn_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'edo_documents_org_fk' }),
  foreignKey({ columns: [t.workspaceId, t.counterpartyId], foreignColumns: [companies.workspaceId, companies.id], name: 'edo_documents_cp_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.sourceDocId], foreignColumns: [documents.workspaceId, documents.id], name: 'edo_documents_source_doc_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.contentAttachmentId], foreignColumns: [attachments.workspaceId, attachments.id], name: 'edo_documents_content_att_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.signatureAttachmentId], foreignColumns: [attachments.workspaceId, attachments.id], name: 'edo_documents_sig_att_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.title2AttachmentId], foreignColumns: [attachments.workspaceId, attachments.id], name: 'edo_documents_title2_att_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.createdBy], foreignColumns: [members.workspaceId, members.id], name: 'edo_documents_created_by_fk' }).onDelete('set null'),
  uniqueIndex('edo_documents_ext_entity_uq').on(t.workspaceId, t.connectionId, t.externalEntityId).where(sql`${t.externalEntityId} is not null`),
  index('edo_documents_source_idx').on(t.workspaceId, t.sourceDocId).where(sql`${t.sourceDocId} is not null`),
  index('edo_documents_org_dir_status_idx').on(t.workspaceId, t.organizationId, t.direction, t.status),
]);

export const edoEvents = pgTable('edo_events', {
  id: pk(),
  workspaceId: wsCol(),
  edoDocId: uuid('edo_doc_id').notNull(),
  seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity(),
  eventType: text('event_type').notNull(),
  statusFrom: text('status_from', { enum: EDO_DOCUMENT_STATUSES }),
  statusTo: text('status_to', { enum: EDO_DOCUMENT_STATUSES }).notNull(),
  externalEventId: text('external_event_id'),
  actorId: uuid('actor_id'),
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.edoDocId], foreignColumns: [edoDocuments.workspaceId, edoDocuments.id], name: 'edo_events_doc_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.actorId], foreignColumns: [members.workspaceId, members.id], name: 'edo_events_actor_fk' }).onDelete('set null'),
  index('edo_events_doc_seq_idx').on(t.workspaceId, t.edoDocId, t.seq),
]);

export const edoSyncRuns = pgTable('edo_sync_runs', {
  id: pk(),
  workspaceId: wsCol(),
  connectionId: uuid('connection_id').notNull(),
  trigger: text('trigger', { enum: EDO_SYNC_TRIGGERS }).notNull().default('scheduled'),
  status: text('status', { enum: EDO_SYNC_STATUSES }).notNull().default('running'),
  fetchedCount: integer('fetched_count').notNull().default(0),
  updatedCount: integer('updated_count').notNull().default(0),
  errorText: text('error_text'),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.connectionId], foreignColumns: [edoConnections.workspaceId, edoConnections.id], name: 'edo_sync_runs_conn_fk' }).onDelete('cascade'),
  uniqueIndex('edo_sync_runs_running_uq').on(t.workspaceId, t.connectionId).where(sql`${t.status} = 'running'`),
  index('edo_sync_runs_conn_started_idx').on(t.workspaceId, t.connectionId, t.startedAt),
]);
