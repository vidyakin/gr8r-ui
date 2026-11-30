import { useQuery } from '@tanstack/react-query';
import type { AiAdapterInput, AiModelProfileInput } from '@erp/shared';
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
