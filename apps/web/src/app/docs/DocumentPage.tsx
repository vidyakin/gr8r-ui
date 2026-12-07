import { useHiddenFields } from '../positions/data';
import { LabelDialog } from '../catalog/LabelDialog';
/* Форма документа: шапка (организация, контрагент, склад, дата, номер, способ указания НДС), табличная часть с подбором из каталога,
   итоги и НДС внизу, кнопки Post / Unpost / Create based on / Print. Черновик сохраняется сам (через паузу после правки); суммы строк и итоги
   считает та же функция, что и сервер при проведении (computeDocument). Проведённый документ только читается — его сначала снимают с проведения. */
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Ban, Calculator, ChevronDown, CircleAlert, ClipboardList, Copy, Ellipsis, FileSignature, FileText, PackageCheck, PackageX, Plus, Mail, Printer, RotateCcw, Send, SlidersHorizontal, Trash2, Truck, Undo2 } from 'lucide-react';
import { COUNTRY_CODES, getCountryPack, basedOnTargets, computeDocument, computeTotals, dec, documentCustomsFields, DEFECT_MODES, DOCUMENT_META, fmt as fmtDec, hasQuoteVariants, isInvestmentFactType, MATERIAL_OWNER_LABELS, PRINT_FORM_LABELS, printFormsFor, TOLLING_ROLE_LABELS, TOLLING_ROLES, TRANSFER_OPERATIONS, CONTRACT_FORM_BY_TYPE, type DefectMode, type DocTemplatePurpose, type DocumentType, type TollingRole } from '@erp/shared';
import { Badge, Button, ConfirmDialog, Dialog, DialogContent, EmptyState, Field, IconButton, Input, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Segmented, Select, Skeleton, toast } from '@/components/ui';
import { DocForm } from '@/components/erp/doc-form';
import { LineUnitCell, rescalePrice, rescaleQty } from './line-unit';
import { DateInput } from '@/components/erp/date-picker';
import { useCanWrite } from '../meta/custom-fields';
import { money, useIsAdmin, useUnits, type Product } from '../catalog/data';
import { uuidv7 } from '../lib/uuid';
import { fmtDate } from '../lib/dates';
import { useWorkspace } from '../data/store';
import { SupplierStatusBadge } from '../portal/SupplierStatusBadge';
import { vatLabel } from './vat';
import { PayControls } from '../money/PayControls';
import { useSnapshot } from '../production/data';
import { useModuleReady } from '../licensing/data';
import { MaterialModeField, WasteHeaderFields, WasteTab } from '../production/WasteTab';
import { STATUS_LABEL, STATUS_TONE, docTitle, docsKey, typeLabel, useCompanyArticleMap, useCostItems, useDocsApi, useDocTemplates, useDocument, useInventorySettings, useOrganizations, useProcessingOrders, useWarehouseBins, useWarehouses, type WarehouseBin, type DocDetail, type DocLink } from './data';
import { useDepartments } from '../departments/data';
import { departmentTree } from '../departments/tree';
import { QuoteVariants } from './quote-variants';
import { CalculationDialog, ParamsDialog } from './calculation';
import { StockMovesDialog } from './stock-moves-dialog';
import { DocumentProfitSplitCard } from './DocumentProfitSplitCard';
import { useCostAllocationApi } from './cost-allocations-data';
import { CounterpartyPicker } from './pickers';
import { ProductField } from './position-field';
import { AttributionFields } from '../crm/AttributionFields';
import { usePriceKinds, useResolvePrices } from '../pricing/data';
import { useBillingBreakdown, useContracts } from './billing-data';
import { WorkOrderPanel } from './work-orders';
import { SerialsButton } from './serials-ui';
import { MarkingCodesButton, UpdXmlButton, shipmentLinesById, useMarkingShipment, type ShipmentMarking } from './marking-shipment';
import { EdoSendButton } from './edo-send';
import { BatchButton } from './batch-ui';
import { ProcessingReserveActions, ProcessingReserveTab } from './processing-reserve';
import { useIndustry } from '../industry/data';
import { DeliveryTab } from './DeliveryTab';
import { ProductionMarkingTab } from './ProductionMarkingTab';
import { QcTab } from './QcTab';
import { MarkingWriteoffTab } from './MarkingWriteoffTab';
import { DocTabs, type DocTab } from './doc-tabs';
import { DocLoyaltyFields } from './DocLoyalty';
import { DISCOUNT_DOC_TYPES } from '../loyalty/data';
import { AttachmentsPanel } from '@/components/erp/attachments-panel';
import { DocInvestmentField } from '../finance/DocInvestmentField';
import { ObjectField, ObjectUnitField } from '../objects/fields';
import { warningText } from '../data/warnings';
import { ComposeDialog } from '../email/ComposeDialog';
import { hasKey, t, tEnum, tProductionEnum, useT, type TKey } from '@/i18n';
import { handleNumericArrow } from '@/lib/numeric-step';
import { useWsId } from '../meta/data';
import { ApprovalPanel, approvalTabVisible } from '../approvals/ApprovalPanel';
import { useApprovalOfObject } from '../approvals/data';

/** Виды перемещения между складами */
/** Вид операции документа на текущем языке; неизвестный код — как есть */
const operationLabel = (op: string) => (hasKey(`docs.operations.${op}`) ? t(`docs.operations.${op}` as TKey) : op);

interface FormLine {
  key: string;
  productId: string | null;
  name: string;
  unitCode: string;
  /** Базовых единиц в единице строки (упаковка); у базовой — 1 */
  unitFactor: string;
  /** Количество в единице строки (не в базовых): сервер переводит его в базовые по unitFactor */
  qty: string;
  /** Цена за единицу строки */
  price: string;
  discountPct: string;
  vatRate: string;
  /** Учётное количество по остаткам (инвентаризация) */
  bookQty: string;
  /** Принятое количество (перемещение «в пути») */
  receivedQty: string;
  /** Статья косвенных затрат строки-услуги поступления */
  costItemId: string | null;
  /** Участок строки-услуги поступления */
  workCenterId: string | null;
  /** Значения параметров спецификации изделия (замеры, цвет): по ним считается состав выпуска */
  params: Record<string, unknown>;
  /** Вкладка строки отчёта о переработке: продукция, использованное сырьё или отходы */
  tollingRole: TollingRole | null;
  /** Группа строки (справочно, сумма по группе в форме и печати) */
  groupName: string;
  /** Срок отгрузки строки (заказ покупателя): пусто — не задан */
  shipBy: string;
  /** Ручная скидка (задача 1179): true — процент ввёл человек, false — вернуть автоскидке; пусто — не менялась. Уходит на сервер один раз */
  discountManual?: boolean;
  /** Партия строки (задача 1187): номер партии прихода и даты */
  binId?: string | null;
  toBinId?: string | null;
  gtdNumber?: string;
  originCountry?: string;
  batchNumber: string;
  batchProducedAt: string;
  batchExpiresAt: string;
  isKit?: boolean;
}

interface Form {
  organizationId: string;
  targetOrganizationId: string | null;
  departmentId: string | null;
  counterpartyId: string | null;
  counterpartyName: string;
  /** Договор документа */
  contractId: string | null;
  /** Вид цен документа: пусто — по договору, контрагенту, виду заказ-наряда (задача 1178) */
  priceKindId: string | null;
  warehouseId: string | null;
  targetWarehouseId: string | null;
  costItemId: string | null;
  /** Участок списания: себестоимость уходит в косвенные затраты участка */
  workCenterId: string | null;
  /** Вид перемещения: сразу, «в пути», в эксплуатацию или обратно */
  operation: string;
  inUseMemberId: string | null;
  inUseWorkCenterId: string | null;
  /** Заказ на переработку (приём, отчёт о переработке, возврат) */
  tollingOrderId: string | null;
  /** Инвестпроект: документ идёт в факт проекта */
  investmentProjectId: string | null;
  /** Объект объектного учёта */
  objectId: string | null;
  /** Квартира / помещение объекта (ЛЗК) */
  objectUnitId: string | null;
  /** Источник привлечения (документы продаж) */
  sourceId: string | null;
  campaignId: string | null;
  utmSource: string;
  utmMedium: string;
  utmCampaign: string;
  utmContent: string;
  date: string;
  dueDate: string;
  priceIncludesVat: boolean;
  comment: string;
  lines: FormLine[];
}

/** Типы документов продаж с источником привлечения (как ATTRIBUTION_TYPES в packages/db/src/documents.ts) */
const ATTRIBUTION_TYPES: readonly DocumentType[] = ['quote', 'customer_order', 'invoice', 'realization', 'act'];

/** Подпись состояния документа: «в пути» и заказ на производство переводятся, состояния заказ-нарядов — данные пользователя */
const stateLabel = (type: string, key: string, label?: string) =>
  type === 'stock_transfer' ? tEnum('transit', key, label ?? key) : type === 'production_order' ? tProductionEnum('productionOrderState', key, label ?? key) : label ?? key;
const trimNum = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

/** Адрес журнала группы: продажи, закупки или складские документы */
const groupPath = (g: string) => (g === 'sales' ? '/sales' : g === 'purchases' ? '/purchases' : g === 'production' ? '/production/orders' : '/stock-docs');
type TFunc = (key: import('@/i18n').TKey, params?: Record<string, string | number>) => string;
const groupLabel = (t: TFunc, g: string) => (g === 'sales' ? t('docs.document.groupSales') : g === 'purchases' ? t('docs.document.groupPurchases') : g === 'production' ? t('docs.document.groupProduction') : t('docs.document.groupStock'));

function toForm(d: DocDetail): Form {
  return {
    organizationId: d.organizationId,
    targetOrganizationId: d.targetOrganizationId ?? null,
    departmentId: d.departmentId ?? null,
    counterpartyId: d.counterpartyId,
    counterpartyName: d.counterparty?.name ?? '',
    contractId: d.contractId ?? null,
    priceKindId: d.priceKindId ?? null,
    warehouseId: d.warehouseId,
    targetWarehouseId: d.targetWarehouseId,
    costItemId: d.costItemId,
    workCenterId: d.workCenterId,
    operation: d.operation ?? 'transfer',
    inUseMemberId: d.inUseMember?.id ?? null,
    inUseWorkCenterId: d.inUseWorkCenter?.id ?? null,
    tollingOrderId: d.tollingOrderId ?? null,
    investmentProjectId: d.investmentProjectId ?? null,
    objectId: d.objectId ?? null,
    objectUnitId: d.objectUnitId ?? null,
    sourceId: d.sourceId ?? null,
    campaignId: d.campaignId ?? null,
    utmSource: d.utmSource ?? '',
    utmMedium: d.utmMedium ?? '',
    utmCampaign: d.utmCampaign ?? '',
    utmContent: d.utmContent ?? '',
    date: d.date,
    dueDate: d.dueDate ?? '',
    priceIncludesVat: d.priceIncludesVat,
    comment: d.comment,
    lines: d.lines.map(l => ({ key: l.id, productId: l.productId, name: l.name, unitCode: l.unitCode, unitFactor: l.unitFactor ?? '1', qty: trimNum(l.unitQty ?? l.qty), price: l.price ?? '0', discountPct: trimNum(l.discountPct), vatRate: l.vatRate, bookQty: trimNum(l.bookQty), receivedQty: trimNum(l.receivedQty), costItemId: l.costItemId, workCenterId: l.workCenterId, params: (l as { params?: Record<string, unknown> }).params ?? {}, tollingRole: l.tollingRole ?? null, groupName: l.groupName ?? '', shipBy: l.shipBy ?? '', binId: l.binId ?? null, toBinId: l.toBinId ?? null, gtdNumber: l.gtdNumber ?? '', originCountry: l.originCountry ?? '', batchNumber: l.batchNumber ?? '', batchProducedAt: l.batchProducedAt ?? '', batchExpiresAt: l.batchExpiresAt ?? '', isKit: l.isKit ?? false })),
  };
}

const isNum = (s: string) => s.trim() !== '' && /^\d+([.,]\d+)?$/.test(s.trim());
const num = (s: string) => s.trim().replace(',', '.');
/** Нулевое количество допустимо только у строки инвентаризации: там qty — фактическое */
const lineErrors = (l: FormLine, allowZero = false): { qty?: boolean; price?: boolean; discountPct?: boolean } => ({
  qty: !(isNum(l.qty) && (allowZero ? Number(num(l.qty)) >= 0 : Number(num(l.qty)) > 0)) || undefined,
  price: !isNum(l.price) || undefined,
  discountPct: !(l.discountPct.trim() === '' || (isNum(l.discountPct) && Number(num(l.discountPct)) <= 100)) || undefined,
});
const customsOf = (l: FormLine) => ({ gtdNumber: l.gtdNumber?.trim() || null, originCountry: l.originCountry?.trim() || null });
const lineOk = (l: FormLine, allowZero = false) => !Object.values(lineErrors(l, allowZero)).some(Boolean) && documentCustomsFields.safeParse(customsOf(l)).success;

