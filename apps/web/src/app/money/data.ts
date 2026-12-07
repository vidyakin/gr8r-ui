/* Деньги на клиенте (задача 1174б): оплаты, кассы, статьи ДДС, остатки, отчёты и взаиморасчёты.
   Запросы лежат под ['ws', id, 'docs', 'money', …]: события документов инвалидируют их вместе с остальными документами. */
import { withPrintCsp } from '@/lib/print-csp';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CountryCode, DocumentStatus, PaymentLineInput, PaymentState } from '@erp/shared';
import { API_BASE, ok } from '../data/api';
import { call, useWsId } from '../meta/data';

export const moneyKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'docs', 'money', ...rest] as const;

export interface PaymentListItem {
  id: string;
  type: string;
  number: string | null;
  date: string;
  status: DocumentStatus;
  operation: string | null;
  total: string;
  comment: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
  accountName: string | null;
}

export interface PaymentLine {
  id: string;
  settlementDocumentId: string | null;
  settlementDocument: { id: string; type: string; number: string | null; date: string } | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  contractId: string | null;
  contractNumber: string | null;
  amount: string;
  cashFlowItemId: string;
  cashFlowItemName: string;
  costItemId: string | null;
  costItemName: string | null;
  investmentProjectId: string | null;
  /** Объект объектного учёта (задача 1268) */
  objectId: string | null;
  comment: string;
}

export interface PaymentDetail {
  id: string;
  type: string;
  number: string | null;
  date: string;
  status: DocumentStatus;
  operation: string | null;
  organizationId: string;
  organizationName: string | null;
  departmentId?: string | null;
  organizationCountry: CountryCode | null;
  counterpartyId: string | null;
  counterparty: { id: string; name: string; settlementMode: string } | null;
  accountableMemberId: string | null;
  accountable: { id: string; name: string } | null;
  cashRegisterId: string | null;
  bankAccountId: string | null;
  targetCashRegisterId: string | null;
  targetBankAccountId: string | null;
  cashRegisterName: string | null;
  bankAccountName: string | null;
  targetName: string | null;
  investmentProjectId: string | null;
  basedOnId: string | null;
  basedOn: { id: string; type: string; number: string | null; status: string; date: string } | null;
  comment: string;
  total: string;
  warnings: string[];
  lines: PaymentLine[];
}

export interface PaymentBody {
  type?: string;
  operation?: string | null;
  organizationId?: string | null;
  departmentId?: string | null;
  date?: string;
  cashRegisterId?: string | null;
  bankAccountId?: string | null;
  targetCashRegisterId?: string | null;
  targetBankAccountId?: string | null;
  counterpartyId?: string | null;
  accountableMemberId?: string | null;
  basedOnId?: string | null;
  comment?: string;
  lines?: Partial<PaymentLineInput>[];
}

export interface CashRegister {
  id: string;
  name: string;
  organizationId: string;
  departmentId?: string | null;
  archivedAt: string | null;
}
export interface CashFlowItem {
  id: string;
  name: string;
  kind: 'income' | 'expense';
  flowGroup: 'operating' | 'investing' | 'financing';
  systemKey: string | null;
  investmentProjectId: string | null;
  archivedAt: string | null;
}

export interface BalanceRow {
  id: string;
  name: string;
  organizationId: string;
  organizationName: string;
  balance: string;
}
export interface Balances {
  asOf: string;
  cash: BalanceRow[];
  bank: BalanceRow[];
  accountable: { memberId: string; name: string; balance: string }[];
  totals: { cash: string; bank: string; all: string };
}

export interface CashFlowRow {
  key: string;
  name: string;
  group?: string;
  income: string;
  expense: string;
  net: string;
  opening?: string;
  closing?: string;
}
export interface CashFlowReport {
  from: string;
  to: string;
  groupBy: string;
  rows: CashFlowRow[];
  totals: { income: string; expense: string; net: string };
}

export interface DebtDoc {
  documentId: string;
  type: string;
  number: string | null;
  date: string;
  dueDate: string | null;
  amount: string;
  overdueDays: number;
}
export interface DebtRow {
  companyId: string;
  companyName: string;
  mode: string;
  balance: string;
  debt: string;
  advance: string;
  overdue: string;
  docs: DebtDoc[];
}
export interface DebtReport {
  rows: DebtRow[];
  totals: { debt: string; advance: string; overdue: string };
}

