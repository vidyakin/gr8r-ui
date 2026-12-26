/* Единый список разделов: из него строятся навигация, хлебные крошки и заголовок вкладки. */
import {
  Activity,
  Filter,
  FileStack,
  Megaphone,
  Archive,
  BadgeRussianRuble,
  Newspaper,
  ScrollText,
  Tags,
  Percent,
  Ticket,
  Gift,
  FilePenLine,
  FileSpreadsheet,
  UserRoundCog,
  ArrowLeftRight,
  Bell,
  Building2,
  Gavel,
  Calendar,
  CalendarClock,
  ChartGantt,
  ClipboardList,
  ChartNoAxesCombined,
  CircleCheck,
  Component,
  FolderKanban,
  Handshake,
  House,
  Inbox,
  Mail,
  Layers,
  Sparkles,
  Hammer,
  LayoutDashboard,
  ListChecks,
  PhoneCall,
  Play,
  Search,
  Settings,
  Star,
  Users,
  ContactRound,
  Factory,
  Package,
  PackageSearch,
  Wrench,
  ShieldAlert,
  Workflow,
  Boxes,
  PackageCheck,
  Truck,
  ReceiptText,
  Split,
  ShoppingCart,
  CalendarRange,
  CalendarCheck,
  FileSignature,
  Stamp,
  Store,
  BriefcaseBusiness,
  Landmark,
  Banknote,
  Container,
  FileCheck2,
  FileUp,
  Wallet,
  ArrowDownUp,
  HandCoins,
  CreditCard,
  Vault,
  TrendingUp,
  Scale,
  ScanBarcode,
  Target,
  Car,
  Fuel,
  UserRound,
  FileClock,
  Route,
  Waypoints,
  type LucideIcon,
  UserPlus,
  LifeBuoy,
  Bot,
  Hourglass,
  PenTool,
  MessageSquare,
  BookOpen,
  Warehouse,
} from 'lucide-react';
import type { PositionSection } from '@erp/shared';
import { hasKey, t, type TKey } from '@/i18n';

export interface Section {
  path: string;
  name: string;
  icon: LucideIcon;
}

