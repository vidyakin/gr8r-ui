/* Данные раздела «Документы» (Knowledge & Files Hub): типы, TanStack Query хуки, XHR-загрузка с прогрессом и поиск/RAG */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { KbIndexStatus, KbItemKind, KbVisibility } from '@erp/shared';
import { toast } from '@/components/ui';
import { API_BASE, ApiError, errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';

export interface KbFolder {
  id: string;
  workspaceId: string;
  parentId: string | null;
  name: string;
  visibility: KbVisibility;
  departmentIds: string[];
  ownerId: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface KbItem {
  id: string;
  workspaceId: string;
  folderId: string | null;
  title: string;
  kind: KbItemKind;
  description: string;
  mimeType: string;
  sizeBytes: number;
  version: number;
  visibility: KbVisibility;
  departmentIds: string[];
  indexStatus: KbIndexStatus;
  indexError: string | null;
  indexedAt: string | null;
  plainText?: string;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KbTreeData {
  folders: KbFolder[];
  items: KbItem[];
}

export interface KbSearchHit {
  itemId: string;
  folderId: string | null;
  title: string;
  kind: KbItemKind;
  snippet: string;
  rank: number;
  updatedAt: string;
}

export interface KbRagCitation {
  index: number;
  chunkId: string;
  itemId: string;
  itemTitle: string;
  itemKind: KbItemKind;
  folderId: string | null;
  excerpt: string;
}

export interface KbRagResponse {
  answer: string;
  citations: KbRagCitation[];
}

export const kbKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'kb', ...rest] as const;

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const v = bytes / 1024 ** i;
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function isDescendantFolder(folders: readonly KbFolder[], candidateId: string, ancestorId: string): boolean {
  const byId = new Map(folders.map(f => [f.id, f]));
  let cur: string | null = candidateId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    if (cur === ancestorId) return true;
    seen.add(cur);
    cur = byId.get(cur)?.parentId ?? null;
  }
  return false;
}

export function getFolderPath<T extends { id: string; parentId: string | null }>(folders: readonly T[], folderId: string | null): T[] {
  if (!folderId) return [];
  const byId = new Map(folders.map(f => [f.id, f]));
  const chain: T[] = [];
  let cur: string | null = folderId;
  const seen = new Set<string>();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const f = byId.get(cur);
    if (!f) break;
    chain.unshift(f);
    cur = f.parentId;
  }
  return chain;
}

export function useKbTree() {
  const ws = useWsId();
  return useQuery({
    queryKey: kbKey(ws, 'tree'),
    queryFn: () => call<KbTreeData>(ws, 'GET', '/kb/tree'),
    refetchInterval: query => {
      const data = query.state.data;
      if (!data) return false;
      return data.items.some(it => it.indexStatus === 'pending') ? 4000 : false;
    },
  });
}

export function useKbSearch(params: { q: string; folderId?: string | null; kind?: KbItemKind | 'all'; enabled: boolean }) {
  const ws = useWsId();
  const q = params.q.trim();
  return useQuery({
    queryKey: kbKey(ws, 'search', q, params.folderId ?? null, params.kind ?? 'all'),
    enabled: params.enabled && q.length > 0,
    queryFn: async () => {
      const sp = new URLSearchParams({ q, limit: '30' });
      if (params.folderId) sp.set('folderId', params.folderId);
      if (params.kind && params.kind !== 'all') sp.set('kind', params.kind);
      const res = await call<KbSearchHit[] | { hits?: KbSearchHit[]; items?: KbSearchHit[] }>(ws, 'GET', `/kb/search?${sp.toString()}`);
      if (Array.isArray(res)) return res;
      return res.hits ?? res.items ?? [];
    },
  });
}

