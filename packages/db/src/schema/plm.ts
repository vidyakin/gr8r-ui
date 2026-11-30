/* Соответствия внешних объектов PLM и буфер входящих пакетов. */
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, unique, uuid } from 'drizzle-orm/pg-core';
import { createdAt, pk, ts, updatedAt } from './columns';
import { wsCol } from './tenant';

export const plmLinks = pgTable(
  'plm_links',
  {
    id: pk(),
    workspaceId: wsCol(),
    source: text('source').notNull(),
    externalId: text('external_id').notNull(),
    externalRevision: text('external_revision').notNull().default(''),
    entityType: text('entity_type').notNull(),
    /** Полиморфная ссылка: существование и принадлежность воркспейсу проверяет сервис */
    entityId: uuid('entity_id').notNull(),
    matchedBy: text('matched_by', { enum: ['manual', 'auto'] }).notNull().default('manual'),
    matchedRule: text('matched_rule'),
    externalName: text('external_name').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('plm_links_ws_id_uq').on(t.workspaceId, t.id),
    unique('plm_links_external_uq').on(t.workspaceId, t.source, t.externalId, t.externalRevision, t.entityType),
    index('plm_links_entity_idx').on(t.workspaceId, t.entityType, t.entityId),
    check('plm_links_matched_by_chk', sql`${t.matchedBy} in ('manual','auto')`),
  ],
);

export const plmBatches = pgTable(
  'plm_batches',
  {
    id: pk(),
    workspaceId: wsCol(),
    source: text('source').notNull(),
    status: text('status', { enum: ['pending', 'applied', 'rejected', 'error'] }).notNull().default('pending'),
    filename: text('filename'),
    externalBatchId: text('external_batch_id'),
    ecnNumber: text('ecn_number'),
    payloadJson: jsonb('payload_json').notNull(),
    diffJson: jsonb('diff_json'),
    mappingsJson: jsonb('mappings_json'),
    summaryJson: jsonb('summary_json'),
    errorMessage: text('error_message'),
    createdBy: uuid('created_by'),
    appliedBy: uuid('applied_by'),
    appliedAt: ts('applied_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('plm_batches_ws_id_uq').on(t.workspaceId, t.id),
    index('plm_batches_status_idx').on(t.workspaceId, t.status, t.createdAt),
    index('plm_batches_external_idx').on(t.workspaceId, t.source, t.externalBatchId),
    check('plm_batches_status_chk', sql`${t.status} in ('pending','applied','rejected','error')`),
  ],
);
