/* Индексация документа раздела «Документы» (задача kb.index_item): извлечение текста, нарезка на чанки,
   опциональный расчёт эмбеддингов батчами по 32 чанка и сохранение в kb_chunks / kb_items. */
import { getFileStore, getKbItem, isUuid, replaceKbChunks, updateKbItem, withContext, type FileStore, type KbChunkInput, type KbItemRow } from '@erp/db';
import type { JobContext, JobRow } from './handlers';
import { chunkText, extractTextFromDocx, extractTextFromPdf, extractTextFromTipTap, extractTextFromXlsx, sanitizePgText } from './kb-extract';

export const KB_INDEX_JOB = 'kb.index_item';

const EMBEDDING_BATCH_SIZE = 32;
const dec = new TextDecoder('utf-8');

/** Рантайм-зависимости: тесты подменяют fetch и getStore */
export const kbIndexRuntime: {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  getStore: () => FileStore | null;
} = {
  fetch: (input, init) => fetch(input, init),
  getStore: () => getFileStore(),
};

async function readItemBytes(s3Key: string | null): Promise<Uint8Array> {
  if (!s3Key) throw new Error('Document has no s3Key');
  const store = kbIndexRuntime.getStore();
  if (!store) throw new Error('FileStore is not configured');
  const data = await store.get(s3Key);
  if (!data) throw new Error(`File not found in storage: ${s3Key}`);
  return data;
}

async function extractItemText(item: KbItemRow): Promise<string> {
  switch (item.kind) {
    case 'video':
      return [item.title, item.description].filter(Boolean).join('\n\n');
    case 'note': {
      if (!item.s3Key) return item.plainText;
      const bytes = await readItemBytes(item.s3Key);
      const json: unknown = JSON.parse(dec.decode(bytes));
      return extractTextFromTipTap(json);
    }
    case 'pdf': {
      const bytes = await readItemBytes(item.s3Key);
      return extractTextFromPdf(bytes);
    }
    case 'docx': {
      const bytes = await readItemBytes(item.s3Key);
      return extractTextFromDocx(bytes);
    }
    case 'file': {
      const mimeLower = item.mimeType.toLowerCase();
      const titleLower = item.title.toLowerCase();
      if (mimeLower.includes('spreadsheetml') || mimeLower.includes('ms-excel') || titleLower.endsWith('.xlsx')) {
        if (!item.s3Key) return item.plainText;
        const bytes = await readItemBytes(item.s3Key);
        return extractTextFromXlsx(bytes);
      }
      if (mimeLower.startsWith('text/') || mimeLower === 'application/json' || titleLower.endsWith('.csv')) {
        if (!item.s3Key) return item.plainText;
        const bytes = await readItemBytes(item.s3Key);
        return dec.decode(bytes);
      }
      return [item.title, item.description].filter(Boolean).join('\n\n');
    }
  }
}

async function fetchEmbeddings(chunks: string[]): Promise<{ vectors: number[][]; model: string } | null> {
  const apiKey = process.env.AI_API_KEY?.trim();
  const model = process.env.AI_EMBEDDING_MODEL?.trim();
  if (!apiKey || !model || chunks.length === 0) return null;

  const baseUrl = (process.env.AI_API_BASE?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const vectors: number[][] = [];
  try {
    for (let i = 0; i < chunks.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = chunks.slice(i, i + EMBEDDING_BATCH_SIZE);
      const res = await kbIndexRuntime.fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model, input: batch }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        throw new Error(`Embeddings API responded ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
      const body = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
      if (!Array.isArray(body.data) || body.data.length !== batch.length) {
        throw new Error('Embeddings API returned unexpected data length');
      }
      const sorted = [...body.data].sort((a, b) => a.index - b.index);
      for (const entry of sorted) {
        if (!Array.isArray(entry.embedding)) throw new Error('Embeddings API returned invalid vector');
        vectors.push(entry.embedding);
      }
    }
    return { vectors, model };
  } catch (e) {
    console.warn(`[kb.index_item] embeddings failed, saving chunks without vectors: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

export async function handleKbIndexItem(job: JobRow, h: JobContext): Promise<void> {
  const p = job.payload as { workspaceId?: unknown; itemId?: unknown };
  const workspaceId = isUuid(p.workspaceId) ? p.workspaceId : job.workspaceId;
  const itemId = p.itemId;
  if (!isUuid(workspaceId) || !isUuid(itemId)) {
    throw new Error('kb.index_item job: payload.workspaceId and payload.itemId must be uuids');
  }

  const item = await withContext(h.sql, { workspaceId, system: true }, db => getKbItem(db, workspaceId, itemId));
  if (!item || item.archivedAt) return;

  try {
    const extracted = sanitizePgText(await extractItemText(item)).trim();
    const plainText = extracted || sanitizePgText([item.title, item.description].filter(Boolean).join('\n\n')).trim();
    const rawChunks = chunkText(plainText, 1000, 150);
    const emb = await fetchEmbeddings(rawChunks);
    const chunkInputs: KbChunkInput[] = rawChunks.map((content, chunkIndex) => ({
      chunkIndex,
      content,
      embedding: emb ? emb.vectors[chunkIndex] ?? null : null,
      embeddingModel: emb ? emb.model : null,
    }));
    await withContext(h.sql, { workspaceId, system: true }, async db => {
      const current = await getKbItem(db, workspaceId, itemId, true);
      if (current?.version !== item.version || current.archivedAt) return;
      await replaceKbChunks(db, workspaceId, itemId, chunkInputs, { plainText, indexStatus: 'ready' });
    });
  } catch (e) {
    const msg = sanitizePgText(e instanceof Error ? e.message : String(e)).slice(0, 500);
    console.error('[kb.index_item] failed:', itemId, msg);
    await withContext(h.sql, { workspaceId, system: true }, async db => {
      const current = await getKbItem(db, workspaceId, itemId, true);
      if (current?.version !== item.version || current.archivedAt) return;
      await updateKbItem(db, workspaceId, itemId, { indexStatus: 'failed', indexError: msg });
    });
  }
}