function toPayload(f: Form) {
  return {
    organizationId: f.organizationId,
    targetOrganizationId: f.targetOrganizationId,
    departmentId: f.departmentId,
    counterpartyId: f.counterpartyId,
    contractId: f.contractId,
    priceKindId: f.priceKindId,
    warehouseId: f.warehouseId,
    targetWarehouseId: f.targetWarehouseId,
    costItemId: f.costItemId,
    workCenterId: f.workCenterId,
    operation: f.operation,
    inUseMemberId: f.inUseMemberId,
    inUseWorkCenterId: f.inUseWorkCenterId,
    tollingOrderId: f.tollingOrderId,
    investmentProjectId: f.investmentProjectId,
    objectId: f.objectId,
    objectUnitId: f.objectUnitId,
    sourceId: f.sourceId,
    campaignId: f.campaignId,
    utmSource: f.utmSource,
    utmMedium: f.utmMedium,
    utmCampaign: f.utmCampaign,
    utmContent: f.utmContent,
    date: f.date,
    dueDate: f.dueDate || null,
    priceIncludesVat: f.priceIncludesVat,
    comment: f.comment,
    lines: f.lines
      .filter(l => l.productId)
      .map(l => ({ id: l.key, ...(l.discountManual !== undefined ? { discountManual: l.discountManual } : {}), productId: l.productId!, name: l.name, unitCode: l.unitCode, qty: num(l.qty), unitQty: num(l.qty), price: num(l.price), discountPct: num(l.discountPct || '0'), vatRate: l.vatRate, bookQty: num(l.bookQty || '0'), receivedQty: num(l.receivedQty || '0'), costItemId: l.costItemId, workCenterId: l.workCenterId, params: l.params ?? {}, tollingRole: l.tollingRole, groupName: l.groupName.trim(), shipBy: l.shipBy || null, binId: l.binId, toBinId: l.toBinId, ...customsOf(l), batchNumber: l.batchNumber.trim() || null, batchProducedAt: l.batchProducedAt.trim() || null, batchExpiresAt: l.batchExpiresAt.trim() || null })),
  };
}

export function DocumentPage() {
  const t = useT();
  const { id } = useParams();
  const q = useDocument(id);
  if (q.isPending)
    return (
      <div className="page flush">
        <div className="ph">
          <Skeleton w={260} h={24} />
        </div>
      </div>
    );
  if (q.isError || !q.data)
    return (
      <div className="page flush">
        <EmptyState icon={<CircleAlert size={20} />} error title={t('docs.document.notFound')} action={<Link to="/sales" className="btn btn-secondary">{t('docs.document.back')}</Link>}>
          {t('docs.document.notFoundHint')}
        </EmptyState>
      </div>
    );
  return <DocumentView key={q.data.id} doc={q.data} />;
}

type SaveState = 'saved' | 'dirty' | 'saving' | 'invalid' | 'error';

