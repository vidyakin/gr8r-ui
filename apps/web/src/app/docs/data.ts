/* Документы, организации, склады и остатки на клиенте. Всё лежит в кэше TanStack Query под ключом ['ws', id, 'docs', …];
   realtime помечает его устаревшим по событиям document / organization / warehouse / bank_account / product / company (см. data/realtime.ts).
   Суммы строк и итоги документа в форме считает та же чистая функция, что и сервер при проведении (computeDocument из @erp/shared). */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DOCUMENT_META, type CompanyKind, type CountryCode, type CountryRequisites, type CountryTaxSystem, type CostDistribution, type CostItemKind, type DefectMode, type DocTemplatePurpose, type DocumentGroup, type DocumentStatus, type DocumentType, type FileRef, type MaterialOwner, type SupplierOrderStatus, type TollingRole, type ValuationMethod, type VatRate, type WarehouseKind, type WasteValuation, type WorkOrderBillingMode, type WorkOrderStateCategory } from '@erp/shared';
import { hasKey, t, type TKey } from '@/i18n';
import { toast } from '@/components/ui';
import type { Tone } from '@/components/ui';
import { errorMessage } from '../data/api';
import type { LineSerial } from './serials-data';
import { useSession } from '../data/session';
import { call, useWsId } from '../meta/data';
import { useModuleReady } from '../licensing/data';


export const docsKey = (ws: string, ...rest: unknown[]) => ['ws', ws, 'docs', ...rest] as const;

/** Подписи статуса документа на текущем языке (геттеры: язык читается при каждом обращении) */
export const STATUS_LABEL: Record<DocumentStatus, string> = {
  get draft() {
    return t('docs.docStatus.draft');
  },
  get posted() {
    return t('docs.docStatus.posted');
  },
  get cancelled() {
    return t('docs.docStatus.cancelled');
  },
};
export const STATUS_TONE: Record<DocumentStatus, Tone> = { draft: 'gray', posted: 'green', cancelled: 'red' };
/** Название типа документа на текущем языке; нет перевода — английская подпись из DOCUMENT_META */
export const typeLabel = (type: string) => (hasKey(`docs.types.${type}`) ? t(`docs.types.${type}` as TKey) : (DOCUMENT_META[type as DocumentType]?.label ?? type));
export const docTitle = (d: { type: string; number: string | null }) => `${typeLabel(d.type)}${d.number ? ` ${d.number}` : ` ${t('docs.draftSuffix')}`}`;

export interface DocLineKitItem {
  id?: string;
  componentProductId: string;
  componentName: string;
  componentSku: string;
  componentUnitCode: string;
  qtyPerKit: string;
  qty: string;
  priceShare: string | null;
  weightSharePct?: string;
  unitPrice: string;
  net: string;
  vatAmount: string;
  total: string;
  unitCost: string | null;
  cogs: string | null;
  sortOrder: number;
}

export interface DocLine {
  id: string;
  productId: string;
  name: string;
  unitCode: string;
  /** Количество в базовых единицах товара */
  qty: string;
  /** Количество в единице строки (упаковке) и коэффициент единицы */
  unitQty?: string;
  unitFactor?: string;
  price: string;
  discountPct: string;
  vatRate: VatRate;
  net: string;
  vatAmount: string;
  total: string;
  sku: string;
  kind: 'goods' | 'service' | 'work' | 'operation';
  /** Товар является комплектом (набором) */
  isKit?: boolean;
  /** Составляющие комплекта и распределение суммы/себестоимости */
  kitItems?: DocLineKitItem[];
  /** Товар с учётом по серийным номерам */
  trackSerials?: boolean;
  /** Товар с партионным учётом (задача 1187) */
  trackBatches?: boolean;
  /** Партия строки (задача 1187) */
  binId?: string | null;
  toBinId?: string | null;
  gtdNumber?: string | null;
  originCountry?: string | null;
  batchNumber: string | null;
  batchProducedAt: string | null;
  batchExpiresAt: string | null;
  shipped: string;
  planned: string;
  returned: string;
  sourceLineId: string | null;
  originLineId: string | null;
  /** Роль строки внутреннего документа: приход или расход */
  stockRole: 'in' | 'out' | null;
  /** Учётное количество по остаткам (инвентаризация) */
  bookQty: string;
  /** Принятое количество (перемещение «в пути») */
  receivedQty: string;
  /** Группа строки (справочно): пусто — без группы */
  groupName?: string;
  /** Срок отгрузки строки (заказ покупателя) */
  shipBy?: string | null;
  /** Статья косвенных затрат строки-услуги поступления */
  costItemId: string | null;
  /** Участок строки-услуги поступления */
  workCenterId: string | null;
  /** Вкладка строки отчёта о переработке: продукция, использованное сырьё или отходы */
  tollingRole: TollingRole | null;
  /** Источник скидки строки (задача 1179): ручная, правило или карта; нет записи — null */
  discountSource?: 'manual' | 'rule' | 'card' | null;
  discountRuleName?: string | null;
  discountCardNumber?: string | null;
}

