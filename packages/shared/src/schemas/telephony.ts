import { z } from 'zod';

export const TELEPHONY_PROVIDERS = ['mango', 'megafon', 'generic'] as const;
export type TelephonyProvider = (typeof TELEPHONY_PROVIDERS)[number];

export const CALL_DIRECTIONS = ['in', 'out'] as const;
export type CallDirection = (typeof CALL_DIRECTIONS)[number];

export const CALL_STATUSES = ['ringing', 'answered', 'missed', 'failed', 'busy'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];

export const CALL_ASYNC_STATUSES = ['none', 'pending', 'ready', 'failed'] as const;
export type CallAsyncStatus = (typeof CALL_ASYNC_STATUSES)[number];

export const telephonyConnectionUpsertSchema = z.object({
  id: z.string().uuid().optional(),
  provider: z.enum(TELEPHONY_PROVIDERS),
  name: z.string().trim().max(120).default(''),
  enabled: z.boolean().default(true),
  apiUrl: z.string().trim().url().max(500).nullable().optional(),
  apiKey: z.string().trim().max(500).optional(),
  apiSalt: z.string().trim().max(500).optional(),
  autoCreateLead: z.boolean().default(true),
  autoTaskOnMissed: z.boolean().default(true),
  smartRouting: z.boolean().default(true),
  downloadRecordings: z.boolean().default(true),
  autoTranscribe: z.boolean().default(false),
  autoSummarize: z.boolean().default(false),
  sttBaseUrl: z.string().trim().url().max(500).nullable().optional(),
  sttModel: z.string().trim().max(200).nullable().optional(),
  sttLanguage: z.string().trim().max(16).nullable().optional(),
  sttApiKey: z.string().trim().max(500).optional(),
});
export type TelephonyConnectionUpsert = z.infer<typeof telephonyConnectionUpsertSchema>;

export const telephonyExtensionUpsertSchema = z.object({
  connectionId: z.string().uuid(),
  memberId: z.string().uuid(),
  extension: z.string().trim().min(1).max(64),
  sipLogin: z.string().trim().max(120).nullable().optional(),
});
export type TelephonyExtensionUpsert = z.infer<typeof telephonyExtensionUpsertSchema>;

export const telephonyClickToCallSchema = z.object({
  phone: z.string().trim().min(3).max(64),
  connectionId: z.string().uuid().optional(),
  leadId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  dealId: z.string().uuid().optional(),
});
export type TelephonyClickToCallInput = z.infer<typeof telephonyClickToCallSchema>;

export const crmCallsListQuerySchema = z.object({
  direction: z.enum(CALL_DIRECTIONS).optional(),
  status: z.enum(CALL_STATUSES).optional(),
  memberId: z.string().uuid().optional(),
  leadId: z.string().uuid().optional(),
  contactId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  dealId: z.string().uuid().optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
export type CrmCallsListQuery = z.infer<typeof crmCallsListQuerySchema>;

export const genericTelephonyWebhookSchema = z.object({
  event: z.enum(['ringing', 'answered', 'ended', 'recording']),
  externalId: z.string().trim().min(1).max(200),
  direction: z.enum(CALL_DIRECTIONS).default('in'),
  status: z.enum(CALL_STATUSES).optional(),
  fromNumber: z.string().trim().max(64).default(''),
  toNumber: z.string().trim().max(64).default(''),
  extension: z.string().trim().max(64).optional(),
  startedAt: z.string().optional(),
  answeredAt: z.string().optional(),
  endedAt: z.string().optional(),
  durationSec: z.number().int().min(0).optional(),
  talkSec: z.number().int().min(0).optional(),
  recordingExternalId: z.string().trim().max(300).optional(),
  recordingUrl: z.string().trim().url().max(2000).optional(),
});
export type GenericTelephonyWebhook = z.infer<typeof genericTelephonyWebhookSchema>;

/** Данные звонка, которые API может приложить к касанию CRM. */
export interface TelephonyCallDetails {
  id: string;
  direction: CallDirection;
  status: CallStatus;
  durationSec: number | null;
  talkSec: number | null;
  recordingStatus: CallAsyncStatus;
  transcript: string | null;
  transcriptStatus: CallAsyncStatus;
  aiSummary: string | null;
  aiSummaryStatus: CallAsyncStatus;
}

/** Событие по WebSocket для всплывающей карточки входящего звонка */
export interface TelephonyRingingEvent {
  callId: string;
  direction: CallDirection;
  status: CallStatus;
  phone: string;
  extension: string | null;
  memberId: string | null;
  contact: { id: string; name: string } | null;
  company: { id: string; name: string } | null;
  lead: { id: string; name: string } | null;
  deal: { id: string; title: string } | null;
}

export interface NormalizedCallEvent {
  event: 'ringing' | 'answered' | 'ended' | 'recording' | 'route_lookup';
  externalId: string;
  direction: CallDirection;
  status: CallStatus;
  fromNumber: string;
  toNumber: string;
  clientPhone: string;
  extension: string | null;
  startedAt?: Date;
  answeredAt?: Date;
  endedAt?: Date;
  durationSec?: number;
  talkSec?: number;
  recordingExternalId?: string | null;
  recordingUrl?: string | null;
  rawPayload?: Record<string, unknown>;
}
