/* Данные и хуки раздела «Тендеры». */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  TenderConvertInput,
  TenderCreate,
  TenderPlatformCreate,
  TenderPlatformUpdate,
  TenderRoundCreate,
  TenderRoundKind,
  TenderRoundStatus,
  TenderRoundUpdate,
  TenderSecurityKind,
  TenderStage,
  TenderType,
  TenderUpdate,
} from '@erp/shared';
import { call, useWsId } from '../meta/data';

export interface TenderPlatform {
  id: string;
  name: string;
  url: string;
  note: string;
  isActive: boolean;
}

export interface TenderItem {
  id: string;
  number: string;
  title: string;
  tenderType: TenderType;
  stage: TenderStage;
  customerId: string | null;
  customerName: string | null;
  managerId: string | null;
  managerName: string | null;
  platformId: string | null;
  platformName: string | null;
  platformUrl: string | null;
  platform: string;
  externalNumber: string;
  externalUrl: string;
  address: string;
  nmck: string | null;
  submittedPrice: string | null;
  submissionDeadline: string | null;
  biddingDate: string | null;
  hasSecurity: boolean;
  bidSecurityKind: TenderSecurityKind;
  bidSecurityAmount: string | null;
  bidSecurityReturnDate: string | null;
  contractSecurityKind: TenderSecurityKind;
  contractSecurityAmount: string | null;
  contractSecurityReturnDate: string | null;
  allowRebidding: boolean;
  objectId: string | null;
  objectNumber: string | null;
  objectIsDraft: boolean | null;
  convertedAt: string | null;
  lostReason: string;
  note: string;
  roundCount: number;
  canSeeCost: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TenderRound {
  id: string;
  tenderId: string;
  roundNumber: number;
  kind: TenderRoundKind;
  roundDate: string;
  proposedPrice: string;
  costEstimate: string | null;
  marginAmount: string | null;
  marginPct: string | null;
  status: TenderRoundStatus;
  note: string;
}

export interface TenderEstimateSummary {
  estimateId: string;
  revenue: string;
  cost: string | null;
  margin: string | null;
  marginPct: string | null;
}

export interface TenderDetail extends TenderItem {
  rounds: TenderRound[];
  estimate: TenderEstimateSummary | null;
}

export const tendersKey = (ws: string | null) => ['tenders', ws] as const;

export function useTenders(params: { q?: string; stage?: string; tenderType?: string; archived?: string }) {
  const ws = useWsId();
  const sp = new URLSearchParams();
  if (params.q) sp.set('q', params.q);
  if (params.stage) sp.set('stage', params.stage);
  if (params.tenderType) sp.set('tenderType', params.tenderType);
  if (params.archived) sp.set('archived', params.archived);
  sp.set('limit', '200');
  const qs = sp.toString();
  return useQuery({
    queryKey: [...tendersKey(ws), 'list', qs],
    enabled: !!ws,
    queryFn: () => call<{ items: TenderItem[]; total: number }>(ws!, 'GET', `/tenders?${qs}`),
  });
}

export function useTender(id: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: [...tendersKey(ws), 'detail', id],
    enabled: !!ws && !!id,
    queryFn: () => call<TenderDetail>(ws!, 'GET', `/tenders/${id}`),
  });
}

export function useTenderPlatforms() {
  const ws = useWsId();
  return useQuery({
    queryKey: [...tendersKey(ws), 'platforms'],
    enabled: !!ws,
    queryFn: () => call<{ items: TenderPlatform[] }>(ws!, 'GET', '/tenders/platforms').then(r => r.items),
  });
}

export function useTenderApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  const inv = () => void qc.invalidateQueries({ queryKey: tendersKey(ws) });
  return {
    createPlatform: (body: TenderPlatformCreate) =>
      call<TenderPlatform>(ws!, 'POST', '/tenders/platforms', body).then(r => (inv(), r)),
    updatePlatform: (id: string, body: TenderPlatformUpdate) =>
      call<TenderPlatform>(ws!, 'PATCH', `/tenders/platforms/${id}`, body).then(r => (inv(), r)),
    deletePlatform: (id: string) =>
      call<{ ok: true }>(ws!, 'DELETE', `/tenders/platforms/${id}`).then(r => (inv(), r)),
    create: (body: TenderCreate) =>
      call<TenderDetail>(ws!, 'POST', '/tenders', body).then(r => (inv(), r)),
    update: (id: string, body: TenderUpdate) =>
      call<TenderDetail>(ws!, 'PATCH', `/tenders/${id}`, body).then(r => (inv(), r)),
    archive: (id: string) =>
      call<TenderDetail>(ws!, 'POST', `/tenders/${id}/archive`).then(r => (inv(), r)),
    restore: (id: string) =>
      call<TenderDetail>(ws!, 'POST', `/tenders/${id}/restore`).then(r => (inv(), r)),
    ensureEstimateObject: (id: string) =>
      call<{ objectId: string }>(ws!, 'POST', `/tenders/${id}/estimate-object`).then(r => (inv(), r)),
    convert: (id: string, body: TenderConvertInput) =>
      call<{ objectId: string }>(ws!, 'POST', `/tenders/${id}/convert`, body).then(r => {
        inv();
        void qc.invalidateQueries({ queryKey: ['objects', ws] });
        return r;
      }),
    addRound: (id: string, body: TenderRoundCreate) =>
      call<TenderRound>(ws!, 'POST', `/tenders/${id}/rounds`, body).then(r => (inv(), r)),
    updateRound: (id: string, roundId: string, body: TenderRoundUpdate) =>
      call<TenderRound>(ws!, 'PATCH', `/tenders/${id}/rounds/${roundId}`, body).then(r => (inv(), r)),
    deleteRound: (id: string, roundId: string) =>
      call<{ ok: true }>(ws!, 'DELETE', `/tenders/${id}/rounds/${roundId}`).then(r => (inv(), r)),
  };
}