function DocumentView({ doc }: { doc: DocDetail }) {
  const t = useT();
  const hidden = useHiddenFields();
  const showTotals = !hidden.includes('document.total');
  const canPrint = showTotals && !hidden.some(key => key === 'company.requisites' || key === 'company.bankAccounts' || key.startsWith('custom:document.') || key.startsWith('custom:company.'));
  const navigate = useNavigate();
  const qc = useQueryClient();
  const ws = useWsId();
  // Отраслевая опция «Пищевое производство» (задача 1258): без неё поля партии в строках нет (колонки таблицы не меняются)
  const foodIndustry = useIndustry('food');
  /** Блок маркировки в выпуске и вывод из оборота при списании — только при модуле `marking` в тарифе */
  const markingReady = useModuleReady('marking');
  const markingModule = markingReady;
  const rawApi = useDocsApi();
  /** Ответ сервера (карточка документа) сразу попадает в кэш: форма видит новый статус и номер без ожидания повторного запроса */
  const api = React.useCallback(
    async <T,>(method: string, path: string, json?: unknown, opts?: { quiet?: boolean }) => {
      const r = await rawApi<T>(method, path, json, opts);
      if (r && method !== 'DELETE' && (r as { id?: string }).id === doc.id && Array.isArray((r as { lines?: unknown }).lines)) qc.setQueryData(docsKey(ws, 'doc', doc.id), r);
      return r;
    },
    [rawApi, qc, ws, doc.id],
  );
  const canWrite = useCanWrite();
  const isAdmin = useIsAdmin();
  const orgs = useOrganizations();
  const invSettings = useInventorySettings();
  const departments = useDepartments();
  const deptTree = React.useMemo(() => departmentTree(departments.data ?? []), [departments.data]);
  const priceKinds = usePriceKinds();
  const resolvePrices = useResolvePrices();
  const warehouses = useWarehouses();
  const costItems = useCostItems();
  const contracts = useContracts({ companyId: doc.counterpartyId ?? undefined });
  const breakdown = useBillingBreakdown(showTotals && doc.type === 'invoice' ? doc.id : undefined);
  const approval = useApprovalOfObject('document', doc.id); // согласование по маршруту (1199): вкладка и ворота проведения
  // маркировка (задача 1382): коды подбираются в реализации, УПД XML выгружается из шапки документа
  const markingShipment = useMarkingShipment(doc.id, doc.type === 'realization');
  const units = useUnits();
  const members = useWorkspace().data.members;
  const workCenters = useSnapshot().data?.workCenters ?? [];
  const processingOrders = useProcessingOrders();
  const meta = DOCUMENT_META[doc.type];
  /** Договоры контрагента: в документе выбирается один */
  const contractOptions = (contracts.data?.items ?? []).map(c => ({ value: c.id, label: c.number ? `${c.number}${c.isService ? ` · ${t('docs.serviceContract')}` : ''}` : c.companyName }));
  const editable = canWrite && doc.status === 'draft';
  const linesEditable = editable && showTotals;
  /** Состояние подбора кодов по строкам реализации: lineId → строка (только маркируемые товары) */
  const markingLines = React.useMemo(() => shipmentLinesById(markingShipment.data as ShipmentMarking | undefined), [markingShipment.data]);
  /** Внутренний документ: без контрагента, свой склад и статья затрат */
  const internal = meta.party === null;
  const usesWarehouse = !!meta.stock || !!meta.stockRole || meta.production || doc.type === 'customer_order';
  const isOrder = !!meta.isOrder;
  /** Инвентаризация: количество строки — фактическое, рядом учётное */
  const isCount = doc.type === 'inventory_count';
  /** Заказ-наряд: его проводит состояние «выполнен», а не кнопка Post */
  const isWorkOrder = doc.type === 'work_order';
  /** Перемещение: вид операции задаёт, что делает документ */
  const isTransfer = doc.type === 'stock_transfer';
  /** Выпуск с видом операции «разборка»: исходный товар списывается, выходные продукты приходуются */
  const disassembly = meta.production && doc.operation === 'disassembly';
  /** Переработка: приём, отчёт о переработке или возврат остатков давальцу */
  const isTolling = !!meta.tolling;
  /** Выпуск продукции со вкладкой «Отходы»: из давальческого сырья отходы не приходуются */
  const hasWaste = doc.type === 'production' && !doc.processingOrderId;
  /** Брак ведётся у выпуска сборки: в строке продукции видны «Из них брак» и режим брака */
  const hasDefect = hasWaste && !disassembly;
  /** Режим «по итогам смены»: строки материалов — нормы, их списывает документ «Распределение материалов» */
  const shiftMode = hasDefect && doc.materialMode === 'shift';
  const items = doc.items ?? [];
  /** Документ продаж с автоскидками (задача 1179): у строки отметка источника скидки, в шапке — промокод и карта */
  const discountAuto = !internal && DISCOUNT_DOC_TYPES.includes(doc.type);
  const wasteRows = (doc.components ?? []).filter(c => c.kind === 'waste');
  const compositionRows = (doc.components ?? []).filter(c => c.kind !== 'waste');
  /** Брак «на расходы» проведённого выпуска ждёт списания */
  const hasExpenseDefect = hasDefect && doc.status === 'posted' && items.some(i => Number(i.defectQty) > 0 && i.defectMode === 'expense');
  /** Заказ на переработку: вид операции заказывает переработку давальческого сырья */
  const processingKind = ((doc.type === 'customer_order' || doc.type === 'supplier_order') && doc.operation === 'processing') || doc.type === 'tolling_report';
  /** У отчёта о переработке строки разделены по вкладкам: продукция, материалы, отходы */
  const defaultTollingRole: TollingRole = 'product';
  const inTransit = isTransfer && doc.operation === 'in_transit';
  const toOperation = isTransfer && doc.operation === 'to_operation';
  const fromOperation = isTransfer && doc.operation === 'from_operation';
  const priceField = meta.party === 'supplier' ? 'purchasePrice' : 'price';
  /** Поступление: у строк-услуг можно указать статью косвенных затрат и участок */
  const isReceipt = doc.type === 'receipt';

  const [labelsOpen, setLabelsOpen] = React.useState(false);
  const [form, setForm] = React.useState<Form>(() => toForm(doc));
  const selectedOrg = orgs.data?.find(org => org.id === form.organizationId) ?? (doc.organization?.id === form.organizationId ? doc.organization : null);
  const pack = getCountryPack(selectedOrg?.country);
  const currencyPack = COUNTRY_CODES.map(getCountryPack).find(candidate => candidate.currency === doc.currency);
  const defaultVatRate = pack.code === 'RU' ? pack.defaultVatRate : selectedOrg?.defaultVatRate ?? pack.defaultVatRate;
  const printForms = printFormsFor(doc.type, pack.code);
  const whOptions = (warehouses.data ?? []).filter(w => (!w.archivedAt || w.id === form.warehouseId) && w.kind !== 'transit');
  const sourceWithBins = (isReceipt || doc.type === 'realization' || doc.type === 'write_off' || doc.type === 'stock_posting' || doc.type === 'opening_stock' || (isTransfer && form.operation !== 'from_operation'))
    && whOptions.some(w => w.id === form.warehouseId && w.useBins);
  const destinationWithBins = isTransfer && (form.operation === 'transfer' || form.operation === 'in_transit')
    && whOptions.some(w => w.id === form.targetWarehouseId && w.useBins);
  const sourceBins = useWarehouseBins(sourceWithBins ? form.warehouseId : null);
  const destinationBins = useWarehouseBins(destinationWithBins ? form.targetWarehouseId : null);
  const hasCustoms = isReceipt || doc.type === 'realization';

  // номенклатура контрагента: артикул контрагента в строках закупок и продаж и подбор товара по нему
  const partnerId = meta.party !== null ? form.counterpartyId : null;
  const partnerArts = useCompanyArticleMap(partnerId);
  /** Принятое количество по строкам (перемещение «в пути»): редактируется при приёмке */
  const [received, setReceived] = React.useState<Record<string, string>>(() => Object.fromEntries(doc.lines.map(l => [l.id, trimNum(rescaleQty(l.receivedQty, '1', l.unitFactor ?? '1')) || trimNum(l.unitQty ?? l.qty)])));
  const [save, setSave] = React.useState<SaveState>('saved');
  const [confirm, setConfirm] = React.useState<'cancel' | 'delete' | null>(null);
  // параметры строки заказа и калькуляция заказа покупателя
  const [paramsLine, setParamsLine] = React.useState<string | null>(null);
  const [calcOpen, setCalcOpen] = React.useState(false);
  const [mailOpen, setMailOpen] = React.useState(false);
  /** Диалог «Отгрузка по дату»: реализация на основании заказа с отбором строк по сроку отгрузки */
  const [shipByOpen, setShipByOpen] = React.useState(false);
  const [shipByDate, setShipByDate] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  // распределение затрат по отчёту переработчика (задача 1185): черновик создаётся кнопкой из карточки отчёта
  const allocationApi = useCostAllocationApi();
  const latest = React.useRef(form);
  latest.current = form;
  const dirty = React.useRef(false);
  const version = React.useRef(0);
  const timer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusReq = React.useRef<{ row: number; col: number } | null>(null);

  // проведение, отмена проведения и отмена документа заменяют форму данными сервера; правки черновика остаются у пользователя
  React.useEffect(() => {
    setForm(toForm(doc));
    dirty.current = false;
    setSave('saved');
  }, [doc.status, doc.numberSeq]);
  React.useEffect(() => () => clearTimeout(timer.current), []);

  const flush = React.useCallback(async (): Promise<boolean> => {
    clearTimeout(timer.current);
    if (!dirty.current) return true;
    const f = latest.current;
    if (!f.organizationId || (showTotals && f.lines.some(l => l.productId && !lineOk(l, isCount)))) {
      setSave('invalid');
      return false;
    }
    const v = version.current;
    setSave('saving');
    const { lines, priceKindId, priceIncludesVat, ...header } = toPayload(f);
    const r = await api<DocDetail>('PATCH', `/documents/${doc.id}`, showTotals ? { ...header, lines, priceKindId, priceIncludesVat } : header, { quiet: true });
    if (!r) {
      setSave('error');
      toast.error(t('docs.document.saveErrorFix'));
      return false;
    }
    if (version.current === v) {
      dirty.current = false;
      setSave('saved');
      // автоскидки пересчитаны сервером при сохранении: подтягиваем проценты автоматических строк, флаги ручной правки уже учтены
      if (showTotals && DISCOUNT_DOC_TYPES.includes(doc.type)) setForm(cur => ({ ...cur, lines: cur.lines.map(l => { const s = r.lines.find(x => x.id === l.key); return s ? { ...l, discountPct: trimNum(s.discountPct), discountManual: undefined } : l; }) }));
    }
    return true;
  }, [api, doc.id, showTotals]);

  const edit = (fn: (f: Form) => Form) => {
    setForm(f => fn(f));
    dirty.current = true;
    version.current++;
    setSave('dirty');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 900);
  };
  const patchLine = (key: string, patch: Partial<FormLine>) => showTotals && edit(f => ({ ...f, lines: f.lines.map(l => (l.key === key ? { ...l, ...patch } : l)) }));
  const addLine = (at?: number) => {
    if (!showTotals) return;
    const line: FormLine = { key: uuidv7(), productId: null, name: '', unitCode: '796', unitFactor: '1', qty: '1', price: '', discountPct: '', vatRate: defaultVatRate, bookQty: '0', receivedQty: '0', costItemId: null, workCenterId: null, params: {}, tollingRole: defaultTollingRole, groupName: '', shipBy: '', batchNumber: '', batchProducedAt: '', batchExpiresAt: '' };
    const index = at ?? latest.current.lines.length;
    focusReq.current = { row: index, col: 0 };
    edit(f => ({ ...f, lines: [...f.lines.slice(0, index), line, ...f.lines.slice(index)] }));
  };
  const pickProduct = (key: string, row: number, p: Product) => {
    // у внутренних документов цена — себестоимость: её подставляет сервер
    if (!showTotals) return;
    patchLine(key, { ...(latest.current.lines.find(l => l.key === key)?.productId !== p.id ? { binId: null, toBinId: null, gtdNumber: '', originCountry: '' } : {}), productId: p.id, name: p.name, unitCode: p.unitCode, unitFactor: '1', vatRate: pack.vatRates.includes(p.vatRate) ? p.vatRate : defaultVatRate, price: internal ? '0' : trimNum(p[priceField]) || '0', qty: latest.current.lines.find(l => l.key === key)?.qty || '1', costItemId: p.kind === 'service' ? (latest.current.lines.find(l => l.key === key)?.costItemId ?? null) : null, workCenterId: p.kind === 'service' ? (latest.current.lines.find(l => l.key === key)?.workCenterId ?? null) : null, isKit: p.isKit });
    focusReq.current = { row, col: 1 };
    // цена по виду цен документа на его дату (договор, контрагент, вид заказ-наряда…); карточка товара — пока ответа нет
    if (!internal && meta.party !== null) {
      const cardPrice = trimNum(p[priceField]) || '0';
      const f = latest.current;
      void resolvePrices({ productIds: [p.id], date: f.date, party: meta.party === 'supplier' ? 'supplier' : 'customer', priceKindId: f.priceKindId, contractId: f.contractId, counterpartyId: f.counterpartyId, workOrderKindId: (doc as { workOrderKindId?: string | null }).workOrderKindId ?? null })
        .then(r => {
          const v = r.prices[p.id];
          const cur = latest.current.lines.find(l => l.key === key);
          if (v && cur && cur.productId === p.id && cur.price === cardPrice) patchLine(key, { price: trimNum(v) });
        })
        .catch(() => undefined);
    }
  };
  /** Пересчёт цен строк по виду цен документа (после смены вида цен, договора или контрагента) */
  const reprice = async () => {
    const f = latest.current;
    const ids = [...new Set(f.lines.map(l => l.productId).filter((x): x is string => !!x))];
    if (!ids.length) return;
    try {
      const r = await resolvePrices({ productIds: ids, date: f.date, party: meta.party === 'supplier' ? 'supplier' : 'customer', priceKindId: f.priceKindId, contractId: f.contractId, counterpartyId: f.counterpartyId, workOrderKindId: (doc as { workOrderKindId?: string | null }).workOrderKindId ?? null });
      const n = f.lines.filter(l => l.productId && r.prices[l.productId]).length;
      edit(cur => ({ ...cur, lines: cur.lines.map(l => { const v = l.productId ? r.prices[l.productId] : null; return v ? { ...l, price: trimNum(v) } : l; }) }));
      toast(t('pricing.doc.repriced', { n }), { duration: 2000 });
    } catch {
      toast.error(t('docs.document.saveErrorFix'));
    }
  };

  // фокус на ячейку после добавления строки или выбора товара
  React.useEffect(() => {
    const r = focusReq.current;
    if (!r) return;
    focusReq.current = null;
    document.querySelector<HTMLElement>(`[data-cell="${r.row}:${r.col}"]`)?.focus();
  });

  const cellKey = (row: number, col: number) => (e: React.KeyboardEvent<HTMLElement>) => {
    const to = (r: number, c: number) => document.querySelector<HTMLElement>(`[data-cell="${r}:${c}"]`);
    const rows = latest.current.lines.length;
    // в числовых ячейках стрелки меняют число (NumCell), по строкам ходят только из ячейки товара
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && col === 0) {
      const target = to(row + (e.key === 'ArrowDown' ? 1 : -1), col);
      if (target) (e.preventDefault(), target.focus());
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (col === 0) to(row, 1)?.focus();
      else if (row + 1 < rows) to(row + 1, col)?.focus();
      else addLine();
    } else if (e.key === 'Insert') {
      e.preventDefault();
      addLine(row + 1);
    }
  };

  const calc = React.useMemo(() => {
    const valid = form.lines.filter(l => l.productId && lineOk(l, isCount));
    // проведённый документ со списанием баллов: суммы строк уменьшены на сервере, из цены и скидки их не получить
    if (showTotals && doc.status === 'posted' && dec(doc.loyalty?.pointsRedeemed ?? '0') > 0n) {
      const byId = new Map(doc.lines.map(l => [l.id, l]));
      const rows = valid.flatMap(l => { const s = byId.get(l.key); return s ? [{ key: l.key, net: s.net, vatAmount: s.vatAmount, total: s.total, vatRate: s.vatRate }] : []; });
      return { byKey: new Map(rows.map(r => [r.key, r])), totals: computeTotals(rows) };
    }
    try {
      const r = computeDocument(valid.map(l => ({ qty: num(l.qty), price: num(l.price), discountPct: num(l.discountPct || '0'), vatRate: l.vatRate })), form.priceIncludesVat);
      return { byKey: new Map(valid.map((l, i) => [l.key, r.lines[i]!])), totals: r.totals };
    } catch {
      return { byKey: new Map(), totals: { net: '0.00', vat: '0.00', total: '0.00', byRate: [] as { rate: string; net: string; vat: string; total: string }[] } };
    }
  }, [form.lines, form.priceIncludesVat, doc.status, doc.loyalty?.pointsRedeemed, doc.lines, showTotals]);
  /** Группы строк (КП, заказ, счёт): колонка «Группа» и итоги по группам */
  const hasGroups = !internal && (hasQuoteVariants(doc.type) || doc.type === 'invoice');
  const hasShipBy = doc.type === 'customer_order';
  const groupTotals = React.useMemo(() => {
    const m = new Map<string, bigint>();
    for (const l of form.lines) {
      const g = l.groupName.trim();
      const a = calc.byKey.get(l.key);
      if (!g || !a) continue;
      m.set(g, (m.get(g) ?? 0n) + dec(a.total));
    }
    return [...m].map(([name, sum]) => ({ name, total: fmtDec(sum, 2) }));
  }, [form.lines, calc]);
  const quoteTemplates = useDocTemplates({ usedOnly: true });
  // «Договор + документ»: договор берётся из документа; без договора пункта нет (docs/architecture/contracts.md)
  const contractFormId = CONTRACT_FORM_BY_TYPE[doc.type];
  const contractForm = contractFormId && pack.printFormIds.includes(contractFormId) ? contractFormId : undefined;
  const contractTemplates = useDocTemplates({ usedOnly: true, purpose: (contractForm ?? 'contract_order') as DocTemplatePurpose });
  /** Ответ сервера после операции с вариантами заменяет форму: строки документа — уже другой вариант */
  const applyServer = (r: DocDetail) => {
    clearTimeout(timer.current);
    setForm(toForm(r));
    dirty.current = false;
    setSave('saved');
  };
  const serverLine = new Map(doc.lines.map(l => [l.id, l]));
  // Партия строки — отраслевая опция «Пищевое производство» (задача 1258): без неё поля нет, кроме документа,
  // у которого есть товар с партионным учётом — иначе его нельзя провести (номер партии обязателен)
  const batchField = foodIndustry || doc.lines.some(l => l.trackBatches);

  const [cancelReason, setCancelReason] = React.useState('');
  const run = async (action: 'post' | 'unpost' | 'restore' | 'cancel', body?: unknown) => {
    setBusy(true);
    try {
      if (action === 'post' && !(await flush())) return;
      const r = await api<DocDetail & { warnings?: string[] }>('POST', `/documents/${doc.id}/${action}`, body);
      // предупреждения проведения: рейтинг поставщика D (задача 1276), политика тарифа договора, превышение бюджета объекта (задача 1270)
      for (const w of r?.warnings ?? []) toast(warningText(t, w), { duration: 6000 });
      if (r)
        toast(
          action === 'post'
            ? t('docs.document.toastPosted', { number: r.number ? t('docs.document.toastPostedNumber', { number: r.number }) : '' })
            : action === 'unpost'
              ? t('docs.document.toastUnposted')
              : action === 'cancel'
                ? t('docs.document.toastCancelled')
                : t('docs.document.toastRestored'),
        );
    } finally {
      setBusy(false);
    }
  };
  /** «Движения»: у черновика сначала сохраняется правка — расчёт идёт по сохранённому документу */
  const [movesOpen, setMovesOpen] = React.useState(false);
  const hasStockMoves = (!!meta.stock || !!meta.stockRole || doc.type === 'production') && (doc.status === 'posted' || (doc.status === 'draft' && canWrite && doc.type !== 'work_order'));
  const openMoves = async () => {
    if (doc.status === 'draft' && !(await flush())) return;
    setMovesOpen(true);
  };
  const createBasedOn = async (type: DocumentType, shipBy?: string) => {
    if (!(await flush())) return;
    const r = await api<DocDetail>('POST', `/documents/${doc.id}/based-on`, { type, ...(shipBy ? { shipBy } : {}) });
    if (r) {
      toast(t('docs.document.toastCreatedFrom', { type: typeLabel(type).toLowerCase(), source: doc.number ?? t('docs.document.toastCreatedFromDraft') }));
      // прочие затраты — свой экран
      navigate(type === 'other_costs' ? `/other-costs/${r.id}` : `/documents/${r.id}`);
    }
  };
  /** Передача в переработку на основании заказа: строки, партии и номера берутся из резерва (задача 1387) */
  const createTransfer = async () => {
    if (!(await flush())) return;
    setBusy(true);
    const r = await api<DocDetail>('POST', `/supplier-orders/${doc.id}/processing-transfer`, {});
    setBusy(false);
    if (r) {
      toast(t('docs.processingReserve.transferCreated'));
      navigate(`/documents/${r.id}`);
    }
  };
  const remove = async () => {
    const r = await api('DELETE', `/documents/${doc.id}`);
    if (r) {
      toast(t('docs.document.toastDraftDeleted'));
      navigate(groupPath(meta.group));
    }
  };

  /** Заполнить строки инвентаризации по остаткам склада */
  const fillCount = async () => {
    setBusy(true);
    try {
      const r = await api<DocDetail>('POST', `/documents/${doc.id}/fill-count-sheet`);
      if (r) toast(t('docs.document.toastFillCount'));
    } finally {
      setBusy(false);
    }
  };
  /** Приёмка перемещения «в пути»: принимаемое количество по каждой строке */
  const receiveGoods = async () => {
    setBusy(true);
    try {
      const r = await api<DocDetail>('POST', `/documents/${doc.id}/state`, { state: 'received', received: doc.lines.map(l => ({ id: l.id, unitQty: num(received[l.id] ?? l.unitQty ?? l.qty) })) });
      if (r) toast(t('docs.document.toastReceiveGoods'));
    } finally {
      setBusy(false);
    }
  };
  /** Отмена приёмки: товар остаётся «в пути» */
  const cancelReception = async () => {
    setBusy(true);
    try {
      const r = await api<DocDetail>('POST', `/documents/${doc.id}/state`, { state: 'shipped' });
      if (r) toast(t('docs.document.toastCancelReception'));
    } finally {
      setBusy(false);
    }
  };

  /** Отходы и брак черновика сохраняются сразу, отдельно от строк: сервер возвращает карточку целиком */
  const saveAccounting = (body: Record<string, unknown>) => api<DocDetail>('PATCH', `/production-orders/${doc.id}/accounting`, body);
  /** Брак позиций: вводится в таблице, сохраняется при выходе из поля */
  const [defects, setDefects] = React.useState<Record<string, { qty: string; mode: DefectMode | '' }>>(() => Object.fromEntries((doc.items ?? []).map(i => [i.id, { qty: trimNum(i.defectQty) || '0', mode: i.defectMode ?? '' }])));
  React.useEffect(() => setDefects(Object.fromEntries((doc.items ?? []).map(i => [i.id, { qty: trimNum(i.defectQty) || '0', mode: i.defectMode ?? '' }]))), [doc.items]);
  const commitDefect = async (itemId: string, next: { qty: string; mode: DefectMode | '' }) => {
    setDefects(d => ({ ...d, [itemId]: next }));
    const qty = next.qty.trim() === '' ? '0' : num(next.qty);
    const r = await saveAccounting({ defects: [{ itemId, defectQty: qty, defectMode: Number(qty) > 0 ? next.mode || null : null }] });
    // ошибка (режим не выбран, брак больше выпуска): значения возвращаются к сохранённым
    if (!r) setDefects(d => ({ ...d, [itemId]: { qty: trimNum(items.find(i => i.id === itemId)?.defectQty ?? '0') || '0', mode: items.find(i => i.id === itemId)?.defectMode ?? '' } }));
  };
  /** «Списать брак»: черновик списания по браку «на расходы» */
  const writeOffDefects = async () => {
    setBusy(true);
    try {
      const r = await api<{ id: string }>('POST', `/production/${doc.id}/write-off-defects`);
      if (r) {
        toast(t('production.waste.writeOffDone'));
        navigate(`/documents/${r.id}`);
      }
    } finally {
      setBusy(false);
    }
  };

  /** «На переделку»: заказ на производство на брак позиции выпуска */
  const reworkItem = async (itemId: string, qty: string) => {
    const r = await api<{ id: string }>('POST', `/production/${doc.id}/rework`, { itemId, qty });
    if (r) {
      toast(t('production.qc.reworkDone'));
      navigate(`/production/orders/${r.id}`);
    }
  };

  // гарантийный ремонт не продаётся: счёт на его основании недоступен
  const targets = basedOnTargets(doc.type).filter(x => !(doc.kindType === 'warranty' && x === 'invoice'));
  const lineCount = form.lines.filter(l => l.productId).length;
  const hasNumber = doc.numberSeq !== null;
  const noVatOnly = calc.totals.byRate.length > 0 && calc.totals.byRate.every(r => r.rate === 'none');

  // табличные части документа — во вкладках (как в 1С); шапка над ними, итоги и комментарий внизу
  const docTabs: (DocTab | false | null)[] = [
    {
      id: 'lines',
      label: t('docs.tabs.lines'),
      count: lineCount,
      content: (
        <section className="doc-lines panel" aria-label={t('docs.lines.addRow')}>
          {shiftMode && <p className="faint" style={{ padding: '8px 12px', fontSize: 12 }}>{t('production.shift.normNote')}</p>}
          <div className="table-wrap">
            <table className="dtbl" aria-label={t('docs.document.tableLines')}>
              <thead>
                <tr>
                  <th style={{ width: 34 }}>{t('docs.document.colNum')}</th>
                  <th>{t('docs.document.colProduct')}</th>
                  {hasGroups && <th style={{ width: 150 }}>{t('docs.quotes.colGroup')}</th>}
                  {hasShipBy && <th style={{ width: 150 }}>{t('docs.document.colShipBy')}</th>}
                  <th style={{ width: 52 }}>{t('docs.document.colUnit')}</th>
                  {isCount && (
                    <th style={{ width: 96 }} className="r">
                      {t('docs.document.colBook')}
                    </th>
                  )}
                  <th style={{ width: 96 }} className="r">
                    {isCount ? t('docs.document.colActual') : inTransit ? t('docs.document.colShipped') : t('docs.document.colQty')}
                  </th>
                  {inTransit && (
                    <th style={{ width: 96 }} className="r">
                      {t('docs.document.colReceived')}
                    </th>
                  )}
                  {isCount && (
                    <th style={{ width: 96 }} className="r">
                      {t('docs.document.colDiff')}
                    </th>
                  )}
                  {isOrder && doc.status !== 'draft' && (
                    <>
                      <th style={{ width: 84 }} className="r">
                        {doc.type === 'customer_order' ? t('docs.document.colShipped') : t('docs.document.colReceived')}
                      </th>
                      <th style={{ width: 84 }} className="r">
                        {t('docs.document.colRemaining')}
                      </th>
                    </>
                  )}
                  {meta.production && (
                    <th style={{ width: 96 }}>{t('docs.document.colRole')}</th>
                  )}
                  {hasDefect && (
                    <>
                      <th style={{ width: 96 }} className="r">
                        {t('production.waste.colDefect')}
                      </th>
                      <th style={{ width: 150 }}>{t('production.waste.colDefectMode')}</th>
                    </>
                  )}
                  {doc.type === 'tolling_report' && (
                    <th style={{ width: 150 }}>{t('docs.document.colSection')}</th>
                  )}
                  {isReceipt && (
                    <>
                      <th style={{ width: 170 }}>{t('docs.document.colCostItem')}</th>
                      <th style={{ width: 160 }}>{t('docs.document.colWorkCenter')}</th>
                    </>
                  )}
                  {showTotals && <>
                  <th style={{ width: 112 }} className="r">
                    {internal ? t('docs.document.colCost') : t('docs.document.colPrice')}
                  </th>
                  {!internal && (
                    <>
                      <th style={{ width: discountAuto ? 150 : 72 }} className="r">
                        {t('docs.document.colDiscPct')}
                      </th>
                      <th style={{ width: 84 }}>{t('docs.document.colVat')}</th>
                      <th style={{ width: 104 }} className="r">
                        {t('docs.document.colVatAmount')}
                      </th>
                    </>
                  )}
                  <th style={{ width: 120 }} className="r">
                    {internal ? t('docs.document.colAmount') : t('docs.document.colTotal')}
                  </th>
                  </>}
                  <th style={{ width: 36 }} />
                </tr>
              </thead>
              <tbody>
                {form.lines.map((l, i) => {
                  const a = calc.byKey.get(l.key);
                  const err = l.productId ? lineErrors(l, isCount) : {};
                  const srv = serverLine.get(l.key);
                  const shipped = Number(srv?.shipped ?? 0);
                  // фактическое — в единице строки, учётное хранится в базовых: сравнение и показ — в единице строки
                  const bookUnit = Number(num(srv?.bookQty ?? '0')) / (Number(l.unitFactor) || 1);
                  const diff = Math.round((Number(num(l.qty || '0')) - bookUnit) * 1000) / 1000;
                  return (
                    <tr key={l.key} data-row={i}>
                      <td className="faint num">{i + 1}</td>
                      <td>
                        {/* артикул — мелко над названием: вся ширина ячейки остаётся названию */}
                        {(srv?.sku || l.isKit || srv?.isKit) && (
                          <div className="row" style={{ gap: 6, marginBottom: 2 }}>
                            {(l.isKit || srv?.isKit) && <Badge tone="accent">{t('docs.document.kitBadge')}</Badge>}
                            {srv?.sku && <span className="mono faint line-sku">{srv.sku}</span>}
                          </div>
                        )}
                        {linesEditable ? (
                          <ProductField id={l.productId} name={l.name} dataCell={`${i}:0`} price={priceField} counterpartyId={partnerId} partnerArticles={partnerArts} onKeyDown={cellKey(i, 0)} onPick={p => pickProduct(l.key, i, p)} invalid={save === 'invalid' && !l.productId} />
                        ) : (
                          <ProductField id={l.productId} name={l.name} disabled onPick={() => undefined} />
                        )}
                        {(l.isKit || srv?.isKit) && !!srv?.kitItems?.length && (
                          <details className="mt-1 text-xs">
                            <summary className="muted cursor-pointer">
                              {t('docs.document.kitComponents', { n: srv.kitItems.length })}
                            </summary>
                            <div className="table-wrap" style={{ marginTop: 4 }}>
                              <table className="dtbl" style={{ fontSize: 11.5 }}>
                                <thead>
                                  <tr>
                                    <th>{t('docs.document.kitColComponent')}</th>
                                    <th className="num">{t('docs.document.kitColQty')}</th>
                                    <th className="num">{t('docs.document.kitColAmount')}</th>
                                    {srv.kitItems.some(k => k.cogs !== null) && <th className="num">{t('docs.document.kitColCogs')}</th>}
                                  </tr>
                                </thead>
                                <tbody>
                                  {srv.kitItems.map(k => (
                                    <tr key={k.componentProductId}>
                                      <td>{k.componentName}</td>
                                      <td className="num">{trimNum(k.qty)}</td>
                                      <td className="num">{money(k.total)}</td>
                                      {srv.kitItems!.some(x => x.cogs !== null) && <td className="num muted">{k.cogs !== null ? money(k.cogs) : '—'}</td>}
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </details>
                        )}
                        {l.productId && (!srv || srv.kind === 'goods') && (sourceWithBins || destinationWithBins || hasCustoms) && (
                          <details className="mt-1 text-xs">
                            <summary className="muted cursor-pointer">
                              {t('docs.document.lineStockDetails')}
                              {l.gtdNumber || l.originCountry ? ` · ${[l.gtdNumber, l.originCountry].filter(Boolean).join(' / ')}` : ''}
                            </summary>
                            <div className="grid gap-2 py-2">
                              {sourceWithBins && <LineBinField label={t('docs.document.lineBin')} value={l.binId} query={sourceBins} editable={linesEditable} onChange={binId => patchLine(l.key, { binId })} />}
                              {destinationWithBins && <LineBinField label={t('docs.document.lineToBin')} value={l.toBinId} query={destinationBins} editable={linesEditable} onChange={toBinId => patchLine(l.key, { toBinId })} />}
                              {hasCustoms && (
                                <>
                                  <Field label={t('docs.document.lineGtd')} error={l.gtdNumber && !documentCustomsFields.shape.gtdNumber.safeParse(customsOf(l).gtdNumber).success ? t('docs.document.lineGtdInvalid') : undefined}>
                                    {p => <Input {...p} value={l.gtdNumber ?? ''} readOnly={!linesEditable} maxLength={100} onChange={e => patchLine(l.key, { gtdNumber: e.target.value })} />}
                                  </Field>
                                  <Field label={t('docs.document.lineOrigin')} hint={t('docs.document.lineOriginHint')} error={l.originCountry && !documentCustomsFields.shape.originCountry.safeParse(customsOf(l).originCountry).success ? t('docs.document.lineOriginInvalid') : undefined}>
                                    {p => <Input {...p} value={l.originCountry ?? ''} readOnly={!linesEditable} maxLength={150} onChange={e => patchLine(l.key, { originCountry: e.target.value })} />}
                                  </Field>
                                </>
                              )}
                            </div>
                          </details>
                        )}
                        {l.productId && partnerArts.get(l.productId)?.article && (
                          <div className="mono faint" style={{ fontSize: 11 }} title={partnerArts.get(l.productId)?.name || undefined}>
                            {t('docs.partner.lineArticle', { article: partnerArts.get(l.productId)!.article })}
                          </div>
                        )}
                      </td>
                      {hasGroups && (
                        <td>
                          {linesEditable ? (
                            <input className="input cell-input" list={`groups-${doc.id}`} aria-label={t('docs.quotes.colGroup')} value={l.groupName} maxLength={200} onChange={e => patchLine(l.key, { groupName: e.target.value })} />
                          ) : (
                            <span className="muted trunc">{l.groupName}</span>
                          )}
                        </td>
                      )}
                      {hasShipBy && (
                        <td>
                          {linesEditable ? <DateInput size="sm" aria-label={t('docs.document.colShipBy')} value={l.shipBy} onChange={v => patchLine(l.key, { shipBy: v })} /> : <span className="muted">{l.shipBy ? fmtDate(l.shipBy) : ''}</span>}
                        </td>
                      )}
                      <td className="muted">
                        <LineUnitCell
                          line={l}
                          editable={linesEditable}
                          units={units.data}
                          onChange={(unitCode, unitFactor) => patchLine(l.key, { unitCode, unitFactor, qty: rescaleQty(l.qty, l.unitFactor, unitFactor), price: rescalePrice(l.price, l.unitFactor, unitFactor) })}
                        />
                      </td>
                      {isCount && <td className="r num muted">{trimNum(String(Math.round(bookUnit * 1000) / 1000)) || '0'}</td>}
                      <td className="r">
                        <NumCell value={l.qty} disabled={!linesEditable || (shiftMode && srv?.stockRole === 'out')} invalid={!!err.qty} label={t('docs.document.cellQty')} cell={`${i}:1`} onKeyDown={cellKey(i, 1)} onChange={v => patchLine(l.key, { qty: v })} />
                      </td>
                      {inTransit && (
                        <td className="r">
                          <NumCell
                            value={received[l.key] ?? '0'}
                            disabled={doc.status !== 'posted' || doc.state !== 'shipped'}
                            invalid={false}
                            label={t('docs.document.cellAccepted')}
                            cell={`${i}:2`}
                            onKeyDown={() => {}}
                            onChange={v => setReceived(r => ({ ...r, [l.key]: v }))}
                          />
                        </td>
                      )}
                      {isCount && (
                        <td className="r num" style={{ fontWeight: 500 }}>
                          {diff === 0 ? '—' : diff > 0 ? `+${trimNum(String(diff))}` : trimNum(String(diff))}
                        </td>
                      )}
                      {isOrder && doc.status !== 'draft' && (
                        <>
                          <td className="r num muted">{trimNum(String((shipped / (Number(l.unitFactor) || 1)).toFixed(3))) || '0'}</td>
                          <td className="r num">{trimNum(String(Math.max(0, Number(l.qty) - shipped / (Number(l.unitFactor) || 1)).toFixed(3))) || '0'}</td>
                        </>
                      )}
                      {meta.production && (
                        <td>
                          <span className="muted">{srv?.stockRole === 'in' ? (disassembly ? t('docs.document.roleOutput') : t('docs.document.roleProduct')) : disassembly ? t('docs.document.roleToDisassemble') : shiftMode ? t('production.shift.roleNorm') : t('docs.document.roleMaterial')}</span>
                        </td>
                      )}
                      {hasDefect && (
                        <>
                          <td className="r">
                            {(() => {
                              const it = srv?.stockRole === 'in' ? items.find(x => x.documentLineId === l.key) : undefined;
                              if (!it) return <span className="faint">—</span>;
                              const d = defects[it.id] ?? { qty: '0', mode: '' as const };
                              return linesEditable ? (
                                <Input aria-label={t('production.waste.colDefect')} inputMode="decimal" value={d.qty} onChange={e => setDefects(m => ({ ...m, [it.id]: { ...d, qty: e.target.value } }))} onBlur={() => void commitDefect(it.id, d)} />
                              ) : (
                                <span className="num">{d.qty}</span>
                              );
                            })()}
                          </td>
                          <td>
                            {(() => {
                              const it = srv?.stockRole === 'in' ? items.find(x => x.documentLineId === l.key) : undefined;
                              if (!it) return <span className="faint">—</span>;
                              const d = defects[it.id] ?? { qty: '0', mode: '' as const };
                              if (Number(num(d.qty)) <= 0) return <span className="faint">{t('production.waste.defectNone')}</span>;
                              const label = (m: DefectMode) => (m === 'cost' ? t('production.waste.defectModeCost') : t('production.waste.defectModeExpense'));
                              return linesEditable ? (
                                <Select
                                  size="sm"
                                  className="min-w-[140px]"
                                  aria-label={t('production.waste.colDefectMode')}
                                  value={d.mode || undefined}
                                  onValueChange={v => void commitDefect(it.id, { ...d, mode: v as DefectMode })}
                                  options={DEFECT_MODES.map(m => ({ value: m, label: label(m) }))}
                                  placeholder="—"
                                />
                              ) : (
                                <span className="muted">{d.mode ? label(d.mode) : '—'}</span>
                              );
                            })()}
                          </td>
                        </>
                      )}
                      {doc.type === 'tolling_report' && (
                        <td>
                          <Select
                            aria-label={t('docs.document.colSection')}
                            disabled={!linesEditable}
                            value={l.tollingRole ?? 'product'}
                            onValueChange={v => patchLine(l.key, { tollingRole: v as TollingRole })}
                            options={TOLLING_ROLES.map(r => ({ value: r, label: tEnum('tollingRole', r, TOLLING_ROLE_LABELS[r]) }))}
                          />
                        </td>
                      )}
                      {isReceipt && (
                        <>
                          <td>
                            {srv?.kind === 'service' ? (
                              <Select
                                aria-label={t('docs.document.colCostItem')}
                                disabled={!linesEditable}
                                value={l.costItemId ?? ''}
                                onValueChange={v => patchLine(l.key, { costItemId: v || null })}
                                options={(costItems.data ?? [])
                                  .filter(c => !c.archivedAt && c.kind === 'expense')
                                  .map(c => ({ value: c.id, label: c.name }))}
                                placeholder="—"
                              />
                            ) : (
                              <span className="faint" title={t('docs.document.serviceOnlyCostHint')}>
                                —
                              </span>
                            )}
                          </td>
                          <td>
                            {srv?.kind === 'service' ? (
                              <Select
                                aria-label={t('docs.document.colWorkCenter')}
                                disabled={!linesEditable}
                                value={l.workCenterId ?? ''}
                                onValueChange={v => patchLine(l.key, { workCenterId: v || null })}
                                options={workCenters.filter(w => !w.archivedAt).map(w => ({ value: w.id, label: w.name }))}
                                placeholder="—"
                              />
                            ) : (
                              <span className="faint">—</span>
                            )}
                          </td>
                        </>
                      )}
                      {showTotals && <>
                      <td className="r">
                        <NumCell
                          value={l.price}
                          disabled={!linesEditable || ((doc.type === 'stock_posting' || doc.type === 'opening_stock') && !isAdmin)}
                          invalid={!!err.price}
                          label={internal ? t('docs.document.cellCost') : t('docs.document.cellPrice')}
                          cell={`${i}:2`}
                          onKeyDown={cellKey(i, 2)}
                          onChange={v => patchLine(l.key, { price: v })}
                        />
                      </td>
                      {!internal && (
                        <>
                          <td className="r">
                            <div className="row" style={{ gap: 4, justifyContent: 'flex-end', flexWrap: 'nowrap' }}>
                              {discountAuto && <DiscountSource line={l} server={srv} editable={linesEditable} onAuto={() => patchLine(l.key, { discountPct: '0', discountManual: false })} />}
                              <NumCell value={l.discountPct} disabled={!linesEditable} invalid={!!err.discountPct} label={t('docs.document.cellDiscPct')} cell={`${i}:3`} onKeyDown={cellKey(i, 3)} onChange={v => patchLine(l.key, { discountPct: v, ...(discountAuto ? { discountManual: true } : {}) })} />
                            </div>
                          </td>
                          <td>
                            <select className="input cell-input" aria-label={t('docs.document.cellVat')} disabled={!linesEditable} value={l.vatRate} onChange={e => patchLine(l.key, { vatRate: e.target.value })}>
                              {!pack.vatRates.includes(l.vatRate) && <option value={l.vatRate} disabled>{vatLabel(pack, l.vatRate)}</option>}
                              {pack.vatRates.map(r => (
                                <option key={r} value={r}>
                                  {vatLabel(pack, r)}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="r num muted">{a ? money(a.vatAmount) : '—'}</td>
                        </>
                      )}
                      <td className="r num" style={{ fontWeight: 500 }}>
                        {a ? money(a.total) : '—'}
                      </td>
                      </>}
                      <td>
                        {(() => {
                          const marking = markingLines.get(l.key);
                          if (!marking) return null;
                          return <MarkingCodesButton doc={doc} line={marking} lineId={l.key} name={l.name} editable={linesEditable} />;
                        })()}
                        {srv?.trackSerials && (
                          <SerialsButton doc={doc} lineId={l.key} productId={l.productId ?? ''} name={l.name} qty={l.qty} serials={doc.serials ?? []} editable={linesEditable} warehouseId={doc.warehouse?.id ?? null} incoming={meta.stock === 'in' || meta.stockRole === 'in' || srv.stockRole === 'in'} />
                        )}
                        {linesEditable && batchField && srv?.trackBatches && (meta.stock === 'in' || meta.stockRole === 'in' || srv.stockRole === 'in') && (
                          <BatchButton line={l} onChange={patch => patchLine(l.key, patch)} />
                        )}
                        {linesEditable && doc.type === 'customer_order' && l.productId && (
                          <IconButton size="xs" label={t('docs.document.parameters')} onClick={() => setParamsLine(l.key)}>
                            <SlidersHorizontal size={13} />
                          </IconButton>
                        )}
                        {linesEditable && (
                          <IconButton size="xs" label={t('docs.lines.removeLineAria')} onClick={() => edit(f => ({ ...f, lines: f.lines.filter(x => x.key !== l.key) }))}>
                            <Trash2 size={13} />
                          </IconButton>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!form.lines.length && (
                  <tr>
                    <td colSpan={12} className="faint" style={{ textAlign: 'center', padding: 22 }}>
                      {t('docs.document.emptyLines')}{linesEditable ? t('docs.document.emptyLinesAdd') : ''}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {hasGroups && (
              <datalist id={`groups-${doc.id}`}>
                {[...new Set(form.lines.map(l => l.groupName.trim()).filter(Boolean))].map(g => (
                  <option key={g} value={g} />
                ))}
              </datalist>
            )}
          </div>
          {showTotals && hasGroups && !!groupTotals.length && (
            <div className="doc-group-totals faint" style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, padding: '6px 10px' }} aria-label={t('docs.quotes.groupTotals')}>
              <span>{t('docs.quotes.groupTotals')}:</span>
              {groupTotals.map(g => (
                <span key={g.name}>
                  {g.name} — <span className="num">{money(g.total)}</span>
                </span>
              ))}
            </div>
          )}
          {editable && (
            <div className="doc-add">
              <Button size="sm" variant="ghost" onClick={() => addLine()}>
                <Plus size={13} />
                {t('docs.lines.addRow')}
              </Button>
              <span className="faint" style={{ fontSize: 12 }}>
                {t('docs.keysHint')}
              </span>
            </div>
          )}
        </section>
      ),
    },
    showTotals && !!breakdown.data && {
      id: 'billing',
      label: t('docs.tabs.billing'),
      content: breakdown.data && (
          <section className="doc-links panel" aria-label={t('docs.tabs.billing')}>
          <p className="faint" style={{ fontSize: 12 }}>
            {t('docs.document.billingPeriod', { period: breakdown.data.subscriptionPeriod, fact: breakdown.data.factPeriod })}. {/* Исходные строки биллинга здесь; в счёте — сводные позиции. */}
          </p>
          {breakdown.data.warnings.map((w, i) => (
            <div key={i} className="faint" style={{ fontSize: 12 }}>
              {w}
            </div>
          ))}
          {breakdown.data.lines.map((l, i) => (
            <div key={i} style={{ marginTop: 8 }}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span>{l.name}</span>
                <span className="num muted">
                  {l.qty} × {money(l.price)}
                </span>
              </div>
              {l.rows.map((r, j) => (
                <div key={j} className="faint" style={{ fontSize: 12, paddingLeft: 12 }}>
                  {r.source}: {r.name} — {r.qty} × {r.price} = {money(r.amount)}
                </div>
              ))}
            </div>
          ))}
        </section>
      ),
    },
    doc.type === 'production' && !!compositionRows.length && {
      id: 'composition',
      label: t('docs.tabs.composition'),
      count: compositionRows.length,
      content: (
          <section className="doc-links panel" aria-label={t('docs.document.composition')}>
            {doc.processingOrderId && (
              <p className="faint" style={{ fontSize: 12 }}>
                {t('docs.document.compositionLead')}
              </p>
            )}
            <table className="dtbl" aria-label={t('docs.document.composition')}>
              <thead>
                <tr>
                  <th>{t('docs.document.colProduct')}</th>
                  <th style={{ width: 120 }}>{t('docs.document.colRole')}</th>
                  <th style={{ width: 100 }} className="r">
                    {t('docs.document.colQty')}
                  </th>
                  <th style={{ width: 120 }} className="r">
                    {t('docs.document.colCost')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {compositionRows.map(c => (
                  <tr key={c.id}>
                    <td className="trunc">{c.kind === 'work' ? c.operation || t('docs.document.workKind') : c.kind === 'expense' ? t('docs.document.expenseKind') : c.kind === 'semi' ? t('docs.document.semiKind') : t('docs.document.materialKind')}</td>
                    <td>
                      <Badge tone={c.ownerKind === 'customer' ? 'accent' : 'gray'}>{tProductionEnum('materialOwner', c.ownerKind, MATERIAL_OWNER_LABELS[c.ownerKind])}</Badge>
                    </td>
                    <td className="r num">{c.kind === 'work' ? c.hours : c.qty}</td>
                    <td className="r num">{c.actualCost === null ? '—' : money(c.actualCost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
      ),
    },
    doc.type === 'production' && markingReady && {
      id: 'marking',
      label: t('marking.production.tab'),
      content: <ProductionMarkingTab docId={doc.id} />,
    },
    (doc.type === 'customer_order' || doc.type === 'realization' || doc.type === 'work_order') && {
      id: 'delivery',
      label: t('delivery.tab.title'),
      content: <DeliveryTab doc={doc} />,
    },
    hasWaste && (editable || wasteRows.length > 0) && {
      id: 'waste',
      label: t('production.waste.tab'),
      count: wasteRows.length,
      content: <WasteTab rows={wasteRows} editable={editable} seeCost={isAdmin} onSave={waste => saveAccounting({ waste })} />,
    },
    hasDefect && items.some(i => Number(i.defectQty) > 0) && {
      id: 'qc',
      label: t('production.qc.tab'),
      count: items.filter(i => Number(i.defectQty) > 0).length,
      content: <QcTab doc={doc} editable={editable} canWrite={canWrite} onSave={qc => saveAccounting({ qc })} onRework={reworkItem} />,
    },
    doc.type === 'write_off' && markingModule && {
      id: 'marking',
      label: t('marking.writeoff.tab'),
      content: <MarkingWriteoffTab doc={doc} canWrite={canWrite} />,
    },
    // резерв сырья под заказ переработчику (задача 1387): строки, партии и серийные номера резерва
    doc.type === 'supplier_order' && doc.operation === 'processing' && {
      id: 'reserve',
      label: t('docs.processingReserve.tab'),
      content: <ProcessingReserveTab orderId={doc.id} canWrite={canWrite && doc.status !== 'cancelled'} />,
    },
    approvalTabVisible(approval.data) && { id: 'approval', label: t('approvals.panel.tab'), content: <ApprovalPanel targetKind="document" objectId={doc.id} /> },
    // вложения документа (docs/architecture/attachments.md)
    { id: 'files', label: t('attachments.tab'), content: <AttachmentsPanel entityType="document" entityId={doc.id} /> },
  ];

  const supplierStatus = doc.supplierStatus ?? 'pending';
  const hasSupplierResponse = doc.type === 'supplier_order' && (supplierStatus !== 'pending' || !!doc.expectedShipDate || !!doc.supplierComment);

  return (
    <DocForm>
      {labelsOpen && <LabelDialog ids={[...new Set(form.lines.map(l => l.productId).filter((id): id is string => !!id))]} onClose={() => setLabelsOpen(false)} />}
      <div className="doc-bar">
        <div className="doc-title">
          <nav className="muted" style={{ fontSize: 12.5 }} aria-label={t('docs.document.headerAria')}>
            <Link to={groupPath(meta.group)} className="crm-link">
              {groupLabel(t, meta.group)}
            </Link>
            {' / '}
            <Link to={`${groupPath(meta.group)}?type=${doc.type}`} className="crm-link">
              {typeLabel(doc.type)}
            </Link>
          </nav>
          <h1>
            {typeLabel(doc.type)} {doc.number ?? <span className="faint">{t('docs.document.draftNumber')}</span>}
            <Badge tone={STATUS_TONE[doc.status]} dot>
              {STATUS_LABEL[doc.status]}
            </Badge>
            {hasSupplierResponse && <SupplierStatusBadge status={supplierStatus} showLabel />}
            {doc.state && <Badge tone="violet">{stateLabel(doc.type, doc.state, (doc.states ?? meta.states)?.find(s => s.key === doc.state)?.label)}</Badge>}
          </h1>
          <span className="faint" style={{ fontSize: 12 }} aria-live="polite" data-testid="save-state">
            {doc.status !== 'draft' ? (doc.postedAt ? `${t('docs.status.posted')} ${fmtDate(new Date(doc.postedAt))}` : '') : save === 'saving' ? t('docs.document.save.saving') : save === 'dirty' ? t('docs.document.save.dirty') : save === 'invalid' ? t('docs.document.save.invalid') : save === 'error' ? t('docs.document.save.error') : t('docs.document.save.saved')}
          </span>
          {hasSupplierResponse && doc.expectedShipDate && <div className="muted">{t('supplierPortal.shipDateLabel', { date: fmtDate(doc.expectedShipDate) })}</div>}
          {hasSupplierResponse && doc.supplierComment && (
            <div className="muted whitespace-pre-wrap break-words"><strong>{t('supplierPortal.comment')}</strong><br />{doc.supplierComment}</div>
          )}
        </div>
        <div className="doc-actions">
          {canWrite && isCount && doc.status === 'draft' && (
            <Button disabled={busy} onClick={() => void fillCount()}>
              <ClipboardList size={14} />
              {t('docs.document.fillByStock')}
            </Button>
          )}
          {canWrite && inTransit && doc.status === 'posted' && doc.state === 'shipped' && (
            <Button variant="primary" disabled={busy} onClick={() => void receiveGoods()}>
              <PackageCheck size={14} />
              {t('docs.document.receive')}
            </Button>
          )}
          {canWrite && inTransit && doc.status === 'posted' && doc.state === 'received' && (
            <Button disabled={busy} onClick={() => void cancelReception()}>
              <Undo2 size={14} />
              {t('docs.document.cancelReception')}
            </Button>
          )}
          {hasStockMoves && (
            <Button disabled={busy} onClick={() => void openMoves()}>
              <ArrowLeftRight size={14} />
              {t('docs.stockMoves.button')}
            </Button>
          )}
          {canWrite && doc.status === 'draft' && !isWorkOrder && (
            <Button variant="primary" disabled={busy} onClick={() => void run('post')}>
              <Send size={14} />
              {t('docs.document.post')}
            </Button>
          )}
          {canWrite && doc.status === 'posted' && !isWorkOrder && (
            <Button disabled={busy} onClick={() => void run('unpost')}>
              <Undo2 size={14} />
              {t('docs.document.unpost')}
            </Button>
          )}
          {canWrite && hasExpenseDefect && (
            <Button disabled={busy} onClick={() => void writeOffDefects()}>
              <PackageX size={14} />
              {t('production.waste.writeOff')}
            </Button>
          )}
          {canWrite && doc.status === 'cancelled' && (
            <Button disabled={busy} onClick={() => void run('restore')}>
              <RotateCcw size={14} />
              {t('docs.document.restore')}
            </Button>
          )}
          {canWrite && !!targets.length && doc.status !== 'cancelled' && (
            <Menu>
              <MenuTrigger asChild>
                <Button>
                  <Copy size={14} />
                  {t('docs.document.createBasedOnDoc')}
                  <ChevronDown size={12} />
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                {targets.map(t => (
                  <MenuItem key={t} icon={<FileText size={15} />} onSelect={() => (doc.type === 'customer_order' && t === 'realization' ? setShipByOpen(true) : void createBasedOn(t))}>
                    {typeLabel(t)}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          )}
          <PayControls docId={doc.id} type={doc.type} status={doc.status} />
          {doc.type === 'production' && doc.operation === 'processing' && doc.status === 'posted' && canWrite && (
            <Button
              disabled={busy}
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  try {
                    // черновик распределения: строки выпуска отчёта заполняет сервер, дальше — сумма и способ
                    const created = await allocationApi.create({ date: doc.date, processorReportId: doc.id, costItemId: null, method: 'by_qty', amount: '0', comment: '' });
                    toast(t('docs.costAllocation.form.created'));
                    await navigate(`/processing-docs/allocations/${created.id}`);
                  } catch (e) {
                    toast.error((e as Error).message);
                  } finally {
                    setBusy(false);
                  }
                })();
              }}
            >
              <Calculator size={14} />
              {t('docs.costAllocation.createFromReport')}
            </Button>
          )}
          {doc.type === 'supplier_order' && doc.operation === 'processing' && doc.status !== 'cancelled' && <ProcessingReserveActions orderId={doc.id} canWrite={canWrite} />}
          {canWrite && doc.type === 'supplier_order' && doc.operation === 'processing' && doc.status === 'posted' && (
            <Button disabled={busy} onClick={() => void createTransfer()}>
              <Truck size={14} />
              {t('docs.processingReserve.transferBtn')}
            </Button>
          )}
          {doc.type === 'tolling_report' && doc.status === 'posted' && (
            <Button
              onClick={() => {
                void (async () => {
                  setBusy(true);
                  const r = await api<DocDetail>('POST', `/processing/reports/${doc.id}/act`, {});
                  setBusy(false);
                  if (r) {
                    toast(t('docs.document.toastActCreated'));
                    navigate(`/documents/${r.id}`);
                  }
                })();
              }}
            >
              <FileSignature size={14} />
              {t('docs.document.createServiceAct')}
            </Button>
          )}
          {isReceipt && <Button disabled={!form.lines.some(l => l.productId)} onClick={() => setLabelsOpen(true)}>{t('catalog.labels.title')}</Button>}
          {doc.type === 'realization' && markingShipment.data?.marked && (
            <UpdXmlButton doc={doc} ready={markingShipment.data.ready} />
          )}
          <EdoSendButton doc={doc} />
          {canPrint && !!printForms.length && (
            <Menu>
              <MenuTrigger asChild>
                <Button>
                  <Printer size={14} />
                  {t('docs.document.print')}
                  <ChevronDown size={12} />
                </Button>
              </MenuTrigger>
              <MenuContent align="end">
                {printForms.map(f => (
                  <MenuItem
                    key={f}
                    icon={<Printer size={15} />}
                    onSelect={async () => {
                      if (await flush()) navigate(`/documents/${doc.id}/print/${f}`);
                    }}
                  >
                    {f === 'quote' ? t('docs.quotes.standardForm') : tEnum('printForm', f, PRINT_FORM_LABELS[f])}
                  </MenuItem>
                ))}
                {contractForm && form.contractId && (
                  <>
                    <MenuSeparator />
                    <MenuItem
                      icon={<FileSignature size={15} />}
                      onSelect={async () => {
                        if (await flush()) navigate(`/documents/${doc.id}/print/${contractForm}`);
                      }}
                    >
                      {t(`docs.quotes.purpose.${contractForm as 'contract_order'}`)}
                    </MenuItem>
                    {(contractTemplates.data ?? []).map(tp => (
                      <MenuItem
                        key={tp.id}
                        icon={<FileText size={15} />}
                        onSelect={async () => {
                          if (await flush()) navigate(`/documents/${doc.id}/print/${contractForm}?template=${tp.id}`);
                        }}
                      >
                        {tp.name}
                      </MenuItem>
                    ))}
                    <MenuItem icon={<ClipboardList size={15} />} onSelect={() => navigate('/crm/quote-templates')}>
                      {t('docs.contracts.printAllTemplates')}
                    </MenuItem>
                  </>
                )}
                {printForms.includes('quote') && (
                  <>
                    <MenuSeparator />
                    {(quoteTemplates.data ?? []).map(tp => (
                      <MenuItem
                        key={tp.id}
                        icon={<FileText size={15} />}
                        onSelect={async () => {
                          if (await flush()) navigate(`/documents/${doc.id}/print/quote?template=${tp.id}`);
                        }}
                      >
                        {tp.name}
                      </MenuItem>
                    ))}
                    <MenuItem icon={<ClipboardList size={15} />} onSelect={() => navigate('/crm/quote-templates')}>
                      {t('docs.quotes.allTemplates')}
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          )}
          {canPrint && !!printForms.length && (
            <Button
              onClick={() => {
                void (async () => {
                  if (await flush()) setMailOpen(true);
                })();
              }}
            >
              <Mail size={14} />
              {t('email.sendByEmail')}
            </Button>
          )}
          {mailOpen && (
            <ComposeDialog
              links={{ companyId: doc.counterpartyId ?? undefined }}
              defaultSubject={`${tEnum('printForm', printForms[0]!, PRINT_FORM_LABELS[printForms[0]!])} ${doc.number ?? ''}`.trim()}
              document={{ id: doc.id, forms: printForms.map(f => ({ value: f, label: f === 'quote' ? t('docs.quotes.standardForm') : tEnum('printForm', f, PRINT_FORM_LABELS[f]) })) }}
              onClose={() => setMailOpen(false)}
            />
          )}
          {doc.type === 'customer_order' && (
            <Button
              onClick={() => {
                void (async () => {
                  if (await flush()) setCalcOpen(true);
                })();
              }}
            >
              <Calculator size={14} />
              {t('docs.document.calcBtn')}
            </Button>
          )}
          {canWrite && doc.status !== 'posted' && (
            <Menu>
              <MenuTrigger asChild>
                <IconButton label={t('docs.document.moreActions')}>
                  <Ellipsis size={16} />
                </IconButton>
              </MenuTrigger>
              <MenuContent align="end">
                {doc.status === 'draft' && (
                  <MenuItem icon={<Ban size={15} />} onSelect={() => setConfirm('cancel')}>
                    {t('docs.document.cancelDocument')}
                  </MenuItem>
                )}
                {doc.status === 'draft' && !hasNumber && (
                  <>
                    <MenuSeparator />
                    <MenuItem icon={<Trash2 size={15} />} danger onSelect={() => setConfirm('delete')}>
                      {t('docs.document.deleteDraft')}
                    </MenuItem>
                  </>
                )}
              </MenuContent>
            </Menu>
          )}
        </div>
      </div>

      {doc.status === 'cancelled' && doc.cancelReason && (
        <p className="muted" style={{ margin: '0 0 8px' }}>
          {t('docs.document.cancelReason')}: {doc.cancelReason}
        </p>
      )}
      {/* у документов с контрагентом порядок шапки как в 1С: Организация, Склад, Вид операции, Дата / Покупатель, Договор, Вид цен, Объект */}
      <section className={`doc-head panel${internal ? '' : ' ordered'}`} aria-label={t('docs.document.headerAria')}>
        <Field className="o1" label={t('docs.document.organization')}>
          {p => (
            <Select
              id={p.id}
              disabled={!editable || hasNumber}
              value={form.organizationId}
              onValueChange={v => edit(f => {
                const org = orgs.data?.find(item => item.id === v);
                const next = getCountryPack(org?.country);
                const fallback = next.code === 'RU' ? next.defaultVatRate : org?.defaultVatRate ?? next.defaultVatRate;
                return {
                  ...f,
                  organizationId: v,
                  lines: next.code === pack.code ? f.lines : f.lines.map(line =>
                    next.vatRates.includes(line.vatRate) ? line : { ...line, vatRate: fallback }),
                };
              })}
              options={(orgs.data ?? []).filter(o => !o.archivedAt || o.id === form.organizationId).map(o => ({ value: o.id, label: o.name }))}
              aria-label={t('docs.document.organization')}
            />
          )}
        </Field>
        {doc.type === 'intercompany_transfer' && (
          <Field label="Организация-получатель (покупатель)">
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.targetOrganizationId ?? '__none'}
                onValueChange={v => edit(f => ({ ...f, targetOrganizationId: v === '__none' ? null : v }))}
                options={[
                  { value: '__none', label: 'Выберите организацию…' },
                  ...(orgs.data ?? []).filter(o => (!o.archivedAt || o.id === form.targetOrganizationId) && o.id !== form.organizationId).map(o => ({ value: o.id, label: o.name })),
                ]}
                aria-label="Организация-получатель (покупатель)"
              />
            )}
          </Field>
        )}
        {((invSettings.data?.useDepartmentsInAccounting ?? false) || !!form.departmentId) && deptTree.length > 0 && (
          <Field label="Подразделение / филиал">
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.departmentId ?? '__none'}
                onValueChange={v => edit(f => ({ ...f, departmentId: v === '__none' ? null : v }))}
                options={[
                  { value: '__none', label: 'Без подразделения' },
                  ...deptTree.map(({ d, depth }) => ({ value: d.id, label: `${'\u00a0\u00a0'.repeat(depth)}${d.name}` })),
                ]}
                aria-label="Подразделение / филиал"
              />
            )}
          </Field>
        )}
        {!internal && (
          <Field className="o5" label={meta.party === 'customer' ? t('docs.document.customer') : t('docs.document.supplier')}>
            {p =>
              editable ? (
                <CounterpartyPicker id={p.id} value={form.counterpartyName} invalid={save === 'invalid' && !form.counterpartyId} onPick={c => edit(f => ({ ...f, counterpartyId: c.id, counterpartyName: c.name, contractId: null }))} />
              ) : (
                <div className="doc-ro">{doc.counterparty ? <Link className="crm-link" to={`/crm/companies/${doc.counterparty.id}`}>{doc.counterparty.name}</Link> : '—'}</div>
              )
            }
          </Field>
        )}
        {!internal && (
          <Field className="o6" label={t('docs.header.contract')} hint={t('docs.document.contractHint')}>
            {p =>
              editable ? (
                <Select
                  id={p.id}
                  disabled={!form.counterpartyId}
                  value={form.contractId ?? ''}
                  onValueChange={v => edit(f => ({ ...f, contractId: v || null }))}
                  options={contractOptions}
                  placeholder={t('docs.document.contractPlaceholder')}
                  aria-label={t('docs.header.contract')}
                />
              ) : (
                <div className="doc-ro">{doc.contract ? <span className="mono">{doc.contract.number}</span> : '—'}</div>
              )
            }
          </Field>
        )}
        {showTotals && !internal && meta.party !== null && (
          <Field className="o7" label={t('pricing.doc.kind')}>
            {p =>
              editable ? (
                <div className="row" style={{ gap: 6 }}>
                  <Select
                    id={p.id}
                    value={form.priceKindId ?? ''}
                    onValueChange={v => edit(f => ({ ...f, priceKindId: v || null }))}
                    options={[{ value: '', label: t('pricing.doc.auto') }, ...(priceKinds.data ?? []).map(k => ({ value: k.id, label: k.name }))]}
                    placeholder={t('pricing.doc.auto')}
                    aria-label={t('pricing.doc.kind')}
                  />
                  <Button size="sm" onClick={() => void reprice()} disabled={!form.lines.some(l => l.productId)}>{t('pricing.doc.reprice')}</Button>
                </div>
              ) : (
                <div className="doc-ro">{(priceKinds.data ?? []).find(k => k.id === form.priceKindId)?.name ?? '—'}</div>
              )
            }
          </Field>
        )}
        {usesWarehouse && !(isTransfer && form.operation === 'from_operation') && (
          <Field className="o2" label={internal ? (meta.production ? t('docs.document.materialsWarehouse') : isCount ? t('docs.header.warehouse') : t('docs.document.fromWarehouse')) : t('docs.header.warehouse')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.warehouseId ?? ''}
                onValueChange={v => edit(f => ({
                  ...f,
                  warehouseId: v,
                  lines: f.lines.map(l => ({ ...l, binId: null })),
                }))}
                options={whOptions.map(w => ({ value: w.id, label: w.name }))}
                placeholder={t('docs.document.selectWarehouse')}
                aria-label={t('docs.header.warehouse')}
              />
            )}
          </Field>
        )}
        {isTransfer && (
          <Field label={t('docs.document.kindOfTransfer')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.operation}
                onValueChange={v => edit(f => ({
                  ...f, operation: v,
                  ...(v === 'from_operation' || v === 'to_operation' || (v === 'in_transit' && f.targetWarehouseId === f.warehouseId)
                    ? { targetWarehouseId: null, lines: f.lines.map(l => ({ ...l, ...(v === 'from_operation' ? { binId: null } : {}), toBinId: null })) }
                    : {}),
                }))}
                options={TRANSFER_OPERATIONS.map(o => ({ value: o, label: operationLabel(o) }))}
                aria-label={t('docs.document.kindOfTransfer')}
              />
            )}
          </Field>
        )}
        {meta.production && (
          <Field label={t('docs.header.operation')} hint={disassembly ? t('docs.document.operationHintDisassembly') : t('docs.document.operationHintAssembly')}>
            {p => <div className="doc-ro" id={p.id}>{operationLabel(doc.operation ?? 'assembly')}</div>}
          </Field>
        )}
        {(doc.type === 'customer_order' || doc.type === 'supplier_order') && (
          <Field className="o3" label={t('docs.document.kindOfOperation')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.operation === 'processing' ? 'processing' : 'default'}
                onValueChange={v => edit(f => ({ ...f, operation: v === 'processing' ? 'processing' : '' }))}
                options={[
                  { value: 'default', label: doc.type === 'customer_order' ? t('docs.document.sale') : t('docs.document.purchase') },
                  { value: 'processing', label: t('docs.document.processing') },
                ]}
                aria-label={t('docs.document.kindOfOperation')}
              />
            )}
          </Field>
        )}
        {isTolling && (
          <Field label={t('docs.document.processingOrder')} hint={t('docs.document.processingOrderHint')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.tollingOrderId ?? ''}
                onValueChange={v => edit(f => ({ ...f, tollingOrderId: v || null }))}
                options={(processingOrders.data?.items ?? []).filter(o => o.status !== 'cancelled').map(o => ({ value: o.id, label: o.number ? `${o.number} · ${o.counterpartyName ?? o.ownerName ?? ''}` : t('docs.document.draftNumber') }))}
                placeholder={t('docs.document.processingOrderPlaceholder')}
                aria-label={t('docs.document.processingOrder')}
              />
            )}
          </Field>
        )}
        {(meta.stockRole === 'transfer' || meta.production) && (!isTransfer || form.operation === 'transfer' || form.operation === 'in_transit') && (
          <Field label={meta.production ? t('docs.document.finishedWarehouse') : t('docs.document.toWarehouse')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.targetWarehouseId ?? ''}
                onValueChange={v => edit(f => ({ ...f, targetWarehouseId: v, lines: f.lines.map(l => ({ ...l, toBinId: null })) }))}
                options={whOptions.filter(w => w.id !== form.warehouseId || (isTransfer && form.operation === 'transfer' && w.useBins)).map(w => ({ value: w.id, label: w.name }))}
                placeholder={t('docs.document.selectWarehouse')}
                aria-label={t('docs.document.toWarehouse')}
              />
            )}
          </Field>
        )}
        {hasDefect && <MaterialModeField value={doc.materialMode ?? 'on_release'} editable={editable} onChange={v => void saveAccounting({ materialMode: v })} />}
        {doc.type === 'production' && (
          <Field label={t('production.field.finalWorkCenter')} hint={t('production.order.hint.finalWorkCenter')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={doc.finalWorkCenter?.id ?? doc.workCenter?.id ?? ''}
                onValueChange={v => void saveAccounting({ finalWorkCenterId: v })}
                options={workCenters.filter(w => !w.archivedAt).map(w => ({ value: w.id, label: w.name }))}
                placeholder={t('docs.document.notSet')}
                aria-label={t('production.field.finalWorkCenter')}
              />
            )}
          </Field>
        )}
        {hasWaste && (
          <WasteHeaderFields
            valuation={doc.wasteValuation ?? 'accounting'}
            wasteWarehouseId={doc.wasteWarehouseId ?? null}
            defectWarehouseId={doc.defectWarehouseId ?? null}
            warehouses={(warehouses.data ?? []).filter(w => !w.archivedAt && w.kind !== 'transit')}
            editable={editable}
            showDefect={hasDefect}
            onChange={patch => void saveAccounting(patch)}
          />
        )}
        {(toOperation || fromOperation) && (
          <>
            <Field label={t('docs.document.holder')} hint={t('docs.document.holderHint')}>
              {p => (
                <Select
                  id={p.id}
                  disabled={!editable}
                  value={form.inUseMemberId ?? form.inUseWorkCenterId ?? ''}
                  onValueChange={v => edit(f => (members.some(m => m.id === v) ? { ...f, inUseMemberId: v, inUseWorkCenterId: null } : { ...f, inUseMemberId: null, inUseWorkCenterId: v }))}
                  options={[
                    ...members.filter(m => m.status === 'active').map(m => ({ value: m.id, label: m.name })),
                    ...workCenters.filter(w => !w.archivedAt).map(w => ({ value: w.id, label: w.name })),
                  ]}
                  placeholder={t('docs.document.holderPlaceholder')}
                  aria-label={t('docs.document.holder')}
                />
              )}
            </Field>
          </>
        )}
        {doc.type === 'write_off' && (
          <Field label={t('docs.header.workCenter')} hint={t('docs.document.workCenterHint')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.workCenterId ?? ''}
                onValueChange={v => edit(f => ({ ...f, workCenterId: v || null }))}
                options={workCenters.filter(w => !w.archivedAt).map(w => ({ value: w.id, label: w.name }))}
                placeholder={t('docs.document.notSet')}
                aria-label={t('docs.header.workCenter')}
              />
            )}
          </Field>
        )}
        {(meta.costItemKind || toOperation) && (
          <Field label={(meta.costItemKind ?? 'expense') === 'expense' ? t('docs.header.costItem') : t('docs.document.incomeItem')} hint={t('docs.document.costItemHint')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable}
                value={form.costItemId ?? ''}
                onValueChange={v => edit(f => ({ ...f, costItemId: v }))}
                options={(costItems.data ?? [])
                  .filter(c => !c.archivedAt && c.kind === (meta.costItemKind ?? 'expense'))
                  .map(c => ({ value: c.id, label: c.name }))}
                placeholder={t('docs.document.selectItem')}
                aria-label={t('docs.header.costItem')}
              />
            )}
          </Field>
        )}
        {isInvestmentFactType(doc.type) && <DocInvestmentField value={form.investmentProjectId} current={doc.investmentProject} disabled={!editable} onChange={v => edit(f => ({ ...f, investmentProjectId: v }))} />}
        <ObjectField
          className="o8"
          value={form.objectId}
          current={doc.object}
          disabled={!editable}
          onChange={v => edit(f => ({ ...f, objectId: v, objectUnitId: v === f.objectId ? f.objectUnitId : null }))}
        />
        {(doc.type === 'write_off' || doc.type === 'stock_transfer' || doc.type === 'material_allocation') && (
          <ObjectUnitField
            className="o8"
            objectId={form.objectId}
            value={form.objectUnitId}
            current={doc.objectUnit}
            disabled={!editable}
            onChange={v => edit(f => ({ ...f, objectUnitId: v }))}
          />
        )}
        <Field className="o4" label={t('docs.header.date')}>{p => <DateInput {...p} disabled={!editable} value={form.date} onChange={v => edit(f => ({ ...f, date: v }))} />}</Field>
        {(doc.type === 'invoice' || doc.type === 'quote' || doc.type === 'customer_order') && (
          <Field label={doc.type === 'quote' ? t('docs.document.validUntil') : doc.type === 'invoice' ? t('docs.document.payBy') : t('docs.document.dueDate')}>
            {p => <DateInput {...p} disabled={!editable} value={form.dueDate} onChange={v => edit(f => ({ ...f, dueDate: v }))} />}
          </Field>
        )}
        {showTotals && !internal && (
          <Field label={t('docs.document.prices')}>
            {() => (
              <Segmented
                aria-label={t('docs.document.prices')}
                value={form.priceIncludesVat ? 'incl' : 'excl'}
                onValueChange={v => editable && edit(f => ({ ...f, priceIncludesVat: v === 'incl' }))}
                items={[
                  { value: 'incl', label: t('docs.document.vatIncluded') },
                  { value: 'excl', label: t('docs.document.vatOnTop') },
                ]}
              />
            )}
          </Field>
        )}
        {showTotals && discountAuto && <DocLoyaltyFields doc={doc} customerId={form.counterpartyId} editable={editable} total={calc.totals.total} flush={flush} load={() => api<DocDetail>('GET', `/documents/${doc.id}`)} onApplied={applyServer} />}
      </section>

      {showTotals && hasQuoteVariants(doc.type) && <QuoteVariants doc={doc} editable={editable} total={calc.totals.total} flush={flush} api={(m, p, j) => api(m, p, j)} onApplied={applyServer} />}
      {isWorkOrder ? <WorkOrderPanel doc={doc} lead={docTabs} /> : <DocTabs label={t('docs.tabsLabel')} tabs={docTabs} />}

      <div className="doc-bottom">
        <section className="doc-links panel" aria-label={t('docs.document.related')}>
          <h2>{t('docs.document.related')}</h2>
          {doc.basedOn ? (
            <p>
              <span className="muted">{t('docs.document.basedOnHeader')} </span>
              <DocRef d={doc.basedOn} />
            </p>
          ) : (
            <p className="faint">{t('docs.document.notBasedOn')}</p>
          )}
          {doc.children.length ? (
            <ul>
              {doc.children.map(c => (
                <li key={c.id}>
                  <DocRef d={c} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="faint">{t('docs.document.noChildren')}</p>
          )}
        </section>
        <DocumentProfitSplitCard documentId={doc.id} docType={doc.type} status={doc.status} />
        {showTotals && <section className="doc-totals panel" aria-label={t('docs.document.totals.total')}>
          {isCount ? (
            <dl>
              <div>
                <dt>{t('docs.document.totals.lines')}</dt>
                <dd className="num">{lineCount}</dd>
              </div>
              <div>
                <dt>{t('docs.document.totals.shortage')}</dt>
                <dd className="num">{countDiff(form.lines, serverLine).shortage}</dd>
              </div>
              <div>
                <dt>{t('docs.document.totals.surplus')}</dt>
                <dd className="num">{countDiff(form.lines, serverLine).surplus}</dd>
              </div>
            </dl>
          ) : internal ? (
            <dl>
              <div>
                <dt>{t('docs.document.totals.lines')}</dt>
                <dd className="num">{lineCount}</dd>
              </div>
              <div className="grand">
                <dt>{t('docs.document.totals.costAtAverage')}</dt>
                <dd className="num" data-testid="total-sum">
                  {doc.costTotal === null || doc.costTotal === undefined ? '—' : money(doc.costTotal)}
                </dd>
              </div>
            </dl>
          ) : processingKind ? (
            <dl>
              <div>
                <dt>{t('docs.document.totals.lines')}</dt>
                <dd className="num">{lineCount}</dd>
              </div>
              <div className="grand">
                <dt>{t('docs.document.totals.serviceCost')}</dt>
                <dd className="num" data-testid="total-sum">
                  {doc.serviceCost === null || doc.serviceCost === undefined ? '—' : money(doc.serviceCost)}
                </dd>
              </div>
            </dl>
          ) : (
            <dl>
              <div>
                <dt>{t('docs.document.totals.lines')}</dt>
                <dd className="num">{lineCount}</dd>
              </div>
              <div>
                <dt>{t('docs.document.totals.amountWithoutVat')}</dt>
                <dd className="num" data-testid="total-net">
                  {money(calc.totals.net)}
                </dd>
              </div>
              {noVatOnly ? (
                <div>
                  <dt>{t('docs.document.totals.vat')}</dt>
                  <dd className="num">{t('docs.document.totals.noVat')}</dd>
                </div>
              ) : (
                calc.totals.byRate
                  .filter(r => r.rate !== 'none')
                  .map(r => (
                    <div key={r.rate}>
                      <dt>{t('docs.document.totals.vatRate', { rate: vatLabel(pack, r.rate) })}</dt>
                      <dd className="num">{money(r.vat)}</dd>
                    </div>
                  ))
              )}
              {doc.status === 'posted' && dec(doc.loyalty?.pointsRedeemed ?? '0') > 0n && (
                <div>
                  <dt>{doc.type === 'customer_return' ? t('loyalty.doc.returnedPoints') : t('loyalty.doc.paidWithPoints')}</dt>
                  <dd className="num">{money(doc.loyalty!.pointsRedeemed)}</dd>
                </div>
              )}
              <div className="grand">
                <dt>{t('docs.document.totals.total')}{form.priceIncludesVat ? t('docs.document.totals.totalIncluded').replace(t('docs.document.totals.total'), '') : ''}</dt>
                <dd className="num" data-testid="total-sum">
                  {money(calc.totals.total)} {currencyPack?.currencySymbol ?? doc.currency}
                </dd>
              </div>
            </dl>
          )}
          {!internal && currencyPack && (
            <p className="doc-words" lang={currencyPack.code === 'AE' ? 'en' : 'ru'}>
              {currencyPack.amountInWords(calc.totals.total)}
            </p>
          )}
        </section>}
      </div>

      {ATTRIBUTION_TYPES.includes(doc.type) && (
        <section className="doc-head panel" aria-label={t('docs.document.attributionAria')}>
          <AttributionFields noReferrer disabled={!editable} value={{ sourceId: form.sourceId, campaignId: form.campaignId }} onChange={v => edit(f => ({ ...f, sourceId: v.sourceId, campaignId: v.campaignId }))} />
          {(['utmSource', 'utmMedium', 'utmCampaign', 'utmContent'] as const).map(k => (
            <Field key={k} label={t(`docs.document.${k}`)}>{p => <Input {...p} disabled={!editable} value={form[k]} maxLength={300} onChange={e => edit(f => ({ ...f, [k]: e.target.value }))} />}</Field>
          ))}
        </section>
      )}

      <section className="doc-comment panel" aria-label={t('docs.comment')}>
        <Field label={t('docs.comment')}>
          {p => <Input {...p} disabled={!editable} value={form.comment} placeholder={t('docs.commentHint.document')} onChange={e => edit(f => ({ ...f, comment: e.target.value }))} />}
        </Field>
      </section>

      <Dialog
        open={confirm === 'cancel'}
        onOpenChange={o => {
          if (!o) setConfirm(null);
          setCancelReason('');
        }}
      >
        <DialogContent
          size="sm"
          title={t('docs.document.cancelTitle')}
          description={hasNumber ? t('docs.document.cancelKeepNumber', { title: docTitle(doc) }) : t('docs.document.cancelNoNumber')}
          footer={
            <>
              <span className="sp" />
              <Button variant="ghost" onClick={() => setConfirm(null)}>
                {t('docs.document.cancelKeep')}
              </Button>
              <Button
                variant="danger"
                disabled={busy || !cancelReason.trim()}
                onClick={() => {
                  const reason = cancelReason.trim();
                  setConfirm(null);
                  void run('cancel', { reason });
                }}
              >
                {t('docs.document.cancelConfirm')}
              </Button>
            </>
          }
        >
          <Field label={t('docs.document.cancelReason')} hint={t('docs.document.cancelHint')}>
            {p => <Input {...p} autoFocus value={cancelReason} placeholder={t('docs.document.cancelReasonPlaceholder')} maxLength={1000} onChange={e => setCancelReason(e.target.value)} />}
          </Field>
        </DialogContent>
      </Dialog>
      {movesOpen && <StockMovesDialog docId={doc.id} onClose={() => setMovesOpen(false)} />}
      <Dialog open={shipByOpen} onOpenChange={setShipByOpen}>
        <DialogContent
          size="sm"
          title={t('docs.document.shipByTitle')}
          description={t('docs.document.shipByHint')}
          footer={
            <>
              <span className="sp" />
              <Button variant="ghost" onClick={() => setShipByOpen(false)}>
                {t('docs.document.cancelKeep')}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  setShipByOpen(false);
                  void createBasedOn('realization', shipByDate || undefined);
                }}
              >
                {t('docs.document.shipByCreate')}
              </Button>
            </>
          }
        >
          <Field label={t('docs.document.shipByDate')}>{p => <DateInput {...p} value={shipByDate} onChange={setShipByDate} />}</Field>
        </DialogContent>
      </Dialog>
      <ConfirmDialog open={confirm === 'delete'} onOpenChange={o => !o && setConfirm(null)} title={t('docs.document.deleteTitleDoc')} description={t('docs.document.deleteHintDoc')} confirmLabel={t('docs.document.deleteConfirm')} cancelLabel={t('docs.document.cancelKeep')} danger onConfirm={() => void remove()} />
      {paramsLine &&
        (() => {
          const l = form.lines.find(x => x.key === paramsLine);
          if (!l?.productId) return null;
          return <ParamsDialog productId={l.productId} productName={l.name} values={l.params ?? {}} onChange={v => patchLine(l.key, { params: v })} onClose={() => setParamsLine(null)} />;
        })()}
      {calcOpen && <CalculationDialog documentId={doc.id} onClose={() => setCalcOpen(false)} onApplied={() => void api('GET', `/documents/${doc.id}`)} />}
    </DocForm>
  );
}

