/* Модули и тарифы платформы (задача 1205, docs/architecture/licensing.md). Каталог модулей живёт в коде, а не в таблице:
   у модуля есть корневые пути API, разделы меню, пункты настроек, типы задач воркера и узлы автоматизаций. Какие модули
   включены у арендатора, решает оператор (тариф + докупленные модули); здесь — только чистые правила без БД. */

export const MODULE_IDS = ['core', 'crm', 'trade', 'wms', 'production', 'marking', 'construction', 'development', 'plm', 'mining', 'services', 'money', 'payroll', 'automations', 'integrations', 'docflow', 'transport', 'ai_employees', 'analytics'] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

/** Модуль, который включён всегда */
export const CORE_MODULE: ModuleId = 'core';

export interface ModuleDef {
  id: ModuleId;
  /** Зависимости: включение модуля тянет за собой и их */
  requires: readonly ModuleId[];
  /** Корневые пути API арендатора (`TENANT_PATHS` в apps/api) */
  paths: readonly string[];
  /** Публичные вебхуки: имя сегмента после `/hooks/` */
  hooks: readonly string[];
  /** Идентификаторы разделов меню (`SECTIONS` в apps/web/src/app/routes.ts) */
  sections: readonly string[];
  /** Идентификаторы разделов настроек (`SET_NAV` в apps/web/src/app/settings/nav.ts) */
  settings: readonly string[];
  /** Типы фоновых задач `jobs.type` */
  jobs: readonly string[];
  /** Типы узлов автоматизаций */
  nodes: readonly string[];
}

const def = (d: Partial<ModuleDef> & { id: ModuleId }): ModuleDef => ({ requires: [], paths: [], hooks: [], sections: [], settings: [], jobs: [], nodes: [], ...d });

