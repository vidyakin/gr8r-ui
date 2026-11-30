import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MarkingCodeStatus, MarkingDocumentStatus, MarkingDocumentType, MarkingGroup, MarkingSyncStatus } from '@erp/shared';
import { apiFor, ok } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';

export const markingKey = (ws: string) => ['ws', ws, 'marking'] as const;

export function useMarkingGroups() {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'groups'],
    enabled,
    queryFn: () => call<MarkingGroup[]>(ws, 'GET', '/products/marking/groups'),
  });
}

type MarkingApi = ReturnType<typeof apiFor>['marking'];
type JsonResult<T> = T extends (...args: never[]) => Promise<{ json(): Promise<infer Body> }> ? Body : never;
export type MarkingSettings = JsonResult<MarkingApi['settings']['$get']>[number];
export type MarkingChallenge = JsonResult<MarkingApi['auth']['challenge']['$post']>;
export type MarkingCodesPage = JsonResult<MarkingApi['codes']['$get']>;
export type MarkingCode = MarkingCodesPage['items'][number];
export type MarkingOverview = JsonResult<MarkingApi['overview']['$get']>;
export type MarkingSyncRun = NonNullable<MarkingOverview['lastSync']>;
export type MarkingSyncRunsPage = JsonResult<MarkingApi['sync-runs']['$get']>;
export type MarkingSyncRunRow = MarkingSyncRunsPage['items'][number];
export type MarkingDocumentsPage = JsonResult<MarkingApi['documents']['$get']>;
export type MarkingDocument = MarkingDocumentsPage['items'][number];
export type MarkingCodeEvents = JsonResult<MarkingApi['codes'][':id']['events']['$get']>;
export type MarkingCodeEvent = MarkingCodeEvents['items'][number];

export interface MarkingCodesFilter {
  q?: string;
  status?: string;
  productId?: string;
  ownerInn?: string;
  markingGroup?: string;
  organizationId?: string;
  limit: number;
  offset: number;
}

/** Реестр кодов: поиск по коду или GTIN и фильтры (товар, статус, владелец, группа) */
export function useMarkingCodes(filter: MarkingCodesFilter) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'codes', filter],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.codes.$get({ query: {
      q: filter.q || undefined,
      status: (filter.status || undefined) as MarkingCodeStatus | undefined,
      productId: filter.productId || undefined,
      ownerInn: filter.ownerInn || undefined,
      markingGroup: (filter.markingGroup || undefined) as MarkingGroup | undefined,
      organizationId: filter.organizationId || undefined,
      limit: String(filter.limit),
      offset: String(filter.offset),
    } })),
    placeholderData: prev => prev,
  });
}

/** История событий кода — раскрывается из реестра */
export function useMarkingCodeEvents(codeId: string | null) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'code-events', codeId],
    enabled: enabled && !!codeId,
    queryFn: () => ok(apiFor(ws).marking.codes[':id'].events.$get({ param: { id: codeId! } })),
  });
}

/** Обзор раздела: счётчики статусов, ошибки, последний синк и карточки подключений */
export function useMarkingOverview(organizationId?: string) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'overview', organizationId ?? null],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.overview.$get({ query: organizationId ? { organizationId } : {} })),
    placeholderData: prev => prev,
  });
}

/** Реестр документов ЧЗ (нанесение, ввод и вывод из оборота) */
export function useMarkingDocuments(filter: { docType?: string; status?: string; offset: number; limit: number }) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'documents', filter],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.documents.$get({ query: {
      docType: (filter.docType || undefined) as MarkingDocumentType | undefined,
      status: (filter.status || undefined) as MarkingDocumentStatus | undefined,
      limit: String(filter.limit),
      offset: String(filter.offset),
    } })),
    placeholderData: prev => prev,
  });
}

/** Журнал синхронизаций: ночные и ручные проходы */
export function useMarkingSyncRuns(filter: { status?: string; offset: number; limit: number }) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'sync-runs', filter],
    enabled,
    queryFn: () => ok(apiFor(ws).marking['sync-runs'].$get({ query: {
      status: (filter.status || undefined) as MarkingSyncStatus | undefined,
      limit: String(filter.limit),
      offset: String(filter.offset),
    } })),
    placeholderData: prev => prev,
  });
}

/** Ручной запуск синхронизации по организации; обновляет весь кэш раздела */
export function useRunMarkingSync() {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (organizationId: string) => ok(apiFor(ws).marking.sync.$post({ json: { organizationId } })),
    onSettled: () => qc.invalidateQueries({ queryKey: markingKey(ws) }),
  });
}
export type MarkingOrder = JsonResult<MarkingApi['orders']['$get']>['items'][number];
export type MarkingOrdersPage = JsonResult<MarkingApi['orders']['$get']>;
export type MarkingOrderBasis = JsonResult<MarkingApi['orders']['basis']['$get']>;
