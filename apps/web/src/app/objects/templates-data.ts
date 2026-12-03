/* Клиентские хуки шаблонов отделки и автогенерации сметы (модуль development, задача 1536). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FinishCalcBasis, FinishItemKind } from '@erp/shared';
import { call, useWsId } from '../meta/data';
import { objectsKey } from './data';

export interface FinishStage {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  color: string;
  defaultChecklist: { id: string; title: string }[];
}

export interface FinishPackage {
  id: string;
  code: string;
  name: string;
  description: string;
}

export interface FinishPackageItem {
  id?: string;
  stageId: string | null;
  sortOrder: number;
  kind: FinishItemKind;
  name: string;
  productId: string | null;
  unitCode: string;
  calcBasis: FinishCalcBasis;
  normQty: string;
  wastePct: string;
  price: string;
  costPrice: string | null;
  laborHours: string;
  note: string;
}

export interface FinishPackageDetail extends FinishPackage {
  items: FinishPackageItem[];
}

export interface GeneratedEstimatePreview {
  unitCount: number;
  unitsWithPackage: number;
  sections: {
    stageId: string | null;
    name: string;
    sortOrder: number;
    items: {
      kind: FinishItemKind;
      name: string;
      unitCode: string;
      qty: string;
      price: string;
      costPrice: string | null;
      amount: string;
      costAmount: string | null;
    }[];
  }[];
  totals: { revenue: string; cost: string | null; laborHours: string };
}

export const templatesKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'dev-templates', ...rest] as const;

export function useFinishStages(enabled = true) {
  const ws = useWsId();
  return useQuery({
    queryKey: templatesKey(ws, 'stages'),
    queryFn: () => call<{ items: FinishStage[] }>(ws, 'GET', '/development/stages').then(r => r.items),
    enabled,
  });
}

export function useFinishPackages(enabled = true) {
  const ws = useWsId();
  return useQuery({
    queryKey: templatesKey(ws, 'packages'),
    queryFn: () => call<{ items: FinishPackage[] }>(ws, 'GET', '/development/packages').then(r => r.items),
    enabled,
  });
}

export function useFinishPackage(id: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: templatesKey(ws, 'package', id),
    queryFn: () => call<FinishPackageDetail>(ws, 'GET', `/development/packages/${id}`),
    enabled: !!id,
  });
}

export function useFinishTemplateApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  const invStages = () => void qc.invalidateQueries({ queryKey: templatesKey(ws, 'stages') });
  const invPkgs = () => void qc.invalidateQueries({ queryKey: templatesKey(ws, 'packages') });

  const createStage = useMutation({
    mutationFn: (body: { code: string; name: string; sortOrder?: number; color?: string }) => call<FinishStage>(ws, 'POST', '/development/stages', body),
    onSuccess: invStages,
  });
  const deleteStage = useMutation({
    mutationFn: (id: string) => call(ws, 'DELETE', `/development/stages/${id}`),
    onSuccess: invStages,
  });
  const createPackage = useMutation({
    mutationFn: (body: { code: string; name: string; description?: string }) => call<FinishPackage>(ws, 'POST', '/development/packages', body),
    onSuccess: invPkgs,
  });
  const archivePackage = useMutation({
    mutationFn: (id: string) => call(ws, 'DELETE', `/development/packages/${id}`),
    onSuccess: invPkgs,
  });
  const saveItems = useMutation({
    mutationFn: ({ id, items }: { id: string; items: Omit<FinishPackageItem, 'id' | 'costPrice'> & { costPrice?: string }[] | FinishPackageItem[] }) =>
      call<FinishPackageDetail>(ws, 'PUT', `/development/packages/${id}/items`, {
        items: (items as FinishPackageItem[]).map(it => ({ ...it, costPrice: it.costPrice ?? '0' })),
      }),
    onSuccess: (_, { id }) => void qc.invalidateQueries({ queryKey: templatesKey(ws, 'package', id) }),
  });

  return {
    createStage: createStage.mutateAsync,
    deleteStage: deleteStage.mutateAsync,
    createPackage: createPackage.mutateAsync,
    archivePackage: archivePackage.mutateAsync,
    saveItems: (id: string, items: FinishPackageItem[]) => saveItems.mutateAsync({ id, items }),
  };
}

export function useGenerateEstimateApi(objectId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const preview = useMutation({
    mutationFn: (body: { defaultPackageId?: string | null }) =>
      call<GeneratedEstimatePreview>(ws, 'POST', `/development/objects/${objectId}/generate-estimate/preview`, body),
  });
  const generate = useMutation({
    mutationFn: (body: { defaultPackageId?: string | null; estimateName?: string }) =>
      call<{ estimateId: string; sectionCount: number; itemCount: number }>(ws, 'POST', `/development/objects/${objectId}/generate-estimate`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ws', ws, 'estimates'] });
      void qc.invalidateQueries({ queryKey: objectsKey(ws, 'tree') });
      void qc.invalidateQueries({ queryKey: objectsKey(ws, 'lzk', objectId) });
    },
  });
  return { preview: preview.mutateAsync, generate: generate.mutateAsync };
}
