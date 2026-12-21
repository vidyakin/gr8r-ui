/* CRUD-хелперы раздела «Документы» (Knowledge & Files Hub): дерево папок и документов, чанки и поиск. */
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { KbIndexStatus, KbItemKind, KbVisibility } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { kbChunks, kbFolders, kbItems } from './schema';

export type KbFolderRow = typeof kbFolders.$inferSelect;
export type KbItemRow = typeof kbItems.$inferSelect;
export type KbChunkRow = typeof kbChunks.$inferSelect;

export interface KbFolderCreateInput {
  name: string;
  parentId?: string | null | undefined;
  visibility?: KbVisibility | undefined;
  departmentIds?: string[] | undefined;
  ownerId?: string | null | undefined;
  position?: number | undefined;
}

export interface KbFolderUpdateInput {
  name?: string | undefined;
  parentId?: string | null | undefined;
  visibility?: KbVisibility | undefined;
  departmentIds?: string[] | undefined;
  position?: number | undefined;
  archivedAt?: Date | null | undefined;
}

export interface KbItemCreateInput {
  folderId?: string | null | undefined;
  title: string;
  kind: KbItemKind;
  description?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
  s3Key?: string | null | undefined;
  version?: number | undefined;
  visibility?: KbVisibility | undefined;
  departmentIds?: string[] | undefined;
  plainText?: string | undefined;
  indexStatus?: KbIndexStatus | undefined;
  ownerId?: string | null | undefined;
}

export interface KbItemUpdateInput {
  folderId?: string | null | undefined;
  title?: string | undefined;
  description?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
  s3Key?: string | null | undefined;
  version?: number | undefined;
  visibility?: KbVisibility | undefined;
  departmentIds?: string[] | undefined;
  plainText?: string | undefined;
  indexStatus?: KbIndexStatus | undefined;
  indexError?: string | null | undefined;
  indexedAt?: Date | null | undefined;
  archivedAt?: Date | null | undefined;
}

export interface KbChunkInput {
  chunkIndex: number;
  content: string;
  embedding?: number[] | null | undefined;
  embeddingModel?: string | null | undefined;
}

export type KbTreeItemRow = Omit<KbItemRow, 'plainText' | 'searchTsv'>;

export async function listKbTree(db: Db, wsId: string): Promise<{ folders: KbFolderRow[]; items: KbTreeItemRow[] }> {
  const [folders, items] = await Promise.all([
    db
      .select()
      .from(kbFolders)
      .where(and(eq(kbFolders.workspaceId, wsId), isNull(kbFolders.archivedAt)))
      .orderBy(asc(kbFolders.position), asc(kbFolders.name)),
    db
      .select({
        id: kbItems.id,
        workspaceId: kbItems.workspaceId,
        folderId: kbItems.folderId,
        title: kbItems.title,
        kind: kbItems.kind,
        description: kbItems.description,
        mimeType: kbItems.mimeType,
        sizeBytes: kbItems.sizeBytes,
        s3Key: kbItems.s3Key,
        version: kbItems.version,
        visibility: kbItems.visibility,
        departmentIds: kbItems.departmentIds,
        indexStatus: kbItems.indexStatus,
        indexError: kbItems.indexError,
        indexedAt: kbItems.indexedAt,
        ownerId: kbItems.ownerId,
        createdAt: kbItems.createdAt,
        updatedAt: kbItems.updatedAt,
        archivedAt: kbItems.archivedAt,
      })
      .from(kbItems)
      .where(and(eq(kbItems.workspaceId, wsId), isNull(kbItems.archivedAt)))
      .orderBy(desc(kbItems.updatedAt), asc(kbItems.title)),
  ]);
  // Скрываем служебную корневую папку `tenders`, все её подпапки и файлы из общего раздела «Документы»
  const hiddenFolderIds = new Set(folders.filter(f => f.parentId === null && f.name === 'tenders').map(f => f.id));
  if (hiddenFolderIds.size > 0) {
    let added = true;
    while (added) {
      added = false;
      for (const f of folders) {
        if (f.parentId && hiddenFolderIds.has(f.parentId) && !hiddenFolderIds.has(f.id)) {
          hiddenFolderIds.add(f.id);
          added = true;
        }
      }
    }
    return {
      folders: folders.filter(f => !hiddenFolderIds.has(f.id)),
      items: items.filter(i => !i.folderId || !hiddenFolderIds.has(i.folderId)),
    };
  }
  return { folders, items };
}

export async function createKbFolder(db: Db, wsId: string, input: KbFolderCreateInput): Promise<KbFolderRow> {
  const [row] = await db
    .insert(kbFolders)
    .values({
      workspaceId: wsId,
      name: input.name,
      parentId: input.parentId ?? null,
      visibility: input.visibility ?? 'workspace',
      departmentIds: input.departmentIds ?? [],
      ownerId: input.ownerId ?? null,
      position: input.position ?? 0,
    })
    .returning();
  return row!;
}