export interface DocListItem {
  /** Оплата проведённого документа продаж или закупок (приходит списком, без запроса на документ) */
  payment?: { state: 'unpaid' | 'partial' | 'paid'; paid: string; obligation: string; remaining: string; prepaid: boolean } | null;
  id: string;
  type: DocumentType;
  number: string | null;
  date: string;
  dueDate: string | null;
  status: DocumentStatus;
  /** Состояние документа (отдельно от проведения) */
  state: string | null;
  organizationId: string;
  organizationName: string;
  targetOrganizationId?: string | null;
  isIntercompany?: boolean;
  departmentId?: string | null;
  departmentName?: string | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  /** Сделка CRM, из которой создан документ */
  dealId?: string | null;
  /** Договор документа */
  contractId: string | null;
  /** Вид заказ-наряда (только у work_order): по нему и ключу состояния находится подпись состояния */
  workOrderKindId?: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  targetWarehouseId: string | null;
  targetWarehouseName?: string | null;
  costItemId: string | null;
  /** Участок списания (себестоимость уходит в косвенные затраты участка) */
  workCenterId: string | null;
  /** Заказ на переработку (приём, отчёт о переработке, возврат) */
  tollingOrderId: string | null;
  /** Инвестпроект: документ идёт в факт проекта */
  investmentProjectId?: string | null;
  investmentProject?: { id: string; name: string } | null;
  /** Объект объектного учёта (задача 1268) */
  objectId?: string | null;
  object?: { id: string; number: string; name: string } | null;
  /** Квартира / помещение объекта (задача 1538, ЛЗК) */
  objectUnitId?: string | null;
  objectUnit?: { id: string; entrance: string; floor: number; number: string } | null;
  /** Вид операции: «Переработка» у заказа на переработку и отчёта переработчика */
  operation?: string | null;
  workCenter?: { id: string; name: string } | null;
  priceIncludesVat: boolean;
  amountNet: string;
  vatTotal: string;
  total: string;
  /** Стоимость по себестоимости (внутренние документы); member и guest её не видят (null) */
  costTotal?: string | null;
  basedOnId: string | null;
  /** Источник привлечения (документы продаж) */
  sourceId?: string | null;
  campaignId?: string | null;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  comment: string;
  createdAt: string;
  updatedAt: string;
}

export interface DocLink {
  id: string;
  type: DocumentType;
  number: string | null;
  status: DocumentStatus;
  date: string;
  total?: string;
}

/** Неосновной вариант КП: строки лежат на сервере снимком */
export interface DocVariant {
  id: string;
  name: string;
  sortOrder: number;
  lineCount: number;
  totals: { net: string; vat: string; total: string };
}

/** Шаблон КП (справочник «Шаблоны КП и договоров») */
export interface DocTemplate {
  id: string;
  name: string;
  purpose: DocTemplatePurpose;
  body: string;
  /** Источник шаблона: текст или загруженный .docx (задача 1195) */
  source: 'body' | 'docx';
  /** Вложение с .docx-шаблоном (source = 'docx') */
  docxAttachmentId: string | null;
  isUsed: boolean;
  onlyAuthor: boolean;
  /** «С картинками» (задача 1192): первая колонка таблицы товаров — картинка товара */
  withImages: boolean;
  authorId: string | null;
  updatedAt: string;
}

/** Шаблоны КП: только используемые (меню «Печать») или все (справочник) */
export function useDocTemplates(opts: { usedOnly?: boolean; purpose?: DocTemplatePurpose | 'all' } = {}) {
  const ws = useWsId();
  const purpose = opts.purpose ?? 'quote';
  return useQuery({
    queryKey: ['ws', ws, 'doc-templates', purpose, opts.usedOnly ? 'used' : 'all'],
    queryFn: async () => (await call<{ items: DocTemplate[] }>(ws, 'GET', `/doc-templates?${purpose === 'all' ? '' : `purpose=${purpose}&`}${opts.usedOnly ? 'used=true' : ''}`)).items,
  });
}