export const MODULES: readonly ModuleDef[] = [
  // Общее ядро: задачи, проекты, справочники (контрагенты, номенклатура, организации, склады), конструктор сущностей, настройки
  def({
    id: 'core',
    paths: [
      '/projects', '/statuses', '/tasks', '/comments', '/time-logs', '/notifications', '/members', '/teams', '/saved-views', '/calendar-events', '/attachments', '/activity', '/events',
      '/entities', '/data', '/data-search', '/units', '/product-categories', '/attribute-defs', '/products', '/organizations', '/intercompany', '/bank-accounts', '/warehouses', '/cost-items',
      '/companies', '/contacts', '/positions', '/departments', '/product-kinds', '/secrets', '/ai-agent', '/security', '/license', '/api-tokens', '/webhooks', '/project-templates', '/mailboxes', '/emails', '/whiteboards', '/chats', '/kb',
    ],
    sections: ['home', 'inbox', 'email', 'mytasks', 'favorites', 'notifications', 'overview', 'projects', 'tasks', 'calendar', 'timeline', 'members', 'activity', 'archive', 'search', 'settings', 'upgrade', 'system', 'catalog', 'crmCompanies', 'crmContacts', 'whiteboards', 'chats', 'documents', 'changelog'],
    settings: ['workspace', 'appearance', 'language', 'datetime', 'members', 'teams', 'projects', 'permissions', 'data-model', 'organizations', 'warehouses', 'cost-items', 'positions', 'departments', 'product-kinds', 'project-templates', 'mail', 'integrations'],
    jobs: ['noop', 'index.create', 'index.drop', 'module_request.notify', 'email.send', 'email.sync', 'kb.index_item'],
  }),
  def({
    id: 'crm',
    paths: ['/deals', '/deal-pipelines', '/deal-stages', '/deal-lost-reasons', '/deal-funnel', '/crm-activities', '/crm', '/leads', '/lead-statuses', '/lead-forms', '/cases', '/case-forms', '/case-sla-rules', '/lead-sources', '/ad-campaigns', '/ad-expenses', '/ad-report', '/sales-plan', '/ai-chats', '/telephony'],
    hooks: ['leads', 'telephony'],
    jobs: ['telephony.download_recording', 'telephony.transcribe'],
    sections: ['crm', 'crmLeads', 'crmCases', 'crmAds', 'crmDeals', 'crmFunnel', 'crmCalls', 'crmActivities', 'crmSalesPlan', 'crmAiChats'],
    settings: ['deal-pipelines', 'lost-reasons', 'lead-statuses', 'lead-forms', 'lead-sources', 'cases', 'telephony'],
    nodes: [
      'trigger.lead_created', 'trigger.lead_status_changed', 'trigger.case_created', 'trigger.case_status_changed', 'trigger.case_sla_breached', 'trigger.deal_stage_changed', 'trigger.deal_won', 'trigger.deal_lost', 'trigger.deal_stage_overdue',
      'action.create_lead', 'action.assign_lead', 'action.move_deal',
    ],
  }),
  def({
    id: 'trade',
    paths: ['/documents', '/stock', '/stock-levels', '/landed-costs', '/cost-allocations', '/pricing', '/loyalty', '/processing', '/processor-reports', '/supplier-orders', '/supplier-portal', '/serials', '/doc-templates', '/supplier-ratings', '/edo'],
    hooks: ['prices'],
    sections: ['sales', 'salesProfit', 'purchases', 'stockDocs', 'processingDocs', 'inventory', 'inUse', 'serials', 'batches', 'stockAging', 'landedCosts', 'priceList', 'priceSettings', 'priceKinds', 'discountRules', 'promoCodes', 'loyaltyCards', 'loyaltyProgram', 'crmQuoteTemplates', 'supplierRatings', 'edo'],
    settings: ['edo'],
    jobs: ['document.pdf', 'document.docx', 'settlement.act_pdf'],
    nodes: ['action.send_stock_report'],
  }),
  def({
    id: 'wms',
    requires: ['trade'],
    paths: ['/wms'],
    sections: ['wms'],
  }),
  def({
    id: 'production',
    requires: ['trade'],
    paths: ['/work-centers', '/manufactured-items', '/bom-lines', '/production', '/production-orders', '/production-plans', '/order-calculations', '/other-costs', '/material-allocations', '/defect-reasons', '/inward-subcontract'],
    sections: [
      'production', 'suppliers', 'productionOrders', 'productionWorkbench', 'productionNeeds', 'productionPlans', 'productionScheduleCalc', 'productionPlanOrders', 'productionStages', 'productionPiecework', 'productionPlanner',
      'productionResources', 'productionMachinery', 'productionClosing', 'productionWip', 'productionReports', 'otherCosts', 'materialAllocation', 'workCenters', 'defectReasons', 'inwardSubcontract',
    ],
    settings: ['production'],
    jobs: ['production.close_period'],
    nodes: ['trigger.mrp_signal'],
  }),
  // Строительство и монтаж — подмодуль производства (docs/architecture/construction.md): объекты, сметы, смены, акты, субподряд, прогноз
  def({
    id: 'construction',
    requires: ['production'],
    paths: ['/objects', '/tenders', '/estimates', '/shifts', '/brigades', '/object-acts', '/sub-acts', '/objects-forecast'],
    sections: ['objects', 'objectsForecast', 'shift', 'brigades'],
    jobs: ['object.progress_report', 'estimate.ai_extract'],
  }),
  // Девелопмент и массовый ремонт — подмодуль строительства (docs/plans/2026-12-03-development-mass-renovation.md): иерархия ЖК/корпусов, квартиры, шаблоны отделки, шахматка, дефектовка, ЛЗК
  def({
    id: 'development',
    requires: ['construction'],
    paths: ['/development'],
    sections: ['devTemplates'],
  }),
  def({
    id: 'plm',
    requires: ['production'],
    paths: ['/plm'],
    sections: ['plm'],
    settings: ['plm'],
  }),
  def({
    id: 'marking',
    requires: ['production'],
    paths: ['/marking'],
    sections: ['marking', 'markingOrders', 'markingCodes', 'markingScanQueue', 'markingDocs', 'markingSync'],
    settings: ['marking'],
    jobs: ['marking.poll_order', 'marking.poll_document'],
  }),
  // Добыча — подмодуль производства: взвешивания (весовая), плотность, моточасы
  def({
    id: 'mining',
    requires: ['production'],
    paths: ['/weighings'],
    sections: ['weighings'],
  }),
  def({
    id: 'services',
    requires: ['trade'],
    paths: ['/work-orders', '/work-order-assignments', '/work-order-kinds', '/document-states', '/services', '/contracts', '/tariff-plans', '/billing', '/deliveries', '/delivery-methods', '/appointments', '/repair-items'],
    sections: ['workOrders', 'repairItems', 'servicesTimesheet', 'servicesPlanner', 'servicesReports', 'contracts', 'tariffPlans', 'billing', 'deliveries', 'myDeliveries', 'crmAppointments'],
    settings: ['work-orders', 'delivery-methods'],
    jobs: ['billing.export_zip', 'contract.pdf', 'delivery.notify', 'delivery.carrier_track'],
  }),
  def({
    id: 'money',
    requires: ['trade'],
    paths: ['/payments', '/payment-calendar', '/payment-requests', '/opening-balances', '/bank-import', '/cash-registers', '/cash-flow-items', '/investments'],
    sections: ['money', 'moneyCalendar', 'moneyRequests', 'moneyOpening', 'moneyBalances', 'moneyCashFlow', 'moneyPnl', 'moneyBalance', 'moneyReceivables', 'moneyPayables', 'moneyBankImport', 'moneyReferences', 'investments', 'investmentsPlanFact'],
    nodes: ['trigger.payment_posted', 'trigger.document_paid'],
  }),
  def({
    id: 'payroll',
    requires: ['money'],
    paths: ['/payroll'],
    sections: ['payroll', 'payrollStatements', 'payrollEmployees', 'payrollReports', 'payslip'],
  }),
  def({
    id: 'automations',
    paths: ['/flows', '/flow-runs'],
    sections: ['automations'],
    jobs: ['flow.run'],
    // Общие узлы: триггеры по записям и расписанию, условия, управление потоком и универсальные действия
    nodes: [
      'trigger.record_created', 'trigger.record_updated', 'trigger.field_changed', 'trigger.schedule', 'trigger.manual',
      'logic.condition', 'flow.delay', 'flow.branch',
      'action.update_field', 'action.create_task', 'action.notify', 'action.http_request', 'action.telegram_send', 'action.email_send', 'trigger.email_received', 'action.add_comment',
    ],
  }),
  def({
    id: 'integrations',
    requires: ['money'],
    paths: ['/bank-connections', '/payment-links', '/integrations'],
    hooks: ['yookassa'],
    jobs: ['bank.sync', 'yookassa.payment', '1c.sync'],
  }),
  // Транспорт (сессия 50, docs/architecture/fleet.md): автопарк, рейсы и экран диспетчера (1211); заявки на перевозку, тарифы
  // и экспедирование — задача 1223
  def({
    id: 'transport',
    requires: ['trade'],
    paths: ['/fleet', '/trips', '/transport-orders'],
    sections: ['fleet', 'fleetVehicles', 'fleetDrivers', 'fleetDocuments', 'fleetWaybills', 'fleetFuel', 'fleetService', 'fleetFines', 'trips', 'dispatch', 'driverWorkplace', 'transportOrders', 'rateSchedules', 'transportAnalytics'],
    jobs: ['routing.geocode', 'routing.distribute', 'routing.optimize', 'transport.waybill_pdf'],
    nodes: ['trigger.fleet_document_expiring', 'trigger.trip_status'],
  }),
  def({
    id: 'ai_employees',
    paths: ['/ai-employees', '/ai-adapters', '/ai-model-profiles'],
    sections: ['ai_employees'],
    settings: ['ai-providers'],
    nodes: ['action.ai_employee_run', 'trigger.kb_item_created'],
  }),
  // Документооборот (сессия 48): согласование по маршрутам (задача 1199, docs/architecture/approvals.md); разделы меню, узлы и задачи добавят следующие инкременты
  def({
    id: 'docflow',
    paths: ['/approval-routes', '/approvals', '/approval-tasks'],
    sections: ['approvals'],
    settings: ['approval-routes'],
    nodes: ['trigger.approval_completed', 'trigger.approval_step_overdue', 'action.submit_approval'],
  }),
  // Аналитика (OLAP-конструктор сводных отчётов, docs/plans/2026-12-07-olap-analytics.md)
  def({
    id: 'analytics',
    paths: ['/analytics'],
    sections: ['analytics'],
  }),
];