export const SECTIONS = {
  home: { path: '/', name: 'Home', icon: House },
  inbox: { path: '/inbox', name: 'Inbox', icon: Inbox },
  email: { path: '/email', name: 'Mail', icon: Mail },
  mytasks: { path: '/my-tasks', name: 'My Tasks', icon: CircleCheck },
  favorites: { path: '/favorites', name: 'Favorites', icon: Star },
  notifications: { path: '/notifications', name: 'Notifications', icon: Bell },
  overview: { path: '/overview', name: 'Overview', icon: LayoutDashboard },
  projects: { path: '/projects', name: 'Projects', icon: FolderKanban },
  tasks: { path: '/tasks', name: 'Tasks', icon: ListChecks },
  whiteboards: { path: '/whiteboards', name: 'Whiteboards', icon: PenTool },
  ai_employees: { path: '/ai-employees', name: 'AI employees', icon: Sparkles },
  analytics: { path: '/analytics', name: 'Analytics', icon: ChartNoAxesCombined },
  documents: { path: '/documents', name: 'Documents', icon: BookOpen },
  chats: { path: '/chats', name: 'Chats', icon: MessageSquare },
  calendar: { path: '/calendar', name: 'Calendar', icon: Calendar },
  timeline: { path: '/timeline', name: 'Timeline', icon: ChartGantt },
  members: { path: '/members', name: 'Members', icon: Users },
  activity: { path: '/activity', name: 'Activity', icon: Activity },
  archive: { path: '/archive', name: 'Archive', icon: Archive },
  search: { path: '/search', name: 'Search', icon: Search },
  settings: { path: '/settings', name: 'Settings', icon: Settings },
  upgrade: { path: '/upgrade', name: 'Need more?', icon: Sparkles },
  changelog: { path: '/changelog', name: 'What’s new', icon: Newspaper },
  system: { path: '/design-system', name: 'Design system', icon: Component },
  // Демо-модуль CRM (src/app/crm)
  crm: { path: '/crm', name: 'Dashboard', icon: ChartNoAxesCombined },
  crmLeads: { path: '/crm/leads', name: 'Leads', icon: UserPlus },
  crmCases: { path: '/crm/cases', name: 'Cases', icon: LifeBuoy },
  crmAiChats: { path: '/crm/ai-chats', name: 'AI Chats', icon: Bot },
  crmAds: { path: '/crm/ads', name: 'Advertising', icon: Megaphone },
  crmDeals: { path: '/crm/deals', name: 'Deals', icon: Handshake },
  crmFunnel: { path: '/crm/funnel', name: 'Sales funnel', icon: Filter },
  crmCompanies: { path: '/crm/companies', name: 'Companies', icon: Building2 },
  crmContacts: { path: '/crm/contacts', name: 'Contacts', icon: ContactRound },
  crmCalls: { path: '/crm/calls', name: 'Calls', icon: PhoneCall },
  crmActivities: { path: '/crm/activities', name: 'Activities', icon: PhoneCall },
  crmSalesPlan: { path: '/crm/sales-plan', name: 'Sales plan', icon: Target },
  crmAppointments: { path: '/crm/appointments', name: 'Appointments', icon: CalendarCheck },
  crmQuoteTemplates: { path: '/crm/quote-templates', name: 'Proposal templates', icon: FileStack },
  // Каталог и производство
  catalog: { path: '/catalog', name: 'Catalog', icon: Package },
  production: { path: '/production', name: 'Production', icon: Factory },
  marking: { path: '/marking', name: 'Product marking', icon: ScanBarcode },
  markingCodes: { path: '/marking/codes', name: 'Marking codes', icon: ScanBarcode },
  markingScanQueue: { path: '/marking/scan', name: 'Scan queue', icon: ScanBarcode },
  edo: { path: '/edo', name: 'EDO', icon: FileStack },
  plm: { path: '/plm', name: 'PLM', icon: FileStack },
  suppliers: { path: '/production/suppliers', name: 'Suppliers', icon: Building2 },
  productionOrders: { path: '/production/orders', name: 'Production orders', icon: ClipboardList },
  inwardSubcontract: { path: '/production/inward-subcontract', name: 'Inward subcontracting', icon: PackageSearch },
  productionWorkbench: { path: '/production/workbench', name: 'Production release', icon: Play },
  productionNeeds: { path: '/production/needs', name: 'Needs', icon: PackageSearch },
  productionPlans: { path: '/production/plans', name: 'Production plans', icon: CalendarRange },
  productionScheduleCalc: { path: '/production/schedule-calc', name: 'Schedule calculator', icon: CalendarClock },
  productionPlanOrders: { path: '/production/plan-orders', name: 'Orders by plan', icon: ClipboardList },
  productionStages: { path: '/production/stages', name: 'Production stages', icon: Layers },
  productionPiecework: { path: '/production/piecework', name: 'Piecework', icon: Hammer },
  productionPlanner: { path: '/production/planner', name: 'Resource planner', icon: CalendarRange },
  productionResources: { path: '/production/resources', name: 'Resources', icon: Hammer },
  productionMachinery: { path: '/production/machinery', name: 'Special machinery', icon: Truck },
  productionClosing: { path: '/production/closing', name: 'Month closing', icon: CalendarCheck },
  productionWip: { path: '/production/wip', name: 'Work in progress', icon: Layers },
  productionReports: { path: '/production/reports', name: 'Reports', icon: ChartNoAxesCombined },
  otherCosts: { path: '/other-costs', name: 'Other costs', icon: ReceiptText },
  materialAllocation: { path: '/material-allocations', name: 'Material allocation', icon: Split },
  workCenters: { path: '/work-centers', name: 'Work centers', icon: Wrench },
  defectReasons: { path: '/production/defect-reasons', name: 'Defect reasons', icon: ShieldAlert },
  // Автоматизации
  automations: { path: '/automations', name: 'Automations', icon: Workflow },
  // Документы продаж и закупок, склад
  sales: { path: '/sales', name: 'Sales', icon: ReceiptText },
  workOrders: { path: '/work-orders', name: 'Work orders', icon: ClipboardList },
  servicesTimesheet: { path: '/services/timesheet', name: 'Timesheet', icon: CalendarClock },
  servicesPlanner: { path: '/services/planner', name: 'Service planner', icon: CalendarRange },
  servicesReports: { path: '/services/reports', name: 'Service reports', icon: ChartNoAxesCombined },
  purchases: { path: '/purchases', name: 'Purchases', icon: ShoppingCart },
  supplierRatings: { path: '/supplier-ratings', name: 'Supplier ratings', icon: Star },
  stockDocs: { path: '/stock-docs', name: 'Stock documents', icon: ArrowLeftRight },
  processingDocs: { path: '/processing-docs', name: 'Documents of processing', icon: PackageSearch },
  inventory: { path: '/inventory', name: 'Inventory', icon: Boxes },
  inUse: { path: '/stock/in-use', name: 'In use', icon: PackageCheck },
  serials: { path: '/serials', name: 'Serial numbers', icon: ScanBarcode },
  batches: { path: '/batches', name: 'Batches', icon: Package },
  stockAging: { path: '/stock/aging', name: 'Stock aging', icon: Hourglass },
  wms: { path: '/wms', name: 'Address storage (WMS)', icon: Warehouse },
  landedCosts: { path: '/landed-costs', name: 'Additional costs', icon: Container },
  salesProfit: { path: '/sales/profit', name: 'Sales P&L & ABC', icon: TrendingUp },
  repairItems: { path: '/repair-items', name: 'Items in repair', icon: Wrench },
  deliveries: { path: '/deliveries', name: 'Deliveries', icon: Truck },
  myDeliveries: { path: '/deliveries/mine', name: 'My deliveries', icon: PackageCheck },
  // Транспорт: автопарк
  fleet: { path: '/fleet', name: 'Fleet', icon: Truck },
  fleetVehicles: { path: '/fleet/vehicles', name: 'Vehicles', icon: Car },
  fleetDrivers: { path: '/fleet/drivers', name: 'Drivers', icon: UserRound },
  fleetDocuments: { path: '/fleet/documents', name: 'Fleet documents', icon: FileClock },
  fleetWaybills: { path: '/fleet/waybills', name: 'Waybills', icon: Route },
  fleetFuel: { path: '/fleet/fuel', name: 'Fuel', icon: Fuel },
  fleetService: { path: '/fleet/service', name: 'Service and repairs', icon: Wrench },
  fleetFines: { path: '/fleet/fines', name: 'Fines', icon: ReceiptText },
  weighings: { path: '/weighings', name: 'Weighings', icon: Scale },
  // Транспорт: рейсы и диспетчер (задача 1211)
  trips: { path: '/trips', name: 'Trips', icon: Waypoints },
  driverWorkplace: { path: '/trips/driver', name: 'Driver workplace', icon: UserRound },
  dispatch: { path: '/trips/dispatch', name: 'Dispatcher', icon: CalendarRange },
  // Транспорт: заявки на перевозку и тарифы (задача 1223)
  transportOrders: { path: '/transport-orders', name: 'Transport orders', icon: FileSignature },
  rateSchedules: { path: '/transport-orders/rates', name: 'Rate schedules', icon: ListChecks },
  // Транспорт: аналитика (задача 1216)
  transportAnalytics: { path: '/trips/analytics', name: 'Transport analytics', icon: ChartNoAxesCombined },
  // Договоры и биллинг
  objects: { path: '/objects', name: 'Objects', icon: Building2 },
  tenders: { path: '/tenders', name: 'Tenders', icon: Gavel },
  // Прогноз прибыли по объектам (задача 1275): портфель — только owner/admin, остальным сервер отвечает 403
  objectsForecast: { path: '/objects/forecast', name: 'Profit forecast', icon: ChartNoAxesCombined },
  // Табель прораба (задача 1271): смены бригады на объекте
  shift: { path: '/shifts', name: 'Foreman shift', icon: ScanBarcode },
  brigades: { path: '/brigades', name: 'Brigades', icon: Users },
  devTemplates: { path: '/development/templates', name: 'Finish templates', icon: ListChecks },
  contracts: { path: '/contracts', name: 'Contracts', icon: FileSignature },
  approvals: { path: '/approvals', name: 'Approvals', icon: Stamp },
  tariffPlans: { path: '/tariff-plans', name: 'Tariff plans', icon: ListChecks },
  billing: { path: '/billing', name: 'Billing', icon: ReceiptText },
  // Виды цен и прайс-листы
  priceList: { path: '/pricing', name: 'Price list', icon: ScrollText },
  priceSettings: { path: '/pricing/settings', name: 'Price settings', icon: FilePenLine },
  priceKinds: { path: '/pricing/kinds', name: 'Price kinds', icon: Tags },
  // Автоскидки и карты лояльности (задача 1179); карточка карты — /loyalty/cards/:id, в меню её нет
  discountRules: { path: '/loyalty/rules', name: 'Discount rules', icon: Percent },
  promoCodes: { path: '/loyalty/promo-codes', name: 'Promo codes', icon: Ticket },
  loyaltyCards: { path: '/loyalty/cards', name: 'Loyalty cards', icon: CreditCard },
  loyaltyProgram: { path: '/loyalty/program', name: 'Loyalty program', icon: Gift },
  // Деньги: оплаты, остатки, ДДС, задолженность
  money: { path: '/money', name: 'Payments', icon: Banknote },
  moneyCalendar: { path: '/money/calendar', name: 'Payment calendar', icon: CalendarRange },
  moneyRequests: { path: '/money/requests', name: 'Payment requests', icon: FileCheck2 },
  moneyOpening: { path: '/money/opening', name: 'Opening balances', icon: Scale },
  payroll: { path: '/payroll', name: 'Payroll accruals', icon: BadgeRussianRuble },
  payrollStatements: { path: '/payroll/statements', name: 'Payroll statements', icon: FileSpreadsheet },
  payrollEmployees: { path: '/payroll/employees', name: 'Payroll employees', icon: UserRoundCog },
  payrollReports: { path: '/payroll/reports', name: 'Payroll reports', icon: ChartNoAxesCombined },
  payslip: { path: '/payroll/payslip', name: 'My payslip', icon: ReceiptText },
  moneyBalances: { path: '/money/balances', name: 'Cash balances', icon: Wallet },
  moneyCashFlow: { path: '/money/cash-flow', name: 'Cash flow', icon: ArrowDownUp },
  moneyPnl: { path: '/money/pnl', name: 'P&L', icon: ChartNoAxesCombined },
  moneyBalance: { path: '/money/balance', name: 'Balance sheet', icon: Scale },
  moneyReceivables: { path: '/money/receivables', name: 'Receivables', icon: HandCoins },
  moneyPayables: { path: '/money/payables', name: 'Payables', icon: CreditCard },
  moneyBankImport: { path: '/money/bank-import', name: 'Bank statement', icon: FileUp },
  moneyReferences: { path: '/money/references', name: 'Cash registers and items', icon: Vault },
  // Финансы: инвестпроекты и окупаемость
  investments: { path: '/investments', name: 'Investment projects', icon: TrendingUp },
  investmentsPlanFact: { path: '/investments/plan-fact', name: 'Plan vs actual', icon: Scale },
} satisfies Record<string, Section>;

