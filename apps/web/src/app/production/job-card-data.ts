/* Пооперационный учёт заказа на производство (Job Card, задача 1388) на клиенте: операции с материалами
   и выпуском, НЗП по этапам и действия — списать материалы, выпустить полуфабрикат, передать операцию
   на сторону. Данные — в кэше TanStack Query под ключом ['ws', id, 'production-orders', 'operation-jobs', …]. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui';
import { t } from '@/i18n';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';

/** Материал операции: норма состава, списано и осталось */
export interface JobMaterial {
  componentId: string;
  productId: string;
  productName: string;
  unitCode: string;
  plannedQty: string;
  issuedQty: string;
  /** Стоимость списанного; null — нет доступа к себестоимости */
  issuedCost: string | null;
  leftQty: string;
}

/** Выпуск операции */
export interface JobOutput {
  itemId: string;
  itemName: string;
  productId: string | null;
  qty: string;
  cost: string | null;
}

/** Операция заказа с пооперационным учётом */
export interface OperationJob {
  operationId: string;
  operationName: string;
  itemId: string;
  itemName: string;
  stageId: string | null;
  stageName: string;
  memberId: string;
  memberName: string;
  workCenterId: string | null;
  plannedQty: string;
  doneQty: string;
  issuedCost: string | null;
  outputQty: string;
  outputCost: string | null;
  /** НЗП операции: материалы минус выпуск */
  wipCost: string | null;
  materials: JobMaterial[];
  outputs: JobOutput[];
  subcontractOrderId: string | null;
  subcontractNumber: string | null;
}

/** НЗП этапа */
export interface OperationStageWip {
  stageId: string | null;
  stageName: string;
  sortOrder: number;
  issuedCost: string | null;
  outputQty: string;
  outputCost: string | null;
  wipCost: string | null;
  operations: { operationId: string; operationName: string; issuedCost: string | null; wipCost: string | null }[];
}

/** Пооперационный учёт заказа целиком */
export interface OperationJobs {
  orderId: string;
  orderNumber: string | null;
  operations: OperationJob[];
  stages: OperationStageWip[];
  total: { issuedCost: string | null; outputQty: string; outputCost: string | null; wipCost: string | null };
}

export const operationJobsKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'production-orders', 'operation-jobs', ...rest] as const;

/** Пооперационный учёт заказа: операции, материалы, выпуск и НЗП по этапам */
export function useOperationJobs(orderId: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: operationJobsKey(ws, orderId), queryFn: () => call<OperationJobs>(ws, 'GET', `/production-orders/${orderId}/operation-jobs`), enabled: !!orderId, staleTime: 30_000 });
}

/** Действия пооперационного учёта: списание материалов, выпуск, передача на сторону */
export function useOperationJobsApi(orderId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const settle = () => {
    void qc.invalidateQueries({ queryKey: operationJobsKey(ws) });
    void qc.invalidateQueries({ queryKey: ['ws', ws, 'production-orders'] });
    void qc.invalidateQueries({ queryKey: ['ws', ws, 'docs'] });
    void qc.invalidateQueries({ queryKey: ['ws', ws, 'production'] });
  };
  const fail = (e: unknown) => toast.error(errorMessage(e));

  const issue = useMutation({
    mutationFn: (v: { operationId: string; date?: string; lines: { componentId: string; qty: string }[] }) =>
      call<OperationJobs>(ws, 'POST', `/production-orders/${orderId}/operations/${v.operationId}/materials`, { date: v.date, lines: v.lines }),
    onSuccess: () => {
      toast(t('production.job.materialsIssued'));
      settle();
    },
    onError: fail,
  });
  const output = useMutation({
    mutationFn: (v: { operationId: string; itemId: string; qty: string; date?: string }) =>
      call<OperationJobs>(ws, 'POST', `/production-orders/${orderId}/operations/${v.operationId}/output`, { itemId: v.itemId, qty: v.qty, date: v.date }),
    onSuccess: () => {
      toast(t('production.job.outputSaved'));
      settle();
    },
    onError: fail,
  });
  const subcontract = useMutation({
    mutationFn: (v: { operationId: string; supplierId?: string | null; date?: string; comment?: string }) =>
      call<{ id: string; number: string | null; jobs: OperationJobs }>(ws, 'POST', `/production-orders/${orderId}/operations/${v.operationId}/subcontract`, { supplierId: v.supplierId ?? null, date: v.date, comment: v.comment ?? '' }),
    onSuccess: r => {
      toast(r.number ? t('production.job.subcontractCreated', { number: r.number }) : t('production.job.subcontractCreatedNoNumber'));
      settle();
    },
    onError: fail,
  });
  return { issue, output, subcontract };
}
