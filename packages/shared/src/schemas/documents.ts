/* zod-схемы документов, организаций, складов, банковских счетов и склада (остатки, движения, настройки). */
import { z } from 'zod';
import { getCountryPack, isValidKzIban } from '../countries';
import { isValidSwiftBic } from '../countries/bank';
import { checkCountryRequisites, countryRequisiteFields, countryTaxSystem, countryVatRate } from './countries';
import { COST_DISTRIBUTIONS } from '../cost-closing';
import { COST_ITEM_KINDS, DOCUMENT_GROUPS, DOCUMENT_OPERATIONS, DOCUMENT_STATUSES, DOCUMENT_TYPES, PRINT_FORMS, TOLLING_ROLES, TRANSFER_OPERATIONS, WAREHOUSE_KINDS } from '../documents';
import { COMPANY_KINDS } from '../ru';
import { POOL_SPLIT_MODES } from '../payroll';
import { clientId, decimal, isoDate, listQuery, queryBool, shortText, toPatch, uuid } from './common';
import { originCountryDetails } from '../origin-country';
import { WMS_BIN_TYPES } from '../wms-abc-xyz';
import { customData } from './meta';
import { valuationMethodSchema, type ValuationMethod } from '../valuation';

const nonNeg = (max = 1e13) => decimal.refine(v => Number(v) >= 0 && Number(v) < max, 'Must not be negative');
const pct = decimal.refine(v => Number(v) >= 0 && Number(v) <= 100, 'Percent must be between 0 and 100');

/* ---------------- файлы печати и подписи (пока ссылка + метаданные) ---------------- */

/** Ссылка на файл: http(s), путь на этом сервере или картинка в data: URL. Другие схемы (javascript:) не принимаются */
export const fileRef = z
  .object({
    name: z.string().trim().min(1).max(200),
    url: z
      .string()
      .trim()
      .max(300_000)
      .regex(/^(https?:\/\/|\/(?!\/)|data:image\/(png|jpeg|gif|webp);base64,)/i, 'Use an http(s) link, a path on this server or a base64 image'),
    size: z.number().int().min(0).max(100_000_000).optional(),
    mimeType: z.string().max(100).optional(),
  })
  .nullable();
export type FileRef = z.infer<typeof fileRef>;

/* ---------------- организации воркспейса ---------------- */

const organizationFields = z.object({
  ...countryRequisiteFields,
  id: clientId,
  /** Краткое название — в списках и шапках: ООО «Гр8р Студия» */
  name: shortText,
  /** Полное наименование для печатных форм */
  fullName: z.string().trim().max(500).default(''),
  kind: z.enum(COMPANY_KINDS).default('legal'),
  /** Головная организация (если заполнено — обособленное подразделение / филиал) */
  parentOrganizationId: uuid.nullish(),
  /** Префикс нумерации документов филиала (например СПБ) */
  docPrefix: z.string().trim().max(10).default(''),
  /** ОКТМО организации / обособленного подразделения */
  oktmo: z.string().trim().regex(/^(\d{8}|\d{11})?$/, 'OKTMO: 8 or 11 digits').default(''),
  inn: z.string().trim().regex(/^(\d{10}|\d{12})?$/, 'INN: 10 or 12 digits').default(''),
  kpp: z.string().trim().regex(/^([0-9]{4}[0-9A-Z]{2}[0-9]{3})?$/, 'KPP: 9 characters').default(''),
  ogrn: z.string().trim().regex(/^(\d{13}|\d{15})?$/, 'OGRN: 13 digits, OGRNIP: 15 digits').default(''),
  legalAddress: z.string().trim().max(500).default(''),
  actualAddress: z.string().trim().max(500).default(''),
  phone: z.string().trim().max(60).default(''),
  email: z.string().trim().max(254).default(''),
  directorName: z.string().trim().max(200).default(''),
  directorTitle: z.string().trim().max(200).default('Генеральный директор'),
  accountantName: z.string().trim().max(200).default(''),
  taxSystem: countryTaxSystem.optional(),
  /** Метод оценки запасов организации: null — из настроек воркспейса (задача 1389) */
  valuationMethod: valuationMethodSchema.nullable().optional(),
  /** Ставка НДС по умолчанию для новых строк документов организации */
  defaultVatRate: countryVatRate.optional(),
  stampFile: fileRef.default(null),
  directorSignatureFile: fileRef.default(null),
  accountantSignatureFile: fileRef.default(null),
  isDefault: z.boolean().optional(),
});
export const organizationCreate = organizationFields.superRefine((value, ctx) => {
  checkCountryRequisites(value, ctx);
  const pack = getCountryPack(value.country);
  if (value.taxSystem !== undefined && !pack.taxSystems.includes(value.taxSystem)) {
    ctx.addIssue({ code: 'custom', path: ['taxSystem'], message: 'Tax system is unavailable for this country' });
  }
  if (value.defaultVatRate !== undefined && !pack.vatRates.includes(value.defaultVatRate)) {
    ctx.addIssue({ code: 'custom', path: ['defaultVatRate'], message: 'VAT rate is unavailable for this country' });
  }
}).transform(value => {
  const pack = getCountryPack(value.country);
  return {
    ...value,
    taxSystem: value.taxSystem ?? countryTaxSystem.parse(pack.taxSystems[0]),
    defaultVatRate: value.defaultVatRate ?? countryVatRate.parse(pack.defaultVatRate),
  };
});
export const organizationUpdate = toPatch(organizationFields.omit({ id: true }));
export const organizationQuery = listQuery;

