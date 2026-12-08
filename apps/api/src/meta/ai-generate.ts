/* ИИ-конструктор пользовательских сущностей: по описанию на обычном языке предлагает
   название, ключ, иконку, поле-заголовок и набор типизированных полей (включая select и ref). */
import { isNull } from 'drizzle-orm';
import { z } from 'zod';
import { entities, readAiAgentSettings, readSecret, secretsAvailable, type Db } from '@erp/db';
import { AI_AGENT_API_KEY, aiAgentSettings, CHOICE_COLORS, FIELD_TYPES, keyFromName, type ChoiceColor, type FieldType } from '@erp/shared';
import { completeAiAgent, type AiAgentComplete, type CompletionRequest } from '../ai-agent/provider';
import { AppError } from '../errors';

const ALLOWED_ICONS = [
  'database', 'truck', 'package', 'box', 'users', 'building', 'factory', 'wrench',
  'book', 'briefcase', 'tag', 'star', 'heart', 'globe', 'file-text', 'shopping-cart', 'landmark',
] as const;

const llmResponseSchema = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })).min(1),
});

const rawChoiceSchema = z.object({
  value: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(100),
  color: z.string().optional(),
});

const rawFieldSchema = z.object({
  key: z.string().trim().optional(),
  name: z.string().trim().min(1).max(100),
  type: z.string().trim(),
  required: z.boolean().optional(),
  unique: z.boolean().optional(),
  filterable: z.boolean().optional(),
  options: z
    .object({
      choices: z.array(rawChoiceSchema).max(30).optional(),
      refEntity: z.string().trim().optional(),
      currency: z.string().trim().optional(),
    })
    .optional(),
});

const rawPlanSchema = z.object({
  name: z.string().trim().min(1).max(100),
  key: z.string().trim().optional(),
  icon: z.string().trim().optional(),
  titleFieldName: z.string().trim().min(1).max(100).optional(),
  fields: z.array(rawFieldSchema).max(30).default([]),
});

export interface AiEntityDraftField {
  key: string;
  name: string;
  type: FieldType;
  required: boolean;
  unique: boolean;
  filterable: boolean;
  options: {
    choices?: { value: string; label: string; color: ChoiceColor }[];
    refEntity?: string;
    currency?: string;
  };
}

export interface AiEntityDraft {
  name: string;
  key: string;
  icon: string;
  titleFieldName: string;
  fields: AiEntityDraftField[];
}

function extractJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('No JSON object found');
  return JSON.parse(candidate.slice(start, end + 1));
}

