/* Документы продаж и закупок, организации, склады, банковские счета, остатки и движения. Таблицы арендатора (workspace_id + RLS).
   Связи — составные внешние ключи (workspace_id, id): запись одного арендатора не сошлётся на запись другого. */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, customType, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { COUNTRY_CODES, MARKING_RETIRE_REASON_IDS, VALUATION_METHODS, WMS_BIN_TYPES, type CountryRequisites, type FileRef, type ProfitSplitOverride } from '@erp/shared';
import { archivedAt, createdAt, money, pk, ts, updatedAt } from './columns';
import { products, units } from './catalog';
import { attachments } from './attachments';
import { adCampaigns, leadSources } from './ad';
import { companies } from './crm';
import { departments } from './departments';
import { investmentProjects } from './investments';
import { members, wsCol } from './people';
import { objects } from './objects';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export const organizations = pgTable(
  'organizations',
  {
    id: pk(),
    workspaceId: wsCol(),
    name: text('name').notNull(),
    fullName: text('full_name').notNull().default(''),
    kind: text('kind', { enum: ['legal', 'sole_proprietor', 'individual'] }).notNull().default('legal'),
    /** Головная организация (если заполнено — это обособленное подразделение / филиал, миграция 0195) */
    parentOrganizationId: uuid('parent_organization_id'),
    /** Префикс нумерации документов филиала (например СПБ → СПБ-РЛ-2026-00001) */
    docPrefix: text('doc_prefix').notNull().default(''),
    /** Код ОКТМО обособленного подразделения / организации */
    oktmo: text('oktmo').notNull().default(''),
    country: text('country', { enum: COUNTRY_CODES }).notNull().default('RU'),
    requisites: jsonb('requisites').$type<CountryRequisites>().notNull().default({}),
    inn: text('inn').notNull().default(''),
    kpp: text('kpp').notNull().default(''),
    ogrn: text('ogrn').notNull().default(''),
    legalAddress: text('legal_address').notNull().default(''),
    actualAddress: text('actual_address').notNull().default(''),
    phone: text('phone').notNull().default(''),
    email: text('email').notNull().default(''),
    directorName: text('director_name').notNull().default(''),
    directorTitle: text('director_title').notNull().default('Генеральный директор'),
    accountantName: text('accountant_name').notNull().default(''),
    taxSystem: text('tax_system', { enum: ['osn', 'usn', 'our', 'simplified', 'standard', 'exempt'] }).notNull().default('osn'),
    defaultVatRate: text('default_vat_rate').notNull().default('20'),
    /** Печать и подписи: пока ссылка и метаданные ({ name, url, size?, mimeType? }); загрузка файлов — с хранилищем S3 */
    stampFile: jsonb('stamp_file').$type<FileRef>(),
    directorSignatureFile: jsonb('director_signature_file').$type<FileRef>(),
    accountantSignatureFile: jsonb('accountant_signature_file').$type<FileRef>(),
    /** Метод оценки запасов организации (задача 1389): null — из настроек воркспейса, иначе moving_average | fifo | monthly_average */
    valuationMethod: text('valuation_method', { enum: VALUATION_METHODS }),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('organizations_ws_id_uq').on(t.workspaceId, t.id),
    check('organizations_country_chk', sql`${t.country} IN ('RU', 'KZ', 'AE')`),
    check('organizations_kind_chk', sql`${t.kind} in ('legal','sole_proprietor','individual')`),
    check('organizations_tax_chk', sql`${t.taxSystem} IN ('osn', 'usn', 'our', 'simplified', 'standard', 'exempt')`),
    check('organizations_vat_chk', sql`${t.defaultVatRate} = 'none' OR ${t.defaultVatRate} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check('organizations_valuation_method_chk', sql`${t.valuationMethod} is null or ${t.valuationMethod} in ('moving_average', 'fifo', 'monthly_average')`),
    // одна организация по умолчанию на воркспейс
    uniqueIndex('organizations_default_uq').on(t.workspaceId).where(sql`${t.isDefault} and ${t.archivedAt} is null`),
    index('organizations_parent_idx').on(t.workspaceId, t.parentOrganizationId),
    check('organizations_parent_self_chk', sql`${t.parentOrganizationId} is null or ${t.parentOrganizationId} <> ${t.id}`),
  ],
);

/** Банковские счета компании CRM или собственной организации (ровно одно из двух) */
export const bankAccounts = pgTable(
  'bank_accounts',
  {
    id: pk(),
    workspaceId: wsCol(),
    companyId: uuid('company_id'),
    organizationId: uuid('organization_id'),
    bik: text('bik').notNull(),
    account: text('account').notNull(),
    corrAccount: text('corr_account').notNull().default(''),
    bankName: text('bank_name').notNull(),
    isDefault: boolean('is_default').notNull().default(false),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('bank_accounts_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.companyId], foreignColumns: [companies.workspaceId, companies.id], name: 'bank_accounts_company_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'bank_accounts_org_fk' }).onDelete('cascade'),
    check('bank_accounts_owner_chk', sql`(${t.companyId} is null) <> (${t.organizationId} is null)`),
    index('bank_accounts_company_idx').on(t.companyId),
    index('bank_accounts_org_idx').on(t.organizationId),
  ],
);

/** Наш код у контрагента (номер клиента/поставщика, присвоенный им нам) — по каждой нашей организации (docs/architecture/counterparties.md) */
export const counterpartyCodes = pgTable(
  'counterparty_codes',
  {
    id: pk(),
    workspaceId: wsCol(),
    companyId: uuid('company_id').notNull(),
    organizationId: uuid('organization_id').notNull(),
    code: text('code').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('counterparty_codes_ws_id_uq').on(t.workspaceId, t.id),
    unique('counterparty_codes_company_org_uq').on(t.workspaceId, t.companyId, t.organizationId),
    foreignKey({ columns: [t.workspaceId, t.companyId], foreignColumns: [companies.workspaceId, companies.id], name: 'counterparty_codes_company_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'counterparty_codes_org_fk' }).onDelete('cascade'),
    check('counterparty_codes_code_chk', sql`char_length(${t.code}) between 1 and 64`),
    index('counterparty_codes_org_idx').on(t.workspaceId, t.organizationId),
  ],
);

/** Номенклатура контрагента (как «Номенклатура поставщиков» 1С): артикул и наименование товара у контрагента */
export const productPartnerArticles = pgTable(
  'product_partner_articles',
  {
    id: pk(),
    workspaceId: wsCol(),
    companyId: uuid('company_id').notNull(),
    productId: uuid('product_id').notNull(),
    article: text('article').notNull().default(''),
    name: text('name').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('product_partner_articles_ws_id_uq').on(t.workspaceId, t.id),
    unique('product_partner_articles_company_product_uq').on(t.workspaceId, t.companyId, t.productId),
    foreignKey({ columns: [t.workspaceId, t.companyId], foreignColumns: [companies.workspaceId, companies.id], name: 'product_partner_articles_company_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'product_partner_articles_product_fk' }).onDelete('cascade'),
    check('product_partner_articles_len_chk', sql`char_length(${t.article}) <= 100 and char_length(${t.name}) <= 300 and (${t.article} <> '' or ${t.name} <> '')`),
    index('product_partner_articles_product_idx').on(t.workspaceId, t.productId),
    index('product_partner_articles_article_idx').on(t.workspaceId, t.companyId, t.article),
  ],
);

export const warehouses = pgTable(
  'warehouses',
  {
    id: pk(),
    workspaceId: wsCol(),
    name: text('name').notNull(),
    code: text('code').notNull().default(''),
    address: text('address').notNull().default(''),
    /** Вид склада: обычный склад, склад-цех участка, служебный склад «в пути», карантинный склад (входной контроль сырья) */
    kind: text('kind', { enum: ['warehouse', 'workshop', 'transit', 'quarantine'] }).notNull().default('warehouse'),
    /** Склад контрагента: место хранения на стороне контрагента (склад переработчика) */
    counterpartyId: uuid('counterparty_id'),
    /** Подразделение / филиал, за которым закреплён склад (миграция 0194) */
    departmentId: uuid('department_id'),
    useBins: boolean('use_bins').notNull().default(false),
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('warehouses_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.counterpartyId], foreignColumns: [companies.workspaceId, companies.id], name: 'warehouses_counterparty_fk' }),
    foreignKey({ columns: [t.workspaceId, t.departmentId], foreignColumns: [departments.workspaceId, departments.id], name: 'warehouses_department_fk' }).onDelete('set null'),
    index('warehouses_department_idx').on(t.workspaceId, t.departmentId),
    uniqueIndex('warehouses_default_uq').on(t.workspaceId).where(sql`${t.isDefault} and ${t.archivedAt} is null`),
    uniqueIndex('warehouses_ws_name_uq').on(t.workspaceId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`),
    // задача 1186: карантинный склад (входной контроль сырья) — расход с него запрещён
    check('warehouses_kind_chk', sql`${t.kind} in ('warehouse','workshop','transit','quarantine')`),
  ],
);

