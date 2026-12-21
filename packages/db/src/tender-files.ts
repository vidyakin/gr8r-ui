/* Файлы тендера поверх модуля «Документы» (kb_folders / kb_items): служебная папка `tenders/<номер>`,
   скрытая из общего дерева документов. */
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from './client';
import { DomainError } from './errors';
import { createKbFolder, type KbTreeItemRow } from './kb';
import { kbFolders, kbItems, tenders } from './schema';
import type { TenderCtx } from './tenders';

export const TENDERS_KB_ROOT = 'tenders';

async function findRootFolder(db: Db, workspaceId: string) {
  const [root] = await db
    .select()
    .from(kbFolders)
    .where(and(eq(kbFolders.workspaceId, workspaceId), isNull(kbFolders.parentId), eq(kbFolders.name, TENDERS_KB_ROOT), isNull(kbFolders.archivedAt)))
    .limit(1);
  return root ?? null;
}

async function findTenderFolder(db: Db, workspaceId: string, rootId: string, folderName: string) {
  const [folder] = await db
    .select()
    .from(kbFolders)
    .where(and(eq(kbFolders.workspaceId, workspaceId), eq(kbFolders.parentId, rootId), eq(kbFolders.name, folderName), isNull(kbFolders.archivedAt)))
    .limit(1);
  return folder ?? null;
}

export async function ensureTenderFilesFolder(db: Db, ctx: TenderCtx, tenderId: string): Promise<{ folderId: string }> {
  const [tender] = await db.select({ id: tenders.id, number: tenders.number }).from(tenders).where(eq(tenders.id, tenderId)).limit(1);
  if (!tender) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  let root = await findRootFolder(db, ctx.workspaceId);
  if (!root) {
    root = await createKbFolder(db, ctx.workspaceId, { name: TENDERS_KB_ROOT, parentId: null, visibility: 'workspace', ownerId: ctx.memberId });
  }
  let sub = await findTenderFolder(db, ctx.workspaceId, root.id, tender.number);
  if (!sub) {
    sub = await createKbFolder(db, ctx.workspaceId, { name: tender.number, parentId: root.id, visibility: 'workspace', ownerId: ctx.memberId });
  }
  return { folderId: sub.id };
}

export async function listTenderFiles(db: Db, workspaceId: string, tenderId: string): Promise<{ folderId: string | null; items: KbTreeItemRow[] }> {
  const [tender] = await db.select({ id: tenders.id, number: tenders.number }).from(tenders).where(eq(tenders.id, tenderId)).limit(1);
  if (!tender) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  const root = await findRootFolder(db, workspaceId);
  if (!root) return { folderId: null, items: [] };
  const sub = await findTenderFolder(db, workspaceId, root.id, tender.number);
  if (!sub) return { folderId: null, items: [] };
  const items = await db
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
    .where(and(eq(kbItems.workspaceId, workspaceId), eq(kbItems.folderId, sub.id), isNull(kbItems.archivedAt)))
    .orderBy(desc(kbItems.createdAt), asc(kbItems.title));
  return { folderId: sub.id, items };
}
