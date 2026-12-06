import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { LabelTemplateConfig, LabelTemplateKind } from '@erp/shared';
import { workspaces } from './core';

export const labelTemplates = pgTable('label_templates', {
  id: uuid('id').primaryKey().defaultRandom(),
  workspaceId: uuid('workspace_id').notNull().references(() => workspaces.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<LabelTemplateKind>().notNull(),
  name: text('name').notNull(),
  isDefault: boolean('is_default').notNull().default(false),
  config: jsonb('config').$type<LabelTemplateConfig>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  index('label_templates_ws_kind_idx').on(t.workspaceId, t.kind),
]);

export type LabelTemplateRow = typeof labelTemplates.$inferSelect;
