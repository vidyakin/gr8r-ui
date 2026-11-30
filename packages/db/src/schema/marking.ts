import { sql } from 'drizzle-orm';
import { bigint, check, foreignKey, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import {
  MARKING_CODE_STATUSES, MARKING_DOCUMENT_STATUSES, MARKING_DOCUMENT_TYPES, MARKING_ENVS, MARKING_GROUP_IDS, MARKING_KINDS, MARKING_ORDER_STATUSES,
  MARKING_SERIAL_METHODS, MARKING_SYNC_STATUSES, MARKING_SYNC_TRIGGERS,
} from '@erp/shared';
import { products } from './catalog';
import { createdAt, pk, ts, updatedAt } from './columns';
import { documentLines, documents, organizations, stockBatches } from './documents';
import { members, wsCol } from './people';

export const markingSettings = pgTable('marking_settings', {
  id: pk(),
  workspaceId: wsCol(),
  organizationId: uuid('organization_id').notNull(),
  enabledGroups: text('enabled_groups', { enum: MARKING_GROUP_IDS }).array().notNull().default(sql`'{}'`),
  env: text('env', { enum: MARKING_ENVS }).notNull().default('sandbox'),
  orderReservePct: integer('order_reserve_pct').notNull().default(5),
  syncHour: integer('sync_hour').notNull().default(3),
  omsIdSecret: text('oms_id_secret'),
  omsConnectionSecret: text('oms_connection_secret'),
  omsTokenSecret: text('oms_token_secret'),
  apiKeySecret: text('api_key_secret'),
  trueTokenSecret: text('true_token_secret'),
  trueTokenExpiresAt: ts('true_token_expires_at'),
  lastSyncAt: ts('last_sync_at'),
  lastSyncSummary: jsonb('last_sync_summary').$type<Record<string, unknown>>(),
  lastError: text('last_error'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('marking_settings_ws_org_uq').on(t.workspaceId, t.organizationId),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'marking_settings_org_fk' }).onDelete('cascade'),
  check('marking_settings_env_chk', sql`${t.env} in ('sandbox','prod')`),
  check('marking_settings_reserve_chk', sql`${t.orderReservePct} between 0 and 100`),
  check('marking_settings_hour_chk', sql`${t.syncHour} between 0 and 23`),
]);

/** Заказ кодов маркировки (п. 7 плана): документ, по которому СУЗ выдаёт коды. Количество — в штуках кодов;
    received_count — сколько кодов уже забрали в реестр (блоки приходят по частям). */
export const markingOrders = pgTable('marking_orders', {
  id: pk(),
  workspaceId: wsCol(),
  organizationId: uuid('organization_id').notNull(),
  productId: uuid('product_id').notNull(),
  markingGroup: text('marking_group', { enum: MARKING_GROUP_IDS }).notNull(),
  gtin: text('gtin').notNull(),
  quantity: integer('quantity').notNull(),
  serialMethod: text('serial_method', { enum: MARKING_SERIAL_METHODS }).notNull().default('operator'),
  /** Заказ на производство, на основании которого заказаны коды (выпуск плюс запас) */
  productionOrderId: uuid('production_order_id'),
  /** Идентификатор заказа в СУЗ (присваивает ЦРПТ при создании) */
  externalOrderId: text('external_order_id'),
  /** Статус обработки в СУЗ (как его называет СУЗ) */
  bufferStatus: text('buffer_status'),
  status: text('status', { enum: MARKING_ORDER_STATUSES }).notNull().default('draft'),
  receivedCount: integer('received_count').notNull().default(0),
  errorMessage: text('error_message'),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('marking_orders_ws_id_uq').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'marking_orders_org_fk' }),
  foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'marking_orders_product_fk' }),
  foreignKey({ columns: [t.workspaceId, t.productionOrderId], foreignColumns: [documents.workspaceId, documents.id], name: 'marking_orders_production_order_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.createdBy], foreignColumns: [members.workspaceId, members.id], name: 'marking_orders_created_by_fk' }).onDelete('set null'),
  check('marking_orders_status_chk', sql`${t.status} in ('draft','sent','polling','received','failed','cancelled')`),
  check('marking_orders_serial_method_chk', sql`${t.serialMethod} in ('operator')`),
  check('marking_orders_quantity_chk', sql`${t.quantity} > 0 and ${t.receivedCount} >= 0 and ${t.receivedCount} <= ${t.quantity}`),
  // один заказ СУЗ — одна строка: повторная отправка не создаёт второй документ
  uniqueIndex('marking_orders_external_uq').on(t.workspaceId, t.externalOrderId).where(sql`${t.externalOrderId} is not null`),
  index('marking_orders_org_status_idx').on(t.workspaceId, t.organizationId, t.status),
  index('marking_orders_product_idx').on(t.workspaceId, t.productId),
]);

