/* Клиентские хуки технадзора и дефектовки (модуль development, задача 1539). */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { DefectSeverity, DefectStatus } from '@erp/shared';
import { call, useWsId } from '../meta/data';
import { objectsKey } from './data';

export interface UnitDefect {
  id: string;
  objectId: string;
  unitId: string;
  stageId: string | null;
  title: string;
  description: string;
  roomLabel: string;
  severity: DefectSeverity;
  status: DefectStatus;
  assignedBrigadeId: string | null;
  assignedSubcontractorId: string | null;
  createdBy: string | null;
  verifiedBy: string | null;
  dueDate: string | null;
  fixedAt: string | null;
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
  unitNumber: string;
  unitEntrance: string;
  unitFloor: number;
  stageName: string | null;
  brigadeName: string | null;
  subcontractorName: string | null;
  createdByName: string | null;
  verifiedByName: string | null;
  photoCount: number;
}

export interface UnitDefectCreateInput {
  objectId: string;
  unitId: string;
  stageId?: string | null;
  title: string;
  description?: string;
  roomLabel?: string;
  severity?: DefectSeverity;
  status?: DefectStatus;
  assignedBrigadeId?: string | null;
  assignedSubcontractorId?: string | null;
  dueDate?: string | null;
}

export type UnitDefectUpdateInput = Partial<Omit<UnitDefectCreateInput, 'objectId' | 'unitId'>>;

export interface UnitDefectFilters {
  objectId?: string;
  unitId?: string;
  stageId?: string;
  status?: DefectStatus;
  severity?: DefectSeverity;
  overdue?: boolean;
  q?: string;
}

export function useUnitDefects(filters: UnitDefectFilters | undefined) {
  const ws = useWsId();
  const sp = new URLSearchParams({ limit: '200' });
  if (filters?.objectId) sp.set('objectId', filters.objectId);
  if (filters?.unitId) sp.set('unitId', filters.unitId);
  if (filters?.stageId) sp.set('stageId', filters.stageId);
  if (filters?.status) sp.set('status', filters.status);
  if (filters?.severity) sp.set('severity', filters.severity);
  if (filters?.overdue) sp.set('overdue', '1');
  if (filters?.q) sp.set('q', filters.q);

  return useQuery({
    queryKey: objectsKey(ws, 'defects', filters?.objectId ?? '', filters ?? {}),
    queryFn: () => call<{ items: UnitDefect[]; total: number; openCount: number }>(ws, 'GET', `/development/defects?${sp}`),
    enabled: !!filters?.objectId || !!filters?.unitId,
  });
}

export function useUnitDefectApi(objectId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'defects', objectId) });
    void qc.invalidateQueries({ queryKey: objectsKey(ws, 'grid', objectId) });
  };

  const create = useMutation({
    mutationFn: (body: UnitDefectCreateInput) => call<UnitDefect>(ws, 'POST', '/development/defects', body),
    onSuccess: invalidate,
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: UnitDefectUpdateInput }) => call<UnitDefect>(ws, 'PATCH', `/development/defects/${id}`, body),
    onSuccess: invalidate,
  });

  const remove = useMutation({
    mutationFn: (id: string) => call(ws, 'DELETE', `/development/defects/${id}`),
    onSuccess: invalidate,
  });

  return {
    create: create.mutateAsync,
    update: (id: string, body: UnitDefectUpdateInput) => update.mutateAsync({ id, body }),
    remove: remove.mutateAsync,
    invalidate,
  };
}