/* ---------------- банковские счета ---------------- */

const ruBankBik = z.string().trim().regex(/^04\d{7}$/, 'BIK: 9 digits, starts with 04');
const ruBankAccount = z.string().trim().regex(/^\d{20}$/, 'Account: 20 digits');
const kzBankBik = z.string().trim().refine(isValidSwiftBic, 'Invalid SWIFT/BIC');
const kzBankAccount = z.string().trim().refine(isValidKzIban, 'Invalid Kazakhstan IBAN');

export function bankAccountRequisites(country: string) {
  return z.object({
    bik: country === 'KZ' ? kzBankBik : ruBankBik,
    account: country === 'KZ' ? kzBankAccount : ruBankAccount,
  });
}

export const bankAccountCreate = z.object({
  id: clientId,
  bik: z.union([ruBankBik, kzBankBik]),
  account: z.union([ruBankAccount, kzBankAccount]),
  corrAccount: z.string().trim().regex(/^(\d{20})?$/, 'Correspondent account: 20 digits').default(''),
  bankName: shortText,
  isDefault: z.boolean().optional(),
  note: z.string().trim().max(500).default(''),
});
export const bankAccountUpdate = toPatch(bankAccountCreate.omit({ id: true }));

/* ---------------- склады ---------------- */

export const warehouseCreate = z.object({
  id: clientId,
  name: shortText,
  code: z.string().trim().max(32).default(''),
  address: z.string().trim().max(500).default(''),
  /** Вид склада: обычный склад, цех участка или служебный «в пути» */
  kind: z.enum(WAREHOUSE_KINDS).default('warehouse'),
  /** Склад контрагента: место хранения на стороне контрагента (склад переработчика) */
  counterpartyId: uuid.nullish(),
  /** Подразделение / филиал, за которым закреплён склад */
  departmentId: uuid.nullish(),
  isDefault: z.boolean().optional(),
  useBins: z.boolean().default(false),
});
export const warehouseUpdate = toPatch(warehouseCreate.omit({ id: true }));
export const warehouseQuery = listQuery;

const binLabel = z.string().trim().max(100).default('');
export const warehouseBinCreate = z.object({
  code: z.string().trim().min(1).max(64).regex(/^[^\p{Cc}]+$/u),
  name: binLabel,
  zone: binLabel,
  rack: binLabel,
  shelf: binLabel,
  cell: binLabel,
  parentId: uuid.nullish(),
  zoneId: uuid.nullish(),
  rackId: uuid.nullish(),
  binType: z.enum(WMS_BIN_TYPES).default('shelf'),
  sortOrder: z.number().int().min(0).max(100000).default(0),
  maxWeightKg: nonNeg().nullish(),
  maxVolumeM3: nonNeg().nullish(),
  active: z.boolean().default(true),
});
export const warehouseBinUpdate = toPatch(warehouseBinCreate);
export type WarehouseBinInput = z.output<typeof warehouseBinCreate>;
export type WarehouseBinPatch = z.output<typeof warehouseBinUpdate>;

const gtdNumber = z.string().trim().max(100).regex(/^[\p{L}\p{N}/. -]+$/u).nullish();
const originCountry = z.string().trim().max(150)
  .refine(value => originCountryDetails(value) !== null, 'Use a country code or a country name followed by its numeric code')
  .transform(value => /^[a-z]{2}$/i.test(value) ? value.toUpperCase() : value)
  .nullish();

