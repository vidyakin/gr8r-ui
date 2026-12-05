/* Гибридный AI RAG для раздела «Документы» (/api/kb/ask): опциональный эмбеддинг запроса,
   поиск чанков под RLS (retrieveKbChunksForRag) и генерация ответа OpenAI-совместимым LLM со сносками [1], [2]. */
import { readAiAgentSettings, readSecret, retrieveKbChunksForRag, type Db } from '@erp/db';
import { AI_AGENT_API_KEY, aiAgentSettings, type KbItemKind } from '@erp/shared';
import { AppError } from './errors';

export interface KbRagConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  embeddingModel: string | null;
  timeoutMs: number;
}

export interface KbRagHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface KbRagSource {
  index: number;
  itemId: string;
  title: string;
  kind: KbItemKind;
  folderId: string | null;
  snippet: string;
}

export interface KbRagResult {
  answer: string;
  sources: KbRagSource[];
  mode: 'hybrid' | 'fts_rag';
}

export const kbRagRuntime: {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  config: () => KbRagConfig | null;
} = {
  fetch: (input, init) => fetch(input, init),
  config: () => {
    const apiKey = process.env.AI_API_KEY?.trim() || process.env.LANDING_AI_API_KEY?.trim();
    if (!apiKey) return null;
    const baseUrl =
      process.env.AI_API_BASE?.trim() ||
      process.env.LANDING_AI_BASE_URL?.trim() ||
      'https://api.openai.com/v1';
    const model =
      process.env.AI_MODEL?.trim() ||
      process.env.LANDING_AI_MODEL?.trim() ||
      'gpt-4o-mini';
    const embeddingModel = process.env.AI_EMBEDDING_MODEL?.trim() || null;
    const timeoutMs = Math.min(120_000, Math.max(5_000, Number(process.env.AI_TIMEOUT_MS) || 30_000));
    return { baseUrl: baseUrl.replace(/\/+$/, ''), apiKey, model, embeddingModel, timeoutMs };
  },
};

async function fetchQueryEmbedding(cfg: KbRagConfig, question: string): Promise<number[] | undefined> {
  if (!cfg.embeddingModel) return undefined;
  try {
    const res = await kbRagRuntime.fetch(`${cfg.baseUrl}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({ model: cfg.embeddingModel, input: question }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!res.ok) return undefined;
    const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
    const emb = json.data?.[0]?.embedding;
    return Array.isArray(emb) && emb.length > 0 ? emb : undefined;
  } catch {
    return undefined;
  }
}

const SYSTEM_PROMPT = [
  'You are an enterprise knowledge base assistant.',
  'Answer the user question in the SAME language as the question.',
  'Rely ONLY on the numbered source fragments [1], [2], ... provided below.',
  'Cite sources inline using [1], [2], etc. whenever you state a fact from them.',
  'If the provided sources do not contain enough information to answer the question, explicitly state that.',
].join(' ');

async function resolveKbRagConfig(db: Db, wsId: string): Promise<KbRagConfig | null> {
  const parsed = aiAgentSettings.safeParse(await readAiAgentSettings(db, wsId));
  if (parsed.success) {
    const apiKey = (await readSecret(db, wsId, AI_AGENT_API_KEY))?.trim();
    if (apiKey) {
      const timeoutMs = Math.min(120_000, Math.max(5_000, Number(process.env.AI_TIMEOUT_MS) || 30_000));
      return {
        baseUrl: parsed.data.baseUrl,
        apiKey,
        model: parsed.data.model,
        embeddingModel: process.env.AI_EMBEDDING_MODEL?.trim() || null,
        timeoutMs,
      };
    }
  }
  return kbRagRuntime.config();
}

export async function askKbRag(
  db: Db,
  wsId: string,
  params: {
    question: string;
    folderId?: string | undefined;
    limit?: number | undefined;
    history?: KbRagHistoryMessage[] | undefined;
  },
): Promise<KbRagResult> {
  const cfg = await resolveKbRagConfig(db, wsId);
  if (!cfg) {
    throw new AppError(503, 'ai_not_configured', 'AI assistant is not configured (AI_API_KEY is not set)');
  }

  const queryEmbedding = await fetchQueryEmbedding(cfg, params.question);
  const chunks = await retrieveKbChunksForRag(db, wsId, {
    q: params.question,
    queryEmbedding,
    folderId: params.folderId,
    limit: params.limit ?? 8,
  });

  const mode: 'hybrid' | 'fts_rag' = queryEmbedding && queryEmbedding.length > 0 ? 'hybrid' : 'fts_rag';
  const sources: KbRagSource[] = chunks.map((c, idx) => ({
    index: idx + 1,
    itemId: c.itemId,
    title: c.itemTitle,
    kind: c.itemKind,
    folderId: c.folderId,
    snippet: c.content.slice(0, 300),
  }));

  if (chunks.length === 0) {
    const isRu = /[а-яёА-ЯЁ]/.test(params.question);
    return {
      answer: isRu
        ? 'В базе знаний не найдено документов, содержащих ответ на этот вопрос.'
        : 'No relevant documents were found in the knowledge base to answer this question.',
      sources: [],
      mode,
    };
  }

  const contextBlock = chunks
    .map((c, idx) => `[${idx + 1}] (${c.itemTitle})\n${c.content}`)
    .join('\n\n---\n\n');

  const historyMessages = (params.history ?? []).slice(-6).map(m => ({
    role: m.role,
    content: m.content,
  }));

  const userContent = `Sources:\n${contextBlock}\n\nQuestion: ${params.question}`;

  let res: Response;
  try {
    res = await kbRagRuntime.fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          ...historyMessages,
          { role: 'user', content: userContent },
        ],
      }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
  } catch (err) {
    throw new AppError(503, 'ai_unavailable', `AI request failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new AppError(503, 'ai_unavailable', `AI provider returned HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const payload = (await res.json()) as { choices?: Array<{ message?: { content?: unknown } }> };
  const rawContent = payload.choices?.[0]?.message?.content;
  const answer = typeof rawContent === 'string' ? rawContent.trim() : '';
  if (!answer) {
    throw new AppError(503, 'ai_unavailable', 'AI provider returned an empty response');
  }

  return { answer, sources, mode };
}
