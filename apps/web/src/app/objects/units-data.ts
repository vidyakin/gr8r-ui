/* Реестр квартир и помещений (модуль development, задача 1535): клиентские запросы и импорт из XLSX. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UnitKind, UnitStatus } from '@erp/shared';
import { call, useWsId } from '../meta/data';
import { objectsKey } from './data';

export interface ObjectUnit {
  id: string;
  objectId: string;
  entrance: string;
  floor: number;
  number: string;
  sortOrder: number;
  unitKind: UnitKind;
  layoutCode: string;
  finishPackageId: string | null;
  totalArea: string;
  floorArea: string;
  wallArea: string;
  ceilingArea: string;
  wetZoneArea: string;
  roomsCount: number;
  status: UnitStatus;
  note: string;
  createdAt: string;
  updatedAt: string;
}

export interface ObjectUnitInput {
  entrance?: string;
  floor?: number;
  number: string;
  sortOrder?: number;
  unitKind?: UnitKind;
  layoutCode?: string;
  finishPackageId?: string | null;
  totalArea?: string;
  floorArea?: string;
  wallArea?: string;
  ceilingArea?: string;
  wetZoneArea?: string;
  roomsCount?: number;
  status?: UnitStatus;
  note?: string;
}

export interface ObjectUnitSummary {
  totalArea: string;
  floorArea: string;
  wallArea: string;
  ceilingArea: string;
  wetZoneArea: string;
  entrances: string[];
}

export interface UnitImportColumns {
  number: number;
  entrance?: number | null;
  floor?: number | null;
  unitKind?: number | null;
  layoutCode?: number | null;
  totalArea?: number | null;
  floorArea?: number | null;
  wallArea?: number | null;
  ceilingArea?: number | null;
  wetZoneArea?: number | null;
  roomsCount?: number | null;
  note?: number | null;
}

export interface UnitImportPreview {
  totalRows: number;
  preview: string[][];
  suggestedColumns: Record<string, number | null>;
}

export interface UnitImportResult {
  created: number;
  updated: number;
  skipped: number;
  total: number;
}

export function useObjectUnits(
  objectId: string | undefined,
  params: { q?: string; entrance?: string; unitKind?: UnitKind; status?: UnitStatus } = {},
) {
  const ws = useWsId();
  const sp = new URLSearchParams({ limit: '200' });
  if (params.q) sp.set('q', params.q);
  if (params.entrance !== undefined && params.entrance !== '') sp.set('entrance', params.entrance);
  if (params.unitKind) sp.set('unitKind', params.unitKind);
  if (params.status) sp.set('status', params.status);
  return useQuery({
    queryKey: objectsKey(ws, 'units', objectId, params),
    queryFn: () => call<{ items: ObjectUnit[]; total: number; summary: ObjectUnitSummary }>(ws, 'GET', `/development/objects/${objectId}/units?${sp}`),
    enabled: !!objectId,
  });
}

export function useObjectUnitApi(objectId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'units', objectId) });
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'tree') });
  };

  const create = useMutation({
    mutationFn: (body: ObjectUnitInput) => call<ObjectUnit>(ws, 'POST', `/development/objects/${objectId}/units`, body),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({ unitId, body }: { unitId: string; body: Partial<ObjectUnitInput> }) =>
      call<ObjectUnit>(ws, 'PATCH', `/development/objects/${objectId}/units/${unitId}`, body),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (unitId: string) => call(ws, 'DELETE', `/development/objects/${objectId}/units/${unitId}`),
    onSuccess: invalidate,
  });
  const importPreview = useMutation({
    mutationFn: (body: { fileName: string; dataBase64: string }) =>
      call<UnitImportPreview>(ws, 'POST', `/development/objects/${objectId}/units/import/preview`, body),
  });
  const importUnits = useMutation({
    mutationFn: (body: { fileName: string; dataBase64: string; headerRow: number; updateExisting: boolean; columns: UnitImportColumns }) =>
      call<UnitImportResult>(ws, 'POST', `/development/objects/${objectId}/units/import`, body),
    onSuccess: invalidate,
  });

  return {
    create: create.mutateAsync,
    update: (unitId: string, body: Partial<ObjectUnitInput>) => update.mutateAsync({ unitId, body }),
    remove: remove.mutateAsync,
    importPreview: importPreview.mutateAsync,
    importUnits: importUnits.mutateAsync,
  };
}