export const markingCodes = pgTable('marking_codes', {
  id: pk(),
  workspaceId: wsCol(),
  organizationId: uuid('organization_id').notNull(),
  productId: uuid('product_id').notNull(),
  gtin: text('gtin').notNull(),
  fullCode: text('full_code').notNull(),
  shortCode: text('short_code').notNull(),
  markingGroup: text('marking_group', { enum: MARKING_GROUP_IDS }).notNull(),
  markingKind: text('marking_kind', { enum: MARKING_KINDS }).notNull().default('unit'),
  orderId: uuid('order_id'),
  batchId: uuid('batch_id'),
  productionDocId: uuid('production_doc_id'),
  productionLineId: uuid('production_line_id'),
  /** Реализация, в УПД которой уходит код (задача 1382, п. 12 плана): подбор — как серийных номеров */
  shipmentDocId: uuid('shipment_doc_id'),
  shipmentLineId: uuid('shipment_line_id'),
  status: text('status', { enum: MARKING_CODE_STATUSES }).notNull().default('received'),
  ownerInn: text('owner_inn'),
  ownerChangedAt: ts('owner_changed_at'),
  retiredAt: ts('retired_at'),
  retireReason: text('retire_reason'),
  /** Списание, по которому код выводится из оборота (п. 10 плана, задача 1381): привязка до отправки в ЧЗ,
      откатывается отменой проведения. Составной внешний ключ — миграция 0174 */
  retireDocId: uuid('retire_doc_id'),
  lastCheckedAt: ts('last_checked_at'),
  lastError: text('last_error'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('marking_codes_ws_id_uq').on(t.workspaceId, t.id),
  unique('marking_codes_ws_short_code_uq').on(t.workspaceId, t.shortCode),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'marking_codes_org_fk' }),
  foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'marking_codes_product_fk' }),
  foreignKey({ columns: [t.workspaceId, t.orderId], foreignColumns: [markingOrders.workspaceId, markingOrders.id], name: 'marking_codes_order_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.batchId], foreignColumns: [stockBatches.workspaceId, stockBatches.id], name: 'marking_codes_batch_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.productionDocId], foreignColumns: [documents.workspaceId, documents.id], name: 'marking_codes_production_doc_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.productionLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'marking_codes_production_line_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.retireDocId], foreignColumns: [documents.workspaceId, documents.id], name: 'marking_codes_retire_doc_fk' }).onDelete('set null'),
  // ON DELETE SET NULL гасит только ссылку (workspace_id остаётся): см. packages/db/test/fk-set-null.test.ts
  foreignKey({ columns: [t.workspaceId, t.shipmentDocId], foreignColumns: [documents.workspaceId, documents.id], name: 'marking_codes_shipment_doc_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.shipmentLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'marking_codes_shipment_line_fk' }).onDelete('set null'),
  check('marking_codes_kind_chk', sql`${t.markingKind} in ('unit','set')`),
  check('marking_codes_status_chk', sql`${t.status} in ('received','printed','applied','introduced','transferred','retired','rejected')`),
  index('marking_codes_group_status_idx').on(t.workspaceId, t.organizationId, t.markingGroup, t.status),
  index('marking_codes_product_idx').on(t.workspaceId, t.productId),
  index('marking_codes_batch_idx').on(t.workspaceId, t.batchId),
  // Коды строки выпуска: блок маркировки в документе и отчёт «Не введено в оборот» (задача 1379)
  index('marking_codes_production_idx').on(t.workspaceId, t.productionDocId),
  index('marking_codes_retire_doc_idx').on(t.workspaceId, t.retireDocId),
  index('marking_codes_shipment_idx').on(t.workspaceId, t.shipmentDocId),
]);