export type SectionId = keyof typeof SECTIONS;

/* Группы меню, которые в сайдбаре сведены в одну строку, а подпункты показываются во второй панели (layout/SidePanel.tsx).
   label — ключ словаря, если подпись пункта в группе отличается от названия раздела. */
export interface NavGroupItem {
  id: SectionId;
  label?: TKey;
}
export interface NavGroup {
  icon: LucideIcon;
  items: NavGroupItem[];
}

export const NAV_GROUPS = {
  production: {
    icon: Factory,
    items: (
      [
        'production',
        'plm',
        'suppliers',
        'productionWorkbench',
        'productionOrders',
        'inwardSubcontract',
        'productionNeeds',
        'productionPlans',
        'productionScheduleCalc',
        'productionPlanOrders',
        'productionStages',
        'productionPiecework',
        'productionPlanner',
        'productionResources',
        'productionMachinery',
        'productionWip',
        'productionReports',
        'weighings',
        'productionClosing',
        'otherCosts',
        'materialAllocation',
        'workCenters',
        'defectReasons',
      ] as const
    ).map(id => ({ id })),
  },
  trade: {
    icon: Store,
    // расчёт потребностей открывается из закупок и склада — тот же экран, что и в производстве
    items: [{ id: 'sales' }, { id: 'salesProfit' }, { id: 'purchases' }, { id: 'supplierRatings' }, { id: 'stockDocs' }, { id: 'processingDocs' }, { id: 'inventory' }, { id: 'inUse' }, { id: 'serials' }, { id: 'batches' }, { id: 'stockAging' }, { id: 'wms' }, { id: 'landedCosts' }, { id: 'productionNeeds', label: 'nav.stockNeeds' }, { id: 'priceList' }, { id: 'priceSettings' }, { id: 'priceKinds' }, { id: 'discountRules' }, { id: 'promoCodes' }, { id: 'loyaltyCards' }, { id: 'loyaltyProgram' }],
  },
  services: {
    icon: BriefcaseBusiness,
    items: [{ id: 'workOrders' }, { id: 'repairItems' }, { id: 'deliveries' }, { id: 'myDeliveries' }, { id: 'servicesTimesheet' }, { id: 'servicesPlanner' }, { id: 'servicesReports' }, { id: 'contracts' }, { id: 'tariffPlans' }, { id: 'billing' }],
  },
  transport: {
    icon: Truck,
    items: [{ id: 'driverWorkplace' }, { id: 'dispatch' }, { id: 'trips' }, { id: 'transportOrders' }, { id: 'rateSchedules' }, { id: 'transportAnalytics' }, { id: 'fleet' }, { id: 'fleetVehicles' }, { id: 'fleetDrivers' }, { id: 'fleetDocuments' }, { id: 'fleetWaybills' }, { id: 'fleetFuel' }, { id: 'fleetService' }, { id: 'fleetFines' }],
  },
  docflow: {
    icon: Stamp,
    items: [{ id: 'approvals' }],
  },
  finance: {
    icon: Landmark,
    items: [{ id: 'money' }, { id: 'moneyRequests' }, { id: 'moneyCalendar' }, { id: 'moneyBalances' }, { id: 'moneyOpening' }, { id: 'payroll' }, { id: 'payrollStatements' }, { id: 'payrollEmployees' }, { id: 'payrollReports' }, { id: 'payslip' }, { id: 'moneyCashFlow' }, { id: 'moneyPnl' }, { id: 'moneyBalance' }, { id: 'moneyReceivables' }, { id: 'moneyPayables' }, { id: 'moneyBankImport' }, { id: 'moneyReferences' }, { id: 'investments' }, { id: 'investmentsPlanFact' }],
  },
} satisfies Record<string, NavGroup>;

