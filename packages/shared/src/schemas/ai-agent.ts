import { z } from 'zod';
import { LOCALES } from '../i18n';
import { secretSet } from './secrets';

export const AI_AGENT_API_KEY = 'ai_agent.api_key';

export const aiAgentSettings = z.object({
  modelProfileId: z.string().uuid().nullish().transform(value => value || null),
  baseUrl: z.string().trim().max(1024).url().refine(value => {
    const url = URL.parse(value);
    return url !== null && url.protocol === 'https:' && !url.username && !url.password && !/[?#]/.test(value);
  }).transform(value => new URL(value).href.replace(/\/+$/, '')),
  model: z.string().trim().min(1).max(200),
  dailyTokenLimit: z.number().int().min(0).max(1_000_000_000).nullish().transform(value => value || null),
});
export const aiAgentSettingsUpdate = z.union([
  z.object({
    modelProfileId: z.string().uuid(),
    dailyTokenLimit: aiAgentSettings.shape.dailyTokenLimit,
  }),
  aiAgentSettings.extend({
    modelProfileId: z.null().optional(),
    apiKey: secretSet.shape.value.trim().min(1).regex(/^[!-~]+$/).nullish(),
  }),
]);
export type AiAgentSettings = z.output<typeof aiAgentSettings>;
export type AiAgentSettingsUpdate = z.input<typeof aiAgentSettingsUpdate>;

export const aiAgentPrompt = z.object({
  content: z.string().trim().min(1).max(8000),
  locale: z.enum(LOCALES).optional(),
});

export const aiAgentForecastQuery = z.object({
  days: z.coerce.number().int().min(1).max(360),
  historyDays: z.coerce.number().int().min(1).max(360).default(30),
  warehouseId: z.string().uuid().optional(),
  productId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const AI_AGENT_ACTIONS = [
  'create_task', 'update_task', 'add_comment', 'create_deal', 'update_deal', 'create_lead', 'create_document', 'post_document',
] as const;

export const aiAgentPlan = z.array(z.strictObject({
  action: z.enum(AI_AGENT_ACTIONS),
  recordId: z.string().uuid().nullable(),
  recordLabel: z.string().max(500).optional(),
  fields: z.record(z.string(), z.json()),
  preview: z.record(z.string(), z.json()).optional(),
})).min(1).max(8);

export type AiAgentPlan = z.infer<typeof aiAgentPlan>;
