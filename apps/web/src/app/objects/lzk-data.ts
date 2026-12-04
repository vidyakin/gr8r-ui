/* Лимитно-заборные карты объекта (ЛЗК, задача 1538): клиентские запросы, пересчёт и согласование перерасхода. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { call, useWsId } from '../meta/data';
import { objectsKey } from './data';

export interface LzkLimitItem {
  id: string;
  objectId: string;
  unitId: string | null;
  unitNumber: string | null;
  entrance: string;
  floor: number | null;
  brigadeId: string | null;
  brigadeName: string | null;
  productId: string;
  productName: string;
  productSku: string;
  unitCode: string;
  unitSymbol: string;
  limitQty: string;
  extraApprovedQty: string;
  totalLimitQty: string;
  issuedQty: string;
  remainingQty: string;
  overQty: string;
  isOver: boolean;
  usagePct: number;
  extraApprovedBy: string | null;
  extraApprovedByName: string | null;
  extraReason: string;
  updatedAt: string;
}

export interface LzkListResponse {
  items: LzkLimitItem[];
  summary: {
    rowCount: number;
    overCount: number;
    totalLimitQty: string;
    totalExtraQty: string;
    totalIssuedQty: string;
  };
  filters: {
    entrances: string[];
    floors: number[];
  };
}

export interface LzkFilters {
  entrance?: string;
  floor?: number;
  unitId?: string;
  brigadeId?: string;
  overOnly?: boolean;
  q?: string;
}

export function useObjectLzk(objectId: string | undefined, filters: LzkFilters = {}) {
  const ws = useWsId();
  const sp = new URLSearchParams();
  if (filters.entrance) sp.set('entrance', filters.entrance);
  if (filters.floor !== undefined) sp.set('floor', String(filters.floor));
  if (filters.unitId) sp.set('unitId', filters.unitId);
  if (filters.brigadeId) sp.set('brigadeId', filters.brigadeId);
  if (filters.overOnly) sp.set('overOnly', 'true');
  if (filters.q) sp.set('q', filters.q);
  const qs = sp.toString();

  return useQuery({
    queryKey: objectsKey(ws, 'lzk', objectId, filters),
    queryFn: () => call<LzkListResponse>(ws, 'GET', `/development/objects/${objectId}/lzk${qs ? `?${qs}` : ''}`),
    enabled: !!objectId,
  });
}

export function useObjectLzkApi(objectId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const invalidate = () => void qc.invalidateQueries({ queryKey: objectsKey(ws, 'lzk', objectId) });

  const recalculate = useMutation({
    mutationFn: (body: { defaultPackageId?: string | null } = {}) =>
      call<{ created: number; updated: number; totalRows: number }>(ws, 'POST', `/development/objects/${objectId}/lzk/recalculate`, body),
    onSuccess: invalidate,
  });

  const approveExtra = useMutation({
    mutationFn: ({ lzkId, extraQty, reason }: { lzkId: string; extraQty: string; reason: string }) =>
      call(ws, 'POST', `/development/lzk/${lzkId}/approve-extra`, { extraQty, reason }),
    onSuccess: invalidate,
  });

  return {
    recalculate: (body?: { defaultPackageId?: string | null }) => recalculate.mutateAsync(body ?? {}),
    approveExtra: (lzkId: string, extraQty: string, reason: string) => approveExtra.mutateAsync({ lzkId, extraQty, reason }),
    busy: recalculate.isPending || approveExtra.isPending,
  };
}