export type NavGroupId = keyof typeof NAV_GROUPS;

const within = (pathname: string, path: string) => pathname === path || pathname.startsWith(path + '/');

/** Группа, к которой относится адрес: по самому длинному совпадению пути пункта.
    prefer — уже показанная группа: если адрес есть и в ней (потребности — и в торговле, и в производстве), она и остаётся. */
export function navGroupOf(pathname: string, prefer?: NavGroupId | null): NavGroupId | null {
  let best: NavGroupId | null = null;
  let len = 0;
  for (const [gid, g] of Object.entries(NAV_GROUPS) as [NavGroupId, NavGroup][]) {
    for (const it of g.items) {
      const path = SECTIONS[it.id].path;
      if (within(pathname, path) && (path.length > len || (path.length === len && gid === prefer))) [best, len] = [gid, path.length];
    }
  }
  return best;
}

/* Раздел меню для должностей (задача 1172): какой набор разделов открывает пункт. Нет в таблице — виден всегда
   (главная, входящие, избранное, уведомления, участники, активность, архив, поиск, настройки). */
const POSITION_SECTION_OF: Partial<Record<SectionId, PositionSection>> = {
  overview: 'projects',
  projects: 'projects',
  tasks: 'projects',
  whiteboards: 'projects',
  documents: 'projects',
  mytasks: 'projects',
  calendar: 'projects',
  timeline: 'projects',
  email: 'crm',
  crm: 'crm',
  crmLeads: 'crm',
  crmCases: 'crm',
  crmAiChats: 'crm',
  crmAds: 'crm',
  crmDeals: 'crm',
  crmFunnel: 'crm',
  crmCompanies: 'crm',
  crmContacts: 'crm',
  crmCalls: 'crm',
  crmActivities: 'crm',
  crmSalesPlan: 'crm',
  crmAppointments: 'crm',
  crmQuoteTemplates: 'crm',
  catalog: 'catalog',
  priceList: 'catalog',
  priceSettings: 'catalog',
  priceKinds: 'catalog',
  discountRules: 'catalog',
  promoCodes: 'catalog',
  loyaltyCards: 'catalog',
  loyaltyProgram: 'catalog',
  production: 'production',
  plm: 'production',
  marking: 'marking',
  markingCodes: 'marking',
  markingScanQueue: 'marking',
  weighings: 'production',
  suppliers: 'production',
  productionOrders: 'production',
  inwardSubcontract: 'production',
  productionWorkbench: 'production',
  productionNeeds: 'production',
  productionPlans: 'production',
  productionScheduleCalc: 'production',
  productionPlanOrders: 'production',
  productionStages: 'production',
  productionPiecework: 'production',
  productionPlanner: 'production',
  productionResources: 'production',
  productionMachinery: 'production',
  productionClosing: 'production',
  productionWip: 'production',
  productionReports: 'production',
  otherCosts: 'production',
  materialAllocation: 'production',
  workCenters: 'production',
  defectReasons: 'production',
  automations: 'automations',
  sales: 'trade',
  salesProfit: 'trade',
  purchases: 'trade',
  supplierRatings: 'trade',
  processingDocs: 'trade',
  stockDocs: 'stock',
  inventory: 'stock',
  inUse: 'stock',
  serials: 'stock',
  batches: 'stock',
  stockAging: 'stock',
  wms: 'stock',
  landedCosts: 'stock',
  workOrders: 'services',
  repairItems: 'services',
  servicesTimesheet: 'services',
  servicesPlanner: 'services',
  servicesReports: 'services',
  contracts: 'services',
  objects: 'trade',
  tenders: 'trade',
  shift: 'trade',
  brigades: 'trade',
  devTemplates: 'trade',
  tariffPlans: 'services',
  billing: 'services',
  deliveries: 'deliveries',
  myDeliveries: 'deliveries',
  transportAnalytics: 'transport',
  money: 'finance',
  moneyCalendar: 'finance',
  moneyRequests: 'finance',
  moneyBalances: 'finance',
  moneyOpening: 'finance',
  payroll: 'finance',
  payrollStatements: 'finance',
  payrollEmployees: 'finance',
  payrollReports: 'finance',
  payslip: 'finance',
  moneyCashFlow: 'finance',
  moneyPnl: 'finance',
  moneyBalance: 'finance',
  moneyReceivables: 'finance',
  moneyPayables: 'finance',
  moneyBankImport: 'finance',
  moneyReferences: 'finance',
  investments: 'finance',
  investmentsPlanFact: 'finance',
};