export const warehouseBins = pgTable(
  'warehouse_bins',
  {
    id: pk(),
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    code: text('code').notNull(),
    name: text('name').notNull().default(''),
    zone: text('zone').notNull().default(''),
    rack: text('rack').notNull().default(''),
    shelf: text('shelf').notNull().default(''),
    cell: text('cell').notNull().default(''),
    parentId: uuid('parent_id'),
    zoneId: uuid('zone_id'),
    rackId: uuid('rack_id'),
    binType: text('bin_type', { enum: WMS_BIN_TYPES }).notNull().default('shelf'),
    sortOrder: integer('sort_order').notNull().default(0),
    maxWeightKg: numeric('max_weight_kg', { precision: 12, scale: 3 }),
    maxVolumeM3: numeric('max_volume_m3', { precision: 12, scale: 3 }),
    active: boolean('active').notNull().default(true),
  },
  t => [
    unique('warehouse_bins_ws_id_uq').on(t.workspaceId, t.id),
    unique('warehouse_bins_warehouse_id_uq').on(t.workspaceId, t.warehouseId, t.id),
    unique('warehouse_bins_code_uq').on(t.workspaceId, t.warehouseId, t.code),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'warehouse_bins_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.warehouseId, t.parentId], foreignColumns: [t.workspaceId, t.warehouseId, t.id], name: 'warehouse_bins_parent_fk' }),
    check('warehouse_bins_code_chk', sql`length(btrim(${t.code})) between 1 and 64`),
    check('warehouse_bins_parent_chk', sql`${t.parentId} <> ${t.id}`),
    check('warehouse_bins_type_chk', sql`${t.binType} in ('shelf','pallet','floor','cell','dock')`),
    check('warehouse_bins_weight_chk', sql`${t.maxWeightKg} is null or ${t.maxWeightKg} >= 0`),
    check('warehouse_bins_volume_chk', sql`${t.maxVolumeM3} is null or ${t.maxVolumeM3} >= 0`),
    index('warehouse_bins_zone_rack_idx').on(t.workspaceId, t.warehouseId, t.zoneId, t.rackId, t.sortOrder),
  ],
);