export interface DocDetail extends Omit<DocListItem, 'organizationName' | 'counterpartyName' | 'warehouseName'> {
  supplierStatus?: SupplierOrderStatus;
  expectedShipDate?: string | null;
  supplierComment?: string;
  /** Промокод, карта лояльности и списание баллов документа (задача 1179); нет записи — null */
  loyalty?: { promoCodeId: string | null; promoCode: string | null; loyaltyCardId: string | null; loyaltyCardNumber: string | null; loyaltyCardKind: 'discount' | 'bonus' | 'cumulative' | null; pointsRedeemed: string } | null;
  numberYear: number | null;
  numberSeq: number | null;
  /** Причина отмены документа */
  cancelReason?: string | null;
  currency: string;
  organization: { id: string; name: string; country: CountryCode; defaultVatRate: string } | null;
  counterparty: { id: string; name: string; inn: string } | null;
  /** Вид цен документа (задача 1178) */
  priceKindId: string | null;
  /** Договор документа */
  contract: { id: string; number: string; companyName: string; validFrom: string; validTo: string | null } | null;
  warehouse: { id: string; name: string } | null;
  /** Склад-получатель (перемещение) */
  targetWarehouse: { id: string; name: string; kind: WarehouseKind } | null;
  /** Статья затрат или доходов */
  costItem: { id: string; name: string; kind: CostItemKind } | null;
  operation: string | null;
  /** Получатель имущества в эксплуатацию: сотрудник */
  inUseMember: { id: string; name: string } | null;
  /** Получатель имущества в эксплуатацию: участок */
  inUseWorkCenter: { id: string; name: string } | null;
  /** Стоимость по себестоимости (внутренние документы) */
  costTotal?: string;
  /** Себестоимость услуги переработки по заказу (admin и owner; member и guest — null) */
  serviceCost?: string | null;
  /** Заказ на производство/выпуск по заказу на переработку */
  processingOrderId?: string | null;
  basedOn: DocLink | null;
  children: DocLink[];
  lines: DocLine[];
  /** Варианты КП (КП и заказ покупателя): название основного и остальные варианты */
  variantName?: string | null;
  variants?: DocVariant[];
  postedAt: string | null;
  /** Заказ-наряд: вид, набор состояний, материалы и назначения */
  kindId?: string | null;
  kindName?: string | null;
  /** Тип вида: обычный, ремонт, гарантийный ремонт */
  kindType?: 'regular' | 'repair' | 'warranty';
  /** Серийные номера строк и материалов */
  serials?: LineSerial[];
  states?: WorkOrderState[];
  materials?: WorkOrderMaterial[];
  assignments?: WorkOrderAssignment[];
  /** Производственный документ: изготовитель, плановые сроки, позиции и состав */
  workCenter?: { id: string; name: string } | null;
  /** Завершающий участок выпуска или заказа (НЗП промежуточных этапов) */
  finalWorkCenter?: { id: string; name: string } | null;
  plannedStart?: string | null;
  plannedEnd?: string | null;
  components?: { id: string; kind: 'material' | 'semi' | 'work' | 'expense' | 'output' | 'waste'; ownerKind: MaterialOwner; productId: string | null; productName: string; operation: string; qty: string; hours: string; price: string | null; plannedCost: string | null; actualCost: string | null }[];
  /** Позиции выпуска: брак и строка документа с продукцией */
  items?: { id: string; itemId: string; qty: string; documentLineId: string | null; defectQty: string; defectMode: DefectMode | null; disposalDocumentId: string | null; defectReasonId?: string | null; defectMemberId?: string | null; qcNote?: string }[];
  /** Стоимость возвратных отходов выпуска и склады отходов и брака (пусто: как на участке) */
  wasteValuation?: WasteValuation;
  /** Режим материалов выпуска: при выпуске или по итогам смены */
  materialMode?: 'on_release' | 'shift';
  wasteWarehouseId?: string | null;
  defectWarehouseId?: string | null;
}

export interface DocListParams {
  type?: string;
  group?: DocumentGroup;
  status?: string[];
  organizationId?: string;
  counterpartyId?: string;
  /** Документы сделки CRM */
  dealId?: string;
  q?: string;
  sort?: string;
}

export interface DocList {
  items: DocListItem[];
  total: number;
  limit: number;
  sum: { net: string; vat: string; total: string; cost?: string | null };
}