export interface PaymentStatus {
  documentId: string;
  rootId: string;
  side: 'customer' | 'supplier';
  mode: string;
  obligation: string;
  paid: string;
  remaining: string;
  state: PaymentState;
  /** Оплата пришла до начисления (аванс под заказ или счёт) */
  prepaid: boolean;
}

export interface SettlementCard {
  companyId: string;
  mode: string;
  from: string;
  to: string;
  balances: { customer: string; supplier: string };
  sides: { side: 'customer' | 'supplier'; opening: string; closing: string; rows: { date: string; documentId: string; documentType: string; number: string | null; label: string; accrual: string; payment: string }[] }[];
}

const qs = (o: Record<string, string | undefined>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v) sp.set(k, v);
  return sp.toString();
};

export function usePayments(params: { type?: string; status?: string; q?: string; from?: string; to?: string; counterpartyId?: string }) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'list', params), queryFn: () => call<{ items: PaymentListItem[]; total: number; incoming: string; outgoing: string }>(ws, 'GET', `/payments?${qs({ ...params, limit: '100' })}`) });
}

export function usePayment(id: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'doc', id ?? ''), queryFn: () => call<PaymentDetail>(ws, 'GET', `/payments/${id}`), enabled: !!id });
}

export function usePaymentApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['ws', ws, 'docs'] });
  return {
    save: async (body: PaymentBody) => {
      const r = await call<PaymentDetail>(ws, 'POST', '/payments', body);
      await refresh();
      return r;
    },
    update: async (id: string, body: PaymentBody) => {
      const r = await call<PaymentDetail>(ws, 'PATCH', `/payments/${id}`, body);
      await refresh();
      return r;
    },
    fromDocument: async (documentId: string, account: 'cash' | 'bank') => {
      const r = await call<PaymentDetail>(ws, 'POST', '/payments/from-document', { documentId, account });
      await refresh();
      return r;
    },
    action: async (id: string, action: 'post' | 'unpost' | 'cancel' | 'restore') => {
      // ответ проведения несёт предупреждения (превышение бюджета объекта — задача 1270)
      const r = await call<{ warnings?: string[] }>(ws, 'POST', `/documents/${id}/${action}`);
      await refresh();
      return r;
    },
    remove: async (id: string) => {
      await call(ws, 'DELETE', `/documents/${id}`);
      await refresh();
    },
  };
}

export function useCashRegisters() {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'registers'), queryFn: async () => (await call<{ items: CashRegister[] }>(ws, 'GET', '/cash-registers?limit=200')).items });
}

export function useCashFlowItems(kind?: 'income' | 'expense') {
  const ws = useWsId();
  return useQuery({
    queryKey: moneyKey(ws, 'items', kind ?? 'all'),
    queryFn: async () => {
      await call(ws, 'GET', `/payments/reports/cash-flow?from=2000-01-01&to=2000-01-02`); // заводит системные статьи
      return (await call<{ items: CashFlowItem[] }>(ws, 'GET', `/cash-flow-items?limit=200${kind ? `&kind=${kind}` : ''}`)).items;
    },
  });
}

export function useRefsApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['ws', ws, 'docs'] });
  return {
    create: async (path: 'cash-registers' | 'cash-flow-items', body: Record<string, unknown>) => {
      await call(ws, 'POST', `/${path}`, body);
      await refresh();
    },
    archive: async (path: 'cash-registers' | 'cash-flow-items', id: string) => {
      await call(ws, 'DELETE', `/${path}/${id}`);
      await refresh();
    },
  };
}

export function useBalances(asOf: string) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'balances', asOf), queryFn: () => call<Balances>(ws, 'GET', `/payments/balances?${qs({ asOf })}`) });
}

export function useCashFlowReport(p: { from: string; to: string; groupBy: string }) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'cash-flow', p), queryFn: () => call<CashFlowReport>(ws, 'GET', `/payments/reports/cash-flow?${qs(p)}`) });
}

export function useDebtReport(side: 'customer' | 'supplier', asOf: string) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'debts', side, asOf), queryFn: () => call<DebtReport>(ws, 'GET', `/payments/reports/${side === 'customer' ? 'receivables' : 'payables'}?${qs({ asOf })}`) });
}

