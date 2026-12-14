/* PLM Exchange на клиенте: буфер пакетов, ручные сопоставления, применение и реестр связей.

   Особенность API: колонки jsonb (payload, diff, summary, mappings) уходят в браузер как `unknown`,
   поэтому форма описана здесь типами PlmDiff/PlmSummary/PlmBatch… и приводится к ним один раз — на границе
   хуков. Если серверная форма изменится, менять придётся только этот файл и компоненты раздела. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PlmExchangePackage, PlmMappingPatch } from '@erp/shared';
// Типы патча сопоставлений нужны компонентам — отдаём их вместе с хуками
export type { PlmExchangePackage, PlmMappingPatch };
import { API_BASE, apiFor, ok } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { useWsId } from '../meta/data';

/** Предел размера пакета. Совпадает с PLM_UPLOAD_MAX_BYTES из @erp/shared/plm-upload;
    импортировать сам модуль нельзя — он тянет в бандл xlsx и xmldom ради парсинга на сервере. */
export const PLM_MAX_BYTES = 5 * 1024 * 1024;
/** Расширения, которые понимает сервер (разбор — @erp/shared/plm-upload) */
export const PLM_FILE_EXTENSIONS = ['.json', '.xml', '.xlsx'] as const;

export type PlmBatchStatus = 'pending' | 'applied' | 'rejected' | 'error';
export const PLM_BATCH_STATUSES: readonly PlmBatchStatus[] = ['pending', 'applied', 'rejected', 'error'];
export type PlmMatchedRule = 'plm_link' | 'code' | 'sku' | 'name' | 'none';
export type PlmEntityType = 'product' | 'manufactured_item' | 'production_stage';

/** Ссылка на позицию PLM: externalId + ревизия (пустая строка — ревизия не указана) */
export interface PlmRef {
  externalId: string;
  revision?: string;
}
/** Подпись позиции: «material-001 · A» (ревизия не указана — только код) */
export const plmRefLabel = (ref: PlmRef) => (ref.revision ? `${ref.externalId} · ${ref.revision}` : ref.externalId);
/** Ключ позиции — тот же, что plmRefKey в @erp/shared: строка «[externalId, revision]» */
export const plmRefKey = (ref: PlmRef) => JSON.stringify([ref.externalId, ref.revision ?? '']);

/** Строка спецификации в сравнении: значения уже нормализованы сервером (строки decimal) */
export interface PlmLineValues {
  kind: 'material' | 'semi' | 'work' | 'expense' | 'output' | 'waste';
  productId: string | null;
  childItemId: string | null;
  semiMode: string | null;
  qty: string;
  unitFactor: string;
  unitCode: string | null;
  scrapPct: string;
  operation: string;
  workCenterId: string | null;
  hours: string;
  setupHours: string;
  stageId: string | null;
  sortOrder: number;
  note: string;
}

