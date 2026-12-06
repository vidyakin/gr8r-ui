/* Минимальный клиент OpenAI-совместимого API (задача estimate.ai_extract, извлечение сметы из документов):
   POST /chat/completions со structured output (json_schema) и температурой 0. Внешняя сеть — только из воркера;
   конфигурация из окружения, runtime-объект подменяется в тестах (как requestHookRuntime). Ошибки сети, 429 и 5xx —
   TransientError: задача повторится по расписанию воркера, остальные ошибки не повторяются вслепую. */
import { readAiAgentSettings, readSecret, resolveWorkspaceAiProviderLlm, type Db } from '@erp/db';
import { AI_AGENT_API_KEY, aiAgentSettings, TransientError } from '@erp/shared';

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  maxTokens?: number;
}

const MAX_OUTPUT_TOKENS = 65_536;
const defaultTimeoutMs = () => Math.min(600_000, Math.max(5_000, Number(process.env.AI_TIMEOUT_MS) || 300_000));
const defaultMaxTokens = () => Math.min(MAX_OUTPUT_TOKENS, Math.max(1024, Number(process.env.AI_MAX_TOKENS) || MAX_OUTPUT_TOKENS));

/** Конфигурация ИИ из окружения: AI_API_BASE (по умолчанию OpenAI), AI_API_KEY, AI_MODEL, AI_TIMEOUT_MS.
    Нет ключа — null: задача сразу отвечает без разметки, фронт уходит на сопоставление колонок.
    Таймаут по умолчанию 5 минут: разметка большой сметы генерируется минуту-две (стримингом). */
export const llmRuntime: { fetch: (input: string, init?: RequestInit) => Promise<Response>; config: () => LlmConfig | null } = {
  fetch: (input, init) => fetch(input, init),
  config: () => {
    const apiKey = process.env.AI_API_KEY?.trim();
    if (!apiKey) return null;
    return {
      baseUrl: process.env.AI_API_BASE?.trim() || 'https://api.openai.com/v1',
      apiKey,
      model: process.env.AI_MODEL?.trim() || 'gpt-4o-mini',
      timeoutMs: defaultTimeoutMs(),
    };
  },
};

/** Конфигурация ИИ для компании с приоритетом:
    1) Настройки → Интеграции → ИИ-агент
    2) Настройки → ИИ-провайдеры и модели (последний активный профиль с ключом)
    3) Общий серверный AI_API_KEY из окружения. */
export async function resolveWorkspaceLlmConfig(db: Db, workspaceId: string): Promise<LlmConfig | null> {
  const parsed = aiAgentSettings.safeParse(await readAiAgentSettings(db, workspaceId));
  if (parsed.success) {
    const apiKey = (await readSecret(db, workspaceId, AI_AGENT_API_KEY))?.trim();
    if (apiKey) {
      return {
        baseUrl: parsed.data.baseUrl,
        apiKey,
        model: parsed.data.model,
        timeoutMs: defaultTimeoutMs(),
        maxTokens: defaultMaxTokens(),
      };
    }
  }
  const provider = await resolveWorkspaceAiProviderLlm(db, workspaceId);
  if (provider) {
    return {
      baseUrl: provider.baseUrl,
      apiKey: provider.apiKey,
      model: provider.model,
      timeoutMs: defaultTimeoutMs(),
      maxTokens: defaultMaxTokens(),
    };
  }
  return llmRuntime.config();
}

/** JSON-схема строгого вывода (OpenAI strict mode: всё required, доп. свойства запрещены) */
export interface JsonSchema {
  type: 'object';
  properties: Record<string, unknown>;
  required: string[];
  additionalProperties: false;
}

type LlmContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail: 'high' } };

export interface LlmMessage {
  role: 'system' | 'user';
  content: string | LlmContentPart[];
}

/** Один запрос к модели: сообщения + схема вывода → разобранный JSON. Ответ обязан соответствовать схеме
    (провайдеры её принуждают), повторная валидация делается вызывающим кодом своей zod-схемой.
    Запрос идёт стримингом: долгая генерация (разметка сметы идёт минуту-две) не укладывается в лимит
    прокси-провайдеров на non-streaming ответы (~20 с без байтов — соединение сбрасывается), а чуки
    приходят с первых токенов и держат соединение живым. Провайдер без стриминга (вернул обычный JSON)
    тоже поддерживается — смотрим на content-type ответа. */