export const MODULE_BY_ID: Readonly<Record<ModuleId, ModuleDef>> = Object.fromEntries(MODULES.map(m => [m.id, m])) as Record<ModuleId, ModuleDef>;
export const isModuleId = (v: unknown): v is ModuleId => typeof v === 'string' && (MODULE_IDS as readonly string[]).includes(v);

const invert = (pick: (m: ModuleDef) => readonly string[]): Map<string, ModuleId> => {
  const map = new Map<string, ModuleId>();
  for (const m of MODULES)
    for (const k of pick(m)) {
      if (map.has(k)) throw new Error(`"${k}" belongs to two modules: ${map.get(k)} and ${m.id}`);
      map.set(k, m.id);
    }
  return map;
};

export const MODULE_OF_PATH = invert(m => m.paths);
export const MODULE_OF_HOOK = invert(m => m.hooks);
export const MODULE_OF_SECTION = invert(m => m.sections);
export const MODULE_OF_SETTING = invert(m => m.settings);
export const MODULE_OF_JOB = invert(m => m.jobs);
export const MODULE_OF_NODE = invert(m => m.nodes);

/** Модуль корневого пути API (`/deals/abc` → crm); null — путь не принадлежит модулям */
export function moduleOfApiPath(pathname: string): ModuleId | null {
  const root = '/' + (pathname.split('/')[1] ?? '');
  return MODULE_OF_PATH.get(root) ?? null;
}