export async function updateKbFolder(db: Db, wsId: string, folderId: string, input: KbFolderUpdateInput): Promise<KbFolderRow> {
  if (input.parentId === folderId) {
    throw new DomainError(422, 'kb_folder_cycle', 'A folder cannot be its own parent');
  }
  const set: Partial<typeof kbFolders.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) set.name = input.name;
  if (input.parentId !== undefined) set.parentId = input.parentId;
  if (input.visibility !== undefined) set.visibility = input.visibility;
  if (input.departmentIds !== undefined) set.departmentIds = input.departmentIds;
  if (input.position !== undefined) set.position = input.position;
  if (input.archivedAt !== undefined) set.archivedAt = input.archivedAt;

  const [row] = await db
    .update(kbFolders)
    .set(set)
    .where(and(eq(kbFolders.workspaceId, wsId), eq(kbFolders.id, folderId)))
    .returning();
  if (!row) throw new DomainError(404, 'not_found', 'Folder not found');
  return row;
}

export async function deleteKbFolder(db: Db, wsId: string, folderId: string): Promise<void> {
  const [row] = await db
    .delete(kbFolders)
    .where(and(eq(kbFolders.workspaceId, wsId), eq(kbFolders.id, folderId)))
    .returning({ id: kbFolders.id });
  if (!row) throw new DomainError(404, 'not_found', 'Folder not found');
}

export async function getKbItem(db: Db, wsId: string, itemId: string, lock = false): Promise<KbItemRow | null> {
  const query = db
    .select()
    .from(kbItems)
    .where(and(eq(kbItems.workspaceId, wsId), eq(kbItems.id, itemId)))
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  return row ?? null;
}

export async function createKbItem(db: Db, wsId: string, input: KbItemCreateInput): Promise<KbItemRow> {
  const [row] = await db
    .insert(kbItems)
    .values({
      workspaceId: wsId,
      folderId: input.folderId ?? null,
      title: input.title,
      kind: input.kind,
      description: input.description ?? '',
      mimeType: input.mimeType ?? '',
      sizeBytes: input.sizeBytes ?? 0,
      s3Key: input.s3Key ?? null,
      version: input.version ?? 1,
      visibility: input.visibility ?? 'workspace',
      departmentIds: input.departmentIds ?? [],
      plainText: input.plainText ?? '',
      indexStatus: input.indexStatus ?? 'pending',
      ownerId: input.ownerId ?? null,
    })
    .returning();
  return row!;
}

export async function updateKbItem(db: Db, wsId: string, itemId: string, input: KbItemUpdateInput): Promise<KbItemRow> {
  const set: Partial<typeof kbItems.$inferInsert> = { updatedAt: new Date() };
  if (input.folderId !== undefined) set.folderId = input.folderId;
  if (input.title !== undefined) set.title = input.title;
  if (input.description !== undefined) set.description = input.description;
  if (input.mimeType !== undefined) set.mimeType = input.mimeType;
  if (input.sizeBytes !== undefined) set.sizeBytes = input.sizeBytes;
  if (input.s3Key !== undefined) set.s3Key = input.s3Key;
  if (input.version !== undefined) set.version = input.version;
  if (input.visibility !== undefined) set.visibility = input.visibility;
  if (input.departmentIds !== undefined) set.departmentIds = input.departmentIds;
  if (input.plainText !== undefined) set.plainText = input.plainText;
  if (input.indexStatus !== undefined) set.indexStatus = input.indexStatus;
  if (input.indexError !== undefined) set.indexError = input.indexError;
  if (input.indexedAt !== undefined) set.indexedAt = input.indexedAt;
  if (input.archivedAt !== undefined) set.archivedAt = input.archivedAt;

  const [row] = await db
    .update(kbItems)
    .set(set)
    .where(and(eq(kbItems.workspaceId, wsId), eq(kbItems.id, itemId)))
    .returning();
  if (!row) throw new DomainError(404, 'not_found', 'Document not found');
  return row;
}

export async function deleteKbItem(db: Db, wsId: string, itemId: string): Promise<void> {
  const [row] = await db
    .delete(kbItems)
    .where(and(eq(kbItems.workspaceId, wsId), eq(kbItems.id, itemId)))
    .returning({ id: kbItems.id });
  if (!row) throw new DomainError(404, 'not_found', 'Document not found');
}

export async function replaceKbChunks(
  db: Db,
  wsId: string,
  itemId: string,
  chunks: readonly KbChunkInput[],
  opts?: { plainText?: string | undefined; indexStatus?: KbIndexStatus | undefined },
): Promise<void> {
  await db.delete(kbChunks).where(and(eq(kbChunks.workspaceId, wsId), eq(kbChunks.itemId, itemId)));
  const BATCH_SIZE = 200;
  for (let i = 0; i < chunks.length; i += BATCH_SIZE) {
    const batch = chunks.slice(i, i + BATCH_SIZE);
    await db.insert(kbChunks).values(
      batch.map(c => ({
        workspaceId: wsId,
        itemId,
        chunkIndex: c.chunkIndex,
        content: c.content,
        embedding: c.embedding ?? null,
        embeddingModel: c.embeddingModel ?? null,
      })),
    );
  }
  const plainText = opts?.plainText ?? chunks.map(c => c.content).join('\n\n');
  await db
    .update(kbItems)
    .set({
      plainText,
      indexStatus: opts?.indexStatus ?? 'ready',
      indexError: null,
      indexedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(and(eq(kbItems.workspaceId, wsId), eq(kbItems.id, itemId)));
}

export * from './kb-search';