/* ---------------- статьи затрат и доходов ---------------- */

export const costItemCreate = z.object({
  id: clientId,
  name: shortText,
  /** Статья затрат (expense) или доходов (income) */
  kind: z.enum(COST_ITEM_KINDS).default('expense'),
  /** База распределения косвенной затраты при закрытии периода */
  distributionMethod: z.enum(COST_DISTRIBUTIONS).default('none'),
});
export const costItemUpdate = toPatch(costItemCreate.omit({ id: true }));
export const costItemQuery = listQuery.extend({ kind: z.enum(COST_ITEM_KINDS).optional() });

/* ---------------- параметры спецификации (значения в строке документа) ---------------- */

/** Значения параметров изделия в строке документа: число, строка варианта или истина/ложь */
export const paramValues = z.record(z.string().max(40), z.union([z.number().finite(), z.string().max(200), z.boolean()]));

/* ---------------- документы ---------------- */

export const documentCustomsFields = z.object({ gtdNumber, originCountry });

export const documentLineInput = z
  .object({
    /** Свой id нужен, чтобы при правке документа ссылки «на основании» не терялись */
    id: clientId,
    productId: uuid,
    /** Название на момент добавления; пусто — берётся из товара */
    name: z.string().trim().max(500).optional(),
    unitCode: z
      .string()
      .trim()
      .regex(/^\d{3,4}$/)
      .optional(),
    /** Количество в базовых единицах товара (остатки и движения — в них) */
    qty: nonNeg(),
    /** Количество в единице строки (упаковке): есть — сервер пересчитывает qty = unitQty × коэффициент (так присылает форма) */
    unitQty: nonNeg().optional(),
    /** Коэффициент единицы строки (копия строки «на основании»); пусто — прежний у строки или из упаковки товара */
    unitFactor: nonNeg().optional(),
    /** Цена за единицу строки */
    price: nonNeg(),
    discountPct: pct.optional(),
    /** Скидка строки правилась вручную (задача 1179): автоскидка такую строку больше не перезаписывает.
        Клиент передаёт true, когда пользователь сам поменял discountPct в форме; иначе источник не трогаем. */
    discountManual: z.boolean().optional(),
    /** Пусто — ставка товара */
    vatRate: countryVatRate.optional(),
    /** Учётное количество по остаткам (инвентаризация): разница с qty — недостача или излишек */
    bookQty: nonNeg().optional(),
    /** Принятое количество (перемещение «в пути»): не больше отправленного */
    receivedQty: nonNeg().optional(),
    /** Роль строки выпуска (производства): материал — расход, продукция — приход. У остальных типов её задаёт сервер */
    stockRole: z.enum(['in', 'out']).optional(),
    /** Статья косвенных затрат строки-услуги (поступление) */
    costItemId: uuid.nullish(),
    /** Участок строки-услуги (поступление): участные затраты идут на выпуск своего участка */
    workCenterId: uuid.nullish(),
    /** Вкладка строки отчёта о переработке: продукция, использованное сырьё или отходы */
    // у строки документа на основании роли нет: форма присылает null
    tollingRole: z.enum(TOLLING_ROLES).nullish(),
    /** Значения параметров спецификации изделия (заказ покупателя): состав выпуска считается формулами строк спецификации */
    params: paramValues.optional(),
    /** Группа строки (справочно, сумма по группе в форме и печати): пусто — без группы */
    groupName: z.string().trim().max(200).optional(),
    /** Срок отгрузки строки (заказ покупателя): undefined — оставить прежний, null — очистить */
    shipBy: isoDate.nullish(),
    /** Серийные номера строки (товары с учётом по номерам): список заменяет прежние */
    serials: z.array(z.string().trim().min(1).max(100)).max(2000).optional(),
    /** Партия строки (задача 1187): номер партии прихода */
    binId: uuid.nullish(),
    toBinId: uuid.nullish(),
    ...documentCustomsFields.shape,
    batchNumber: z.string().trim().max(100).nullish(),
    /** Дата выработки партии */
    batchProducedAt: isoDate.nullish(),
    /** Годен до партии; пусто — берётся срок годности товара */
    batchExpiresAt: isoDate.nullish(),
    /** Идентификатор ВСД «Меркурия» строки выпуска молочной продукции (задача 1379) */
    vsdUuid: z.string().trim().max(128).nullish(),
    /** Строка состава заказа на производство (только перемещение): по ней считается «передано» и лимит сверх нормы; null — снять */
    productionComponentId: uuid.nullish(),
  })
  // нулевое количество допустимо только у строки инвентаризации: там qty — фактическое, учётное лежит в bookQty
  .refine(l => Number(l.qty) !== 0 || l.bookQty !== undefined, { message: 'Must be greater than zero', path: ['qty'] })
  .refine(l => l.unitFactor === undefined || Number(l.unitFactor) > 0, { message: 'Must be greater than zero', path: ['unitFactor'] });