/** Модуль адреса интерфейса по самому длинному совпадению пути раздела меню; null — адрес вне модулей (виден всегда).
    sectionPaths — id раздела → путь (`SECTIONS` во фронтенде) */
export function moduleOfSectionPath(pathname: string, sectionPaths: Readonly<Record<string, string>>): ModuleId | null {
  let best: ModuleId | null = null;
  let len = 0;
  for (const [id, path] of Object.entries(sectionPaths)) {
    const m = MODULE_OF_SECTION.get(id);
    if (!m) continue;
    if ((pathname === path || pathname.startsWith(path + '/')) && path.length > len) [best, len] = [m, path.length];
  }
  return best === CORE_MODULE ? null : best; // самый длинный путь — раздел ядра (/crm/companies): ограничений нет
}

/** Модули без ядра деревом для экранов оператора: родитель — первая зависимость (кроме ядра), дети сразу под ним.
    depth — уровень вложенности (0 — корневой модуль) */
export function moduleTree(): { id: ModuleId; depth: number }[] {
  const parentOf = (m: ModuleDef) => m.requires.find(r => r !== CORE_MODULE) ?? null;
  const out: { id: ModuleId; depth: number }[] = [];
  const walk = (parent: ModuleId | null, depth: number) => {
    for (const m of MODULES) if (m.id !== CORE_MODULE && parentOf(m) === parent) out.push({ id: m.id, depth }), walk(m.id, depth + 1);
  };
  walk(null, 0);
  return out;
}

/** Набор включённых модулей: ядро + перечисленные + их зависимости. `*` включает всё. Неизвестные идентификаторы игнорируются */
export function resolveModules(raw: Iterable<string>): Set<ModuleId> {
  const out = new Set<ModuleId>([CORE_MODULE]);
  const add = (id: ModuleId) => {
    if (out.has(id) && id !== CORE_MODULE) return;
    out.add(id);
    for (const r of MODULE_BY_ID[id].requires) add(r);
  };
  for (const v of raw) {
    if (v === '*') MODULE_IDS.forEach(add);
    else if (isModuleId(v)) add(v);
  }
  return out;
}

/** Состав лицензии арендатора в сыром виде: так его отдаёт БД (функция `app_workspace_license`) и читает воркер */
export interface LicenseRaw {
  planId: string | null;
  planKey: string | null;
  planName: string | null;
  /** Модули тарифа; тариф с planAllModules включает все */
  planModules: string[];
  planAllModules: boolean;
  /** Настройка воркспейса для тарифа «Полный» */
  plmEnabled?: boolean;
  /** Настройка включения маркировки «Честный ЗНАК» для тарифа «Полный» */
  markingEnabled?: boolean;
  /** Срок тарифа арендатора; null — бессрочно */
  planExpiresAt: string | null;
  /** Тариф выдан как пробный (срок — пробный период) */
  isTrial?: boolean;
  /** Доп. модули со сроками (null — бессрочно) */
  grants: { module: string; expiresAt: string | null }[];
  /** Лимиты тарифа с персональными поверх него (проверит задача 1207; пока только хранятся) */
  limits: Record<string, unknown>;
  /** Лимиты самого тарифа и персональные арендатора по отдельности (limits — итог) */
  planLimits?: Record<string, number>;
  ownLimits?: Record<string, number>;
}