function uploadWithProgress(
  ws: string,
  file: File,
  opts: { folderId?: string | null; visibility?: KbVisibility; departmentIds?: string[] },
  onProgress: (pct: number) => void,
): Promise<KbItem> {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    if (opts.folderId) fd.append('folderId', opts.folderId);
    if (opts.visibility) fd.append('visibility', opts.visibility);
    if (opts.departmentIds?.length) fd.append('departmentIds', JSON.stringify(opts.departmentIds));

    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_BASE()}/kb/items/upload`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Workspace-Id', ws);

    xhr.upload.onprogress = e => {
      if (e.lengthComputable && e.total > 0) {
        onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as KbItem);
        } catch {
          reject(new Error('Invalid upload response'));
        }
        return;
      }
      let msg = xhr.statusText || `Upload failed (${xhr.status})`;
      let code = 'upload_error';
      try {
        const parsed = JSON.parse(xhr.responseText) as { error?: { code?: string; message?: string } };
        if (parsed.error?.message) msg = parsed.error.message;
        if (parsed.error?.code) code = parsed.error.code;
      } catch {
        /* ignore */
      }
      reject(new ApiError(xhr.status, code, msg));
    };
    xhr.onerror = () => reject(new Error('Network error during upload'));
    xhr.send(fd);
  });
}

export function useKbApi() {
  const ws = useWsId();
  const qc = useQueryClient();

  const invalidate = React.useCallback(() => qc.invalidateQueries({ queryKey: kbKey(ws) }), [qc, ws]);

  const run = React.useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        const res = await fn();
        void invalidate();
        return res;
      } catch (e) {
        toast.error(errorMessage(e));
        throw e;
      }
    },
    [invalidate],
  );

  return React.useMemo(
    () => ({
      createFolder: (body: { name: string; parentId?: string | null; visibility?: KbVisibility; departmentIds?: string[] }) =>
        run(() => call<KbFolder>(ws, 'POST', '/kb/folders', body)),
      updateFolder: (id: string, body: { name?: string; parentId?: string | null; visibility?: KbVisibility; departmentIds?: string[]; position?: number }) =>
        run(() => call<KbFolder>(ws, 'PATCH', `/kb/folders/${id}`, body)),
      deleteFolder: (id: string) => run(() => call<{ ok: true }>(ws, 'DELETE', `/kb/folders/${id}`)),
      createNote: (body: { folderId?: string | null; title: string; contentJson?: unknown; plainText?: string }) =>
        run(() => call<KbItem>(ws, 'POST', '/kb/items', { ...body, kind: 'note' })),
      updateItem: (id: string, body: { folderId?: string | null; title?: string; description?: string }) =>
        run(() => call<KbItem>(ws, 'PATCH', `/kb/items/${id}`, body)),
      deleteItem: (id: string) => run(() => call<{ ok: true }>(ws, 'DELETE', `/kb/items/${id}`)),
      uploadFile: (file: File, opts: { folderId?: string | null }, onProgress: (pct: number) => void) =>
        run(() => uploadWithProgress(ws, file, opts, onProgress)),
      askRag: async (body: { question: string; folderId?: string | null; limit?: number }): Promise<KbRagResponse> => {
        try {
          const raw = await call<{
            answer: string;
            citations?: KbRagCitation[];
            sources?: { index: number; itemId: string; title: string; kind: KbItemKind; folderId: string | null; snippet: string }[];
          }>(ws, 'POST', '/kb/ask', {
            question: body.question,
            ...(body.folderId ? { folderId: body.folderId } : {}),
            ...(body.limit ? { limit: body.limit } : {}),
          });
          const citations: KbRagCitation[] =
            raw.citations ??
            (raw.sources ?? []).map(s => ({
              index: s.index,
              chunkId: `${s.itemId}-${s.index}`,
              itemId: s.itemId,
              itemTitle: s.title,
              itemKind: s.kind,
              folderId: s.folderId,
              excerpt: s.snippet,
            }));
          return { answer: raw.answer, citations };
        } catch (e) {
          toast.error(errorMessage(e));
          throw e;
        }
      },
    }),
    [run, ws],
  );
}