export function useDocuments(params: DocListParams) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'list', params),
    queryFn: () => {
      const sp = new URLSearchParams({ limit: '200', sort: params.sort ?? '-date' });
      if (params.type) sp.set('type', params.type);
      if (params.group) sp.set('group', params.group);
      if (params.status?.length) sp.set('status', params.status.join(','));
      if (params.organizationId) sp.set('organizationId', params.organizationId);
      if (params.counterpartyId) sp.set('counterpartyId', params.counterpartyId);
      if (params.dealId) sp.set('dealId', params.dealId);
      if (params.q) sp.set('q', params.q);
      return call<DocList>(ws, 'GET', `/documents?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useDocument(id: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'doc', id), queryFn: () => call<DocDetail>(ws, 'GET', `/documents/${id}`), enabled: !!id, staleTime: Infinity, retry: false });
}

/** Заголовок документа из уже загруженного кэша (для крошек): запрос не отправляется */
export function useCachedDocTitle(id: string | undefined): string | undefined {
  const ws = useWsId();
  const q = useQuery<DocDetail>({ queryKey: docsKey(ws, 'doc', id), queryFn: () => call<DocDetail>(ws, 'GET', `/documents/${id}`), enabled: false, staleTime: Infinity });
  return id && q.data ? docTitle(q.data) : undefined;
}

/** Вызов API с обновлением кэша документов (и производства: проведение меняет среднюю себестоимость) и тостом об ошибке; null — ошибка */
export function useDocsApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return React.useCallback(
    async <T,>(method: string, path: string, json?: unknown, opts: { quiet?: boolean; refresh?: boolean } = {}): Promise<T | null> => {
      try {
        const r = await call<T>(ws, method, path, json);
        if (opts.refresh !== false) {
          void qc.invalidateQueries({ queryKey: docsKey(ws) });
          if (path.startsWith('/documents')) {
            void qc.invalidateQueries({ queryKey: ['ws', ws, 'production'] });
            void qc.invalidateQueries({ queryKey: ['ws', ws, 'production-orders'] });
            void qc.invalidateQueries({ queryKey: ['ws', ws, 'production-needs'] });
          }
        }
        return r;
      } catch (e) {
        if (!opts.quiet) toast.error(errorMessage(e));
        return null;
      }
    },
    [ws, qc],
  );
}

/* ---------------- организации, склады, счета ---------------- */

export interface Organization {
  id: string;
  name: string;
  fullName: string;
  country: CountryCode;
  requisites: CountryRequisites;
  kind: CompanyKind;
  /** Головная организация (если заполнено — обособленное подразделение / филиал) */
  parentOrganizationId?: string | null;
  /** Префикс нумерации документов филиала */
  docPrefix?: string;
  /** ОКТМО */
  oktmo?: string;
  inn: string;
  kpp: string;
  ogrn: string;
  legalAddress: string;
  actualAddress: string;
  phone: string;
  email: string;
  directorName: string;
  directorTitle: string;
  accountantName: string;
  taxSystem: CountryTaxSystem;
  defaultVatRate: VatRate;
  stampFile: FileRef;
  directorSignatureFile: FileRef;
  accountantSignatureFile: FileRef;
  /** Метод оценки запасов (задача 1389): null — из настроек воркспейса */
  valuationMethod: ValuationMethod | null;
  isDefault: boolean;
  createdAt: string;
  archivedAt: string | null;
}

export interface Warehouse {
  id: string;
  name: string;
  code: string;
  address: string;
  kind: WarehouseKind;
  useBins: boolean;
  /** Склад контрагента: место хранения на стороне контрагента (склад переработчика) */
  counterpartyId: string | null;
  /** Подразделение / филиал, за которым закреплён склад */
  departmentId?: string | null;
  isDefault: boolean;
  archivedAt: string | null;
}

export interface WarehouseBin {
  id: string;
  code: string;
  name: string;
  zone: string;
  rack: string;
  shelf: string;
  cell: string;
  parentId: string | null;
  zoneId?: string | null;
  rackId?: string | null;
  binType?: string;
  sortOrder?: number;
  maxWeightKg?: string | null;
  maxVolumeM3?: string | null;
  active: boolean;
}

export interface BinBalance {
  binId: string;
  code: string;
  productId: string;
  productName: string;
  unitCode: string;
  qty: string;
}

export function useWarehouseBins(warehouseId: string | null) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'warehouse-bins', warehouseId),
    queryFn: async () => (await call<{ items: WarehouseBin[] }>(ws, 'GET', `/warehouses/${warehouseId}/bins`)).items,
    enabled: !!warehouseId,
    staleTime: Infinity,
  });
}

export function useBinBalances(warehouseId: string | null) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'bin-balances', warehouseId),
    queryFn: async () => (await call<{ items: BinBalance[] }>(ws, 'GET', `/warehouses/${warehouseId}/bin-balances`)).items,
    enabled: !!warehouseId,
    staleTime: Infinity,
  });
}

export interface CostItem {
  id: string;
  name: string;
  kind: CostItemKind;
  systemKey: string | null;
  /** База распределения косвенной затраты при закрытии периода */
  distributionMethod: CostDistribution;
  archivedAt: string | null;
}

export interface BankAccount {
  id: string;
  companyId: string | null;
  organizationId: string | null;
  bik: string;
  account: string;
  corrAccount: string;
  bankName: string;
  isDefault: boolean;
  note: string;
}

export function useOrganizations() {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'organizations'), queryFn: async () => (await call<{ items: Organization[] }>(ws, 'GET', '/organizations?limit=100')).items, staleTime: Infinity });
}

/** Same selection as the server for workspace-wide features such as the catalog. */
export function useDefaultOrganization() {
  const list = useOrganizations();
  const active = list.data?.filter(org => !org.archivedAt);
  return { organization: active?.find(org => org.isDefault) ?? active?.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))[0], isPending: list.isPending };
}

export function useWarehouses() {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'warehouses'), queryFn: async () => (await call<{ items: Warehouse[] }>(ws, 'GET', '/warehouses?limit=100')).items, staleTime: Infinity });
}

/** Статьи затрат и доходов: справочник для списаний и оприходований */
export function useCostItems(kind?: CostItemKind) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'cost-items', kind ?? 'all'),
    queryFn: async () => (await call<{ items: CostItem[] }>(ws, 'GET', `/cost-items?limit=200${kind ? `&kind=${kind}` : ''}`)).items,
    staleTime: Infinity,
  });
}

export function useBankAccounts(owner: 'companies' | 'organizations', id: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'bank', owner, id), queryFn: async () => (await call<{ items: BankAccount[] }>(ws, 'GET', `/${owner}/${id}/bank-accounts`)).items, enabled: !!id, staleTime: Infinity });
}

/* ---------------- коды и номенклатура контрагентов ---------------- */

/** Наш код у контрагента по организации (null — не задан) */
export interface CounterpartyCode {
  organizationId: string;
  organizationName: string;
  isDefault: boolean;
  code: string | null;
}
/** Артикул и наименование товара у контрагента (список контрагента) */
export interface PartnerArticleRow {
  id: string;
  companyId: string;
  productId: string;
  productName: string;
  productSku: string;
  article: string;
  name: string;
}
/** Артикул товара у контрагента (список товара) */
export interface ProductPartnerArticle {
  id: string;
  companyId: string;
  companyName: string;
  productId: string;
  article: string;
  name: string;
}

export function useCounterpartyCodes(companyId: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'partner-codes', companyId), queryFn: async () => (await call<{ items: CounterpartyCode[] }>(ws, 'GET', `/companies/${companyId}/codes`)).items, enabled: !!companyId, staleTime: Infinity });
}

export function useCompanyArticles(companyId: string | null | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'partner-articles', companyId), queryFn: async () => (await call<{ items: PartnerArticleRow[] }>(ws, 'GET', `/companies/${companyId}/articles`)).items, enabled: !!companyId, staleTime: Infinity });
}

/** Артикулы контрагента по товарам: productId → запись (для строк документа и подбора) */
export function useCompanyArticleMap(companyId: string | null | undefined) {
  const q = useCompanyArticles(companyId);
  return React.useMemo(() => new Map((companyId ? (q.data ?? []) : []).map(a => [a.productId, a])), [q.data, companyId]);
}

export function useProductArticles(productId: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'product-articles', productId), queryFn: async () => (await call<{ items: ProductPartnerArticle[] }>(ws, 'GET', `/products/${productId}/articles`)).items, enabled: !!productId, staleTime: Infinity });
}

/** Цена вида цен поставщика на сегодня по контрагентам товара (только admin+: маршрут закрыт для member) */
export function useProductSupplierPrices(productId: string | undefined, enabled: boolean) {
  const ws = useWsId();
  return useQuery({
    queryKey: ['ws', ws, 'supplier-prices', 'product', productId],
    // price — за базовую единицу; unitPrice — за единицу прайса (упаковку), если цена записана за неё
    queryFn: async () => (await call<{ items: { companyId: string; price: string | null; unitPrice: string | null; unitCode: string | null; unitFactor: string | null }[] }>(ws, 'GET', `/pricing/products/${productId}/suppliers`)).items,
    enabled: !!productId && enabled,
  });
}

export interface CompanyRequisites {
  id: string;
  name: string;
  country: CountryCode;
  requisites: CountryRequisites;
  kind: CompanyKind;
  /** Головная организация (если заполнено — обособленное подразделение / филиал) */
  parentOrganizationId?: string | null;
  /** Префикс нумерации документов филиала */
  docPrefix?: string;
  /** ОКТМО */
  oktmo?: string;
  inn: string;
  kpp: string;
  ogrn: string;
  legalAddress: string;
  actualAddress: string;
}

export function useCompanyRequisites(id: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'company', id), queryFn: () => call<CompanyRequisites>(ws, 'GET', `/companies/${id}`), enabled: !!id, staleTime: Infinity });
}

export function useInventorySettings() {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'inventory-settings'), queryFn: () => call<{ allowNegativeStock: boolean; valuationMethod: ValuationMethod; useDepartmentsInAccounting?: boolean; useIntercompany?: boolean }>(ws, 'GET', '/stock/settings'), staleTime: Infinity });
}

/* ---------------- остатки ---------------- */

export interface StockBalance {
  warehouseId: string;
  warehouseName: string;
  productId: string;
  name: string;
  sku: string;
  unitCode: string;
  qty: string;
  reserved: string;
  available: string;
  avgCost: string;
  value: string;
}

export interface StockMove {
  id: string;
  seq: number;
  warehouseId: string;
  warehouseName: string;
  productId: string;
  documentId: string;
  documentType: DocumentType;
  documentNumber: string | null;
  qty: string;
  cost: string;
  movedAt: string;
  balance: string;
}

export function useStockBalances(params: { warehouseId?: string; q?: string; nonZero?: boolean }) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'balances', params),
    queryFn: () => {
      const sp = new URLSearchParams({ limit: '1000' });
      if (params.warehouseId) sp.set('warehouseId', params.warehouseId);
      if (params.q) sp.set('q', params.q);
      if (params.nonZero) sp.set('nonZero', 'true');
      return call<{ items: StockBalance[]; total: number; value: string | null }>(ws, 'GET', `/stock/balances?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

export function useStockMoves(productId: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'moves', productId), queryFn: async () => (await call<{ items: StockMove[] }>(ws, 'GET', `/stock/moves?productId=${productId}&limit=200`)).items, enabled: !!productId, staleTime: Infinity });
}