export type DocumentLineInput = z.infer<typeof documentLineInput>;

/** Ручное переопределение распределения прибыли на документе (приоритет 1 над правилами по видам номенклатуры).
    null — распределение по правилам. Сумма процентов менеджеру и пулу мастеров — не больше 100. */
export const profitSplitOverride = z
  .object({
    managerPct: z.number().min(0).max(100),
    executorsPct: z.number().min(0).max(100),
    poolSplitMode: z.enum(POOL_SPLIT_MODES),
  })
  .refine(v => v.managerPct + v.executorsPct <= 100, { message: 'Sum of manager and executors percent cannot exceed 100', path: ['executorsPct'] })
  .nullable();
export type ProfitSplitOverrideInput = z.infer<typeof profitSplitOverride>;

/** Тело PATCH /documents/:id/profit-split-override: проценты или null — сбросить к правилам */
export const profitSplitOverrideSet = z.object({ profitSplitOverride });

export const documentCreate = z.object({
  id: clientId,
  type: z.enum(DOCUMENT_TYPES),
  /** Пусто — организация по умолчанию */
  organizationId: uuid.nullish(),
  /** Организация-получатель (покупатель) для передачи Intercompany */
  targetOrganizationId: uuid.nullish(),
  /** Флаг внутригрупповой операции (ВГО) */
  isIntercompany: z.boolean().optional(),
  /** Подразделение / филиал (ЦФО) */
  departmentId: uuid.nullish(),
  /** Пусто — валюта страны организации. */
  currency: z.string().trim().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code').optional(),
  counterpartyId: uuid.nullish(),
  /** Договор: пусто — договор по умолчанию контрагента */
  contractId: uuid.nullish(),
  /** Вид цен документа (задача 1178) */
  priceKindId: uuid.nullish(),
  /** Сделка CRM: документ создан из неё; контрагент по умолчанию — контрагент сделки (только при создании) */
  dealId: uuid.nullish(),
  warehouseId: uuid.nullish(),
  /** Склад-получатель (перемещение между складами) */
  targetWarehouseId: uuid.nullish(),
  /** Вид операции документа: вид перемещения у перемещения, «Переработка» у заказов и выпуска */
  operation: z.enum([...TRANSFER_OPERATIONS, ...DOCUMENT_OPERATIONS]).optional(),
  /** Заказ на переработку (приём, отчёт о переработке, возврат остатков) */
  tollingOrderId: uuid.nullish(),
  /** Получатель в эксплуатацию: участник или участок (ровно один) */
  inUseMemberId: uuid.nullish(),
  inUseWorkCenterId: uuid.nullish(),
  /** Статья затрат или доходов (списание, оприходование) */
  costItemId: uuid.nullish(),
  /** Участок списания: себестоимость уходит в косвенные затраты участка (только у write_off) */
  workCenterId: uuid.nullish(),
  /** Инвестпроект: документ идёт в факт проекта */
  investmentProjectId: uuid.nullish(),
  /** Объект объектного учёта (задача 1268) */
  objectId: uuid.nullish(),
  /** Квартира / помещение объекта (задача 1538, ЛЗК) */
  objectUnitId: uuid.nullish(),
  /** Вид заказ-наряда (только у work_order): пусто — вид по умолчанию */
  workOrderKindId: uuid.nullish(),
  /** Пусто — сегодня */
  date: isoDate.optional(),
  dueDate: isoDate.nullish(),
  /** Цены «НДС в т.ч.» (true) или «НДС сверху» (false) */
  priceIncludesVat: z.boolean().default(true),
  comment: z.string().max(5000).default(''),
  responsibleId: uuid.nullish(),
  /** Ручное переопределение распределения прибыли на документе (реализация, заказ покупателя, заказ-наряд) */
  profitSplitOverride: profitSplitOverride.optional(),
  /** Название основного варианта КП (КП и заказ покупателя, когда вариантов несколько) */
  variantName: z.string().trim().min(1).max(200).nullish(),
  /** Источник привлечения (КП, заказ покупателя, реализация): рекламный источник, кампания, метки utm_* */
  sourceId: uuid.nullish(),
  campaignId: uuid.nullish(),
  utmSource: z.string().trim().max(300).optional(),
  utmMedium: z.string().trim().max(300).optional(),
  utmCampaign: z.string().trim().max(300).optional(),
  utmContent: z.string().trim().max(300).optional(),
  lines: z.array(documentLineInput).max(500).optional(),
  custom: customData.optional(),
});
export const documentUpdate = toPatch(documentCreate.omit({ id: true, type: true, dealId: true }));

