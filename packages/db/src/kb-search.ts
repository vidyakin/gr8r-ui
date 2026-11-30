/* Полнотекстовый поиск (FTS) и гибридный RAG-поиск (FTS + cosine similarity + RRF) по «Документам». */
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { KbItemKind } from '@erp/shared';
import type { Db } from './client';
import { kbChunks, kbItems } from './schema';

export interface KbSearchParams {
  q: string;
  folderId?: string | undefined;
  folderScope?: readonly string[] | undefined;
  clientScope?: KbClientScope | undefined;
  kind?: KbItemKind | undefined;
  limit?: number | undefined;
}

export interface KbSearchHit {
  itemId: string;
  folderId: string | null;
  title: string;
  kind: KbItemKind;
  snippet: string;
  rank: number;
  updatedAt: Date;
}

export interface KbRagParams {
  q: string;
  queryEmbedding?: number[] | undefined;
  folderId?: string | undefined;
  folderScope?: readonly string[] | undefined;
  clientScope?: KbClientScope | undefined;
  kind?: KbItemKind | undefined;
  limit?: number | undefined;
}

export interface KbRagChunk {
  chunkId: string;
  itemId: string;
  itemTitle: string;
  itemKind: KbItemKind;
  folderId: string | null;
  chunkIndex: number;
  content: string;
  score: number;
}

export interface KbClientScope {
  companyId: string | null;
  projectId: string | null;
  clientTeamId: string | null;
}

// Одно выражение для поиска, просмотра источников и записи артефактов.
export function kbFolderScope(workspaceId: string, rootIds: readonly string[], client?: KbClientScope) {
  if (!rootIds.length) return sql`select null::uuid as id where false`;
  const ids = sql.join(rootIds.map(id => sql`${id}::uuid`), sql`, `);
  const team = sql`app_ai_client_kb_scope(${workspaceId}, f.id)`;
  const belongs = !client ? sql`true` : client.clientTeamId
    ? sql`exists (select 1 from ${team} s where s.team_id = ${client.clientTeamId})`
    : sql`not exists (
      select 1 from ${team} s where s.company_id is distinct from ${client.companyId}::uuid
        or s.project_id is distinct from ${client.projectId}::uuid
    )`;
  return sql`
    with recursive allowed_folders(id) as (
      select f.id from kb_folders f
      where f.workspace_id = ${workspaceId} and f.archived_at is null and f.id in (${ids}) and ${belongs}
      union
      select f.id from kb_folders f join allowed_folders parent on f.parent_id = parent.id
      where f.workspace_id = ${workspaceId} and f.archived_at is null and ${belongs}
    )
    select id from allowed_folders
  `;
}

function buildTsQuery(q: string) {
  return sql`(websearch_to_tsquery('russian', ${q}) || websearch_to_tsquery('english', ${q}))`;
}

function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export async function searchKbFts(db: Db, wsId: string, params: KbSearchParams): Promise<KbSearchHit[]> {
  if (params.folderScope?.length === 0) return [];
  const limit = Math.min(Math.max(params.limit ?? 20, 1), 100);
  const tsq = buildTsQuery(params.q);
  const conds = [eq(kbItems.workspaceId, wsId), isNull(kbItems.archivedAt)];
  if (params.folderScope) conds.push(sql`${kbItems.folderId} in (${kbFolderScope(wsId, params.folderScope, params.clientScope)})`);
  if (params.folderId) conds.push(eq(kbItems.folderId, params.folderId));
  if (params.kind) conds.push(eq(kbItems.kind, params.kind));

  const rows = await db
    .select({
      itemId: kbItems.id,
      folderId: kbItems.folderId,
      title: kbItems.title,
      kind: kbItems.kind,
      updatedAt: kbItems.updatedAt,
      rank: sql<number>`greatest(
        ts_rank(${kbItems.searchTsv}, ${tsq}),
        coalesce((SELECT max(ts_rank(c.search_tsv, ${tsq})) FROM kb_chunks c WHERE c.workspace_id = ${kbItems.workspaceId} AND c.item_id = ${kbItems.id} AND c.search_tsv @@ ${tsq}), 0)
      )::float8`,
      snippet: sql<string>`coalesce(
        (SELECT ts_headline('russian', c.content, ${tsq}, 'MaxWords=32, MinWords=10, ShortWord=3')
         FROM kb_chunks c
         WHERE c.workspace_id = ${kbItems.workspaceId} AND c.item_id = ${kbItems.id} AND c.search_tsv @@ ${tsq}
         ORDER BY ts_rank(c.search_tsv, ${tsq}) DESC
         LIMIT 1),
        ts_headline('russian', ${kbItems.title} || ' ' || ${kbItems.description} || ' ' || ${kbItems.plainText}, ${tsq}, 'MaxWords=32, MinWords=10, ShortWord=3')
      )`,
    })
    .from(kbItems)
    .where(
      and(
        ...conds,
        sql`(${kbItems.searchTsv} @@ ${tsq} OR EXISTS (SELECT 1 FROM kb_chunks c WHERE c.workspace_id = ${kbItems.workspaceId} AND c.item_id = ${kbItems.id} AND c.search_tsv @@ ${tsq}))`,
      ),
    )
    .orderBy(sql`7 DESC`, sql`${kbItems.updatedAt} DESC`)
    .limit(limit);

  return rows;
}

