/* Данные WMS на клиенте (задача 1218): зоны, стеллажи, остатки по ячейкам, правила размещения и ABC/XYZ-анализ. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AbcClass, AbcXyzBasis, AbcXyzCode, WmsBinType, WmsPutawayStrategy, WmsZoneKind, XyzClass } from '@erp/shared';
import { toast } from '@/components/ui';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { useModuleReady } from '../licensing/data';
import { docsKey } from '../docs/data';

export const wmsKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'wms', ...rest] as const;

export interface WmsZone {
  id: string;
  warehouseId: string;
  code: string;
  name: string;
  kind: WmsZoneKind;
  priority: number;
  active: boolean;
  warehouseName?: string;
  rackCount: number;
  binCount: number;
}

export interface WmsRack {
  id: string;
  warehouseId: string;
  zoneId: string | null;
  code: string;
  name: string;
  aisle: string;
  levels: number;
  cellsPerLevel: number;
  sortOrder: number;
  active: boolean;
  zoneCode: string | null;
  zoneName: string | null;
  zoneKind: WmsZoneKind | null;
  binCount: number;
}

export interface WmsBalanceItem {
  warehouseId: string;
  warehouseName: string;
  binId: string;
  binCode: string;
  binName: string;
  binType: WmsBinType;
  zoneId: string | null;
  zoneCode: string | null;
  zoneName: string | null;
  zoneKind: WmsZoneKind | null;
  rackId: string | null;
  rackCode: string | null;
  rackName: string | null;
  maxWeightKg: string | null;
  maxVolumeM3: string | null;
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  weightKg: string | null;
  qty: string;
  itemWeightKg: string | null;
  binWeightKg: string;
  loadPct: string | null;
  abcClass: AbcClass | null;
  xyzClass: XyzClass | null;
}

export interface WmsPutawayRule {
  id: string;
  warehouseId: string;
  name: string;
  priority: number;
  productId: string | null;
  categoryId: string | null;
  abcClass: AbcClass | null;
  xyzClass: XyzClass | null;
  targetZoneId: string | null;
  targetRackId: string | null;
  targetBinId: string | null;
  strategy: WmsPutawayStrategy;
  active: boolean;
  productName: string | null;
  categoryName: string | null;
  targetZoneCode: string | null;
  targetZoneName: string | null;
  targetRackCode: string | null;
  targetBinCode: string | null;
}

export interface WmsPutawaySuggestion {
  productId: string;
  productName: string;
  sku: string;
  qty: string;
  incomingWeightKg: string | null;
  abcClass: AbcClass | null;
  xyzClass: XyzClass | null;
  recommendedBinId: string | null;
  recommendedBinCode: string | null;
  ruleId: string | null;
  ruleName: string | null;
  zoneName: string | null;
  strategy: WmsPutawayStrategy;
  suggestions: {
    binId: string;
    binCode: string;
    binName: string;
    binType: WmsBinType;
    zoneName: string | null;
    rackCode: string | null;
    ruleName: string | null;
    strategy: WmsPutawayStrategy;
    currentQty: string;
    currentWeightKg: string;
    maxWeightKg: string | null;
  }[];
}

export interface WmsAbcXyzItem {
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  demandQty: string;
  demandAmount: string | null;
  abcClass: AbcClass;
  xyzClass: XyzClass;
  combinedClass: AbcXyzCode;
  cv: string;
  sharePct: string;
  cumulativePct: string;
  recommendedZoneKind: WmsZoneKind;
  eventCount: number;
}

export interface WmsAbcXyzReport {
  warehouseId: string;
  days: number;
  cutoffDate: string;
  savedAt: string | null;
  savedCount: number;
  basis: AbcXyzBasis;
  costVisible: boolean;
  items: WmsAbcXyzItem[];
  matrix: Record<AbcXyzCode, {
    code: AbcXyzCode;
    abcClass: AbcClass;
    xyzClass: XyzClass;
    count: number;
    demandQty: string;
    demandAmount: string | null;
    recommendedZoneKind: WmsZoneKind;
  }>;
  totals: { count: number; demandQty: string; demandAmount: string | null };
}

export function useWmsZones(warehouseId: string | null) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'zones', warehouseId),
    queryFn: async () => (await call<{ items: WmsZone[] }>(ws, 'GET', `/wms/zones?warehouseId=${warehouseId}`)).items,
    enabled: !!warehouseId && ready,
    staleTime: Infinity,
  });
}

export function useWmsRacks(warehouseId: string | null) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'racks', warehouseId),
    queryFn: async () => (await call<{ items: WmsRack[] }>(ws, 'GET', `/wms/racks?warehouseId=${warehouseId}`)).items,
    enabled: !!warehouseId && ready,
    staleTime: Infinity,
  });
}

export function useWmsBalances(params: { warehouseId: string | null; zoneId?: string; rackId?: string; abcClass?: string; xyzClass?: string; q?: string }) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'balances', params),
    queryFn: async () => {
      const sp = new URLSearchParams();
      if (params.warehouseId) sp.set('warehouseId', params.warehouseId);
      if (params.zoneId) sp.set('zoneId', params.zoneId);
      if (params.rackId) sp.set('rackId', params.rackId);
      if (params.abcClass) sp.set('abcClass', params.abcClass);
      if (params.xyzClass) sp.set('xyzClass', params.xyzClass);
      if (params.q) sp.set('q', params.q);
      return (await call<{ items: WmsBalanceItem[] }>(ws, 'GET', `/wms/balances?${sp}`)).items;
    },
    enabled: !!params.warehouseId && ready,
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useWmsPutawayRules(warehouseId: string | null) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'putaway-rules', warehouseId),
    queryFn: async () => (await call<{ items: WmsPutawayRule[] }>(ws, 'GET', `/wms/putaway-rules?warehouseId=${warehouseId}`)).items,
    enabled: !!warehouseId && ready,
    staleTime: Infinity,
  });
}

export function useWmsAbcXyz(params: { warehouseId: string | null; days: number; basis: AbcXyzBasis }) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'abc-xyz', params),
    queryFn: () => {
      const sp = new URLSearchParams({ warehouseId: params.warehouseId!, days: String(params.days), basis: params.basis });
      return call<WmsAbcXyzReport>(ws, 'GET', `/wms/abc-xyz?${sp}`);
    },
    enabled: !!params.warehouseId && ready,
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useWmsApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return async <T = unknown>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T | null> => {
    try {
      const res = await call<T>(ws, method, path, body);
      await qc.invalidateQueries({ queryKey: wmsKey(ws) });
      await qc.invalidateQueries({ queryKey: docsKey(ws, 'warehouse-bins') });
      return res;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };
}
