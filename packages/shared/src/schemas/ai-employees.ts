import { z } from 'zod';
import { isoDate } from './common';
import { localeSchema } from '../i18n';
import { AI_EMPLOYEE_TEMPLATE_KEYS } from '../ai-employee-templates';
import { dec } from '../decimal';

export const AI_ADAPTER_PROVIDERS = ['openai', 'openrouter', 'vllm', 'ollama', 'custom'] as const;
export const AI_ADAPTER_SECRET_PREFIX = 'ai-provider.';
export const AI_PROVIDER_DEFAULT_URL = {
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  vllm: '',
  ollama: '',
  custom: '',
} as const;

const usd = z.string().regex(/^\d{1,8}(?:\.\d{1,6})?$/);
export const aiAdapterInput = z.object({
  name: z.string().trim().min(1).max(120),
  provider: z.enum(AI_ADAPTER_PROVIDERS),
  baseUrl: z.string().trim().url().max(500),
  apiKey: z.string().trim().min(1).max(8192).regex(/^[a-zA-Z0-9._~+/=:-]+$/).nullable().optional(),
  isActive: z.boolean().default(true),
});

export const aiModelProfileInput = z.object({
  adapterId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  modelId: z.string().trim().min(1).max(300),
  inputPricePer1m: usd,
  outputPricePer1m: usd,
  maxTokens: z.number().int().min(1).max(65536),
  temperature: z.string().regex(/^[012](?:\.\d{1,3})?$/).refine(value => dec(value) <= dec('2')),
  monthlyBudgetLimit: usd.nullable(),
});

export type AiAdapterInput = z.infer<typeof aiAdapterInput>;
export type AiModelProfileInput = z.infer<typeof aiModelProfileInput>;

export function aiRunCost(
  profile: Pick<AiModelProfileInput, 'inputPricePer1m' | 'outputPricePer1m'>,
  promptTokens: number,
  completionTokens: number,
): string {
  const scaled = dec(profile.inputPricePer1m) * BigInt(promptTokens) + dec(profile.outputPricePer1m) * BigInt(completionTokens);
  const digits = scaled.toString().padStart(13, '0');
  return `${digits.slice(0, -12)}.${digits.slice(-12)}`;
}

const usageSchema = z.object({
  prompt_tokens: z.number().int().min(0).max(2_147_483_647),
  completion_tokens: z.number().int().min(0).max(2_147_483_647),
});
export const aiCompletionResponse = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().max(500_000) }) })).min(1),
  usage: usageSchema,
});

export const AI_EMPLOYEE_OUTPUTS = ['answer', 'tz', 'protocol', 'tasks_proposal', 'client_reply', 'analysis'] as const;

export const aiEmployeeDetails = z.object({
  name: z.string().trim().min(1).max(120),
  roleTitle: z.string().trim().min(1).max(120),
  avatar: z.string().trim().max(24).default(''),
  modelProfileId: z.string().uuid(),
  companyId: z.string().uuid().nullable().default(null),
  projectId: z.string().uuid().nullable().default(null),
  departmentIds: z.array(z.string().uuid()).max(50).default([]),
  kbFolderIds: z.array(z.string().uuid()).max(50).default([]),
  isActive: z.boolean().default(true),
});

export const aiEmployeeVersionInput = z.object({
  systemPrompt: z.string().trim().min(1).max(20_000),
  outputSchemaKind: z.enum(AI_EMPLOYEE_OUTPUTS).default('answer'),
});

export const aiEmployeeCreate = aiEmployeeDetails.extend({ version: aiEmployeeVersionInput });
export const aiEmployeeChat = z.object({
  question: z.string().trim().min(1).max(4000),
  sessionId: z.string().uuid().optional(),
  artifactId: z.string().uuid().optional(),
});

export type AiEmployeeDetails = z.infer<typeof aiEmployeeDetails>;
export type AiEmployeeVersionInput = z.infer<typeof aiEmployeeVersionInput>;
export interface AiEmployeeCitation {
  index: number;
  itemId: string;
  title: string;
  folderId: string | null;
}