export const positionSectionOf = (id: SectionId): PositionSection | null => POSITION_SECTION_OF[id] ?? null;

/** Раздел для должностей по адресу: самое длинное совпадение пути пункта (адреса вне меню, например /documents/:id, не ограничиваются) */
export function positionSectionOfPath(pathname: string): PositionSection | null {
  let best: PositionSection | null = null;
  let len = 0;
  for (const [id, sec] of Object.entries(POSITION_SECTION_OF) as [SectionId, PositionSection][]) {
    const path = SECTIONS[id].path;
    if (within(pathname, path) && path.length > len) [best, len] = [sec, path.length];
  }
  return best;
}

/** Вкладки страницы проекта (id — часть адреса /projects/:id/:tab); по умолчанию открывается board */
export const PROJECT_TABS = [
  { id: 'overview', name: 'Overview' },
  { id: 'board', name: 'Board' },
  { id: 'list', name: 'List' },
  { id: 'table', name: 'Table' },
  { id: 'calendar', name: 'Calendar' },
  { id: 'timeline', name: 'Timeline' },
  { id: 'files', name: 'Files' },
  { id: 'activity', name: 'Activity' },
] as const;

/* Названия разделов и вкладок — из словаря (sections.<id>, projectTabs.<id>) на текущем языке.
   Подписи выше остаются английским запасным вариантом: новый раздел без ключа в словаре покажет его */
function localize(items: Iterable<[string, { name: string }]>, ns: 'sections' | 'projectTabs') {
  for (const [id, item] of items) {
    const fallback = item.name;
    const key = `${ns}.${id}`;
    Object.defineProperty(item, 'name', { get: () => (hasKey(key) ? t(key) : fallback), enumerable: true });
  }
}
localize(Object.entries(SECTIONS), 'sections');
localize(PROJECT_TABS.map(tab => [tab.id, tab]), 'projectTabs');