/** Инвентаризация: сколько позиций с недостачей и сколько с излишком */
function countDiff(lines: FormLine[], server: Map<string, { bookQty: string }>): { shortage: number; surplus: number } {
  let shortage = 0;
  let surplus = 0;
  for (const l of lines) {
    if (!l.productId) continue;
    // фактическое в единице строки → в базовые; учётное хранится в базовых
    const diff = Math.round(Number(num(l.qty || '0')) * (Number(l.unitFactor) || 1) * 1000) - Math.round(Number(num(server.get(l.key)?.bookQty ?? '0')) * 1000);
    if (diff < 0) shortage++;
    else if (diff > 0) surplus++;
  }
  return { shortage, surplus };
}

/** Отметка источника скидки строки: ручная / правило / карта; у ручной — действие «вернуть автоскидку» */
function DiscountSource({ line, server, editable, onAuto }: { line: FormLine; server: { discountSource?: 'manual' | 'rule' | 'card' | null; discountRuleName?: string | null; discountCardNumber?: string | null } | undefined; editable: boolean; onAuto: () => void }) {
  const t = useT();
  // правка в форме ещё не сохранена: ручная — по флагу, возвращённая автоматике — без отметки до ответа сервера
  const source = line.discountManual === true ? 'manual' : line.discountManual === false ? null : (server?.discountSource ?? null);
  if (!source) return null;
  const tip = source === 'manual' ? t('loyalty.doc.sourceManualTip') : source === 'rule' ? t('loyalty.doc.sourceRuleTip', { name: server?.discountRuleName ?? '' }) : t('loyalty.doc.sourceCardTip', { number: server?.discountCardNumber ?? '' });
  return (
    <>
      <Badge tone={source === 'manual' ? 'amber' : source === 'rule' ? 'accent' : 'violet'} title={tip}>
        {source === 'manual' ? t('loyalty.doc.sourceManual') : source === 'rule' ? t('loyalty.doc.sourceRule') : t('loyalty.doc.sourceCard')}
      </Badge>
      {source === 'manual' && editable && (
        <IconButton size="xs" label={t('loyalty.doc.toAuto')} onClick={onAuto}>
          <RotateCcw size={12} />
        </IconButton>
      )}
    </>
  );
}

