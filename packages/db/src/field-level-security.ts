/* Каталог полей должностей, docs/architecture/positions.md. */
import { and, eq, getTableColumns, getTableName, is, isNull } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { customFieldKey, systemFieldKey, type FieldCatalogEntity, type FieldPermission } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import * as schema from './schema';

// Совпадает с ключами конструктора и событий. У остальных сущностей используется имя таблицы.
const entityKeys: Readonly<Record<string, string>> = {
  ad_campaign_expenses: 'ad_expense',
  ad_campaigns: 'ad_campaign',
  bank_accounts: 'bank_account',
  calendar_events: 'calendar_event',
  case_forms: 'case_form',
  cases: 'case',
  cash_flow_items: 'cash_flow_item',
  cash_registers: 'cash_register',
  comments: 'comment',
  companies: 'company',
  contacts: 'contact',
  contracts: 'contract',
  cost_items: 'cost_item',
  crm_activities: 'crm_activity',
  deal_lost_reasons: 'deal_lost_reason',
  deal_pipelines: 'deal_pipeline',
  deal_stages: 'deal_stage',
  deals: 'deal',
  defect_reasons: 'defect_reason',
  document_lines: 'document_line',
  document_states: 'document_state',
  documents: 'document',
  email_messages: 'email',
  lead_forms: 'lead_form',
  lead_sources: 'lead_source',
  lead_statuses: 'lead_status',
  leads: 'lead',
  manufactured_items: 'manufactured_item',
  members: 'member',
  notifications: 'notification',
  organizations: 'organization',
  products: 'product',
  projects: 'project',
  sales_plan_scenarios: 'sales_plan_scenario',
  saved_views: 'saved_view',
  statuses: 'status',
  tasks: 'task',
  teams: 'team',
  time_logs: 'time_log',
  units: 'unit',
  warehouses: 'warehouse',
  work_centers: 'work_center',
  work_order_kinds: 'work_order_kind',
};

// Настройки самого доступа, outbox и хранилище конструктора обслуживают другие сущности.
const infrastructure = new Set([
  'activity', 'api_tokens', 'entities', 'events', 'fields', 'jobs', 'member_positions',
  'memberships', 'position_field_permissions', 'position_product_kinds', 'positions', 'records',
]);
const envelopeFields = new Set(['id', 'workspaceId', 'custom']);

export const systemFieldTables = new Map<string, PgTable>();
for (const value of Object.values(schema) as unknown[]) {
  if (!is(value, PgTable) || !getTableColumns(value).workspaceId) continue;
  const table = getTableName(value);
  if (!infrastructure.has(table)) systemFieldTables.set(entityKeys[table] ?? table, value);
}

export async function listFieldCatalog(db: Db): Promise<FieldCatalogEntity[]> {
  const catalog = new Map<string, FieldCatalogEntity>();
  for (const [key, table] of systemFieldTables) {
    const columns = Object.keys(getTableColumns(table)).filter(name => !envelopeFields.has(name));
    if (columns.length) catalog.set(key, { key, fields: columns.map(name => ({ key: systemFieldKey(key, name), name })) });
  }
  const definitions = await db.select({
    entity: schema.entities.key, entityName: schema.entities.name, kind: schema.entities.kind,
    field: schema.fields.key, label: schema.fields.name, isSystem: schema.fields.isSystem,
  }).from(schema.entities)
    .innerJoin(schema.fields, eq(schema.fields.entityId, schema.entities.id))
    .where(and(isNull(schema.entities.archivedAt), isNull(schema.fields.archivedAt)));
  for (const def of definitions) {
    // Одноимённые пользовательская и системная сущности различаются в каталоге.
    const catalogKey = def.kind === 'custom' ? `custom:${def.entity}` : def.entity;
    const entry = catalog.get(catalogKey) ?? { key: catalogKey, name: def.entityName, fields: [] };
    if (def.isSystem) {
      const field = entry.fields.find(field => field.name === def.field);
      if (field) field.label = def.label;
    } else {
      entry.fields.push({ key: customFieldKey(def.entity, def.field), name: def.field, label: def.label });
    }
    if (entry.fields.length) catalog.set(catalogKey, entry);
  }
  return [...catalog.values()].sort((a, b) => a.key.localeCompare(b.key));
}

export async function replaceFieldPermissions(db: Db, workspaceId: string, positionId: string, permissions: FieldPermission[]) {
  if (!permissions.length) {
    await db.delete(schema.positionFieldPermissions).where(eq(schema.positionFieldPermissions.positionId, positionId));
    return;
  }
  const fields = new Set((await listFieldCatalog(db)).flatMap(entity => entity.fields.map(field => field.key)));
  const keys = new Set<string>();
  for (const p of permissions) {
    if (!fields.has(p.fieldKey) || keys.has(p.fieldKey)) {
      throw new DomainError(422, 'invalid_field_permission', 'Unknown or duplicate field permission');
    }
    keys.add(p.fieldKey);
  }
  await db.delete(schema.positionFieldPermissions).where(eq(schema.positionFieldPermissions.positionId, positionId));
  const restricted = permissions.filter(rule => !rule.canRead || !rule.canWrite);
  if (restricted.length) await db.insert(schema.positionFieldPermissions).values(restricted.map(rule => ({ ...rule, workspaceId, positionId })));
}
