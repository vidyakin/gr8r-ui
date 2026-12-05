/* Данные заказов давальца (задача 1386): журнал, карточка, сверка и журнал движений.
   Кэш — под общим ключом документов: изменения заказа меняют остатки давальца на экране переработки. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Tone } from '@/components/ui';
import { call, useWsId } from '../meta/data';
import { docsKey } from '../docs/data';

export const INWARD_STATUSES = ['draft', 'confirmed', 'in_progress', 'completed', 'cancelled'] as const;
export type InwardStatus = (typeof INWARD_STATUSES)[number];

export const INWARD_STATUS_TONE: Record<InwardStatus, Tone> = {
  draft: 'gray',
  confirmed: 'amber',
  in_progress: 'accent',
  completed: 'green',
  cancelled: 'red',
};

export interface InwardOrderListItem {
  id: string;
  number: string;
  date: string;
  status: InwardStatus;
  companyId: string;
  companyName: string;
  contractId: string | null;
  contractNumber: string | null;
  warehouseId: string;
  warehouseName: string;
  plannedFrom: string | null;
  plannedTo: string | null;
  comment: string;
  lineCount: number;
  materialCount: number;
  productCount: number;
  plannedQty: string;
  createdAt: string;
}

export interface InwardBatch {
  batchId: string;
  number: string;
  expiresAt: string | null;
  onHand: string;
  reserved: string;
  available: string;
}

export interface InwardSerial {
  serialId: string;
  serial: string;
  batchNumber: string | null;
  onHand: string;
  reserved: string;
  available: string;
}

export interface InwardOrderLine {
  id: string;
  kind: 'material' | 'product';
  productId: string;
  name: string;
  sku: string;
  unitCode: string;
  qty: string;
  comment: string;
  sortOrder: number;
  trackBatches: boolean;
  trackSerials: boolean;
  received: string;
  consumed: string;
  returnedUnused: string;
  returnedDefect: string;
  reserved: string;
  onHand: string;
  available: string;
  batches: InwardBatch[];
  serials: InwardSerial[];
}

export interface InwardMovement {
  id: string;
  seq: number;
  orderId: string;
  lineId: string | null;
  warehouseId: string;
  productId: string;
  ownerCompanyId: string;
  batchId: string | null;
  serialId: string | null;
  moveKind: 'receipt' | 'reserve' | 'release_reserve' | 'consume' | 'return_unused' | 'return_defect';
  qty: string;
  reason: string;
  movedAt: string;
  batchNumber: string | null;
  serial: string | null;
}

export interface InwardOrderDetail extends Omit<InwardOrderListItem, 'lineCount' | 'materialCount' | 'productCount' | 'plannedQty'> {
  lines: InwardOrderLine[];
  movements: InwardMovement[];
}

export interface InwardReportRow {
  orderId: string;
  orderNumber: string;
  orderDate: string;
  status: InwardStatus;
  companyId: string;
  companyName: string;
  warehouseName: string;
  lineId: string;
  lineKind: 'material' | 'product';
  productId: string;
  productName: string;
  sku: string;
  unitCode: string;
  planned: string;
  received: string;
  consumed: string;
  returnedUnused: string;
  returnedDefect: string;
  reserved: string;
  balance: string;
  available: string;
}

export function useInwardOrders(params: { status?: string; companyId?: string; q?: string } = {}) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'inward-orders', params),
    queryFn: () => {
      const sp = new URLSearchParams({ limit: '200' });
      if (params.status) sp.set('status', params.status);
      if (params.companyId) sp.set('companyId', params.companyId);
      if (params.q) sp.set('q', params.q);
      return call<{ items: InwardOrderListItem[]; total: number }>(ws, 'GET', `/inward-subcontract/orders?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useInwardOrder(id: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'inward-order', id),
    queryFn: () => call<InwardOrderDetail>(ws, 'GET', `/inward-subcontract/orders/${id}`),
    enabled: !!id,
    staleTime: 0,
    retry: false,
  });
}

export function useInwardReport(params: { companyId?: string; status?: string; q?: string } = {}) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'inward-report', params),
    queryFn: () => {
      const sp = new URLSearchParams({ limit: '500' });
      if (params.companyId) sp.set('companyId', params.companyId);
      if (params.status) sp.set('status', params.status);
      if (params.q) sp.set('q', params.q);
      return call<{ items: InwardReportRow[]; total: number }>(ws, 'GET', `/inward-subcontract/report?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

/** Действие по заказу с обновлением кэша документов */
export function useInwardApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return async <T,>(method: string, path: string, json?: unknown): Promise<T | null> => {
    const r = await call<T>(ws, method, path, json);
    void qc.invalidateQueries({ queryKey: docsKey(ws) });
    return r;
  };
}
