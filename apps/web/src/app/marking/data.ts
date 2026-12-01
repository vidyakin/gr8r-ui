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

/* ---------- выпуск: коды в строках, отчёт о нанесении и ввод в оборот (задача 1379, п. 9 плана) ---------- */

export type ProductionMarking = JsonResult<MarkingApi['production'][':id']['$get']>;
export type ProductionMarkingLine = ProductionMarking['lines'][number];
export type ProductionMarkingDocument = ProductionMarking['documents'][number];
export type ProductionMarkingPrepareResult = JsonResult<MarkingApi['production'][':id']['prepare']['$post']>;
export type ProductionMarkingPrepared = ProductionMarkingPrepareResult['documents'][number];
export type MarkingUnintroducedPage = JsonResult<MarkingApi['unintroduced']['$get']>;
export type MarkingUnintroduced = MarkingUnintroducedPage['items'][number];

/** Блок маркировки выпуска: строки с кодами, документы ЧЗ и проблемы, мешающие отправке */
export function useProductionMarking(docId: string, enabled = true) {
  const ws = useWsId();
  const module = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'production', docId],
    enabled: module && enabled && !!docId,
    queryFn: () => ok(apiFor(ws).marking.production[':id'].$get({ param: { id: docId } })),
  });
}

const productionKey = (ws: string, docId: string) => [...markingKey(ws), 'production', docId] as const;

/** Привязка кодов: список из сканера/файла, автоподбор из напечатанных или только номер ВСД */
export function useAttachProductionCodes(docId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      lines: { lineId: string; auto?: boolean; codes?: string[]; vsdUuid?: string | null }[];
    }) => ok(apiFor(ws).marking.production[':id'].attach.$post({ param: { id: docId }, json: body })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: productionKey(ws, docId) });
      await qc.invalidateQueries({ queryKey: [...markingKey(ws), 'codes'] });
    },
  });
}

/** Подготовка тела отчёта о нанесении и base64 для подписи УКЭП в браузере */
export function usePrepareProductionMarking(docId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => ok(apiFor(ws).marking.production[':id'].prepare.$post({ param: { id: docId } })),
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: productionKey(ws, docId) }); },
  });
}

/** Отправка подписанного отчёта о нанесении; после принятия сервис сам отправляет ввод в оборот */
export function useSendProductionMarking(docId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { documentId: string; signature?: string }) =>
      ok(apiFor(ws).marking.production[':id'].send.$post({ param: { id: docId }, json: body })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: productionKey(ws, docId) });
      await qc.invalidateQueries({ queryKey: [...markingKey(ws), 'documents'] });
      await qc.invalidateQueries({ queryKey: [...markingKey(ws), 'unintroduced'] });
    },
  });
}

/** Ручной опрос статуса документа ЧЗ (то же делает воркер) */
export function usePollMarkingDocument() {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (documentId: string) => ok(apiFor(ws).marking.documents[':id'].poll.$post({ param: { id: documentId } })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: markingKey(ws) });
    },
  });
}

/** Отчёт «Не введено в оборот»: проведённые выпуски с кодами не в статусе `introduced` */
export function useUnintroduced(filter: { organizationId?: string; limit: number; offset: number }) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'unintroduced', filter],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.unintroduced.$get({ query: {
      organizationId: filter.organizationId || undefined,
      limit: String(filter.limit),
      offset: String(filter.offset),
    } })),
    placeholderData: prev => prev,
  });
}