/** Имущество в эксплуатации: у какого сотрудника или участка оно лежит */
export interface InUseBalance {
  productId: string;
  name: string;
  sku: string;
  unitCode: string;
  qty: string;
  memberId: string | null;
  memberName: string | null;
  workCenterId: string | null;
  workCenterName: string | null;
}

export function useInUseBalances() {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'in-use'), queryFn: async () => (await call<{ items: InUseBalance[] }>(ws, 'GET', '/stock/in-use')).items, staleTime: Infinity });
}

/* ---------------- переработка давальческого сырья ---------------- */

/** Остаток давальца: склад, товар, давалец и заказ на переработку (только количество) */
export interface CustomerBalance {
  warehouseId: string;
  warehouseName: string;
  productId: string;
  name: string;
  sku: string;
  unitCode: string;
  ownerCompanyId: string;
  ownerName: string;
  processingOrderId: string | null;
  processingOrderNumber: string | null;
  qty: string;
}

export function useCustomerBalances() {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'customer-balances'), queryFn: async () => (await call<{ items: CustomerBalance[] }>(ws, 'GET', '/processing/balances')).items, staleTime: Infinity });
}

/** Заказ на переработку: заказ покупателя с видом операции «Переработка» */
export interface ProcessingOrderItem {
  id: string;
  number: string | null;
  date: string;
  status: DocumentStatus;
  counterpartyId: string | null;
  counterpartyName: string | null;
  ownerName: string | null;
  warehouseName: string | null;
  total: string;
  comment: string;
  lineCount: number;
  /** Накопленная себестоимость услуги переработки (admin и owner; member и guest — null) */
  serviceCost: string | null;
}