/* Сроки (задача 1206). После окончания срока модуль ещё READONLY_DAYS дней работает «только для чтения», затем выключается.
   Источники модулей — тариф (planExpiresAt) и каждый доп. модуль (expiresAt); модуль включён, пока действует хоть один источник,
   в который он входит (в том числе как зависимость). Ядро не истекает. */
export const READONLY_DAYS = 14;
/** За сколько дней до окончания срока владельцу показывается баннер */
export const EXPIRY_NOTICE_DAYS = 7;
const DAY_MS = 864e5;

export type ModuleAccess = 'active' | 'readonly' | 'off';
export interface ModuleState {
  state: ModuleAccess;
  /** active: когда закончится срок (null — бессрочно); readonly: когда срок закончился; off: последний известный срок или null */
  expiresAt: string | null;
  /** readonly: до какого момента доступно чтение */
  readonlyUntil: string | null;
}

const time = (iso: string) => new Date(iso).getTime();

/** Состояние каждого модуля: действует / только чтение / выключен */
export function moduleStates(l: LicenseRaw | null, now: Date = new Date()): Record<ModuleId, ModuleState> {
  const sources: { modules: Set<ModuleId>; expiresAt: string | null }[] = [];
  if (l) {
    const planModules = resolveModules(l.planAllModules ? ['*'] : l.planModules);
    const plmOff = l.planAllModules && l.plmEnabled !== true;
    if (plmOff) planModules.delete('plm');
    const markingOff = l.planAllModules && l.markingEnabled !== true;
    if (markingOff) planModules.delete('marking');
    sources.push({ modules: planModules, expiresAt: l.planExpiresAt });
    for (const g of l.grants) {
      if (plmOff && g.module === 'plm') continue;
      if (markingOff && g.module === 'marking') continue;
      sources.push({ modules: resolveModules([g.module]), expiresAt: g.expiresAt });
    }
  }
  const t = now.getTime();
  const out = {} as Record<ModuleId, ModuleState>;
  for (const id of MODULE_IDS) {
    if (id === CORE_MODULE) {
      out[id] = { state: 'active', expiresAt: null, readonlyUntil: null };
      continue;
    }
    const mine = sources.filter(s => s.modules.has(id));
    const live = mine.filter(s => !s.expiresAt || time(s.expiresAt) > t);
    if (live.length) {
      const unlimited = live.some(s => !s.expiresAt);
      const last = Math.max(...live.map(s => (s.expiresAt ? time(s.expiresAt) : 0)));
      out[id] = { state: 'active', expiresAt: unlimited ? null : new Date(last).toISOString(), readonlyUntil: null };
      continue;
    }
    const lastEnd = mine.length ? Math.max(...mine.map(s => time(s.expiresAt!))) : null;
    if (lastEnd !== null && t < lastEnd + READONLY_DAYS * DAY_MS)
      out[id] = { state: 'readonly', expiresAt: new Date(lastEnd).toISOString(), readonlyUntil: new Date(lastEnd + READONLY_DAYS * DAY_MS).toISOString() };
    else out[id] = { state: 'off', expiresAt: lastEnd === null ? null : new Date(lastEnd).toISOString(), readonlyUntil: null };
  }
  return out;
}

/** Модули, в которых можно писать: ядро + действующие. Их проверяют воркер, расписания, автоматизации и запись в API */
export function enabledModules(l: LicenseRaw | null, now: Date = new Date()): Set<ModuleId> {
  const s = moduleStates(l, now);
  return new Set(MODULE_IDS.filter(id => s[id].state === 'active'));
}

/** Модули, которые можно читать: действующие и в режиме «только чтение» */
export function readableModules(l: LicenseRaw | null, now: Date = new Date()): Set<ModuleId> {
  const s = moduleStates(l, now);
  return new Set(MODULE_IDS.filter(id => s[id].state !== 'off'));
}

/** Ответ GET /license: видимые модули (действующие и только чтение), их состояния и сведения о тарифе */
export interface LicenseView {
  /** Модули, которые видны в интерфейсе и читаются через API (в том числе «только чтение») */
  modules: ModuleId[];
  states: Record<ModuleId, ModuleState>;
  plan: { key: string | null; name: string | null; expiresAt: string | null; allModules: boolean };
  /** Тариф выдан как пробный */
  isTrial: boolean;
  grants: { module: ModuleId; expiresAt: string | null }[];
}