export async function draftEntityWithAi(opts: {
  db: Db;
  workspaceId: string;
  txTimeoutMs: number;
  prompt: string;
  complete?: AiAgentComplete;
}): Promise<AiEntityDraft> {
  const settingsRaw = await readAiAgentSettings(opts.db, opts.workspaceId);
  const parsedSettings = aiAgentSettings.safeParse(settingsRaw);
  const apiKey = secretsAvailable() ? await readSecret(opts.db, opts.workspaceId, AI_AGENT_API_KEY) : null;
  if (!parsedSettings.success || !apiKey) {
    throw new AppError(422, 'ai_agent_not_configured', 'Configure the AI agent in workspace integrations');
  }

  const existing = await opts.db
    .select({ key: entities.key, name: entities.name })
    .from(entities)
    .where(isNull(entities.archivedAt));
  const existingKeys = new Set(existing.map(e => e.key));
  const entityList = existing.map(e => `${e.key} (${e.name})`).join(', ');

  const systemPrompt = [
    'You are an ERP data-model architect. Design a custom entity (registry/table) based on the user request.',
    'Return ONLY a single valid JSON object (no markdown, no explanation) with this exact shape:',
    '{"name":"...","key":"snake_case_2_to_32","icon":"...","titleFieldName":"...","fields":[{"key":"snake_case","name":"...","type":"...","required":false,"unique":false,"filterable":false,"options":{}}]}',
    `Allowed icons: ${ALLOWED_ICONS.join(', ')}.`,
    `Allowed field types: ${FIELD_TYPES.join(', ')}.`,
    `Available entities for ref/refs options.refEntity: ${entityList}.`,
    `Allowed choice colors for select/multi_select: ${CHOICE_COLORS.join(', ')}.`,
    'Rules:',
    '- Respond in the same language as the user prompt for name, titleFieldName, field names and choice labels.',
    '- Keys must be lowercase ASCII snake_case starting with a letter.',
    '- titleFieldName is the main display text field (do NOT repeat it inside fields[]).',
    '- For select/multi_select, include options.choices with value (snake_case), label, color.',
    '- For money, include options.currency (e.g. "RUB", "USD", "EUR").',
    '- For ref/refs, only use options.refEntity from the available entities list.',
    '- Keep fields concise and practical (4 to 12 fields).',
  ].join('\n');

  const req: CompletionRequest = {
    model: parsedSettings.data.model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: opts.prompt },
    ],
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(5_000, Math.min(25_000, opts.txTimeoutMs - 3_000)));
  let rawResp: unknown;
  try {
    rawResp = await (opts.complete ?? completeAiAgent)({ ...parsedSettings.data, apiKey }, req, controller.signal);
  } catch (err) {
    throw new AppError(502, 'ai_agent_provider_error', err instanceof Error ? err.message : 'AI provider error');
  } finally {
    clearTimeout(timer);
  }

  const checked = llmResponseSchema.safeParse(rawResp);
  const content = checked.success ? checked.data.choices[0]?.message.content : null;
  if (!content) throw new AppError(502, 'ai_agent_provider_error', 'AI provider returned an empty response');

  let plan: z.infer<typeof rawPlanSchema>;
  try {
    plan = rawPlanSchema.parse(extractJson(content));
  } catch {
    throw new AppError(502, 'ai_agent_provider_error', 'AI provider returned an invalid entity schema');
  }

  const baseKey = plan.key && /^[a-z][a-z0-9_]{1,31}$/.test(plan.key) ? plan.key : keyFromName(plan.name, 'entity');
  let finalKey = baseKey;
  let suffix = 2;
  while (existingKeys.has(finalKey)) finalKey = `${baseKey.slice(0, 28)}_${suffix++}`;

  const icon = ALLOWED_ICONS.includes(plan.icon as (typeof ALLOWED_ICONS)[number]) ? plan.icon! : 'database';
  const titleFieldName = plan.titleFieldName?.trim() || 'Название';
  const titleKey = keyFromName(titleFieldName, 'name');

  const usedFieldKeys = new Set<string>([titleKey]);
  const fieldTypeSet = new Set<string>(FIELD_TYPES);
  const colorSet = new Set<string>(CHOICE_COLORS);
  const cleanFields: AiEntityDraftField[] = [];

  for (const f of plan.fields) {
    if (!fieldTypeSet.has(f.type)) continue;
    const type = f.type as FieldType;
    let fKey = f.key && /^[a-z][a-z0-9_]{0,31}$/.test(f.key) ? f.key : keyFromName(f.name, 'field');
    if (usedFieldKeys.has(fKey)) {
      let n = 2;
      while (usedFieldKeys.has(`${fKey.slice(0, 28)}_${n}`)) n++;
      fKey = `${fKey.slice(0, 28)}_${n}`;
    }
    const options: AiEntityDraftField['options'] = {};
    if (type === 'select' || type === 'multi_select') {
      const seenVal = new Set<string>();
      const choices = (f.options?.choices ?? [])
        .map(c => {
          const v = c.value && /^[a-zA-Z0-9_-]{1,64}$/.test(c.value) ? c.value : keyFromName(c.label, 'opt');
          if (seenVal.has(v)) return null;
          seenVal.add(v);
          const color: ChoiceColor = c.color && colorSet.has(c.color) ? (c.color as ChoiceColor) : 'gray';
          return { value: v, label: c.label, color };
        })
        .filter((x): x is { value: string; label: string; color: ChoiceColor } => !!x);
      if (!choices.length) continue;
      options.choices = choices;
    } else if (type === 'ref' || type === 'refs') {
      const refEntity = f.options?.refEntity;
      if (!refEntity || !existingKeys.has(refEntity)) continue;
      options.refEntity = refEntity;
    } else if (type === 'money') {
      const cur = f.options?.currency?.toUpperCase();
      if (cur && /^[A-Z]{3}$/.test(cur)) options.currency = cur;
    }
    usedFieldKeys.add(fKey);
    cleanFields.push({
      key: fKey,
      name: f.name,
      type,
      required: !!f.required,
      unique: !!f.unique && type !== 'multi_select' && type !== 'refs' && type !== 'boolean',
      filterable: !!f.filterable,
      options,
    });
  }

  return { name: plan.name, key: finalKey, icon, titleFieldName, fields: cleanFields };
}