export const markingEvents = pgTable('marking_events', {
  id: pk(),
  workspaceId: wsCol(),
  codeId: uuid('code_id').notNull(),
  seq: bigint('seq', { mode: 'bigint' }).generatedAlwaysAsIdentity().notNull(),
  eventType: text('event_type').notNull(),
  fromStatus: text('from_status', { enum: MARKING_CODE_STATUSES }),
  toStatus: text('to_status', { enum: MARKING_CODE_STATUSES }).notNull(),
  documentId: uuid('document_id'),
  actorId: uuid('actor_id'),
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  createdAt: createdAt(),
}, t => [
  foreignKey({ columns: [t.workspaceId, t.codeId], foreignColumns: [markingCodes.workspaceId, markingCodes.id], name: 'marking_events_code_fk' }).onDelete('cascade'),
  foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'marking_events_document_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.actorId], foreignColumns: [members.workspaceId, members.id], name: 'marking_events_actor_fk' }).onDelete('set null'),
  index('marking_events_code_seq_idx').on(t.workspaceId, t.codeId, t.seq),
  index('marking_events_document_idx').on(t.workspaceId, t.documentId),
]);

export const markingDocuments = pgTable('marking_documents', {
  id: pk(),
  workspaceId: wsCol(),
  organizationId: uuid('organization_id').notNull(),
  docType: text('doc_type', { enum: MARKING_DOCUMENT_TYPES }).notNull(),
  markingGroup: text('marking_group', { enum: MARKING_GROUP_IDS }).notNull(),
  sourceDocId: uuid('source_doc_id'),
  externalDocId: text('external_doc_id'),
  status: text('status', { enum: MARKING_DOCUMENT_STATUSES }).notNull().default('draft'),
  payload: jsonb('payload').$type<Record<string, unknown>>(),
  signatureHash: text('signature_hash'),
  errorMessage: text('error_message'),
  codesCount: integer('codes_count').notNull().default(0),
  createdBy: uuid('created_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, t => [
  unique('marking_documents_ws_id_uq').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'marking_documents_org_fk' }),
  foreignKey({ columns: [t.workspaceId, t.sourceDocId], foreignColumns: [documents.workspaceId, documents.id], name: 'marking_documents_source_doc_fk' }).onDelete('set null'),
  foreignKey({ columns: [t.workspaceId, t.createdBy], foreignColumns: [members.workspaceId, members.id], name: 'marking_documents_created_by_fk' }).onDelete('set null'),
  check('marking_documents_type_chk', sql`${t.docType} in ('utilisation','introduce','retire')`),
  check('marking_documents_status_chk', sql`${t.status} in ('draft','sent','processing','accepted','rejected')`),
  index('marking_documents_source_idx').on(t.workspaceId, t.sourceDocId),
  // Один документ вывода из оборота на списание и товарную группу: ЧЗ принимает документы отдельно по каждой группе,
  // а повторная подготовка того же списания обновляет ту же строку (миграция 0174)
  uniqueIndex('marking_documents_source_group_uq').on(t.workspaceId, t.sourceDocId, t.docType, t.markingGroup).where(sql`${t.sourceDocId} is not null`),
]);

/** Журнал ночной (и ручной) синхронизации статусов кодов с ГИС МТ (задача 1380, plan п. 11).
    Строка создаётся в статусе `running`, а затем закрывается итогом: истёк токен, ошибка или успех со счётчиками. */
export const markingSyncRuns = pgTable('marking_sync_runs', {
  id: pk(),
  workspaceId: wsCol(),
  organizationId: uuid('organization_id').notNull(),
  trigger: text('trigger', { enum: MARKING_SYNC_TRIGGERS }).notNull(),
  status: text('status', { enum: MARKING_SYNC_STATUSES }).notNull().default('running'),
  /** Сколько кодов спросили у ЧЗ */
  checkedCount: integer('checked_count').notNull().default(0),
  /** Сколько кодов сменило статус: передано покупателю или выбыло из оборота */
  updatedCount: integer('updated_count').notNull().default(0),
  transferredCount: integer('transferred_count').notNull().default(0),
  retiredCount: integer('retired_count').notNull().default(0),
  errorMessage: text('error_message'),
  startedAt: ts('started_at').notNull().defaultNow(),
  finishedAt: ts('finished_at'),
}, t => [
  unique('marking_sync_runs_ws_id_uq').on(t.workspaceId, t.id),
  foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'marking_sync_runs_org_fk' }).onDelete('cascade'),
  check('marking_sync_runs_trigger_chk', sql`${t.trigger} in ('nightly','manual')`),
  check('marking_sync_runs_status_chk', sql`${t.status} in ('running','ok','token_expired','error')`),
  // Один незакрытый проход на организацию: второй запрос (или второй воркер) не начнёт синхронизацию параллельно
  uniqueIndex('marking_sync_runs_running_uq').on(t.workspaceId, t.organizationId).where(sql`${t.status} = 'running'`),
  index('marking_sync_runs_org_started_idx').on(t.workspaceId, t.organizationId, t.startedAt),
]);