const csv = <T extends z.ZodType>(item: T) => z.preprocess(v => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(item).max(20));

export const documentQuery = listQuery.extend({
  type: csv(z.enum(DOCUMENT_TYPES)).optional(),
  group: z.enum(DOCUMENT_GROUPS).optional(),
  status: csv(z.enum(DOCUMENT_STATUSES)).optional(),
  organizationId: uuid.optional(),
  departmentId: uuid.optional(),
  counterpartyId: uuid.optional(),
  /** Договор документа */
  contractId: uuid.optional(),
  /** Документы сделки */
  dealId: uuid.optional(),
  /** Документы объекта */
  objectId: uuid.optional(),
  /** Документы квартиры / помещения */
  objectUnitId: uuid.optional(),
  warehouseId: uuid.optional(),
  basedOnId: uuid.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});

export const basedOnCreate = z.object({
  type: z.enum(DOCUMENT_TYPES),
  /** Отгрузка по дату (реализация на основании заказа): в документ попадают строки со сроком отгрузки не позже этой даты. Без даты — все строки */
  shipBy: isoDate.optional(),
});
/** Смена состояния документа (отдельно от проведения) */
export const documentStateChange = z.object({
  state: z.string().trim().regex(/^[a-z][a-z0-9_]*$/, 'State key: lowercase letters, digits and underscores'),
  /** Принятые количества по строкам (перемещение «в пути»): не больше отправленного. qty — в базовых единицах, unitQty — в единице строки (упаковке) */
  received: z
    .array(
      z
        .object({ id: uuid, qty: nonNeg().optional(), unitQty: nonNeg().optional() })
        .refine(r => r.qty !== undefined || r.unitQty !== undefined, { message: 'qty or unitQty is required', path: ['qty'] }),
    )
    .max(500)
    .optional(),
  /** Причина отмены заказ-наряда: обязательна для состояния категории «cancelled» */
  cancelReason: z.string().trim().max(1000).optional(),
});
/** Отмена документа: причина (необязательна для API, интерфейс её запрашивает) */
export const documentCancel = z.object({ reason: z.string().trim().max(1000).optional() });
export const pdfRequest = z.object({ form: z.enum(PRINT_FORMS), templateId: uuid.optional() });
export const printParam = z.object({ id: uuid, form: z.enum(PRINT_FORMS) });
/** Печать формы quote по шаблону КП: ?template=<id> */
export const printQuery = z.object({ template: uuid.optional() });

/* ---------------- варианты КП и шаблоны КП (docs/architecture/quotes.md) ---------------- */

/** Новый вариант: копия основного (copy) или пустой */
export const variantCreate = z.object({ name: z.string().trim().min(1).max(200).optional(), copy: z.boolean().default(true) });
export const variantUpdate = z.object({ name: z.string().trim().min(1).max(200) });

export const DOC_TEMPLATE_PURPOSES = ['quote', 'contract', 'contract_order', 'contract_invoice', 'contract_work_order'] as const;
export type DocTemplatePurpose = (typeof DOC_TEMPLATE_PURPOSES)[number];

export const docTemplateCreate = z.object({
  id: clientId,
  name: shortText,
  /** Назначение: КП или договор (с документом или без) — как в справочнике 1С */
  purpose: z.enum(DOC_TEMPLATE_PURPOSES).default('quote'),
  body: z.string().max(100_000).default(''),
  isUsed: z.boolean().default(true),
  onlyAuthor: z.boolean().default(false),
  /** «С картинками» (задача 1192): первая колонка таблицы товаров — картинка товара */
  withImages: z.boolean().default(false),
});
/** Назначение шаблона после создания не меняется */
export const docTemplateUpdate = toPatch(docTemplateCreate.omit({ id: true, purpose: true }));