export async function retrieveKbChunksForRag(db: Db, wsId: string, params: KbRagParams): Promise<KbRagChunk[]> {
  if (params.folderScope?.length === 0) return [];
  const limit = Math.min(Math.max(params.limit ?? 8, 1), 30);
  const candidateLimit = Math.max(limit * 4, 30);
  const tsq = buildTsQuery(params.q);
  const conds = [eq(kbChunks.workspaceId, wsId), isNull(kbItems.archivedAt)];
  if (params.folderScope) conds.push(eq(kbItems.indexStatus, 'ready'));
  if (params.folderScope) conds.push(sql`${kbItems.folderId} in (${kbFolderScope(wsId, params.folderScope, params.clientScope)})`);
  if (params.folderId) conds.push(eq(kbItems.folderId, params.folderId));
  if (params.kind) conds.push(eq(kbItems.kind, params.kind));

  const ftsRows = await db
    .select({
      chunkId: kbChunks.id,
      itemId: kbItems.id,
      itemTitle: kbItems.title,
      itemKind: kbItems.kind,
      folderId: kbItems.folderId,
      chunkIndex: kbChunks.chunkIndex,
      content: kbChunks.content,
      ftsRank: sql<number>`ts_rank(${kbChunks.searchTsv}, ${tsq})::float8`,
    })
    .from(kbChunks)
    .innerJoin(kbItems, and(eq(kbItems.workspaceId, kbChunks.workspaceId), eq(kbItems.id, kbChunks.itemId)))
    .where(and(...conds, sql`${kbChunks.searchTsv} @@ ${tsq}`))
    .orderBy(sql`8 DESC`)
    .limit(candidateLimit);

  const scores = new Map<string, { chunk: Omit<KbRagChunk, 'score'>; score: number }>();
  const RRF_K = 60;

  ftsRows.forEach((row, idx) => {
    const { ftsRank: _, ...chunk } = row;
    scores.set(row.chunkId, { chunk, score: 1 / (RRF_K + idx + 1) });
  });

  if (params.queryEmbedding && params.queryEmbedding.length > 0) {
    const vecRows = await db
      .select({
        chunkId: kbChunks.id,
        itemId: kbItems.id,
        itemTitle: kbItems.title,
        itemKind: kbItems.kind,
        folderId: kbItems.folderId,
        chunkIndex: kbChunks.chunkIndex,
        content: kbChunks.content,
        embedding: kbChunks.embedding,
      })
      .from(kbChunks)
      .innerJoin(kbItems, and(eq(kbItems.workspaceId, kbChunks.workspaceId), eq(kbItems.id, kbChunks.itemId)))
      .where(and(...conds, sql`${kbChunks.embedding} IS NOT NULL`))
      .limit(500);

    const rankedVec = vecRows
      .map(r => ({
        chunk: { chunkId: r.chunkId, itemId: r.itemId, itemTitle: r.itemTitle, itemKind: r.itemKind, folderId: r.folderId, chunkIndex: r.chunkIndex, content: r.content },
        sim: cosineSimilarity(params.queryEmbedding!, r.embedding ?? []),
      }))
      .filter(r => r.sim > 0)
      .sort((a, b) => b.sim - a.sim)
      .slice(0, candidateLimit);

    rankedVec.forEach((entry, idx) => {
      const rrf = 1 / (RRF_K + idx + 1);
      const existing = scores.get(entry.chunk.chunkId);
      if (existing) existing.score += rrf;
      else scores.set(entry.chunk.chunkId, { chunk: entry.chunk, score: rrf });
    });
  }

  return [...scores.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(v => ({ ...v.chunk, score: v.score }));
}
