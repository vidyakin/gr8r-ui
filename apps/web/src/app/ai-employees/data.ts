import { useQuery } from '@tanstack/react-query';
import type { AiAdapterInput, AiModelProfileInput, AiEmployeeDetails, AiEmployeeVersionInput, AiEmployeeCitation } from '@erp/shared';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';

export type AiAdapter = Omit<AiAdapterInput, 'apiKey'> & { id: string; hasApiKey: boolean };
export type AiModelProfile = AiModelProfileInput & { id: string };

export const aiKey = (ws: string, resource?: string) =>
  resource ? ['ws', ws, 'ai-employees', resource] as const : ['ws', ws, 'ai-employees'] as const;

export function useAiProviders(admin: boolean) {
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const enabled = ready && admin;
  const adapters = useQuery({ queryKey: aiKey(ws, 'adapters'), enabled, queryFn: () => call<AiAdapter[]>(ws, 'GET', '/ai-adapters') });
  const models = useQuery({ queryKey: aiKey(ws, 'profiles'), enabled, queryFn: () => call<AiModelProfile[]>(ws, 'GET', '/ai-model-profiles') });
  return { ws, ready, adapters, models };
}

export type AiEmployeeSummary = Pick<AiEmployeeDetails, 'name' | 'roleTitle' | 'avatar' | 'isActive'> & { id: string; canChat: boolean };
export type AiEmployeeConfig = AiEmployeeSummary & AiEmployeeDetails & { currentVersionId: string; clientTeamId: string | null };
export type AiEmployee = AiEmployeeSummary | AiEmployeeConfig;
export type AiEmployeeVersion = AiEmployeeVersionInput & {
  id: string; versionNum: number; createdAt: string; styleProfileJson: unknown;
};
export interface EmployeeChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: AiEmployeeCitation[];
  errorCode: string | null;
}
export interface EmployeeChatReply {
  sessionId: string;
  artifactId: string | null;
  answer: string | null;
  citations: AiEmployeeCitation[];
  errorCode: string | null;
}

export function useAiEmployees(filter: { companyId?: string; projectId?: string } = {}) {
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const params = new URLSearchParams(filter);
  const query = params.toString();
  return useQuery({
    queryKey: [...aiKey(ws, 'list'), query], enabled: ready,
    queryFn: () => call<AiEmployee[]>(ws, 'GET', '/ai-employees' + (query ? '?' + query : '')),
  });
}

export function useEmployeeVersions(id: string) {
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  return useQuery({
    queryKey: [...aiKey(ws, 'versions'), id], enabled: ready,
    queryFn: () => call<AiEmployeeVersion[]>(ws, 'GET', '/ai-employees/' + id + '/versions'),
  });
}

export function useAiClientKnowledge(filter: { companyId?: string; projectId?: string } | undefined) {
  const ws = useWsId();
  const ready = useModuleReady('ai_employees');
  const query = new URLSearchParams(filter).toString();
  return useQuery({
    queryKey: [...aiKey(ws, 'client-knowledge'), query], enabled: ready && !!query,
    queryFn: () => call<{
      folders: { id: string; name: string }[];
      docs: { id: string; title: string; folderId: string | null }[];
    }>(ws, 'GET', '/ai-employees/client-knowledge?' + query),
  });
}