/** Загрузка .docx-шаблона (задача 1195): вложение с шаблоном привязывается к шаблону печати */
export const docTemplateDocxUpload = z.object({
  purpose: z.enum(DOC_TEMPLATE_PURPOSES).default('contract'),
  name: shortText.optional(),
  onlyAuthor: z.boolean().default(false),
  /** Список параметров из файла — возвращается для предупреждения о незнакомых */
});

/** PDF договора без документа */
export const contractPdfRequest = z.object({ templateId: uuid.optional() });

/** DOCX-договор (задача 1195): генерация из загруженного .docx-шаблона; результат — вложение договора */
export const contractDocxRequest = z.object({ templateId: uuid });
/** id вложения для повторной генерации (новая версия) — опционально */
export const documentDocxRequest = z.object({ templateId: uuid, documentId: uuid.optional(), attachmentId: uuid.optional() });

/* ---------------- склад ---------------- */

export const stockBalanceQuery = z.object({
  warehouseId: uuid.optional(),
  productId: uuid.optional(),
  q: z.string().trim().max(200).optional(),
  /** Скрыть нулевые остатки */
  nonZero: queryBool.optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
  offset: z.coerce.number().int().min(0).default(0),
});
export const stockMoveQuery = z.object({
  warehouseId: uuid.optional(),
  productId: uuid.optional(),
  documentId: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Отчёт «Старение запасов»: отборы по складу, категории (с вложенными), товару и дате отчёта (по умолчанию сегодня) */
export const stockAgingQuery = z.object({
  warehouseId: uuid.optional(),
  categoryId: uuid.optional(),
  productId: uuid.optional(),
  asOf: isoDate.optional(),
});

/** Группировки отчёта P&L (валовая прибыль продаж) и ABC-анализа */
export const SALES_PROFIT_GROUP_BY = ['product', 'category', 'company', 'owner', 'organization', 'warehouse'] as const;
export type SalesProfitGroupBy = (typeof SALES_PROFIT_GROUP_BY)[number];

/** Отчёт «Валовая прибыль продаж (P&L)»: период, группировка, склад, организация */
export const salesProfitQuery = z.object({
  dateFrom: isoDate.optional(),
  dateTo: isoDate.optional(),
  groupBy: z.enum(SALES_PROFIT_GROUP_BY).default('product'),
  warehouseId: uuid.optional(),
  organizationId: uuid.optional(),
});

/** ABC-анализ продаж по выручке или валовой прибыли с настраиваемыми порогами A/B/C */
export const salesAbcQuery = z
  .object({
    dateFrom: isoDate.optional(),
    dateTo: isoDate.optional(),
    groupBy: z.enum(SALES_PROFIT_GROUP_BY).default('product'),
    metric: z.enum(['revenue', 'profit']).default('revenue'),
    thresholdA: z.coerce.number().min(0).max(100).default(80),
    thresholdB: z.coerce.number().min(0).max(100).default(15),
    warehouseId: uuid.optional(),
    organizationId: uuid.optional(),
  })
  .refine(v => v.thresholdA + v.thresholdB <= 100, { message: 'thresholdA + thresholdB must be at most 100' });

/** Настройки склада воркспейса (хранятся в workspaces.settings) */
export const inventorySettingsUpdate = z.object({
  allowNegativeStock: z.boolean().optional(),
  /** Метод оценки запасов по умолчанию: его берут организации без своего метода (задача 1389); null — сбросить */
  valuationMethod: valuationMethodSchema.nullable().optional(),
  /** Учёт по подразделениям и филиалам (ЦФО) в документах, складах, кассах и отчётах */
  useDepartmentsInAccounting: z.boolean().optional(),
  /** Учёт Intercompany (передачи и взаиморасчёты между своими организациями + консолидация ВГО) */
  useIntercompany: z.boolean().optional(),
});
export interface InventorySettings {
  allowNegativeStock: boolean;
  valuationMethod: ValuationMethod;
  useDepartmentsInAccounting: boolean;
  useIntercompany: boolean;
}

/* ---------------- коды и номенклатура контрагентов (docs/architecture/counterparties.md) ---------------- */

/** Наш код у контрагента для одной нашей организации; пустая строка — удалить код */
export const counterpartyCodeSet = z.object({ code: z.string().trim().max(64) });
/** Артикул и наименование товара у контрагента; оба пустые — удалить запись */
export const partnerArticleSet = z.object({
  article: z.string().trim().max(100).default(''),
  name: z.string().trim().max(300).default(''),
});
