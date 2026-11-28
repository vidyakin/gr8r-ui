/* REST API раздела «Документы» (Knowledge & Files Hub): дерево папок/документов, S3-загрузка, Range-стриминг, FTS-поиск и RAG. */
import { zValidator } from '@hono/zod-validator';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  createKbFolder,
  createKbItem,
  deleteKbFolder,
  deleteKbItem,
  getFileStore,
  getKbItem,
  isUuid,
  jobs,
  kbObjectKey,
  listKbTree,
  members,
  memberships,
  recordEvent,
  searchKbFts,
  storageSettings,
  updateKbFolder,
  updateKbItem,
  withContext,
  workspaces,
  type Db,
} from '@erp/db';
import {
  idParam,
  kbFolderCreateBody,
  kbFolderPatchBody,
  kbItemKindSchema,
  kbRagAskBody,
  kbSearchQuerySchema,
  kbVisibilitySchema,
  type KbItemKind,
  type KbVisibility,
} from '@erp/shared';
import { validationHook } from '../crud';
import { AppError, badRequest, forbidden, notFound } from '../errors';
import { askKbRag } from '../kb-rag';
import { requireRole, requireSession, workspaceAccessError } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');

const noteCreateBody = z.object({
  folderId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(300),
  kind: kbItemKindSchema.optional().default('note'),
  description: z.string().max(5000).optional(),
  contentJson: z.unknown().optional(),
  content: z.unknown().optional(),
  plainText: z.string().max(500_000).optional(),
  visibility: kbVisibilitySchema.optional(),
  departmentIds: z.array(z.string().uuid()).max(100).optional(),
});

const itemPatchBody = z.object({
  folderId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(5000).optional(),
  contentJson: z.unknown().optional(),
  content: z.unknown().optional(),
  plainText: z.string().max(500_000).optional(),
  visibility: kbVisibilitySchema.optional(),
  departmentIds: z.array(z.string().uuid()).max(100).optional(),
  archived: z.boolean().optional(),
});

const ragHistoryItem = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().trim().min(1).max(4000),
});

const ragAskExtendedBody = kbRagAskBody.extend({
  history: z.array(ragHistoryItem).max(20).optional(),
});

const ragAskQuerySchema = z.object({
  question: z.string().trim().min(1).max(2000),
  folderId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
});

const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv', 'avi', 'm4v']);

function detectKind(filename: string, mime: string): KbItemKind {
  const m = mime.toLowerCase();
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (m === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || ext === 'docx') return 'docx';
  if (m.startsWith('video/') || VIDEO_EXTS.has(ext)) return 'video';
  return 'file';
}

function disposition(name: string, inline: boolean): string {
  const safe = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

function parseRangeHeader(header: string, totalSize: number): { start: number; end: number } | 'invalid' | 'unsatisfiable' {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return 'invalid';
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'invalid';
  if (totalSize <= 0) return 'unsatisfiable';

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : totalSize - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || start > end) {
      return 'unsatisfiable';
    }
    end = Math.min(end, totalSize - 1);
  }
  return { start, end };
}

function parseDepartmentIds(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let arr: unknown;
  if (trimmed.startsWith('[')) {
    try {
      arr = JSON.parse(trimmed);
    } catch {
      throw badRequest('bad_request', 'Invalid departmentIds JSON');
    }
  } else {
    arr = trimmed.split(',').map(s => s.trim()).filter(Boolean);
  }
  const parsed = z.array(z.string().uuid()).max(100).safeParse(arr);
  if (!parsed.success) throw badRequest('bad_request', 'departmentIds must be an array of UUIDs');
  return parsed.data;
}

