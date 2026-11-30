import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CrmCallsListQuery, TelephonyClickToCallInput, TelephonyConnectionUpsert, TelephonyExtensionUpsert, TelephonyProvider, TelephonyCallDetails } from '@erp/shared';
import { toast } from '@/components/ui';
import { t } from '@/i18n';
import { API_BASE, errorMessage, ok } from '../data/api';
import { engineFor } from '../data/engine';
import { call, useWsId } from '../meta/data';

export type TelephonyConnection = Omit<TelephonyConnectionUpsert, 'apiKey' | 'apiSalt' | 'sttApiKey'> & {
  id: string;
  webhookToken: string;
  webhookUrl: string;
  hasApiKey: boolean;
  hasApiSalt: boolean;
  hasSttApiKey: boolean;
  lastEventAt: string | null;
  lastError: string | null;
};

export interface TelephonyExtension {
  id: string;
  connectionId: string;
  memberId: string;
  memberName: string | null;
  extension: string;
  sipLogin: string | null;
}

export interface TelephonyCall extends TelephonyCallDetails {
  provider: TelephonyProvider;
  fromNumber: string | null;
  toNumber: string | null;
  phoneNorm: string | null;
  extension: string | null;
  memberId: string | null;
  memberName: string | null;
  leadId: string | null;
  leadName: string | null;
  contactId: string | null;
  contactName: string | null;
  companyId: string | null;
  companyName: string | null;
  dealId: string | null;
  dealTitle: string | null;
  activityId: string | null;
  startedAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
}

export const telephonyKey = (ws: string, ...scope: unknown[]) => ['ws', ws, 'telephony', ...scope] as const;
export const telephonyWebhookUrl = (connection: TelephonyConnection) => connection.webhookUrl
  ? new URL(connection.webhookUrl, location.origin).href
  : `${API_BASE()}/hooks/telephony/${connection.provider}/${encodeURIComponent(connection.webhookToken)}`;

const callPath = (id: string) => `/telephony/calls/${encodeURIComponent(id)}`;
export const recordingUrl = (ws: string, id: string) => `${API_BASE()}${callPath(id)}/recording?${new URLSearchParams({ workspace: ws })}`;

export async function fetchCallRecording(ws: string, id: string, signal: AbortSignal) {
  const response = await fetch(recordingUrl(ws, id), {
    credentials: 'include',
    headers: { 'X-Workspace-Id': ws },
    signal,
  });
  if (!response.ok) await ok(response);
  return response.blob();
}

export const fetchCallDetails = (ws: string, id: string) => call<TelephonyCallDetails>(ws, 'GET', callPath(id));

export function useCallDetails(id: string, enabled: boolean) {
  const ws = useWsId();
  return useQuery({ queryKey: telephonyKey(ws, 'call', id), queryFn: () => fetchCallDetails(ws, id), enabled });
}

export function useTelephonyConnections() {
  const ws = useWsId();
  return useQuery({
    queryKey: telephonyKey(ws, 'connections'),
    queryFn: () => call<{ items: TelephonyConnection[] }>(ws, 'GET', '/telephony/connections'),
  });
}

export function useTelephonyExtensions() {
  const ws = useWsId();
  return useQuery({
    queryKey: telephonyKey(ws, 'extensions'),
    queryFn: () => call<{ items: TelephonyExtension[] }>(ws, 'GET', '/telephony/extensions'),
  });
}

export function useTelephonyCalls(filters: CrmCallsListQuery) {
  const ws = useWsId();
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  return useQuery({
    queryKey: telephonyKey(ws, 'calls', query.toString()),
    queryFn: () => call<{ items: TelephonyCall[]; total: number }>(ws, 'GET', `/telephony/calls?${query}`),
  });
}

export function useTelephonySettingsActions() {
  const ws = useWsId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: telephonyKey(ws) });
  const onError = (error: unknown) => toast.error(errorMessage(error));
  return {
    saveConnection: useMutation({
      mutationFn: (body: TelephonyConnectionUpsert) => call<TelephonyConnection>(ws, 'POST', '/telephony/connections', body),
      onSuccess: refresh, onError,
    }),
    deleteConnection: useMutation({
      mutationFn: (id: string) => call<{ ok: true } | null>(ws, 'DELETE', `/telephony/connections/${encodeURIComponent(id)}`),
      onSuccess: refresh, onError,
    }),
    saveExtension: useMutation({
      mutationFn: (body: TelephonyExtensionUpsert) => call<TelephonyExtension>(ws, 'POST', '/telephony/extensions', body),
      onSuccess: refresh, onError,
    }),
    deleteExtension: useMutation({
      mutationFn: (id: string) => call<{ ok: true } | null>(ws, 'DELETE', `/telephony/extensions/${encodeURIComponent(id)}`),
      onSuccess: refresh, onError,
    }),
  };
}

export function useTranscribeCall() {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: telephonyKey(ws, 'transcribe'),
    mutationFn: (id: string) => call<{ ok: true; status: 'pending' }>(ws, 'POST', `${callPath(id)}/transcribe`),
    onSuccess: async () => {
      toast(t('telephony.transcription.queued'));
      engineFor(qc, ws).refresh(['crmActivities']);
      await Promise.all(['telephony', 'leads', 'cases'].map(key => qc.invalidateQueries({ queryKey: ['ws', ws, key] })));
    },
    onError: error => toast.error(errorMessage(error)),
  });
}

export function useClickToCall() {
  const ws = useWsId();
  return useMutation({
    mutationFn: (body: TelephonyClickToCallInput) => call<{ ok: true }>(ws, 'POST', '/telephony/call', body),
    onSuccess: () => { toast(t('telephony.dial.queued')); },
    onError: error => toast.error(errorMessage(error)),
  });
}