function NumCell({ value, onChange, disabled, invalid, label, cell, onKeyDown }: { value: string; onChange: (v: string) => void; disabled: boolean; invalid: boolean; label: string; cell: string; onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => void }) {
  return (
    <input
      className={`input cell-input r${invalid ? ' is-error' : ''}`}
      inputMode="decimal"
      aria-label={label}
      aria-invalid={invalid || undefined}
      data-cell={cell}
      disabled={disabled}
      value={value}
      onFocus={e => e.currentTarget.select()}
      onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        onKeyDown(e);
        if (!e.defaultPrevented) handleNumericArrow(e);
      }}
    />
  );
}

export function DocRef({ d }: { d: DocLink }) {
  const showTotals = !useHiddenFields().includes('document.total');
  return (
    <span className="doc-ref">
      {/* у распределения материалов своя форма */}
      <Link className="crm-link" to={d.type === 'material_allocation' ? `/material-allocations/${d.id}` : `/documents/${d.id}`}>
        {typeLabel(d.type)} {d.number ?? t('docs.document.draftRef')}
      </Link>
      <Badge tone={STATUS_TONE[d.status]}>{STATUS_LABEL[d.status]}</Badge>
      {showTotals && d.total !== undefined && <span className="num muted">{money(d.total)}</span>}
    </span>
  );
}


function LineBinField({ label, value, query, editable, onChange }: {
  label: string;
  value?: string | null;
  query: { data?: WarehouseBin[]; isPending: boolean; isError: boolean; refetch: () => unknown };
  editable: boolean;
  onChange: (id: string | null) => void;
}) {
  const t = useT();
  const options = (query.data ?? []).filter(bin => bin.active || bin.id === value).map(bin => ({
    value: bin.id, label: bin.name ? `${bin.code} · ${bin.name}` : bin.code, disabled: !bin.active,
  }));
  const invalid = editable && value && query.data && !query.data.some(bin => bin.id === value && bin.active);
  return (
    <Field label={label} error={invalid ? t('errors.invalid_warehouse_bin') : undefined}>
      {p => query.isError ? (
        <Button id={p.id} size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.retry')}</Button>
      ) : (
        <Select
          {...p}
          size="sm"
          disabled={!editable || query.isPending}
          value={value ?? 'none'}
          onValueChange={id => onChange(id === 'none' ? null : id)}
          placeholder={query.isPending ? t('common.loading') : '—'}
          options={[{ value: 'none', label: t('docs.document.lineNoBin'), disabled: false }, ...options]}
        />
      )}
    </Field>
  );
}