export const AI_EMPLOYEE_SAMPLE_KINDS = ['tz', 'reply', 'protocol', 'spec'] as const;
const sampleKind = z.enum(AI_EMPLOYEE_SAMPLE_KINDS);
export const aiEmployeeSampleInput = z.union([
  z.object({ kind: sampleKind, title: z.string().trim().min(1).max(300), content: z.string().trim().min(1).max(40_000) }).strict(),
  z.object({ kind: sampleKind, itemId: z.string().uuid() }).strict(),
]);
export const aiEmployeeSampleSelection = z.object({
  sampleIds: z.array(z.string().uuid()).min(3).max(5).refine(ids => new Set(ids).size === ids.length),
});

export const aiEmployeeStyleProfile = z.object({
  sampleCount: z.number().int().min(3).max(5),
  sampleKinds: z.array(sampleKind).max(4),
  sentenceWords: z.number().int().min(1).max(100),
  paragraphLines: z.number().int().min(1).max(20),
  headings: z.boolean(),
  bullets: z.boolean(),
  numberedLists: z.boolean(),
  directAddress: z.boolean(),
  closingActions: z.boolean(),
});

export const aiEmployeeVersionSave = aiEmployeeVersionInput.extend({
  baseVersionId: z.string().uuid().optional(),
  styleProfileJson: aiEmployeeStyleProfile.optional(),
});
export type AiEmployeeStyleProfile = z.infer<typeof aiEmployeeStyleProfile>;
export type AiEmployeeSampleInput = z.infer<typeof aiEmployeeSampleInput>;
export type AiEmployeeSampleKind = z.infer<typeof sampleKind>;

export const AI_EMPLOYEE_ARTIFACT_KINDS = ['tz', 'protocol', 'tasks_proposal', 'client_reply', 'analysis'] as const;

const artifactText = z.string().transform(value => value.replaceAll('\0', ''));

export const aiEmployeeArtifactResult = z.object({
  title: artifactText.pipe(z.string().trim().min(1).max(300)),
  contentMd: artifactText.pipe(z.string().trim().min(1).max(40_000)),
  tasks: z.array(z.object({
    title: artifactText.pipe(z.string().trim().min(1).max(250)),
    description: artifactText.pipe(z.string().max(4000)).default(''),
  })).max(20).default([]),
});

export const aiEmployeeArtifactDecision = z.discriminatedUnion('action', [
  z.object({ action: z.literal('submit') }),
  z.object({ action: z.literal('reject') }),
  z.object({ action: z.literal('approve') }),
  z.object({ action: z.literal('save_document'), folderId: z.string().uuid() }),
  z.object({ action: z.literal('create_tasks') }),
]);

export type AiEmployeeArtifactResult = z.infer<typeof aiEmployeeArtifactResult>;
export type AiEmployeeArtifactDecision = z.infer<typeof aiEmployeeArtifactDecision>;

export const aiEmployeeBootstrap = z.object({
  companyId: z.string().uuid(),
  projectId: z.string().uuid().nullable().default(null),
  modelProfileId: z.string().uuid(),
  locale: localeSchema.default('en'),
  roles: z.array(z.enum(AI_EMPLOYEE_TEMPLATE_KEYS)).min(1).max(AI_EMPLOYEE_TEMPLATE_KEYS.length)
    .refine(roles => new Set(roles).size === roles.length),
});

export type AiEmployeeBootstrap = z.infer<typeof aiEmployeeBootstrap>;

const aiUsdRubRate = z.string().regex(/^\d{1,5}(?:\.\d{1,6})?$/).refine(value => dec(value) > 0n);
export const aiEmployeeUsageQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  usdRubRate: aiUsdRubRate.optional(),
}).refine(period => !period.from || !period.to || period.from <= period.to, { path: ['to'] });
export type AiEmployeeUsageQuery = z.infer<typeof aiEmployeeUsageQuery>;

export interface AiEmployeeFlowResult {
  status: 'pending_approval' | 'failed';
  runId: string | null;
  artifactId: string | null;
  errorCode: string | null;
  result: { title: string; kind: typeof AI_EMPLOYEE_ARTIFACT_KINDS[number]; proposedTasks: number } | null;
}

export type AiExpenseLine = {
  dimension: 'total' | 'employee' | 'company' | 'department';
  id: string | null;
  name: string | null;
  runs: number;
  promptTokens: string;
  completionTokens: string;
  costUsd: string;
  costRub: string | null;
};

export type AiBudgetLine = {
  id: string;
  name: string;
  spentUsd: string;
  limitUsd: string;
  state: 'ok' | 'near' | 'reached';
};
