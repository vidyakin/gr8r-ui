/* Данные ордерной схемы WMS (задача 1219): складские ордера, задания и волны отбора. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  WmsOrderKind,
  WmsOrderStatus,
  WmsTaskKind,
  WmsTaskStatus,
  WmsWaveStatus,
  WmsWaveStrategy,
} from '@erp/shared';
import { toast } from '@/components/ui';
import { errorMessage } from '../data/api';
import { docsKey } from '../docs/data';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';
import { wmsKey } from './wms-data';

export interface WmsOrderItem {
  id: string;
  warehouseId: string;
  warehouseName: string;
  kind: WmsOrderKind;
  number: string;
  status: WmsOrderStatus;
  documentId: string | null;
  documentNumber: string | null;
  documentType: string | null;
  documentStatus: string | null;
  waveId: string | null;
  waveCode: string | null;
  priority: number;
  note: string;
  completedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  lineCount: number;
  totalPlannedQty: string;
  totalFactQty: string;
  taskCount: number;
  doneTaskCount: number;
}

export interface WmsOrderLineItem {
  id: string;
  orderId: string;
  sortOrder: number;
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  plannedQty: string;
  factQty: string;
  binId: string | null;
  binCode: string | null;
  batchNumber: string | null;
  serialNumber: string | null;
  documentLineId: string | null;
}

export interface WmsTaskItem {
  id: string;
  warehouseId: string;
  kind: WmsTaskKind;
  status: WmsTaskStatus;
  priority: number;
  orderId: string | null;
  orderLineId: string | null;
  orderNumber: string | null;
  orderKind: WmsOrderKind | null;
  waveId: string | null;
  waveCode: string | null;
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  fromBinId: string | null;
  fromBinCode: string | null;
  toBinId: string | null;
  toBinCode: string | null;
  plannedQty: string;
  factQty: string;
  batchNumber: string | null;
  serialNumber: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  note: string;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface WmsOrderDetail extends Omit<WmsOrderItem, 'lineCount' | 'totalPlannedQty' | 'totalFactQty' | 'taskCount' | 'doneTaskCount'> {
  lines: WmsOrderLineItem[];
  tasks: WmsTaskItem[];
}

export interface WmsWaveItem {
  id: string;
  warehouseId: string;
  warehouseName: string;
  code: string;
  name: string;
  status: WmsWaveStatus;
  strategy: WmsWaveStrategy;
  priority: number;
  note: string;
  releasedAt: string | null;
  completedAt: string | null;
  createdByName: string | null;
  createdAt: string;
  orderCount: number;
  taskCount: number;
  doneTaskCount: number;
}

export interface WmsWaveDetail extends Omit<WmsWaveItem, 'orderCount' | 'taskCount' | 'doneTaskCount'> {
  orders: { id: string; number: string; status: WmsOrderStatus; priority: number; note: string }[];
  tasks: WmsTaskItem[];
}

export function useWmsOrders(params: { warehouseId: string | null; kind?: WmsOrderKind; status?: WmsOrderStatus; q?: string }) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'orders', params),
    queryFn: async () => {
      const sp = new URLSearchParams();
      if (params.warehouseId) sp.set('warehouseId', params.warehouseId);
      if (params.kind) sp.set('kind', params.kind);
      if (params.status) sp.set('status', params.status);
      if (params.q) sp.set('q', params.q);
      return (await call<{ items: WmsOrderItem[] }>(ws, 'GET', `/wms/orders?${sp}`)).items;
    },
    enabled: !!params.warehouseId && ready,
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useWmsOrder(id: string | null) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'order', id),
    queryFn: () => call<WmsOrderDetail>(ws, 'GET', `/wms/orders/${id}`),
    enabled: !!id && ready,
    staleTime: Infinity,
  });
}

export function useWmsTasks(params: { warehouseId: string | null; kind?: WmsTaskKind; status?: WmsTaskStatus; assigneeId?: string; orderId?: string; waveId?: string }) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'tasks', params),
    queryFn: async () => {
      const sp = new URLSearchParams();
      if (params.warehouseId) sp.set('warehouseId', params.warehouseId);
      if (params.kind) sp.set('kind', params.kind);
      if (params.status) sp.set('status', params.status);
      if (params.assigneeId) sp.set('assigneeId', params.assigneeId);
      if (params.orderId) sp.set('orderId', params.orderId);
      if (params.waveId) sp.set('waveId', params.waveId);
      return (await call<{ items: WmsTaskItem[] }>(ws, 'GET', `/wms/tasks?${sp}`)).items;
    },
    enabled: !!params.warehouseId && ready,
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useWmsWaves(params: { warehouseId: string | null; status?: WmsWaveStatus }) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'waves', params),
    queryFn: async () => {
      const sp = new URLSearchParams();
      if (params.warehouseId) sp.set('warehouseId', params.warehouseId);
      if (params.status) sp.set('status', params.status);
      return (await call<{ items: WmsWaveItem[] }>(ws, 'GET', `/wms/waves?${sp}`)).items;
    },
    enabled: !!params.warehouseId && ready,
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useWmsWave(id: string | null) {
  const ws = useWsId();
  const ready = useModuleReady('wms');
  return useQuery({
    queryKey: wmsKey(ws, 'wave', id),
    queryFn: () => call<WmsWaveDetail>(ws, 'GET', `/wms/waves/${id}`),
    enabled: !!id && ready,
    staleTime: Infinity,
  });
}

export function useWmsOrdersApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return async <T = unknown>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T | null> => {
    try {
      const res = await call<T>(ws, method, path, body);
      await qc.invalidateQueries({ queryKey: wmsKey(ws) });
      await qc.invalidateQueries({ queryKey: docsKey(ws) });
      return res;
    } catch (e) {
      toast.error(errorMessage(e));
      return null;
    }
  };
}