export interface PlmConflict {
  item: PlmRef;
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface PlmBomDiff {
  item: PlmRef;
  added: PlmLineValues[];
  removed: (PlmLineValues & { id: string })[];
  changed: { id: string; before: PlmLineValues; after: PlmLineValues }[];
}

export interface PlmStage {
  id: string;
  name: string;
  sortOrder: number;
  isFinal: boolean;
}

export interface PlmOperation {
  name: string;
  hours: string;
  setupHours: string;
  stageExternalId?: string;
  workCenterId?: string;
  note?: string;
}

export interface PlmRoutingDiff {
  item: PlmRef;
  before: PlmStage[];
  after: PlmStage[];
  operations: PlmOperation[];
}

/** Плановое изменение записи справочника: before = null — запись будет создана */
export interface PlmEntityChange<T> {
  id: string;
  before: T | null;
  after: T;
}

export interface PlmProductValues {
  name: string;
  sku: string;
  description: string;
  unitCode: string;
}

export interface PlmSpecValues {
  name: string;
  code: string;
  revision: string;
  kind: string;
  productId: string | null;
  unitCode: string;
  batchQty: string;
  productionKindId: string | null;
}

export interface PlmPosition {
  item: PlmRef;
  name: string;
  matchedRule: PlmMatchedRule;
  matchedBy: 'manual' | 'auto';
  entityId: string | null;
  productId: string | null;
  specificationId: string | null;
  productKey: string;
  specificationKey: string | null;
  product: PlmEntityChange<PlmProductValues>;
  specification: PlmEntityChange<PlmSpecValues> | null;
}

export interface PlmSubstituteValues {
  productId: string;
  substituteProductId: string;
  ratio: string;
  priority: number;
  note: string;
}

export interface PlmSubstituteChange {
  id: string;
  before: PlmSubstituteValues | null;
  after: PlmSubstituteValues;
}

/** Сравнение пакета с текущими данными ERP — то же, что plm-diff.ts считает на сервере */
export interface PlmDiff {
  positions: PlmPosition[];
  newItems: PlmRef[];
  updatedItems: PlmRef[];
  newRevisions: { item: PlmRef; previousRevisions: string[] }[];
  boms: PlmBomDiff[];
  routings: PlmRoutingDiff[];
  substitutes: PlmSubstituteChange[];
  conflicts: PlmConflict[];
}

export interface PlmSummary {
  items: number;
  newItems: number;
  updatedItems: number;
  newRevisions: number;
  bomLines: { added: number; changed: number; removed: number };
  routings: number;
  substitutes: number;
  attachments: number;
  conflicts: number;
}

export interface PlmBatchListItem {
  id: string;
  source: string;
  status: PlmBatchStatus;
  filename: string | null;
  externalBatchId: string | null;
  ecnNumber: string | null;
  summary: PlmSummary | null;
  createdBy: string | null;
  appliedBy: string | null;
  appliedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Пакет целиком: GET /plm/batches/:id. payload — разобранный канонический пакет */
export interface PlmBatch extends PlmBatchListItem {
  errorMessage: string | null;
  payload: PlmExchangePackage;
  diff: PlmDiff | null;
  mappings: PlmMappingPatch[];
}

export interface PlmBatchesPage {
  items: PlmBatchListItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface PlmLink {
  id: string;
  source: string;
  externalId: string;
  externalRevision: string;
  entityType: PlmEntityType | string;
  entityId: string;
  matchedBy: 'manual' | 'auto';
  matchedRule: string | null;
  externalName: string;
  createdAt: string;
  updatedAt: string;
}

export interface PlmLinksPage {
  items: PlmLink[];
  total: number;
  limit: number;
  offset: number;
}

export const plmKey = (ws: string) => ['ws', ws, 'plm'] as const;

/** Пакеты импорта: фильтр по статусу и постраничная выдача (свежие сверху) */
export function usePlmBatches(filter: { status?: PlmBatchStatus; limit: number; offset: number }) {
  const ws = useWsId();
  const enabled = useModuleReady('plm');
  return useQuery({
    queryKey: [...plmKey(ws), 'batches', filter],
    enabled,
    // summary — jsonb-колонка: приводим к PlmSummary на границе, дальше компоненты видят только числа
    queryFn: () => ok(apiFor(ws).plm.batches.$get({ query: {
      limit: String(filter.limit),
      offset: String(filter.offset),
      ...(filter.status ? { status: filter.status } : {}),
    } })).then(body => body as unknown as PlmBatchesPage),
    placeholderData: prev => prev,
  });
}

/** Пакет с полным сравнением; пока пакет не выбран, запрос не идёт */
export function usePlmBatch(id: string | null) {
  const ws = useWsId();
  const enabled = useModuleReady('plm');
  return useQuery({
    queryKey: [...plmKey(ws), 'batch', id],
    enabled: enabled && !!id,
    queryFn: () => ok(apiFor(ws).plm.batches[':id'].$get({ param: { id: id! } })).then(body => body as unknown as PlmBatch),
  });
}

/** Реестр связей PLM с записями ERP */
export function usePlmLinks(filter: { limit: number; offset: number }) {
  const ws = useWsId();
  const enabled = useModuleReady('plm');
  return useQuery({
    queryKey: [...plmKey(ws), 'links', filter],
    enabled,
    queryFn: () => ok(apiFor(ws).plm.links.$get({ query: {
      limit: String(filter.limit),
      offset: String(filter.offset),
    } })).then(body => body as unknown as PlmLinksPage),
    placeholderData: prev => prev,
  });
}

/** Загрузка файла пакета (multipart). Через fetch, а не hono-клиент: у FormData нет типизированной схемы */
export async function uploadPlmFile(ws: string, file: File) {
  const form = new FormData();
  form.set('file', file);
  const res = await fetch(`${API_BASE()}/plm/batches/upload`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-Workspace-Id': ws },
    body: form,
  });
  return ok<PlmBatch>(res);
}

/**
 * Демо-пакет: скачиваем шаблон JSON у сервера и сразу отправляем его обратно как пакет.
 * Так пользователь видит весь цикл импорта (сравнение → применение) одним нажатием.
 */
export async function uploadPlmDemoPackage(ws: string) {
  const res = await fetch(`${API_BASE()}/plm/template?format=json`, { credentials: 'include', headers: { 'X-Workspace-Id': ws } });
  // Не-2xx приходит JSON-ом ошибки — ok() превратит его в ApiError
  if (!res.ok) await ok(res);
  const text = await res.text();
  return uploadPlmFile(ws, new File([text], 'plm-exchange.json', { type: 'application/json' }));
}

/** Скачивание шаблона: blob сохраняем ссылкой, имя берём из content-disposition */
export async function downloadPlmTemplate(ws: string, format: 'json' | 'xlsx') {
  const res = await fetch(`${API_BASE()}/plm/template?format=${format}`, { credentials: 'include', headers: { 'X-Workspace-Id': ws } });
  if (!res.ok) await ok(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `plm-exchange.${format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // ссылку освобождаем с запасом: браузеру нужно время начать загрузку
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

/** Разрешён ли файл по расширению и размеру (быстрая проверка до отправки на сервер) */
export function plmFileProblem(file: File): 'type' | 'size' | null {
  if (file.size > PLM_MAX_BYTES) return 'size';
  const name = file.name.toLowerCase();
  return PLM_FILE_EXTENSIONS.some(ext => name.endsWith(ext)) ? null : 'type';
}

function usePlmInvalidate() {
  const ws = useWsId();
  const qc = useQueryClient();
  return async () => {
    // Пакеты и связи — всегда; применение меняет ещё и продукцию со спецификациями
    await Promise.all([
      qc.invalidateQueries({ queryKey: plmKey(ws) }),
      qc.invalidateQueries({ queryKey: ['ws', ws, 'production'] }),
      qc.invalidateQueries({ queryKey: ['ws', ws, 'catalog'] }),
    ]);
  };
}

/** Загрузка пакета в буфер: после успеха список и счётчики перечитываются */
export function useUploadPlmBatch() {
  const ws = useWsId();
  const invalidate = usePlmInvalidate();
  return useMutation({
    mutationFn: (file: File) => uploadPlmFile(ws, file),
    onSuccess: invalidate,
  });
}

/** Демо-пакет из шаблона — тот же путь, что у обычной загрузки */
export function useUploadPlmDemo() {
  const ws = useWsId();
  const invalidate = usePlmInvalidate();
  return useMutation({
    mutationFn: () => uploadPlmDemoPackage(ws),
    onSuccess: invalidate,
  });
}

/** Сохранение сопоставлений: сервер пересчитывает сравнение и возвращает пакет целиком */
export function useUpdatePlmMappings(batchId: string) {
  const ws = useWsId();
  const invalidate = usePlmInvalidate();
  return useMutation({
    mutationFn: (mappings: PlmMappingPatch[]) =>
      ok(apiFor(ws).plm.batches[':id'].mappings.$patch({ param: { id: batchId }, json: { mappings } })),
    onSuccess: invalidate,
  });
}

/** Применение пакета: атомарное обновление продукции, спецификаций, маршрутов и связей */
export function useApplyPlmBatch(batchId: string) {
  const ws = useWsId();
  const invalidate = usePlmInvalidate();
  return useMutation({
    mutationFn: () => ok(apiFor(ws).plm.batches[':id'].apply.$post({ param: { id: batchId } })),
    onSuccess: invalidate,
  });
}

export function useRejectPlmBatch(batchId: string) {
  const ws = useWsId();
  const invalidate = usePlmInvalidate();
  return useMutation({
    mutationFn: () => ok(apiFor(ws).plm.batches[':id'].reject.$post({ param: { id: batchId } })),
    onSuccess: invalidate,
  });
}

/** Удаление связи: следующая загрузка сопоставит объект заново (автоматически) */
export function useDeletePlmLink() {
  const ws = useWsId();
  const invalidate = usePlmInvalidate();
  return useMutation({
    mutationFn: (id: string) => ok(apiFor(ws).plm.links[':id'].$delete({ param: { id } })),
    onSuccess: invalidate,
  });
}

/* ---------- ручное сопоставление: значение выпадающего списка ↔ патч для PATCH ---------- */

/** Выбор строки сопоставления: авто, создание новой записи, привязка к товару (p:) или спецификации (s:) */
export type PlmMappingChoice = 'auto' | 'create' | `p:${string}` | `s:${string}`;

/** Есть ли у позиции сохранённая ручная привязка и к чему именно она ведёт */
export function mappingChoice(mapping: PlmMappingPatch | undefined, isSpec: (id: string) => boolean): PlmMappingChoice {
  if (!mapping || mapping.action === 'auto') return 'auto';
  if (mapping.action === 'create') return 'create';
  return `${isSpec(mapping.entityId) ? 's' : 'p'}:${mapping.entityId}`;
}

/** Патч для одной позиции: коэффициент пересчёта передаём только когда он задан */
export function mappingPatch(item: PlmRef, choice: PlmMappingChoice, unitFactor?: string): PlmMappingPatch {
  const ref = { externalId: item.externalId, revision: item.revision ?? '' };
  const factor = unitFactor?.trim();
  if (choice === 'auto') return { ...ref, action: 'auto' };
  if (choice === 'create') return { ...ref, action: 'create', ...(factor ? { unitFactor: factor } : {}) };
  const entityId = choice.slice(2);
  return { ...ref, action: 'link', entityId, ...(factor ? { unitFactor: factor } : {}) };
}

/** Коэффициент пересчёта: пусто — допустимо (пересчёт не нужен), иначе положительное число до 6 знаков — правила plmMappingsPatch */
export const plmFactorProblem = (value: string) =>
  !!value.trim() && (!/^\d{1,12}(?:\.\d{1,6})?$/.test(value.trim()) || Number(value) <= 0);

/* ---------- ревизии и сравнение спецификаций ---------- */

export interface RevisionBrief {
  id: string;
  code: string;
  revision: string;
  revisionStatus: 'draft' | 'review' | 'approved' | 'archived';
  ecnNumber: string;
  ecnNote: string;
  name: string;
}

export interface RevisionCompareResult {
  left: RevisionBrief;
  right: RevisionBrief;
  headerChanges: { field: string; before: string | null; after: string | null }[];
  lines: {
    status: 'added' | 'removed' | 'changed';
    kind: string;
    title: string;
    stageName: string | null;
    before: Record<string, string | null> | null;
    after: Record<string, string | null> | null;
    changedFields: string[];
  }[];
  summary: { added: number; removed: number; changed: number; unchanged: number; headerChanged: number };
}

export function useCreateItemRevision() {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (vars: { itemId: string; revision: string; ecnNumber: string; ecnNote: string; revisionStatus: 'draft' | 'review' | 'approved' }) =>
      ok<{ item: { id: string; revision: string }; linesCopied: number }>(
        apiFor(ws).plm.items[':id']['new-revision'].$post({
          param: { id: vars.itemId },
          json: {
            revision: vars.revision,
            ecnNumber: vars.ecnNumber,
            ecnNote: vars.ecnNote,
            revisionStatus: vars.revisionStatus,
            copyAttachments: false,
          },
        }),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['ws', ws, 'production'] });
    },
  });
}

export function useCompareRevisions(leftId: string | undefined, rightId: string | undefined) {
  const ws = useWsId();
  const enabled = useModuleReady('plm') && !!leftId && !!rightId && leftId !== rightId;
  return useQuery({
    queryKey: ['ws', ws, 'plm', 'compare', leftId, rightId],
    enabled,
    staleTime: 0,
    gcTime: 0,
    queryFn: () =>
      ok<RevisionCompareResult>(
        apiFor(ws).plm.items[':id'].compare.$get({
          param: { id: leftId! },
          query: { otherId: rightId! },
        }),
      ),
  });
}