export async function chatJson(schema: JsonSchema, messages: LlmMessage[], configOverride?: LlmConfig): Promise<unknown> {
  const cfg = configOverride ?? llmRuntime.config();
  if (!cfg) throw new Error('LLM is not configured: AI_API_KEY is not set');
  const send = (maxTokens: number) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
    return llmRuntime.fetch(`${cfg.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cfg.model,
        temperature: 0,
        max_tokens: maxTokens,
        stream: true,
        messages,
        response_format: { type: 'json_schema', json_schema: { name: 'result', strict: true, schema } },
      }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
  };
  let maxTokens = Math.min(MAX_OUTPUT_TOKENS, Math.max(1024, cfg.maxTokens ?? defaultMaxTokens()));
  let res: Response;
  try {
    res = await send(maxTokens);
  } catch (e) {
    throw new TransientError(`LLM request failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status === 400 && maxTokens > 16_384) {
    const errText = await res.text();
    const fallbackLimit = extractLowerMaxTokens(errText, maxTokens);
    if (fallbackLimit) {
      maxTokens = fallbackLimit;
      try {
        res = await send(maxTokens);
      } catch (e) {
        throw new TransientError(`LLM request failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    } else {
      throw new Error(`LLM responded 400: ${errText.slice(0, 300)}`);
    }
  }
  if (res.status === 429 || res.status >= 500) throw new TransientError(`LLM responded ${res.status}`);
  if (!res.ok) throw new Error(`LLM responded ${res.status}: ${(await res.text()).slice(0, 300)}`);
  // чтение потока — отдельно от разбора JSON: обрыв сети/таймаут посреди генерации повторяемы
  // (медленный провайдер — обычное дело), а вот кривой JSON модели повторять бессмысленно
  let out: LlmRawOutput;
  try {
    out = (res.headers.get('content-type') ?? '').includes('text/event-stream') ? await readSseContent(res) : await readJsonContent(res);
  } catch (e) {
    throw new TransientError(`LLM stream failed: ${e instanceof Error ? e.message : String(e)}`);
  }
  let content: unknown = out.content;
  if (typeof out.content === 'string') {
    if (!out.content.trim()) {
      throw new Error(`LLM returned empty response (model=${cfg.model}, finish=${out.finishReason ?? 'none'})`);
    }
    try {
      content = parseLlmJson(out.content);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const clean = out.content.replace(/\s+/g, ' ').trim();
      const head = clean.slice(0, 80);
      const tail = clean.length > 80 ? clean.slice(-80) : '';
      const suffix = `model=${cfg.model}, finish=${out.finishReason ?? 'none'}, len=${out.content.length}, head=${JSON.stringify(head)}${tail ? `, tail=${JSON.stringify(tail)}` : ''}`;
      if (out.finishReason === 'length') {
        throw new Error(`LLM response truncated by token limit (${suffix})`);
      }
      throw new Error(`LLM returned malformed JSON: ${msg} (${suffix})`);
    }
  }
  if (content === null || typeof content !== 'object') throw new Error(`LLM returned no JSON object (model=${cfg.model}, finish=${out.finishReason ?? 'none'})`);
  return content;
}

interface LlmRawOutput {
  content: string | unknown;
  finishReason: string | null;
}

/** Разбор JSON из ответа модели: снимает markdown-обёртку ```json ... ``` и лишний текст вокруг объекта */
export function parseLlmJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = (fenced ? fenced[1]! : trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '')).trim();
  try {
    return JSON.parse(candidate);
  } catch (firstErr) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        // пробрасываем исходную ошибку парсинга
      }
    }
    throw firstErr;
  }
}

/** Обычный (нестриминговый) ответ: сырое content из choices[0].message (строка или уже объект) */
async function readJsonContent(res: Response): Promise<LlmRawOutput> {
  const body = (await res.json()) as { choices?: { message?: { content?: unknown }; finish_reason?: string | null }[] };
  return {
    content: body.choices?.[0]?.message?.content ?? null,
    finishReason: body.choices?.[0]?.finish_reason ?? null,
  };
}

/** SSE-поток OpenAI-совместимого API: накопление choices[0].delta.content до [DONE] */
async function readSseContent(res: Response): Promise<LlmRawOutput> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  let finishReason: string | null = null;
  const consumeLine = (rawLine: string): boolean => {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return false; // keep-alive и комментарии пропускаем
    const data = line.slice(5).trim();
    if (data === '[DONE]') return true;
    try {
      const parsed = JSON.parse(data) as { choices?: { delta?: { content?: string }; finish_reason?: string | null }[] };
      const choice = parsed.choices?.[0];
      if (choice?.delta?.content) content += choice.delta.content;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
    } catch {
      // обрыв посреди JSON-чанка не должен ронять весь ответ
    }
    return false;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() ?? '';
    for (const line of lines) {
      if (consumeLine(line)) return { content, finishReason };
    }
  }
  buf += dec.decode();
  if (buf.trim()) consumeLine(buf);
  return { content, finishReason };
}

/** Если провайдер отклонил 65536 с 400 из-за потолка конкретной модели (например 16384 или 32768),
    вытаскиваем допустимый лимит из текста ошибки или откатываемся к 16384. */
function extractLowerMaxTokens(errText: string, current: number): number | null {
  if (!/max_(?:output_|completion_)?tokens/i.test(errText)) return null;
  const nums = Array.from(errText.matchAll(/\b(\d{4,6})\b/g))
    .map(m => Number(m[1]))
    .filter(n => n >= 1024 && n < current);
  if (nums.length > 0) return Math.max(...nums);
  return 16_384;
}
