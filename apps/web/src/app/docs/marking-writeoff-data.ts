/* Данные вкладки «Маркировка» документа списания (задача 1381, п. 10 плана маркировки).
   Состояние читается по документу: строки с нужным количеством кодов, привязанные и доступные коды, документы ЧЗ.
   Действия инвалидируют и это состояние, и карточку документа — статус кодов и реестр ЧЗ меняются вместе со списанием. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { MarkingCodeStatus, MarkingDocumentStatus, MarkingEnv, MarkingGroup, MarkingRetireReason } from '@erp/shared';
import { useModuleReady } from '../licensing/data';
import { call, useWsId } from '../meta/data';
import { docsKey } from './data';

export interface WriteoffCode {
  id: string;
  productId: string;
  shortCode: string;
  status: MarkingCodeStatus;
  retiredAt: string | null;
  retireReason: string | null;
}

export interface WriteoffItem {
  productId: string;
  name: string;
  markingGroup: MarkingGroup;
  gtin: string | null;
  /** Сколько кодов нужно по количеству строки */
  needed: number;
  attached: WriteoffCode[];
  available: WriteoffCode[];
}

export interface WriteoffDocumentRow {
  id: string;
  markingGroup: MarkingGroup;
  status: MarkingDocumentStatus;
  codesCount: number;
  externalDocId: string | null;
  errorMessage: string | null;
  prepared: boolean;
  updatedAt: string;
}

export interface WriteoffState {
  documentId: string;
  organizationId: string;
  number: string | null;
  date: string;
  status: 'draft' | 'posted' | 'cancelled';
  reason: MarkingRetireReason | null;
  items: WriteoffItem[];
  orphans: WriteoffCode[];
  documents: WriteoffDocumentRow[];
  simulated: boolean;
}

export interface PreparedRetireDocument {
  markingGroup: MarkingGroup;
  markingDocumentId: string;
  codesCount: number;
  /** Тело документа в base64 — его подписывает браузер */
  dataBase64: string;
}

export interface PreparedRetire {
  documentId: string;
  reason: MarkingRetireReason;
  simulated: boolean;
  env: MarkingEnv;
  documents: PreparedRetireDocument[];
}

export interface SentRetire {
  /** false — ЧЗ отказал: документ помечен отклонённым, коды остались в обороте */
  ok: boolean;
  markingDocumentId: string;
  markingGroup: MarkingGroup;
  externalDocId: string | null;
  codesCount: number;
  errorMessage: string | null;
  state: WriteoffState;
}

export const writeoffKey = (ws: string, docId: string) => ['ws', ws, 'marking', 'writeoff', docId] as const;

/** Состояние вкладки: читается только при включённом модуле маркировки */
export function useWriteoffRetire(docId: string) {
  const ws = useWsId();
  const enabled = useModuleReady('marking');
  return useQuery({
    queryKey: writeoffKey(ws, docId),
    enabled,
    queryFn: () => call<WriteoffState>(ws, 'GET', `/marking/writeoff/${docId}`),
  });
}

/** Привязка кодов и причины: набор заменяется целиком, поэтому отправляем всё, что видит пользователь */
export function useAttachWriteoffCodes(docId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (json: { reason: MarkingRetireReason; codes: string[]; autoPick?: boolean }) =>
      call<WriteoffState>(ws, 'POST', `/marking/writeoff/${docId}/attach`, json),
    onSuccess: () => void qc.invalidateQueries({ queryKey: writeoffKey(ws, docId) }),
  });
}

/** Подготовка тела документа: сервер отдаёт base64, подпись делает браузер */
export function usePrepareWriteoffRetire(docId: string) {
  const ws = useWsId();
  return useMutation({
    mutationFn: () => call<PreparedRetire>(ws, 'POST', `/marking/writeoff/${docId}/prepare`, {}),
  });
}

/** Отправка подписанного документа: обновляет и состояние вкладки, и карточку документа (коды выбыли) */
export function useSendWriteoffRetire(docId: string) {
  const ws = useWsId();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (json: { signature: string; markingGroup?: MarkingGroup }) =>
      call<SentRetire>(ws, 'POST', `/marking/writeoff/${docId}/send`, json),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: writeoffKey(ws, docId) });
      await qc.invalidateQueries({ queryKey: docsKey(ws) });
    },
  });
}