export function useProcessingOrders(params: { status?: string; q?: string } = {}) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'processing-orders', params),
    queryFn: () => {
      const sp = new URLSearchParams({ limit: '200' });
      if (params.status) sp.set('status', params.status);
      if (params.q) sp.set('q', params.q);
      return call<{ items: ProcessingOrderItem[]; total: number }>(ws, 'GET', `/processing/orders?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

/** Строка резерва сырья под заказ переработчику (задача 1387): заказано, передано, в резерве, свободно */
export interface ProcessingReserveRow {
  lineId: string;
  productId: string;
  productName: string;
  unitCode: string;
  qty: string;
  transferred: string;
  reserved: string;
  free: string;
  status: 'full' | 'partial' | 'none';
  trackBatches: boolean;
  trackSerials: boolean;
  batches: { batchId: string; number: string; qty: string; expiresAt: string | null }[];
  serials: { serialId: string; serial: string }[];
}

/** Резерв сырья под заказ переработчику: зарезервированное, партии и серийные номера */
export function useProcessingReserve(orderId: string | undefined) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'processing-reserve', orderId),
    queryFn: async () => (await call<{ items: ProcessingReserveRow[] }>(ws, 'GET', `/supplier-orders/${orderId}/processing-reserve`)).items,
    enabled: !!orderId,
    staleTime: 0,
  });
}

/** Цвет статуса резерва строки */
export const PROCESSING_RESERVE_TONE: Record<ProcessingReserveRow['status'], 'green' | 'amber' | 'gray'> = { full: 'green', partial: 'amber', none: 'gray' };

/* ---------------- заказ-наряды ---------------- */

/** Состояние заказ-наряда: набор задаёт воркспейс, логика — по категории */
export interface WorkOrderState {
  key: string;
  label: string;
  category: WorkOrderStateCategory;
  color?: string;
}

export interface WorkOrderKind {
  id: string;
  name: string;
  isDefault: boolean;
  kindType: 'regular' | 'repair' | 'warranty';
  sortOrder: number;
  /** Вид цен вида заказ-наряда (задача 1178) */
  priceKindId?: string | null;
}

/** Материал заказ-наряда: израсходован на работу, списывается при выполнении */
export interface WorkOrderMaterial {
  id: string;
  productId: string;
  name: string;
  unitCode: string;
  qty: string;
  warehouseId: string | null;
  warehouseName: string | null;
  trackSerials?: boolean;
}

/** Назначение: исполнитель — задача модуля services */
export interface WorkOrderAssignment {
  id: string;
  taskId: string;
  taskKey: string;
  title: string;
  status: string;
  assigneeId: string | null;
  assigneeName: string | null;
  lineId: string | null;
  workCenterId: string | null;
  workCenterName: string | null;
  plannedHours: string | null;
  startDate: string | null;
  dueDate: string | null;
  /** Интервал работы по часам */
  startAt: string | null;
  endAt: string | null;
}

export interface WorkOrderListItem extends DocListItem {
  kindName: string | null;
  stateLabel: string | null;
  stateColor: string | null;
  category: WorkOrderStateCategory | null;
  /** Себестоимость и маржа — только admin и owner (иначе null); у выполненного факт, у остальных план */
  cost: string | null;
  margin: string | null;
  marginPct: string | null;
  costBasis: 'plan' | 'fact' | null;
}

/** Себестоимость и маржу видят admin и owner */
export function useCanSeeCost(): boolean {
  const { active } = useSession();
  return active?.role === 'owner' || active?.role === 'admin';
}

/** Себестоимость работ заказ-наряда (GET /work-orders/:id/cost, задача 1096) */
export interface WorkOrderCostView {
  documentId: string;
  status: string;
  indirectMonths: string[];
  labor: { plan: string; fact: string; plannedHours: string; actualHours: string; rows: { assigneeId: string | null; assigneeName: string | null; workCenterId: string | null; workCenterName: string | null; rate: string | null; plannedHours: string; actualHours: string; planAmount: string; factAmount: string }[] };
  materials: { plan: string; fact: string; estimated: boolean; rows: WorkOrderCostItemView[] };
  goods: { plan: string; fact: string; estimated: boolean; rows: WorkOrderCostItemView[] };
  other: { plan: string; fact: string };
  indirect: { plan: string; fact: string };
  cost: { plan: string; fact: string };
  revenue: string;
  margin: { plan: string; fact: string };
  marginPct: { plan: string | null; fact: string | null };
  estimated: boolean;
  warnings: { kind: 'no_work_center'; assignmentIds: string[]; plannedHours: string; actualHours: string }[];
}
export interface WorkOrderCostItemView {
  key: string;
  name: string;
  unitCode: string;
  qty: string;
  planCost: string;
  factCost: string;
  estimated: boolean;
}

export function useWorkOrderCost(id: string | undefined, enabled: boolean) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'wo-cost', id), queryFn: () => call<WorkOrderCostView>(ws, 'GET', `/work-orders/${id}/cost`), enabled: !!id && enabled, staleTime: 0 });
}

export function useWorkOrders(params: { state?: string; status?: string; q?: string }) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'work-orders', params),
    queryFn: () => {
      const sp = new URLSearchParams({ limit: '200' });
      if (params.state) sp.set('state', params.state);
      if (params.status) sp.set('status', params.status);
      if (params.q) sp.set('q', params.q);
      return call<{ items: WorkOrderListItem[]; total: number; sum: { net: string; vat: string; total: string } }>(ws, 'GET', `/work-orders?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

/** Табель сотрудника: время по задачам модуля services (строки по заказчику и виду работ) */
export interface TimesheetRow {
  logDate: string;
  hours: string;
  memberId: string;
  memberName: string;
  taskId: string;
  taskKey: string;
  title: string;
  companyId: string | null;
  companyName: string | null;
  workName: string | null;
  documentId: string | null;
  documentNumber: string | null;
}

export interface Timesheet {
  items: TimesheetRow[];
  totals: { hours: string; byMember: { memberId: string; memberName: string; hours: string }[] };
}

export function useTimesheet(params: { memberId?: string; from?: string; to?: string }) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'timesheet', params),
    queryFn: () => {
      const sp = new URLSearchParams();
      if (params.memberId) sp.set('memberId', params.memberId);
      if (params.from) sp.set('from', params.from);
      if (params.to) sp.set('to', params.to);
      return call<Timesheet>(ws, 'GET', `/services/timesheet?${sp}`);
    },
    staleTime: Infinity,
    placeholderData: prev => prev,
  });
}

