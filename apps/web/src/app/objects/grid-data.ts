/* Клиентские хуки шахматки выполнения этапов (модуль development, задача 1537). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UnitStageStatus } from '@erp/shared';
import { call, useWsId } from '../meta/data';
import { objectsKey } from './data';
import type { FinishPackage, FinishStage } from './templates-data';

export interface UnitStageCell {
  id: string;
  unitId: string;
  stageId: string;
  status: UnitStageStatus;
  brigadeId: string | null;
  subcontractorId: string | null;
  foremanId: string | null;
  checklistState: { itemId: string; passed: boolean; note?: string }[];
  actId: string | null;
  subActId: string | null;
  note: string;
}

export interface GridUnit {
  id: string;
  entrance: string;
  floor: number;
  number: string;
  unitKind: string;
  layoutCode: string;
  finishPackageId: string | null;
  totalArea: string;
  roomsCount: number;
  status: string;
  progressPct: number;
  openDefects: number;
  stages: Record<string, UnitStageCell>;
}

export interface ObjectGridData {
  stages: FinishStage[];
  packages: FinishPackage[];
  entrances: { entrance: string; floors: { floor: number; units: GridUnit[] }[] }[];
  totalUnits: number;
}

export function useObjectGrid(objectId: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: objectsKey(ws, 'grid', objectId),
    queryFn: () => call<ObjectGridData>(ws, 'GET', `/development/objects/${objectId}/grid`),
    enabled: !!objectId,
  });
}

export function useObjectGridApi(objectId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const inv = () => {
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'grid', objectId) });
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'units', objectId) });
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'tree') });
  };

  const updateStage = useMutation({
    mutationFn: ({ unitId, stageId, body }: { unitId: string; stageId: string; body: { status?: UnitStageStatus; brigadeId?: string | null; checklistState?: { itemId: string; passed: boolean; note?: string }[]; note?: string } }) =>
      call<UnitStageCell>(ws, 'PATCH', `/development/units/${unitId}/stages/${stageId}`, body),
    onSuccess: inv,
  });

  const bulk = useMutation({
    mutationFn: (body: { unitIds: string[]; finishPackageId?: string | null; stageId?: string; status?: UnitStageStatus; brigadeId?: string | null }) =>
      call<{ updated: number }>(ws, 'POST', `/development/objects/${objectId}/units/bulk`, body),
    onSuccess: inv,
  });

  const createAct = useMutation({
    mutationFn: (body: { target: 'customer_act' | 'sub_act'; unitIds?: string[]; stageId?: string; counterpartyId?: string }) =>
      call<{ id: string; number: string; target: string; lineCount: number; stageRecordsClosed: number }>(ws, 'POST', `/development/objects/${objectId}/acts/from-units`, body),
    onSuccess: () => {
      inv();
      void qc.invalidateQueries({ queryKey: objectsKey(ws, 'acts', objectId) });
      void qc.invalidateQueries({ queryKey: objectsKey(ws, 'sub-acts', objectId) });
    },
  });

  return {
    updateStage: (unitId: string, stageId: string, body: { status?: UnitStageStatus; brigadeId?: string | null; checklistState?: { itemId: string; passed: boolean; note?: string }[]; note?: string }) =>
      updateStage.mutateAsync({ unitId, stageId, body }),
    bulk: bulk.mutateAsync,
    createAct: createAct.mutateAsync,
  };
}
