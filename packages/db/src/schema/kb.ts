/* Раздел «Документы» (Knowledge & Files Hub): папки, документы и чанки для FTS + RAG.
   Таблицы арендатора: workspace_id + RLS + app_can_read_kb_scope. */
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  real,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { KB_INDEX_STATUSES, KB_ITEM_KINDS, KB_VISIBILITIES } from '@erp/shared';
import { archivedAt, createdAt, pk, ts, updatedAt } from './columns';
import { members } from './people';
import { wsCol } from './tenant';

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector';
  },
});

export const kbFolders = pgTable(
  'kb_folders',
  {
    id: pk(),
    workspaceId: wsCol(),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    visibility: text('visibility', { enum: KB_VISIBILITIES }).notNull().default('workspace'),
    departmentIds: uuid('department_ids').array().notNull().default(sql`'{}'::uuid[]`),
    ownerId: uuid('owner_id'),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('kb_folders_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.parentId], foreignColumns: [t.workspaceId, t.id], name: 'kb_folders_parent_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.ownerId], foreignColumns: [members.workspaceId, members.id], name: 'kb_folders_owner_fk' }).onDelete('set null'),
    index('kb_folders_ws_parent_idx').on(t.workspaceId, t.parentId),
    check('kb_folders_visibility_chk', sql`${t.visibility} in ('workspace','departments','private')`),
  ],
);

export const kbItems = pgTable(
  'kb_items',
  {
    id: pk(),
    workspaceId: wsCol(),
    folderId: uuid('folder_id'),
    title: text('title').notNull(),
    kind: text('kind', { enum: KB_ITEM_KINDS }).notNull(),
    description: text('description').notNull().default(''),
    mimeType: text('mime_type').notNull().default(''),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull().default(0),
    s3Key: text('s3_key'),
    version: integer('version').notNull().default(1),
    visibility: text('visibility', { enum: KB_VISIBILITIES }).notNull().default('workspace'),
    departmentIds: uuid('department_ids').array().notNull().default(sql`'{}'::uuid[]`),
    indexStatus: text('index_status', { enum: KB_INDEX_STATUSES }).notNull().default('pending'),
    indexError: text('index_error'),
    indexedAt: ts('indexed_at'),
    plainText: text('plain_text').notNull().default(''),
    searchTsv: tsvector('search_tsv').generatedAlwaysAs(
      sql`setweight(to_tsvector('russian', coalesce(${sql.raw('"title"')}, '')), 'A') || setweight(to_tsvector('english', coalesce(${sql.raw('"title"')}, '')), 'A') || setweight(to_tsvector('russian', coalesce(${sql.raw('"description"')}, '') || ' ' || coalesce(${sql.raw('"plain_text"')}, '')), 'B') || setweight(to_tsvector('english', coalesce(${sql.raw('"description"')}, '') || ' ' || coalesce(${sql.raw('"plain_text"')}, '')), 'B')`,
    ),
    ownerId: uuid('owner_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('kb_items_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.folderId], foreignColumns: [kbFolders.workspaceId, kbFolders.id], name: 'kb_items_folder_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.ownerId], foreignColumns: [members.workspaceId, members.id], name: 'kb_items_owner_fk' }).onDelete('set null'),
    index('kb_items_search_tsv_idx').using('gin', t.searchTsv),
    index('kb_items_ws_folder_idx').on(t.workspaceId, t.folderId),
    index('kb_items_ws_kind_idx').on(t.workspaceId, t.kind),
    check('kb_items_kind_chk', sql`${t.kind} in ('note','pdf','docx','video','file')`),
    check('kb_items_visibility_chk', sql`${t.visibility} in ('workspace','departments','private')`),
    check('kb_items_index_status_chk', sql`${t.indexStatus} in ('pending','ready','failed')`),
  ],
);

export const kbChunks = pgTable(
  'kb_chunks',
  {
    id: pk(),
    workspaceId: wsCol(),
    itemId: uuid('item_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    content: text('content').notNull(),
    searchTsv: tsvector('search_tsv').generatedAlwaysAs(
      sql`to_tsvector('russian', ${sql.raw('"content"')}) || to_tsvector('english', ${sql.raw('"content"')})`,
    ),
    embedding: real('embedding').array(),
    embeddingModel: text('embedding_model'),
    createdAt: createdAt(),
  },
  t => [
    foreignKey({ columns: [t.workspaceId, t.itemId], foreignColumns: [kbItems.workspaceId, kbItems.id], name: 'kb_chunks_item_fk' }).onDelete('cascade'),
    index('kb_chunks_search_tsv_idx').using('gin', t.searchTsv),
    index('kb_chunks_ws_item_idx').on(t.workspaceId, t.itemId, t.chunkIndex),
  ],
);