/** «Оплачено / к оплате» для документов на экране (ключ — список id) */
export function usePaymentStatuses(ids: string[]) {
  const ws = useWsId();
  const key = [...ids].sort().join(',');
  return useQuery({
    queryKey: moneyKey(ws, 'status', key),
    queryFn: async () => (await call<{ items: Record<string, PaymentStatus> }>(ws, 'GET', `/payments/status?ids=${key}`)).items,
    enabled: ids.length > 0,
  });
}

export function useSettlementCard(companyId: string | undefined, p: { from?: string; to?: string }) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'card', companyId ?? '', p), queryFn: () => call<SettlementCard>(ws, 'GET', `/payments/settlements/${companyId}?${qs(p)}`), enabled: !!companyId });
}

/** Печатная форма с сервера (HTML, A4): запрос с cookie и воркспейсом, страница открывается в новой вкладке и печатается оттуда */
export function usePrintOpener() {
  const ws = useWsId();
  return async (path: string) => {
    const res = await fetch(`${API_BASE()}${path}`, { credentials: 'include', headers: { 'X-Workspace-Id': ws } });
    if (!res.ok) throw new Error(`${res.status}`);
    // blob: живёт на origin приложения и теряет CSP ответа — запрет скриптов вставляем в саму страницу
    const url = URL.createObjectURL(new Blob([withPrintCsp(await res.text())], { type: 'text/html;charset=utf-8' }));
    window.open(url, '_blank');
  };
}

export function useOrgBankAccounts(organizationId: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: moneyKey(ws, 'org-banks', organizationId ?? ''),
    queryFn: async () => (await call<{ items: { id: string; bankName: string; account: string }[] }>(ws, 'GET', `/organizations/${organizationId}/bank-accounts`)).items,
    enabled: !!organizationId,
  });
}

/* ---------------- платёжный календарь и заявки на расход (1174г) ---------------- */

export interface CalendarItem {
  direction: 'in' | 'out';
  source: 'document' | 'request';
  date: string;
  dueDate: string;
  overdue: boolean;
  amount: string;
  documentId: string;
  documentType: string;
  number: string | null;
  counterpartyId: string | null;
  counterpartyName: string;
  state?: string;
}
export interface CalendarDay {
  date: string;
  in: string;
  out: string;
  balance: string;
  gap: boolean;
}
export interface PaymentCalendar {
  from: string;
  to: string;
  opening: { total: string; cash: string; bank: string };
  days: CalendarDay[];
  totals: { in: string; out: string };
  endBalance: string;
  minBalance: string;
  minDate: string;
  firstGap: { date: string; balance: string } | null;
  gapDays: number;
  items: CalendarItem[];
  beyond: number;
}

export function usePaymentCalendar(p: { days: number; includePending: boolean; organizationId?: string }) {
  const ws = useWsId();
  return useQuery({
    queryKey: moneyKey(ws, 'calendar', p),
    queryFn: () => call<PaymentCalendar>(ws, 'GET', `/payment-calendar?${qs({ days: String(p.days), includePending: String(p.includePending), organizationId: p.organizationId })}`),
  });
}

export interface RequestListItem {
  id: string;
  number: string | null;
  date: string;
  dueDate: string | null;
  status: DocumentStatus;
  state: string | null;
  operation: string | null;
  total: string;
  comment: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
}
export interface RequestDetail {
  id: string;
  number: string | null;
  date: string;
  dueDate: string | null;
  status: DocumentStatus;
  state: string | null;
  operation: string | null;
  organizationId: string;
  organizationName: string | null;
  counterpartyId: string | null;
  counterparty: { id: string; name: string } | null;
  comment: string;
  total: string;
  paid: string;
  remaining: string;
  payable: string;
  payments: { id: string; type: string; number: string | null; date: string; status: string; total: string }[];
  lines: PaymentLine[];
}
export interface RequestBody {
  operation?: string;
  organizationId?: string | null;
  departmentId?: string | null;
  date?: string;
  dueDate?: string | null;
  counterpartyId?: string | null;
  comment?: string;
  lines?: Partial<PaymentLineInput>[];
}

export function useRequests(params: { state?: string; q?: string }) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'requests', params), queryFn: () => call<{ items: RequestListItem[]; total: number }>(ws, 'GET', `/payment-requests?${qs({ ...params, limit: '100' })}`) });
}

