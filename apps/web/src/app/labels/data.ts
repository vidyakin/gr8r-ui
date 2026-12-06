import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LabelTemplateConfig, LabelTemplateCreate, LabelTemplateKind, LabelTemplateUpdate } from '@erp/shared';
import { call, useWsId } from '../meta/data';

export interface LabelTemplate {
  id: string;
  workspaceId: string;
  kind: LabelTemplateKind;
  name: string;
  isDefault: boolean;
  config: LabelTemplateConfig;
  createdAt: string;
  updatedAt: string;
}

export const labelTemplatesKey = (ws: string, kind?: LabelTemplateKind) =>
  kind ? ['label-templates', ws, kind] as const : ['label-templates', ws] as const;

export function useLabelTemplates(kind: LabelTemplateKind) {
  const ws = useWsId();
  return useQuery({
    queryKey: labelTemplatesKey(ws, kind),
    queryFn: () => call<LabelTemplate[]>(ws, 'GET', `/label-templates?kind=${kind}`),
  });
}

export function useCreateLabelTemplate(kind: LabelTemplateKind) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LabelTemplateCreate) => call<LabelTemplate>(ws, 'POST', '/label-templates', body),
    onSuccess: () => qc.invalidateQueries({ queryKey: labelTemplatesKey(ws, kind) }),
  });
}

export function useUpdateLabelTemplate(kind: LabelTemplateKind) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: LabelTemplateUpdate & { id: string }) =>
      call<LabelTemplate>(ws, 'PATCH', `/label-templates/${id}`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: labelTemplatesKey(ws, kind) }),
  });
}

export function useDeleteLabelTemplate(kind: LabelTemplateKind) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => call<{ ok: true }>(ws, 'DELETE', `/label-templates/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: labelTemplatesKey(ws, kind) }),
  });
}