/** Время заказ-наряда: план и факт по назначениям, способ выставления строк работ */
export interface WorkOrderTime {
  assignments: { assignmentId: string; taskId: string; taskKey: string; title: string; assigneeName: string | null; lineId: string | null; lineName: string | null; plannedHours: string; actualHours: string }[];
  lines: { lineId: string; name: string; billing: WorkOrderBillingMode; actualHours: string }[];
  members: { memberId: string | null; memberName: string | null; plannedHours: string; actualHours: string }[];
  totals: { plannedHours: string; actualHours: string };
}

export function useWorkOrderTime(id: string | undefined) {
  const ws = useWsId();
  return useQuery({ queryKey: docsKey(ws, 'wo-time', id), queryFn: () => call<WorkOrderTime>(ws, 'GET', `/work-orders/${id}/time`), enabled: !!id, staleTime: Infinity });
}

/** Виды заказ-нарядов воркспейса */
export function useWorkOrderKinds() {
  const ws = useWsId();
  const on = useModuleReady('services');
  return useQuery({ enabled: on, queryKey: docsKey(ws, 'work-order-kinds'), queryFn: async () => (await call<{ items: WorkOrderKind[] }>(ws, 'GET', '/work-order-kinds?limit=100')).items, staleTime: Infinity });
}