async function resolveWorkspaceBucketPrefix(db: Db, workspaceId: string): Promise<string> {
  const [ws] = await db.select({ slug: workspaces.slug }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const clean = ws?.slug?.trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return clean || workspaceId;
}

/** Отдача файла с Range-стримингом: короткая транзакция БД закрывается до чтения S3, чтобы пул не ждал скачивания. */
export const kbFileRoutes = new Hono<AppEnv>().get('/items/:id/file', requireSession, zValidator('param', idParam, validationHook), async c => {
  const { id } = c.req.valid('param');
  const rawWs = c.req.header('x-workspace-id') || c.req.query('workspace');
  if (!rawWs) throw new AppError(400, 'workspace_required', 'X-Workspace-Id header or workspace query is required');
  if (!isUuid(rawWs)) throw new AppError(400, 'workspace_invalid', 'Workspace id is not a valid UUID');
  const wsId = rawWs.toLowerCase();

  const user = c.get('user');
  const apiToken = c.get('apiToken');
  if (apiToken) {
    if (wsId !== apiToken.workspaceId) throw new AppError(403, 'token_forbidden', 'The token does not belong to this workspace');
    if (apiToken.sections && !apiToken.sections.includes('projects')) {
      throw new AppError(403, 'token_section_forbidden', 'The access token is not allowed to use "/kb"', { sections: ['projects'] });
    }
  }

  let blocked: AppError | null = null;
  const item = await withContext(
    c.get('sql'),
    { userId: user.id, workspaceId: wsId, apiTokenId: apiToken?.id },
    async db => {
      const cache = c.get('accessCache');
      let me = cache.membership(wsId, user.id);
      if (!me) {
        const [ms] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.workspaceId, wsId), eq(memberships.userId, user.id))).limit(1);
        if (!ms) throw forbidden('You are not a member of this workspace');
        const [row] = await db.select({ id: members.id, status: members.status }).from(members).where(and(eq(members.workspaceId, wsId), eq(members.userId, user.id))).limit(1);
        if (!row) throw forbidden('Your membership in this workspace is deactivated');
        me = { role: ms.role, memberId: row.id, status: row.status };
        cache.setMembership(wsId, user.id, me);
      }
      if (me.status === 'deactivated') throw forbidden('Your membership in this workspace is deactivated');
      if (apiToken && me.memberId !== apiToken.memberId) throw new AppError(403, 'token_forbidden', 'The token member does not match this session');
      blocked = await workspaceAccessError(c, db, wsId);
      if (blocked) return null;
      return getKbItem(db, wsId, id);
    },
  );
  if (blocked) throw blocked;
  if (!item || !item.s3Key) throw notFound('File');

  const store = getFileStore();
  if (!store) throw new AppError(503, 'storage_unavailable', 'File storage is not configured');

  const knownSize = item.sizeBytes > 0 ? item.sizeBytes : undefined;
  const mime = item.mimeType || 'application/octet-stream';
  const download = c.req.query('download') === '1';
  const disp = disposition(item.title || 'file', !download);
  const rangeHeader = c.req.header('range');

  if (rangeHeader) {
    let totalSize = knownSize;
    if (totalSize === undefined) {
      const meta = await store.stat(item.s3Key);
      if (!meta) throw notFound('File');
      totalSize = meta.size;
    }
    const parsed = parseRangeHeader(rangeHeader, totalSize);
    if (parsed === 'invalid') throw badRequest('invalid_range', 'Malformed Range header');
    if (parsed === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: { 'content-range': `bytes */${totalSize}`, 'accept-ranges': 'bytes' },
      });
    }
    const chunk = await store.getRange(item.s3Key, parsed.start, parsed.end, totalSize);
    if (!chunk) throw notFound('File');
    return new Response(new Blob([new Uint8Array(chunk.data)]), {
      status: 206,
      headers: {
        'content-type': mime,
        'content-range': `bytes ${parsed.start}-${parsed.end}/${chunk.totalSize}`,
        'content-length': String(chunk.data.length),
        'accept-ranges': 'bytes',
        'content-disposition': disp,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      },
    });
  }

  const data = await store.get(item.s3Key);
  if (!data) throw notFound('File');
  return new Response(new Blob([new Uint8Array(data)]), {
    status: 200,
    headers: {
      'content-type': mime,
      'content-length': String(data.length),
      'accept-ranges': 'bytes',
      'content-disposition': disp,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
});

export const kbRoutes = new Hono<AppEnv>()
  .get('/tree', async c => {
    const tree = await listKbTree(c.var.db, c.var.workspaceId);
    return c.json(tree);
  })
  .post('/folders', write, zValidator('json', kbFolderCreateBody, validationHook), async c => {
    const body = c.req.valid('json');
    const row = await createKbFolder(c.var.db, c.var.workspaceId, {
      ...body,
      ownerId: c.var.memberId,
    });
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_folder.created',
      entity: 'kb_folder',
      recordId: row.id,
      actorId: c.var.memberId,
      payload: { name: row.name },
    });
    return c.json(row, 201);
  })
  .patch('/folders/:id', write, zValidator('param', idParam, validationHook), zValidator('json', kbFolderPatchBody, validationHook), async c => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const row = await updateKbFolder(c.var.db, c.var.workspaceId, id, {
      name: body.name,
      parentId: body.parentId,
      visibility: body.visibility,
      departmentIds: body.departmentIds,
      position: body.position,
      archivedAt: body.archived === undefined ? undefined : body.archived ? new Date() : null,
    });
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_folder.updated',
      entity: 'kb_folder',
      recordId: row.id,
      actorId: c.var.memberId,
      payload: { changes: Object.keys(body) },
    });
    return c.json(row);
  })
  .delete('/folders/:id', write, zValidator('param', idParam, validationHook), async c => {
    const { id } = c.req.valid('param');
    await deleteKbFolder(c.var.db, c.var.workspaceId, id);
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_folder.deleted',
      entity: 'kb_folder',
      recordId: id,
      actorId: c.var.memberId,
    });
    return c.json({ ok: true as const });
  })
  .post('/items', write, zValidator('json', noteCreateBody, validationHook), async c => {
    const body = c.req.valid('json');
    const store = getFileStore();
    if (!store) throw new AppError(503, 'storage_unavailable', 'File storage is not configured');

    const jsonContent = body.contentJson ?? body.content ?? {};
    const bytes = new TextEncoder().encode(JSON.stringify(jsonContent));
    const maxBytes = storageSettings().maxFileBytes;
    if (bytes.length > maxBytes) {
      throw new AppError(413, 'file_too_large', `Document is larger than ${maxBytes} bytes`, { maxBytes });
    }

    const created = await createKbItem(c.var.db, c.var.workspaceId, {
      folderId: body.folderId ?? null,
      title: body.title,
      kind: body.kind,
      description: body.description,
      mimeType: 'application/json',
      sizeBytes: bytes.length,
      visibility: body.visibility,
      departmentIds: body.departmentIds,
      plainText: body.plainText,
      indexStatus: 'pending',
      ownerId: c.var.memberId,
    });

    const prefix = await resolveWorkspaceBucketPrefix(c.var.db, c.var.workspaceId);
    const key = kbObjectKey(prefix, created.id, created.version);
    await store.put(key, bytes, 'application/json');
    const row = await updateKbItem(c.var.db, c.var.workspaceId, created.id, { s3Key: key });

    await c.var.db.insert(jobs).values({
      workspaceId: c.var.workspaceId,
      type: 'kb.index_item',
      payload: { itemId: row.id },
    });
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_item.created',
      entity: 'kb_item',
      recordId: row.id,
      actorId: c.var.memberId,
      payload: { title: row.title, kind: row.kind },
    });
    return c.json(row, 201);
  })
  .post('/items/upload', write, async c => {
    const store = getFileStore();
    if (!store) throw new AppError(503, 'storage_unavailable', 'File storage is not configured');

    const settings = storageSettings();
    const contentLen = Number(c.req.header('content-length') ?? 0);
    if (contentLen > settings.maxVideoBytes + 128 * 1024) {
      throw new AppError(413, 'file_too_large', `File is larger than ${settings.maxVideoBytes} bytes`, { maxBytes: settings.maxVideoBytes });
    }

    let body: Record<string, string | File | (string | File)[]>;
    try {
      body = await c.req.parseBody();
    } catch {
      throw badRequest('bad_request', 'Expected multipart/form-data');
    }

    const file = body.file;
    if (!(file instanceof File)) throw badRequest('bad_request', 'Field "file" is required');

    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(body)) {
      if (typeof v === 'string') fields[k] = v;
    }

    const filename = file.name || 'file';
    const mime = file.type || 'application/octet-stream';
    const kind = detectKind(filename, mime);
    const maxBytes = kind === 'video' ? settings.maxVideoBytes : settings.maxFileBytes;
    if (file.size > maxBytes) {
      throw new AppError(413, 'file_too_large', `File is larger than ${maxBytes} bytes`, { maxBytes });
    }

    let folderId: string | null = null;
    if (fields.folderId) {
      if (!z.string().uuid().safeParse(fields.folderId).success) throw badRequest('bad_request', 'folderId must be a uuid');
      folderId = fields.folderId;
    }

    let visibility: KbVisibility | undefined;
    if (fields.visibility) {
      const v = kbVisibilitySchema.safeParse(fields.visibility);
      if (!v.success) throw badRequest('bad_request', 'Invalid visibility');
      visibility = v.data;
    }

    const departmentIds = parseDepartmentIds(fields.departmentIds);
    const title = fields.title?.trim() || filename;
    const bytes = new Uint8Array(await file.arrayBuffer());

    const created = await createKbItem(c.var.db, c.var.workspaceId, {
      folderId,
      title,
      kind,
      description: fields.description,
      mimeType: mime,
      sizeBytes: bytes.length,
      visibility,
      departmentIds,
      indexStatus: 'pending',
      ownerId: c.var.memberId,
    });

    const prefix = await resolveWorkspaceBucketPrefix(c.var.db, c.var.workspaceId);
    const key = kbObjectKey(prefix, created.id, created.version);
    await store.put(key, bytes, mime);
    const row = await updateKbItem(c.var.db, c.var.workspaceId, created.id, { s3Key: key });

    await c.var.db.insert(jobs).values({
      workspaceId: c.var.workspaceId,
      type: 'kb.index_item',
      payload: { itemId: row.id },
    });
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_item.created',
      entity: 'kb_item',
      recordId: row.id,
      actorId: c.var.memberId,
      payload: { title: row.title, kind: row.kind },
    });
    return c.json(row, 201);
  })
  .get('/items/:id', zValidator('param', idParam, validationHook), async c => {
    const { id } = c.req.valid('param');
    const item = await getKbItem(c.var.db, c.var.workspaceId, id);
    if (!item) throw notFound('Document');

    let content: unknown = null;
    if (item.kind === 'note' && item.s3Key) {
      const data = await getFileStore()?.get(item.s3Key);
      if (data) {
        try {
          content = JSON.parse(new TextDecoder().decode(data));
        } catch {
          content = null;
        }
      }
    }
    return c.json({ ...item, content });
  })
  .patch('/items/:id', write, zValidator('param', idParam, validationHook), zValidator('json', itemPatchBody, validationHook), async c => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const existing = await getKbItem(c.var.db, c.var.workspaceId, id);
    if (!existing) throw notFound('Document');

    const hasContentUpdate = body.contentJson !== undefined || body.content !== undefined;
    let s3KeyUpdate: string | undefined;
    let versionUpdate: number | undefined;
    let sizeUpdate: number | undefined;
    let indexStatusUpdate: 'pending' | undefined;

    if (hasContentUpdate) {
      const store = getFileStore();
      if (!store) throw new AppError(503, 'storage_unavailable', 'File storage is not configured');
      const bytes = new TextEncoder().encode(JSON.stringify(body.contentJson ?? body.content));
      const maxBytes = storageSettings().maxFileBytes;
      if (bytes.length > maxBytes) {
        throw new AppError(413, 'file_too_large', `Document is larger than ${maxBytes} bytes`, { maxBytes });
      }
      const prefix = await resolveWorkspaceBucketPrefix(c.var.db, c.var.workspaceId);
      versionUpdate = existing.version + 1;
      s3KeyUpdate = kbObjectKey(prefix, id, versionUpdate);
      sizeUpdate = bytes.length;
      indexStatusUpdate = 'pending';
      await store.put(s3KeyUpdate, bytes, 'application/json');
    } else if (body.plainText !== undefined || body.title !== undefined) {
      indexStatusUpdate = 'pending';
    }

    const row = await updateKbItem(c.var.db, c.var.workspaceId, id, {
      folderId: body.folderId,
      title: body.title,
      description: body.description,
      plainText: body.plainText,
      visibility: body.visibility,
      departmentIds: body.departmentIds,
      archivedAt: body.archived === undefined ? undefined : body.archived ? new Date() : null,
      s3Key: s3KeyUpdate,
      version: versionUpdate,
      sizeBytes: sizeUpdate,
      indexStatus: indexStatusUpdate,
    });

    if (hasContentUpdate || body.plainText !== undefined || body.title !== undefined) {
      await c.var.db.insert(jobs).values({
        workspaceId: c.var.workspaceId,
        type: 'kb.index_item',
        payload: { itemId: row.id },
      });
    }
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_item.updated',
      entity: 'kb_item',
      recordId: row.id,
      actorId: c.var.memberId,
      payload: { changes: Object.keys(body) },
    });
    return c.json(row);
  })
  .delete('/items/:id', write, zValidator('param', idParam, validationHook), async c => {
    const { id } = c.req.valid('param');
    const existing = await getKbItem(c.var.db, c.var.workspaceId, id);
    if (!existing) throw notFound('Document');

    await deleteKbItem(c.var.db, c.var.workspaceId, id);
    if (existing.s3Key) {
      await getFileStore()?.delete(existing.s3Key).catch(() => {});
    }
    await recordEvent(c.var.db, {
      workspaceId: c.var.workspaceId,
      type: 'kb_item.deleted',
      entity: 'kb_item',
      recordId: id,
      actorId: c.var.memberId,
    });
    return c.json({ ok: true as const });
  })
  .get('/search', zValidator('query', kbSearchQuerySchema, validationHook), async c => {
    const q = c.req.valid('query');
    const items = await searchKbFts(c.var.db, c.var.workspaceId, q);
    return c.json({ items });
  })
  .get('/ask', zValidator('query', ragAskQuerySchema, validationHook), async c => {
    const q = c.req.valid('query');
    const res = await askKbRag(c.var.db, c.var.workspaceId, q);
    return c.json(res);
  })
  .post('/ask', zValidator('json', ragAskExtendedBody, validationHook), async c => {
    const body = c.req.valid('json');
    const res = await askKbRag(c.var.db, c.var.workspaceId, body);
    return c.json(res);
  });
