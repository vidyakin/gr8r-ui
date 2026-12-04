/* Распределение затрат по отчёту переработчика (задача 1185) на клиенте: журнал, карточка с долями по строкам
   выпуска, основания для выбора и их строки. Доли считает сервер; в форме то же самое считает чистая функция
   из @erp/shared (allocateLandedCost) — предпросмотр совпадает с проводкой до копейки. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { LandedCostMethod } from '@erp/shared';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { docsKey } from './data';

export const allocationKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'cost-allocations', ...rest] as const;

export interface CostAllocationJournalRow {
  id: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'cancelled';
  method: LandedCostMethod;
  costItemName: string | null;
  processorReportNumber: string | null;
  processorReportDate: string | null;
  comment: string;
  lineCount: number;
  /** null — суммы скрыты (видят admin и owner) */
  total: string | null;
}

export interface CostAllocationJournal {
  items: CostAllocationJournalRow[];
  total: number;
  amount: string | null;
  costVisible: boolean;
}

export interface CostAllocationLine {
  id: string;
  baseDocumentLineId: string;
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  qty: string;
  /** Стоимость строки выпуска (может быть скрыта правами) */
  baseAmount: string | null;
  weight: string;
  amount: string | null;
}

export interface CostAllocationDetail {
  id: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'cancelled';
  comment: string;
  organizationId: string;
  organizationName: string | null;
  method: LandedCostMethod;
  costItemId: string | null;
  costItemName: string | null;
  processorReportId: string | null;
  processorReportNumber: string | null;
  processorReportDate: string | null;
  total: string | null;
  lines: CostAllocationLine[];
}

export interface CostAllocationBaseRow {
  id: string;
  number: string | null;
  date: string;
  total: string | null;
  /** Уже распределённые на отчёт затраты (проведёнными документами) */
  allocatedAmount: string | null;
}

export interface CostAllocationBaseLine {
  lineId: string;
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  qty: string;
  baseAmount: string | null;
  weight: string;
  weightKg: string | null;
}

const periodQuery = (from?: string, to?: string, q?: string) => {
  const sp = new URLSearchParams();
  if (from) sp.set('from', from);
  if (to) sp.set('to', to);
  if (q) sp.set('q', q);
  const s = sp.toString();
  return s ? `?${s}` : '';
};

export function useCostAllocations(params: { from?: string; to?: string; q?: string } = {}) {
  const ws = useWsId();
  return useQuery({
    queryKey: allocationKey(ws, 'list', params),
    queryFn: () => call<CostAllocationJournal>(ws, 'GET', `/cost-allocations${periodQuery(params.from, params.to, params.q)}`),
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useCostAllocation(id: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: allocationKey(ws, 'item', id ?? 'new'),
    queryFn: () => call<CostAllocationDetail>(ws, 'GET', `/cost-allocations/${id}`),
    enabled: !!id,
    staleTime: Infinity,
  });
}

/** Основания для выбора: проведённые отчёты переработчика за период */
export function useCostAllocationBases(params: { from?: string; to?: string; q?: string } = {}, enabled = true) {
  const ws = useWsId();
  return useQuery({
    queryKey: allocationKey(ws, 'bases', params),
    queryFn: () => call<{ items: CostAllocationBaseRow[] }>(ws, 'GET', `/cost-allocations/bases${periodQuery(params.from, params.to, params.q)}`),
    enabled,
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

/** Строки выпуска отчёта-основания (продукция, количество, стоимость, вес) */
export function useCostAllocationBaseLines(documentId: string | null) {
  const ws = useWsId();
  return useQuery({
    queryKey: allocationKey(ws, 'base-lines', documentId ?? ''),
    queryFn: () => call<{ document: { id: string; number: string | null; date: string }; lines: CostAllocationBaseLine[] }>(ws, 'GET', `/cost-allocations/bases/lines?documentId=${documentId}`),
    enabled: !!documentId,
    staleTime: Infinity,
  });
}

/** Тело запроса сохранения: суммы строк отправляются только для ручного распределения */
export interface CostAllocationBody {
  date: string;
  processorReportId?: string;
  costItemId: string | null;
  method: LandedCostMethod;
  amount: string | null;
  comment: string;
  lines?: { id?: string; baseDocumentLineId: string; amount?: string | null }[];
}

/** Изменения документа: создание, сохранение, проведение, отмена проведения, удаление. После любого —
    журнал, карточки и основания перечитываются; проведение меняет себестоимость, поэтому и складские запросы ('docs'). */
export function useCostAllocationApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  const after = async () => {
    await qc.invalidateQueries({ queryKey: allocationKey(ws) });
    await qc.invalidateQueries({ queryKey: docsKey(ws) });
  };
  const run = <T>(path: string, method: string, body?: unknown) => call<T>(ws, method, path, body);
  const wrap = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) => async (...args: A) => {
    try {
      const res = await fn(...args);
      await after();
      return res;
    } catch (e) {
      throw new Error(errorMessage(e));
    }
  };
  return {
    /** Новое распределение по отчёту: строки выпуска заполняет сервер */
    create: wrap((body: CostAllocationBody) => run<CostAllocationDetail>('/cost-allocations', 'POST', body)),
    update: wrap((id: string, body: CostAllocationBody) => run<CostAllocationDetail>(`/cost-allocations/${id}`, 'PATCH', body)),
    post: wrap((id: string) => run<CostAllocationDetail>(`/cost-allocations/${id}/post`, 'POST')),
    unpost: wrap((id: string) => run<CostAllocationDetail>(`/cost-allocations/${id}/unpost`, 'POST')),
    remove: wrap((id: string) => run<{ ok: true }>(`/cost-allocations/${id}`, 'DELETE')),
  };
}