/** Состояния заказ-наряда (по видам) */
export function useDocumentStates(kindId?: string) {
  const ws = useWsId();
  const on = useModuleReady('services');
  return useQuery({
    enabled: on,
    queryKey: docsKey(ws, 'document-states', kindId ?? 'all'),
    queryFn: async () => {
      const sp = new URLSearchParams({ limit: '200' });
      if (kindId) sp.set('kindId', kindId);
      return (await call<{ items: (WorkOrderState & { id: string; kindId: string })[] }>(ws, 'GET', `/document-states?${sp}`)).items;
    },
    staleTime: Infinity,
  });
}

/* ---------------- поиск ---------------- */

export interface CompanyHit {
  id: string;
  name: string;
  inn: string;
  city: string;
}

export const searchCompanies = async (ws: string, q: string, limit = 8) => {
  const sp = new URLSearchParams({ limit: String(limit), sort: 'name' });
  if (q) sp.set('q', q);
  return (await call<{ items: CompanyHit[] }>(ws, 'GET', `/companies?${sp}`)).items;
};

export const searchDocuments = async (ws: string, q: string, limit = 5) => (await call<{ items: DocListItem[] }>(ws, 'GET', `/documents?limit=${limit}&q=${encodeURIComponent(q)}`)).items;

/* ---------------- контроль качества партий (задача 1186) ---------------- */

export interface BatchAnalysis {
  id: string;
  indicator: string;
  result: string;
  norm: string;
  passed: boolean | null;
  analyzedAt: string;
  note: string;
  createdByName: string | null;
}

/** Анализы партии (входной контроль) */
export function useBatchAnalyses(batchId: string | null) {
  const ws = useWsId();
  return useQuery({
    queryKey: docsKey(ws, 'batch-analyses', batchId),
    queryFn: () => call<{ items: BatchAnalysis[] }>(ws, 'GET', `/stock/batches/${batchId}/analyses`),
    enabled: !!batchId,
    staleTime: 10_000,
  });
}

/** Роль member и выше: анализы и статус партии ведёт участник, гость только читает */
export function useCanEditBatches() {
  const { active } = useSession();
  return active?.role === 'owner' || active?.role === 'admin' || active?.role === 'member';
}

/** Запись по партии (анализы, статус): обновляет кэш партий и анализов, ошибку показывает тостом; null при ошибке */
export function useBatchQualityApi() {
  const ws = useWsId();
  const qc = useQueryClient();
  return React.useCallback(
    async (method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => {
      try {
        const r = await call<unknown>(ws, method, path, body);
        await Promise.all([qc.invalidateQueries({ queryKey: docsKey(ws, 'batches') }), qc.invalidateQueries({ queryKey: docsKey(ws, 'batch-analyses') })]);
        return r ?? {};
      } catch (e) {
        toast.error(errorMessage(e));
        return null;
      }
    },
    [ws, qc],
  );
}