export const stockBinBalances = pgTable(
  'stock_bin_balances',
  {
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    binId: uuid('bin_id').notNull(),
    productId: uuid('product_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull().default('0'),
  },
  t => [
    primaryKey({ name: 'stock_bin_balances_pkey', columns: [t.workspaceId, t.warehouseId, t.binId, t.productId] }),
    index('stock_bin_balances_product_idx').on(t.workspaceId, t.warehouseId, t.productId),
    foreignKey({ columns: [t.workspaceId, t.warehouseId, t.binId], foreignColumns: [warehouseBins.workspaceId, warehouseBins.warehouseId, warehouseBins.id], name: 'stock_bin_balances_bin_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'stock_bin_balances_product_fk' }),
  ],
);

/** Статьи затрат и доходов: корреспонденция списаний и оприходований */
export const costItems = pgTable(
  'cost_items',
  {
    id: pk(),
    workspaceId: wsCol(),
    name: text('name').notNull(),
    /** Статья затрат (expense) или доходов (income) */
    kind: text('kind', { enum: ['expense', 'income'] }).notNull().default('expense'),
    /** Ключ системной статьи (Брак, Недостача…): свои статьи имеют null */
    systemKey: text('system_key'),
    /** Способ распределения косвенной затраты при закрытии периода: не распределять, по объёму выпуска, по прямым затратам, по часам работ */
    distributionMethod: text('distribution_method', { enum: ['none', 'output_qty', 'direct_costs', 'work_hours'] }).notNull().default('none'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('cost_items_ws_id_uq').on(t.workspaceId, t.id),
    check('cost_items_kind_chk', sql`${t.kind} in ('expense','income')`),
    check('cost_items_distribution_chk', sql`${t.distributionMethod} in ('none','output_qty','direct_costs','work_hours')`),
    uniqueIndex('cost_items_ws_name_uq').on(t.workspaceId, sql`lower(${t.name})`).where(sql`${t.archivedAt} is null`),
    uniqueIndex('cost_items_system_uq').on(t.workspaceId, t.systemKey).where(sql`${t.systemKey} is not null`),
  ],
);

/** Виды заказ-нарядов: у каждого вида свой набор состояний (таблица document_states) */
export const workOrderKinds = pgTable(
  'work_order_kinds',
  {
    id: pk(),
    workspaceId: wsCol(),
    name: text('name').notNull(),
    /** Вид по умолчанию: его получают новые заказ-наряды */
    isDefault: boolean('is_default').notNull().default(false),
    /** Тип вида (задача 1099): обычный, ремонт или гарантийный ремонт (без выручки, затраты на статью «Гарантийный ремонт») */
    kindType: text('kind_type', { enum: ['regular', 'repair', 'warranty'] }).notNull().default('regular'),
    sortOrder: integer('sort_order').notNull().default(0),
    /** Вид цен вида заказ-наряда (задача 1178; внешний ключ ставит миграция 0051) */
    priceKindId: uuid('price_kind_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    check('work_order_kinds_type_chk', sql`${t.kindType} in ('regular','repair','warranty')`),
    unique('work_order_kinds_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('work_order_kinds_ws_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
    // вид по умолчанию — один на воркспейс
    uniqueIndex('work_order_kinds_default_uq').on(t.workspaceId).where(sql`${t.isDefault}`),
  ],
);

export const documents = pgTable(
  'documents',
  {
    id: pk(),
    workspaceId: wsCol(),
    type: text('type').notNull(),
    /** «СЧ-2026-00042»; присваивается при первом проведении и больше не меняется (черновик, ни разу не проведённый, номера не имеет) */
    number: text('number'),
    numberYear: integer('number_year'),
    numberSeq: integer('number_seq'),
    date: date('date', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }),
    status: text('status', { enum: ['draft', 'posted', 'cancelled'] }).notNull().default('draft'),
    /** Состояние документа отдельно от проведения (у типов без состояний — null) */
    state: text('state'),
    /** Вид операции внутреннего документа */
    operation: text('operation'),
    organizationId: uuid('organization_id').notNull(),
    /** Организация-получатель (покупатель) для передачи Intercompany и внутренних оплат (миграция 0196) */
    targetOrganizationId: uuid('target_organization_id'),
    /** Флаг внутригрупповой операции (исключается при консолидации ВГО в P&L/ДДС/OLAP) */
    isIntercompany: boolean('is_intercompany').notNull().default(false),
    /** Подразделение / филиал (ЦФО, миграция 0194) */
    departmentId: uuid('department_id'),
    counterpartyId: uuid('counterparty_id'),
    warehouseId: uuid('warehouse_id'),
    /** Склад-получатель (перемещение между складами) */
    targetWarehouseId: uuid('target_warehouse_id'),
    /** Статья затрат или доходов (списание, оприходование) */
    costItemId: uuid('cost_item_id'),
    /** Договор (составной внешний ключ (workspace_id, contract_id) → contracts добавляется миграцией) */
    contractId: uuid('contract_id'),
    /** Вид цен документа (задача 1178; внешний ключ (workspace_id, price_kind_id) → price_kinds ставит миграция 0051) */
    priceKindId: uuid('price_kind_id'),
    /** Вид заказ-наряда (только у work_order): у каждого вида свои состояния */
    workOrderKindId: uuid('work_order_kind_id'),
    /** Причина отмены заказ-наряда (состояние категории «cancelled») */
    cancelReason: text('cancel_reason'),
    /** Причина вывода из оборота при списании маркируемого товара (п. 10 плана, задача 1381; миграция 0174) */
    markingRetireReason: text('marking_retire_reason', { enum: MARKING_RETIRE_REASON_IDS }),
    /** Получатель имущества в эксплуатацию: участник воркспейса */
    inUseMemberId: uuid('in_use_member_id'),
    /** Получатель имущества в эксплуатацию: участок (внешний ключ не ставим: схема участков ссылается на документы) */
    inUseWorkCenterId: uuid('in_use_work_center_id'),
    /** Участок-получатель списания (стоимость уходит в косвенные затраты участка): внешний ключ не ставим (см. inUseWorkCenterId) */
    workCenterId: uuid('work_center_id'),
    /** Заказ на переработку (заказ покупателя с видом операции «Переработка»): по нему берётся давалец */
    tollingOrderId: uuid('tolling_order_id'),
    /** Инвестпроект: весь документ идёт в факт этого проекта */
    investmentProjectId: uuid('investment_project_id'),
    /** Объект объектного учёта (задача 1268): аналитика затрат и выручки */
    objectId: uuid('object_id'),
    /** Квартира / помещение объекта (задача 1538, ЛЗК): составной FK — в миграции 0184 */
    objectUnitId: uuid('object_unit_id'),
    /** Обращение, из которого создан заказ-наряд (docs/architecture/cases.md); составной FK — в миграции 0129 */
    caseId: uuid('case_id'),
    /** Оплаты (группа cash): касса или банковский счёт организации, «куда» при перемещении денег, подотчётное лицо.
        Внешние ключи (workspace_id, …) на cash_registers / bank_accounts / members добавляет миграция 0041 (схема касс ссылается на документы) */
    cashRegisterId: uuid('cash_register_id'),
    bankAccountId: uuid('bank_account_id'),
    targetCashRegisterId: uuid('target_cash_register_id'),
    targetBankAccountId: uuid('target_bank_account_id'),
    accountableMemberId: uuid('accountable_member_id'),
    /** Банковская выписка (1174в): ключ строки выписки «счёт|направление|дата|номер|сумма» — повторный импорт не дублирует документ */
    bankImportKey: text('bank_import_key'),
    /** Сделка CRM, из которой создан документ (КП из сделки, задача 1252; составной внешний ключ (workspace_id, deal_id) → deals добавляет миграция 0074) */
    dealId: uuid('deal_id'),
    /** Название основного варианта КП (строки документа): null — вариантов нет; остальные варианты — document_variants */
    variantName: text('variant_name'),
    /** Источник привлечения (продажи: КП, заказ, реализация): рекламный источник и кампания из справочников CRM (миграция 0107) */
    sourceId: uuid('source_id'),
    campaignId: uuid('campaign_id'),
    utmSource: text('utm_source').notNull().default(''),
    utmMedium: text('utm_medium').notNull().default(''),
    utmCampaign: text('utm_campaign').notNull().default(''),
    utmContent: text('utm_content').notNull().default(''),
    currency: text('currency').notNull().default('RUB'),
    /** Цены «НДС в т.ч.» (true) или «НДС сверху» (false) */
    priceIncludesVat: boolean('price_includes_vat').notNull().default(true),
    amountNet: money('amount_net').notNull().default('0'),
    vatTotal: money('vat_total').notNull().default('0'),
    total: money('total').notNull().default('0'),
    basedOnId: uuid('based_on_id'),
    supplierStatus: text('supplier_status', { enum: ['pending', 'confirmed', 'shipped', 'declined'] }).notNull().default('pending'),
    expectedShipDate: date('expected_ship_date', { mode: 'string' }),
    supplierComment: text('supplier_comment').notNull().default(''),
    supplierConfirmedAt: ts('supplier_confirmed_at'),
    responsibleId: uuid('responsible_id'),
    /** Ручное переопределение распределения прибыли на документе (миграция 0190, приоритет 1 над profit_split_rules) */
    profitSplitOverride: jsonb('profit_split_override').$type<ProfitSplitOverride | null>(),
    comment: text('comment').notNull().default(''),
    custom: jsonb('custom').$type<Record<string, unknown>>().notNull().default({}),
    postedAt: ts('posted_at'),
    postedBy: uuid('posted_by'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('documents_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'documents_org_fk' }),
    foreignKey({ columns: [t.workspaceId, t.targetOrganizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'documents_target_org_fk' }),
    foreignKey({ columns: [t.workspaceId, t.departmentId], foreignColumns: [departments.workspaceId, departments.id], name: 'documents_department_fk' }).onDelete('set null'),
    index('documents_department_idx').on(t.workspaceId, t.departmentId),
    foreignKey({ columns: [t.workspaceId, t.counterpartyId], foreignColumns: [companies.workspaceId, companies.id], name: 'documents_counterparty_fk' }),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'documents_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.targetWarehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'documents_target_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.costItemId], foreignColumns: [costItems.workspaceId, costItems.id], name: 'documents_cost_item_fk' }),
    foreignKey({ columns: [t.workspaceId, t.workOrderKindId], foreignColumns: [workOrderKinds.workspaceId, workOrderKinds.id], name: 'documents_work_order_kind_fk' }),
    foreignKey({ columns: [t.workspaceId, t.inUseMemberId], foreignColumns: [members.workspaceId, members.id], name: 'documents_in_use_member_fk' }),
    foreignKey({ columns: [t.workspaceId, t.basedOnId], foreignColumns: [t.workspaceId, t.id], name: 'documents_based_on_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.responsibleId], foreignColumns: [members.workspaceId, members.id], name: 'documents_responsible_fk' }),
    foreignKey({ columns: [t.workspaceId, t.sourceId], foreignColumns: [leadSources.workspaceId, leadSources.id], name: 'documents_source_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.campaignId], foreignColumns: [adCampaigns.workspaceId, adCampaigns.id], name: 'documents_campaign_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.investmentProjectId], foreignColumns: [investmentProjects.workspaceId, investmentProjects.id], name: 'documents_investment_project_fk' }),
    foreignKey({ columns: [t.workspaceId, t.objectId], foreignColumns: [objects.workspaceId, objects.id], name: 'documents_object_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.tollingOrderId], foreignColumns: [t.workspaceId, t.id], name: 'documents_tolling_order_fk' }).onDelete('set null'),
    check('documents_supplier_status_chk', sql`${t.supplierStatus} in ('pending','confirmed','shipped','declined')`),
    index('documents_supplier_portal_idx').on(t.workspaceId, t.counterpartyId, t.date.desc()).where(sql`${t.type} = 'supplier_order' and ${t.status} = 'posted'`),
    check('documents_type_chk', sql`${t.type} in ('quote','customer_order','invoice','realization','act','customer_return','supplier_order','receipt','supplier_return','stock_transfer','write_off','stock_posting','opening_stock','inventory_count','production_order','production','work_order','piecework_order','other_costs','material_allocation','tolling_receipt','tolling_report','tolling_return','sales_plan','service_day','cash_receipt','cash_payment','bank_receipt','bank_payment','advance_report','payment_request','opening_balance','payroll','payroll_statement','price_setting','landed_cost','cost_allocation','intercompany_transfer')`),
    check('documents_status_chk', sql`${t.status} in ('draft','posted','cancelled')`),
    check('documents_marking_retire_reason_chk', sql`${t.markingRetireReason} is null or ${t.markingRetireReason} in ('defect','spoilage','samples','own_needs','loss')`),
    check('documents_state_chk', sql`${t.state} is null or ${t.state} ~ '^[a-z][a-z0-9_]*$'`),
    check('documents_operation_chk', sql`${t.operation} is null or ${t.operation} in ('transfer','in_transit','to_operation','from_operation','assembly','disassembly','processing','from_customer','supplier_refund','from_accountable','other_income','to_supplier','customer_refund','to_accountable','other_expense','money_transfer','salary_payment','intercompany_payment')`),
    // ручное переопределение долей прибыли: проценты 0..100, сумма не больше 100
    check('documents_profit_split_override_chk', sql`${t.profitSplitOverride} is null or (
      (${t.profitSplitOverride}->>'managerPct')::numeric between 0 and 100
      and (${t.profitSplitOverride}->>'executorsPct')::numeric between 0 and 100
      and (${t.profitSplitOverride}->>'managerPct')::numeric + (${t.profitSplitOverride}->>'executorsPct')::numeric <= 100
      and ${t.profitSplitOverride}->>'poolSplitMode' in ('equal','proportional'))`),
    // перемещение с получателем: склад-получатель задан и отличается от склада-источника
    // (у передачи в эксплуатацию и возврата из неё склада-получателя нет)
    check('documents_transfer_chk', sql`${t.operation} not in ('transfer','in_transit') or (${t.targetWarehouseId} is not null and (${t.operation} = 'transfer' or ${t.targetWarehouseId} <> ${t.warehouseId}))`),
    // передача в эксплуатацию и возврат из неё: получатель ровно один — сотрудник или участок
    check('documents_in_use_chk', sql`${t.operation} not in ('to_operation','from_operation') or ((${t.inUseMemberId} is not null) <> (${t.inUseWorkCenterId} is not null))`),
    check('documents_number_chk', sql`(${t.number} is null) = (${t.numberSeq} is null) and (${t.numberSeq} is null) = (${t.numberYear} is null)`),
    // номер уникален в (организация, тип, год)
    uniqueIndex('documents_bank_import_uq').on(t.workspaceId, t.bankImportKey).where(sql`${t.bankImportKey} is not null`),
    uniqueIndex('documents_number_uq').on(t.workspaceId, t.organizationId, t.type, t.numberYear, t.numberSeq).where(sql`${t.numberSeq} is not null`),
    index('documents_ws_type_date_idx').on(t.workspaceId, t.type, t.date),
    // журнал по умолчанию (новые сверху): страница берётся из индекса, без сортировки всех документов арендатора
    index('documents_ws_journal_idx').on(t.workspaceId, t.date.desc(), t.createdAt.desc(), t.id.desc()),
    index('documents_deal_idx').on(t.workspaceId, t.dealId),
    index('documents_counterparty_idx').on(t.counterpartyId),
    index('documents_contract_idx').on(t.workspaceId, t.contractId),
    index('documents_based_on_idx').on(t.basedOnId),
    index('documents_investment_project_idx').on(t.investmentProjectId),
    index('documents_object_idx').on(t.workspaceId, t.objectId),
    index('documents_object_unit_idx').on(t.workspaceId, t.objectUnitId).where(sql`${t.objectUnitId} is not null`),
    index('documents_source_idx').on(t.workspaceId, t.sourceId).where(sql`${t.sourceId} is not null`),
    index('documents_campaign_idx').on(t.workspaceId, t.campaignId).where(sql`${t.campaignId} is not null`),
  ],
);

export const documentLines = pgTable(
  'document_lines',
  {
    id: pk(),
    workspaceId: wsCol(),
    documentId: uuid('document_id').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    productId: uuid('product_id').notNull(),
    name: text('name').notNull(),
    unitCode: text('unit_code').notNull().default('796'),
    /** Количество — всегда в базовых единицах товара (остатки, движения, резервы) */
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    /** Коэффициент единицы строки на момент ввода: базовых единиц в одной единице строки (упаковки, миграция 0121) */
    unitFactor: numeric('unit_factor', { precision: 18, scale: 6 }).notNull().default('1'),
    /** Цена — за единицу строки; сумма = qty / unit_factor × price */
    price: money('price').notNull().default('0'),
    discountPct: numeric('discount_pct', { precision: 7, scale: 2 }).notNull().default('0'),
    vatRate: text('vat_rate').notNull().default('20'),
    net: money('net').notNull().default('0'),
    vatAmount: money('vat_amount').notNull().default('0'),
    total: money('total').notNull().default('0'),
    /** Строка, с которой скопирована эта (документ «на основании») */
    sourceLineId: uuid('source_line_id'),
    /** Строка исходного заказа: по ней считается остаток к отгрузке / поступлению всей цепочки документов */
    originLineId: uuid('origin_line_id'),
    /** Роль строки внутреннего документа: приход или расход (у продаж и закупок — null) */
    stockRole: text('stock_role', { enum: ['in', 'out'] }),
    /** Значения параметров спецификации изделия (заказ покупателя): состав выпуска считается формулами строк */
    params: jsonb('params').$type<Record<string, unknown>>().notNull().default({}),
    /** Статья косвенных затрат строки-услуги (поступление): сумма строки уходит в косвенные затраты месяца */
    costItemId: uuid('cost_item_id'),
    /** Участок строки-услуги (поступление): внешний ключ не ставим (схема участков ссылается на документы) */
    workCenterId: uuid('work_center_id'),
    /** Учётное количество по остаткам (инвентаризация): разница с qty — недостача или излишек */
    bookQty: numeric('book_qty', { precision: 18, scale: 3 }).notNull().default('0'),
    /** Принятое количество (перемещение «в пути»): не больше отправленного */
    receivedQty: numeric('received_qty', { precision: 18, scale: 3 }).notNull().default('0'),
    /** Вкладка строки отчёта о переработке: продукция, использованное сырьё или отходы */
    tollingRole: text('tolling_role', { enum: ['product', 'material', 'waste'] }),
    /** Группа строки (справочно, сумма по группе в форме и печати): пусто — без группы */
    groupName: text('group_name').notNull().default(''),
    /** Срок отгрузки строки (заказ покупателя; реализация копирует): отбор «отгрузка по дату»; пусто — срок не задан */
    shipBy: date('ship_by', { mode: 'string' }),
    /** Партия строки (задача 1187): номер партии прихода; пусто — партия не задана */
    batchNumber: text('batch_number'),
    binId: uuid('bin_id'),
    toBinId: uuid('to_bin_id'),
    gtdNumber: text('gtd_number'),
    originCountry: text('origin_country'),
    /** Дата выработки партии строки */
    batchProducedAt: date('batch_produced_at', { mode: 'string' }),
    /** Годен до партии строки; пусто — берётся срок годности товара */
    batchExpiresAt: date('batch_expires_at', { mode: 'string' }),
    /** Строка состава заказа на производство (перемещение материалов под заказ): FK только в миграции — схема производства ссылается на документы */
    productionComponentId: uuid('production_component_id'),
    /** Идентификатор ВСД «Меркурия» для строки выпуска молочной продукции (задача 1379):
        ЧЗ сверяет его при вводе в оборот. Вводится руками или вставляется из буфера — «Меркурий» не интегрируем */
    vsdUuid: text('vsd_uuid'),
    createdAt: createdAt(),
  },
  t => [
    unique('document_lines_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.binId], foreignColumns: [warehouseBins.workspaceId, warehouseBins.id], name: 'document_lines_bin_fk' }),
    foreignKey({ columns: [t.workspaceId, t.toBinId], foreignColumns: [warehouseBins.workspaceId, warehouseBins.id], name: 'document_lines_to_bin_fk' }),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'document_lines_document_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'document_lines_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.unitCode], foreignColumns: [units.workspaceId, units.code], name: 'document_lines_unit_fk' }),
    foreignKey({ columns: [t.workspaceId, t.costItemId], foreignColumns: [costItems.workspaceId, costItems.id], name: 'document_lines_cost_item_fk' }),
    foreignKey({ columns: [t.workspaceId, t.sourceLineId], foreignColumns: [t.workspaceId, t.id], name: 'document_lines_source_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.originLineId], foreignColumns: [t.workspaceId, t.id], name: 'document_lines_origin_fk' }).onDelete('set null'),
    check('document_lines_qty_chk', sql`${t.qty} >= 0 and ${t.price} >= 0 and ${t.discountPct} >= 0 and ${t.discountPct} <= 100`),
    check('document_lines_unit_factor_chk', sql`${t.unitFactor} > 0`),
    check('document_lines_book_qty_chk', sql`${t.bookQty} >= 0 and ${t.receivedQty} >= 0`),
    check('document_lines_vat_chk', sql`${t.vatRate} = 'none' OR ${t.vatRate} ~ '^[0-9]+(\\.[0-9]+)?$'`),
    check('document_lines_stock_role_chk', sql`${t.stockRole} is null or ${t.stockRole} in ('in','out')`),
    check('document_lines_tolling_role_chk', sql`${t.tollingRole} is null or ${t.tollingRole} in ('product','material','waste')`),
    index('document_lines_doc_idx').on(t.documentId, t.sortOrder),
    index('document_lines_origin_idx').on(t.originLineId),
    index('document_lines_source_idx').on(t.sourceLineId),
    index('document_lines_product_idx').on(t.productId),
    index('document_lines_cost_item_idx').on(t.costItemId),
  ],
);

/** Счётчики нумерации по (организация, тип, год). Строка блокируется инкрементом до коммита своей транзакции;
    в запросах API номер берётся отдельной транзакцией (numbering.ts) — откат проведения оставляет пропуск; у воркера откат возвращает счётчик */
export const documentCounters = pgTable(
  'document_counters',
  {
    workspaceId: wsCol(),
    organizationId: uuid('organization_id').notNull(),
    type: text('type').notNull(),
    year: integer('year').notNull(),
    lastNumber: integer('last_number').notNull().default(0),
  },
  t => [
    primaryKey({ columns: [t.organizationId, t.type, t.year] }),
    foreignKey({ columns: [t.workspaceId, t.organizationId], foreignColumns: [organizations.workspaceId, organizations.id], name: 'document_counters_org_fk' }).onDelete('cascade'),
  ],
);

/** Движения склада, записываются при проведении (qty со знаком: приход +, расход −). seq задаёт порядок пересчёта средней */
/** Партия товара (задача 1187, docs/architecture/stock.md «Партионный учёт»): товар с флагом products.track_batches —
    каждая приходная строка создаёт партию (номер, дата выработки, годен до), расходные движения FEFO ссылаются
    на партию через stock_moves.batch_id. Остаток партии — производное от движений (сумма qty по batch_id).
    Себестоимость средняя по складу не меняется: партия задаёт только порядок списания и прослеживаемость */
export const stockBatches = pgTable(
  'stock_batches',
  {
    id: pk(),
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    /** Номер партии (как в документе поставщика); уникален с товаром и складом */
    number: text('number').notNull(),
    /** Дата выработки (производства или прихода); пусто — не указана */
    producedAt: date('produced_at', { mode: 'string' }),
    /** Годен до; пусто — партия без срока (списывается последней) */
    expiresAt: date('expires_at', { mode: 'string' }),
    /** Строка прихода, создавшая партию: прослеживаемость «от документа» */
    documentLineId: uuid('document_line_id'),
    /** Статус входного контроля (задача 1186): ok — допущена, quarantine — на карантине, rejected — отклонена */
    status: text('status', { enum: ['ok', 'quarantine', 'rejected'] }).notNull().default('ok'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('stock_batches_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'stock_batches_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'stock_batches_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.documentLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'stock_batches_line_fk' }).onDelete('set null'),
    check('stock_batches_number_chk', sql`${t.number} <> ''`),
    check('stock_batches_status_chk', sql`${t.status} in ('ok','quarantine','rejected')`),
    uniqueIndex('stock_batches_key_uq').on(t.workspaceId, t.warehouseId, t.productId, t.number),
    // FEFO: выборка партий товара на складе по дате истечения (без срока — в конец)
    index('stock_batches_fefo_idx').on(t.workspaceId, t.warehouseId, t.productId, t.expiresAt),
    index('stock_batches_product_idx').on(t.workspaceId, t.productId),
  ],
);

export const stockMoves = pgTable(
  'stock_moves',
  {
    id: pk(),
    workspaceId: wsCol(),
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    documentId: uuid('document_id').notNull(),
    documentLineId: uuid('document_line_id'),
    /** Партия (задача 1187): приход с партией создаёт/пополняет её, расход FEFO ссылается на списанную партию */
    batchId: uuid('batch_id'),
    binId: uuid('bin_id'),
    gtdNumber: text('gtd_number'),
    originCountry: text('origin_country'),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    /** Приход: цена единицы без НДС (или с НДС при УСН); расход: себестоимость по средней на момент списания */
    cost: numeric('cost', { precision: 18, scale: 4 }).notNull().default('0'),
    /** Фаза движения: 1 — основная (отправка), 2 — приёмка (перемещение «в пути») */
    phase: integer('phase').notNull().default(1),
    movedAt: date('moved_at', { mode: 'string' }).notNull(),
    createdAt: createdAt(),
  },
  t => [
    // составной ключ нужен корректировкам себестоимости закрытия (stock_cost_adjustments ссылается на (workspace_id, id))
    unique('stock_moves_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'stock_moves_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'stock_moves_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'stock_moves_document_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.batchId], foreignColumns: [stockBatches.workspaceId, stockBatches.id], name: 'stock_moves_batch_fk' }),
    check('stock_moves_qty_chk', sql`${t.qty} <> 0`),
    check('stock_moves_phase_chk', sql`${t.phase} in (1,2)`),
    index('stock_moves_card_idx').on(t.workspaceId, t.warehouseId, t.productId, t.seq),
    index('stock_moves_product_idx').on(t.workspaceId, t.productId, t.seq),
    index('stock_moves_document_idx').on(t.documentId),
    index('stock_moves_batch_idx').on(t.workspaceId, t.batchId),
    foreignKey({ columns: [t.workspaceId, t.warehouseId, t.binId], foreignColumns: [warehouseBins.workspaceId, warehouseBins.warehouseId, warehouseBins.id], name: 'stock_moves_bin_fk' }),
    index('stock_moves_bin_idx').on(t.workspaceId, t.warehouseId, t.binId, t.productId, t.seq).where(sql`${t.binId} is not null`),
  ],
);

/** Остатки и средняя себестоимость по (склад, товар): обновляются в той же транзакции, что и движения */
export const stockBalances = pgTable(
  'stock_balances',
  {
    workspaceId: wsCol(),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull().default('0'),
    avgCost: numeric('avg_cost', { precision: 18, scale: 4 }).notNull().default('0'),
    updatedAt: updatedAt(),
  },
  t => [
    primaryKey({ columns: [t.warehouseId, t.productId] }),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'stock_balances_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'stock_balances_product_fk' }),
    index('stock_balances_product_idx').on(t.workspaceId, t.productId),
  ],
);


/** Резерв под проведённый заказ покупателя: по строке заказа, количество = заказано − отгружено.
    Резерв выпущенной продукции — по строке выпуска (production_line_id): продукция, выпущенная под заказ покупателя, закреплена за ним */
export const stockReservations = pgTable(
  'stock_reservations',
  {
    id: pk(),
    workspaceId: wsCol(),
    documentId: uuid('document_id').notNull(),
    documentLineId: uuid('document_line_id'),
    /** Строка выпуска (продукция под заказ покупателя) */
    productionLineId: uuid('production_line_id'),
    /** Строка состава заказа на производство (материал под заказ) */
    productionComponentId: uuid('production_component_id'),
    warehouseId: uuid('warehouse_id').notNull(),
    productId: uuid('product_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('stock_reservations_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'stock_reservations_document_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.documentLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'stock_reservations_line_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.productionLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'stock_reservations_production_line_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.warehouseId], foreignColumns: [warehouses.workspaceId, warehouses.id], name: 'stock_reservations_warehouse_fk' }),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'stock_reservations_product_fk' }),
    unique('stock_reservations_line_uq').on(t.documentLineId),
    unique('stock_reservations_production_line_uq').on(t.productionLineId),
    // владелец резерва ровно один: строка заказа покупателя, строка выпуска или строка состава заказа на производство
    check('stock_reservations_owner_chk', sql`num_nonnulls(${t.documentLineId}, ${t.productionLineId}, ${t.productionComponentId}) = 1`),
    check('stock_reservations_qty_chk', sql`${t.qty} > 0`),
    uniqueIndex('stock_reservations_component_uq').on(t.workspaceId, t.productionComponentId, t.warehouseId).where(sql`${t.productionComponentId} is not null`),
    index('stock_reservations_stock_idx').on(t.workspaceId, t.warehouseId, t.productId),
    index('stock_reservations_component_idx').on(t.workspaceId, t.productionComponentId),
  ],
);

/** Партии резерва (задача 1387): резерв под заказ переработчику держит конкретные партии склада,
    выбранные по FEFO. Сумма qty по партиям не больше qty самого резерва; свободный остаток партии —
    остаток движений минус резервы. Серийные номера резерва — stock_reservation_serials (schema/serials.ts) */
export const stockReservationBatches = pgTable(
  'stock_reservation_batches',
  {
    id: pk(),
    workspaceId: wsCol(),
    reservationId: uuid('reservation_id').notNull(),
    batchId: uuid('batch_id').notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('stock_reservation_batches_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.reservationId], foreignColumns: [stockReservations.workspaceId, stockReservations.id], name: 'stock_reservation_batches_reservation_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.batchId], foreignColumns: [stockBatches.workspaceId, stockBatches.id], name: 'stock_reservation_batches_batch_fk' }).onDelete('cascade'),
    check('stock_reservation_batches_qty_chk', sql`${t.qty} > 0`),
    uniqueIndex('stock_reservation_batches_uq').on(t.workspaceId, t.reservationId, t.batchId),
    index('stock_reservation_batches_batch_idx').on(t.workspaceId, t.batchId),
  ],
);

/** Сформированные PDF печатных форм. Файл пока лежит в БД (data); storage_key — заготовка под S3 (см. apps/worker/src/pdf/storage.ts) */
export const documentFiles = pgTable(
  'document_files',
  {
    id: pk(),
    workspaceId: wsCol(),
    documentId: uuid('document_id').notNull(),
    form: text('form').notNull(),
    /** Шаблон КП (форма quote): null — стандартная форма */
    templateId: uuid('template_id'),
    status: text('status', { enum: ['pending', 'ready', 'failed'] }).notNull().default('pending'),
    contentType: text('content_type').notNull().default('application/pdf'),
    size: integer('size').notNull().default(0),
    data: bytea('data'),
    storageKey: text('storage_key'),
    error: text('error'),
    requestedBy: uuid('requested_by'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  t => [
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'document_files_document_fk' }).onDelete('cascade'),
    check('document_files_status_chk', sql`${t.status} in ('pending','ready','failed')`),
    index('document_files_document_idx').on(t.documentId, t.createdAt),
  ],
);

/** Варианты КП документа, кроме основного (основной — строки документа). Строки варианта — снимок в lines,
    «Сделать основным» меняет местами снимок и строки документа (docs/architecture/quotes.md) */
export const documentVariants = pgTable(
  'document_variants',
  {
    id: pk(),
    workspaceId: wsCol(),
    documentId: uuid('document_id').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    lines: jsonb('lines').$type<Record<string, unknown>[]>().notNull().default([]),
    amountNet: money('amount_net').notNull().default('0'),
    vatTotal: money('vat_total').notNull().default('0'),
    total: money('total').notNull().default('0'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('document_variants_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'document_variants_document_fk' }).onDelete('cascade'),
    index('document_variants_document_idx').on(t.documentId, t.sortOrder),
  ],
);

/** Шаблоны КП и договоров (как справочник 1С:УНФ). Назначения — перечень 1С, пока используется только quote */
export const docTemplates = pgTable(
  'doc_templates',
  {
    id: pk(),
    workspaceId: wsCol(),
    name: text('name').notNull(),
    purpose: text('purpose', { enum: ['quote', 'contract', 'contract_order', 'contract_invoice', 'contract_work_order'] }).notNull().default('quote'),
    /** Текст шаблона: простая разметка с параметрами {{…}} (packages/shared/src/print/quote.ts) */
    body: text('body').notNull().default(''),
    /** Источник шаблона: текст body или загруженный .docx (задача 1195) */
    source: text('source', { enum: ['body', 'docx'] }).notNull().default('body'),
    /** Вложение с .docx-шаблоном (source = 'docx') */
    docxAttachmentId: uuid('docx_attachment_id'),
    /** «Используется»: шаблон виден в меню «Печать» */
    isUsed: boolean('is_used').notNull().default(true),
    /** «Доступность»: шаблон видит и печатает только автор */
    onlyAuthor: boolean('only_author').notNull().default(false),
    /** «С картинками» (задача 1192): первая колонка таблицы товаров — картинка товара */
    withImages: boolean('with_images').notNull().default(false),
    authorId: uuid('author_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    archivedAt: archivedAt(),
  },
  t => [
    unique('doc_templates_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.authorId], foreignColumns: [members.workspaceId, members.id], name: 'doc_templates_author_fk' }),
    foreignKey({ columns: [t.workspaceId, t.docxAttachmentId], foreignColumns: [attachments.workspaceId, attachments.id], name: 'doc_templates_docx_attachment_fk' }).onDelete('set null'),
    check('doc_templates_purpose_chk', sql`${t.purpose} in ('quote','contract','contract_order','contract_invoice','contract_work_order')`),
    check('doc_templates_source_chk', sql`${t.source} in ('body','docx')`),
    index('doc_templates_ws_purpose_idx').on(t.workspaceId, t.purpose),
    index('doc_templates_docx_attachment_idx').on(t.docxAttachmentId),
  ],
);

/** Выгрузка документов одним архивом (ZIP со счетами периода). Файл лежит в БД (data), как и PDF печатных форм.
    Документы выгрузки перечислены в document_ids — по ним воркер собирает архив (задача billing.export_zip) */
export const documentExports = pgTable(
  'document_exports',
  {
    id: pk(),
    workspaceId: wsCol(),
    /** Имя файла архива (например invoices-2026-10.zip) */
    name: text('name').notNull(),
    contentType: text('content_type').notNull().default('application/zip'),
    status: text('status', { enum: ['pending', 'ready', 'failed'] }).notNull().default('pending'),
    size: integer('size').notNull().default(0),
    data: bytea('data'),
    storageKey: text('storage_key'),
    error: text('error'),
    /** Счета выгрузки (id документов) — из них воркер собирает архив */
    documentIds: jsonb('document_ids').$type<string[]>().notNull().default([]),
    requestedBy: uuid('requested_by'),
    createdAt: createdAt(),
    finishedAt: ts('finished_at'),
  },
  t => [
    check('document_exports_status_chk', sql`${t.status} in ('pending','ready','failed')`),
    index('document_exports_ws_idx').on(t.workspaceId, t.createdAt),
  ],
);

/** Распределение цены и себестоимости строки комплекта по составляющим (снимок при проведении документа) */
export const documentLineKitItems = pgTable(
  'document_line_kit_items',
  {
    id: pk(),
    workspaceId: wsCol(),
    documentId: uuid('document_id').notNull(),
    documentLineId: uuid('document_line_id').notNull(),
    componentProductId: uuid('component_product_id').notNull(),
    qtyPerKit: numeric('qty_per_kit', { precision: 18, scale: 3 }).notNull(),
    qty: numeric('qty', { precision: 18, scale: 3 }).notNull(),
    priceShare: numeric('price_share', { precision: 18, scale: 4 }),
    unitPrice: money('unit_price').notNull().default('0'),
    net: money('net').notNull().default('0'),
    vatAmount: money('vat_amount').notNull().default('0'),
    total: money('total').notNull().default('0'),
    unitCost: numeric('unit_cost', { precision: 18, scale: 4 }).notNull().default('0'),
    cogs: money('cogs').notNull().default('0'),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: createdAt(),
  },
  t => [
    unique('document_line_kit_items_ws_id_uq').on(t.workspaceId, t.id),
    unique('document_line_kit_items_line_comp_uq').on(t.workspaceId, t.documentLineId, t.componentProductId),
    foreignKey({ columns: [t.workspaceId, t.documentId], foreignColumns: [documents.workspaceId, documents.id], name: 'document_line_kit_items_document_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.documentLineId], foreignColumns: [documentLines.workspaceId, documentLines.id], name: 'document_line_kit_items_line_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.componentProductId], foreignColumns: [products.workspaceId, products.id], name: 'document_line_kit_items_component_fk' }),
    check('document_line_kit_items_qty_chk', sql`${t.qtyPerKit} > 0 and ${t.qty} > 0`),
    index('document_line_kit_items_doc_idx').on(t.workspaceId, t.documentId),
    index('document_line_kit_items_line_idx').on(t.workspaceId, t.documentLineId, t.sortOrder),
  ],
);