export function licenseView(l: LicenseRaw | null, now: Date = new Date()): LicenseView {
  const states = moduleStates(l, now);
  return {
    modules: MODULE_IDS.filter(id => states[id].state !== 'off'),
    states,
    plan: { key: l?.planKey ?? null, name: l?.planName ?? null, expiresAt: l?.planExpiresAt ?? null, allModules: l?.planAllModules ?? false },
    isTrial: l?.isTrial ?? false,
    grants: (l?.grants ?? []).filter((g): g is { module: ModuleId; expiresAt: string | null } => isModuleId(g.module)),
  };
}

/** Что показать владельцу/админу баннером: скорое окончание срока и режим «только чтение» */
export interface LicenseNotice {
  kind: 'expiring' | 'readonly';
  modules: ModuleId[];
  /** expiring: момент окончания; readonly: до какого момента доступно чтение */
  until: string;
  /** Окончание касается пробного периода */
  trial: boolean;
}

export function licenseNotices(v: LicenseView, now: Date = new Date()): LicenseNotice[] {
  const t = now.getTime();
  const out: LicenseNotice[] = [];
  const ro = MODULE_IDS.filter(id => v.states[id].state === 'readonly');
  if (ro.length) out.push({ kind: 'readonly', modules: ro, until: new Date(Math.min(...ro.map(id => time(v.states[id].readonlyUntil!)))).toISOString(), trial: v.isTrial });
  const soon = MODULE_IDS.filter(id => {
    const s = v.states[id];
    return s.state === 'active' && s.expiresAt && time(s.expiresAt) - t <= EXPIRY_NOTICE_DAYS * DAY_MS;
  });
  if (soon.length) out.push({ kind: 'expiring', modules: soon, until: new Date(Math.min(...soon.map(id => time(v.states[id].expiresAt!)))).toISOString(), trial: v.isTrial });
  return out;
}

/** Запись журнала изменений лицензии (задача 1209). old/new — значения до и после (null — не было / убрали) */
export interface LicenseLogEntry {
  id: string;
  at: string;
  /** Email оператора на момент изменения; null — система (пробный период при создании арендатора) */
  actorEmail: string | null;
  kind: 'plan' | 'plan_expires' | 'grant_added' | 'grant_removed' | 'grant_expires' | 'limit' | 'trial' | 'trial_started' | 'plan_edit';
  /** Модуль, ключ лимита или поле тарифа */
  subject: string | null;
  /** Название тарифа для plan_edit */
  context: string | null;
  old: unknown;
  new: unknown;
}

/* Лимиты тарифа (задача 1207): ключ в license_plans.limits / workspace_licenses.limits. Нет ключа — без ограничения, 0 — больше нельзя.
   members — пользователи (участники + неотвеченные приглашения), organizations и warehouses — не в архиве, storageMb — объём файлов в МБ */
export const LIMIT_KEYS = ['members', 'organizations', 'warehouses', 'storageMb'] as const;
export type LimitKey = (typeof LIMIT_KEYS)[number];
export const isLimitKey = (v: string): v is LimitKey => (LIMIT_KEYS as readonly string[]).includes(v);
export const MB = 1024 * 1024;

/** Использование лимитов арендатором: счётчики в единицах лимита (объём — в байтах) */
export interface LicenseUsage {
  members: number;
  organizations: number;
  warehouses: number;
  storageBytes: number;
}

/** Использование по ключу лимита в единицах лимита (МБ для storageMb) */
export const usageOf = (u: LicenseUsage, key: LimitKey): number => (key === 'storageMb' ? u.storageBytes / MB : u[key]);

/** Модули, нужные набору узлов автоматизации и выключенные у арендатора (по типам узлов; неизвестный тип считается общим узлом автоматизаций) */
export function disabledModulesOfNodes(nodeTypes: Iterable<string>, enabled: ReadonlySet<ModuleId>): ModuleId[] {
  const out = new Set<ModuleId>();
  for (const t of nodeTypes) {
    const m = MODULE_OF_NODE.get(t) ?? 'automations';
    if (!enabled.has(m)) out.add(m);
  }
  return [...out];
}