export function useRequest(id: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: moneyKey(ws, 'request', id ?? ''), queryFn: () => call<RequestDetail>(ws, 'GET', `/payment-requests/${id}`), enabled: !!id });
}

export function useRequestApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['ws', ws, 'docs'] });
  return {
    save: async (body: RequestBody) => {
      const r = await call<RequestDetail>(ws, 'POST', '/payment-requests', body);
      await refresh();
      return r;
    },
    update: async (id: string, body: RequestBody) => {
      const r = await call<RequestDetail>(ws, 'PATCH', `/payment-requests/${id}`, body);
      await refresh();
      return r;
    },
    setState: async (id: string, state: 'pending' | 'approved' | 'rejected') => {
      await call(ws, 'POST', `/payment-requests/${id}/state`, { state });
      await refresh();
    },
    pay: async (id: string, account: 'cash' | 'bank') => {
      const r = await call<PaymentDetail>(ws, 'POST', `/payment-requests/${id}/pay`, { account });
      await refresh();
      return r;
    },
    action: async (id: string, action: 'post' | 'unpost' | 'cancel' | 'restore') => {
      // ответ проведения несёт предупреждения (превышение бюджета объекта — задача 1270)
      const r = await call<{ warnings?: string[] }>(ws, 'POST', `/documents/${id}/${action}`);
      await refresh();
      return r;
    },
    remove: async (id: string) => {
      await call(ws, 'DELETE', `/documents/${id}`);
      await refresh();
    },
  };
}

/* ---------------- банковская выписка (1174в) ---------------- */

export interface BankImportRow {
  index: number;
  key: string;
  direction: 'in' | 'out' | null;
  number: string;
  docDate: string;
  bookedDate: string;
  amount: string;
  currency?: string;
  knp?: string;
  purpose: string;
  party: { name: string; inn: string; kpp: string; account: string; bik: string; bank: string; kbe?: string };
  counterpartyId: string | null;
  counterpartyName: string | null;
  candidates: { id: string; name: string }[];
  settlementDocumentId: string | null;
  settlementDocument: { id: string; type: string; number: string | null; date: string; remaining: string } | null;
  operation: string | null;
  skip: boolean;
  issues: string[];
}
export interface BankImportPreview {
  encoding: string;
  bankAccount: { id: string; label: string; organizationId: string } | null;
  accounts: { id: string; label: string; account: string }[];
  statementAccounts: string[];
  period: { from: string | null; to: string | null };
  warnings: { code: string; line: number; message: string }[];
  rows: BankImportRow[];
  summary: { total: number; incoming: number; outgoing: number; duplicates: number; unmatched: number };
}
export interface BankImportCommitRow {
  direction: 'in' | 'out';
  number: string;
  docDate: string;
  bookedDate: string;
  amount: string;
  purpose: string;
  operation: string;
  counterpartyId: string | null;
  settlementDocumentId: string | null;
  cashFlowItemId: string | null;
}
export interface BankImportResult {
  created: { key: string; id: string; posted: boolean }[];
  skipped: { key: string; reason: string }[];
  failed: { key: string; code: string; message: string }[];
}

export function useBankImportApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return {
    /** Файл уходит как есть (тело запроса): кодировку определяет сервер */
    preview: async (file: File, bankAccountId?: string) => {
      const res = await fetch(`${API_BASE()}/bank-import/preview${bankAccountId ? `?bankAccountId=${bankAccountId}` : ''}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Workspace-Id': ws, 'Content-Type': 'application/octet-stream' },
        body: await file.arrayBuffer(),
      });
      return ok<BankImportPreview>(res);
    },
    commit: async (body: { bankAccountId: string; post: boolean; rows: BankImportCommitRow[] }) => {
      const r = await call<BankImportResult>(ws, 'POST', '/bank-import/commit', body);
      await qc.invalidateQueries({ queryKey: ['ws', ws, 'docs'] });
      return r;
    },
    /** Платёжные поручения: файл сохраняется через ссылку на blob */
    downloadOrders: async (params: { bankAccountId: string; from?: string; to?: string }) => {
      const res = await fetch(`${API_BASE()}/bank-import/payment-orders?${qs(params)}`, { credentials: 'include', headers: { 'X-Workspace-Id': ws } });
      if (!res.ok) await ok(res);
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = 'payment-orders.txt';
      a.click();
      URL.revokeObjectURL(url);
    },
  };
}
