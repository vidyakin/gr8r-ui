import { useQuery } from '@tanstack/react-query';
import type { MarkingGroup } from '@erp/shared';
import { apiFor } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';

export const markingKey = (ws: string) => ['ws', ws, 'marking'] as const;

export function useMarkingGroups() {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: [...markingKey(ws), 'groups'],
    enabled,
    queryFn: () => call<MarkingGroup[]>(ws, 'GET', '/products/marking/groups'),
  });
}

type MarkingApi = ReturnType<typeof apiFor>['marking'];
type JsonResult<T> = T extends (...args: never[]) => Promise<{ json(): Promise<infer Body> }> ? Body : never;
export type MarkingSettings = JsonResult<MarkingApi['settings']['$get']>[number];
export type MarkingChallenge = JsonResult<MarkingApi['auth']['challenge']['$post']>;
export type MarkingCodesPage = JsonResult<MarkingApi['codes']['$get']>;
export type MarkingOrder = JsonResult<MarkingApi['orders']['$get']>['items'][number];
export type MarkingOrdersPage = JsonResult<MarkingApi['orders']['$get']>;
export type MarkingOrderBasis = JsonResult<MarkingApi['orders']['basis']['$get']>;