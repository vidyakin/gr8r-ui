import type { AiAgentPlan, AiAgentSettings } from '@erp/shared';
import { call } from '../meta/data';

export const aiAgentKey = (ws: string) => ['ws', ws, 'ai-agent'] as const;
const root = '/ai-agent';
const sessions = root + '/sessions';

export interface AgentIntegration {
  settings: AiAgentSettings | null;
  keySet: boolean;
  available: boolean;
}

interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface AgentStatus {
  configured: boolean;
  dailyTokenLimit: number | null;
  limitReached: boolean;
  usage: { workspace: Usage; user: Usage };
}

interface AgentSession {
  id: string;
  title: string;
  updatedAt: string;
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  plan: AiAgentPlan | null;
  confirmedAt: string | null;
  discardedAt: string | null;
  errorCode: string | null;
}

export const agentIntegration = (ws: string) => call<AgentIntegration>(ws, 'GET', root + '/settings');
export const agentStatus = (ws: string) => call<AgentStatus>(ws, 'GET', root + '/status');
export const agentSessions = (ws: string) => call<{ items: AgentSession[] }>(ws, 'GET', sessions);
export const agentSession = (ws: string, id: string) => call<{ session: AgentSession; messages: AgentMessage[] }>(ws, 'GET', `${sessions}/${id}`);
export const createAgentSession = (ws: string) => call<AgentSession>(ws, 'POST', sessions);
export const askAgent = (ws: string, id: string, body: { content: string; locale: string }) =>
  call<{ message: AgentMessage } & Omit<AgentStatus, 'configured'>>(ws, 'POST', `${sessions}/${id}/messages`, body);
export const confirmAgentPlan = (ws: string, sessionId: string, messageId: string) =>
  call<{ message: AgentMessage }>(ws, 'POST', `${sessions}/${sessionId}/messages/${messageId}/confirm`, {});
export const saveAgentIntegration = (ws: string, body: AiAgentSettings & { apiKey?: string | null }) =>
  call<AgentIntegration>(ws, 'PUT', root + '/settings', body);
