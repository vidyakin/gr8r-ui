/* Манифест автоскриншотов пользовательской документации (docs/user/img/<key>.png) и переиспользования на лендинге. */

export interface ShotStep {
  /** Селектор элемента для клика после загрузки страницы */
  click: string;
  /** Селектор, который должен стать видимым после клика */
  waitFor: string;
}

export interface ShotSpec {
  /** Ключ раздела и действия: docs/user/img/<key>.png */
  key: string;
  /** Маршрут внутри apps/web (хеш-роутинг, например /#/crm/leads) */
  route: string;
  /** Селектор готовности экрана (до действий) */
  ready: string;
  /** Необязательные действия на странице (переключение вкладки, вида, открытие записи) */
  steps?: ShotStep[];
  /** Дополнительная пауза после исчезновения скелетонов, мс */
  settleMs?: number;
  /** Статья docs/user/..., к которой относится скриншот */
  article: string;
  /** Кадр на лендинге (apps/landing/public/modules/<module>/<file>), обновляется по флагу --landing */
  landing?: {
    module: string;
    file: string;
  };
  /** Описание экрана для отчёта */
  description: string;
}

export const DOCS_SHOTS: ShotSpec[] = [
  {
    key: 'home-overview',
    route: '/#/overview',
    ready: '.page .panel',
    article: 'docs/user/general/home.md',
    description: 'Обзор воркспейса: прогресс проектов, вехи и загрузка команды',
  },
  {
    key: 'tasks-board',
    route: '/#/tasks',
    ready: '.seg button[aria-label="Доска"]',
    steps: [{ click: '.seg button[aria-label="Доска"]', waitFor: '.board .bcol' }],
    article: 'docs/user/general/tasks.md',
    landing: { module: 'tasks', file: '1.jpg' },
    description: 'Задачи в виде канбан-доски по статусам',
  },
  {
    key: 'crm-leads',
    route: '/#/crm/leads',
    ready: '.seg button >> nth=1',
    steps: [{ click: '.seg button >> nth=1', waitFor: 'table.tbl tbody tr' }],
    article: 'docs/user/crm/leads.md',
    landing: { module: 'crm', file: '1.jpg' },
    description: 'Список лидов CRM со статусами, источниками и ответственными',
  },
  {
    key: 'crm-deals-kanban',
    route: '/#/crm/deals',
    ready: '.board .bcol',
    article: 'docs/user/crm/deals.md',
    landing: { module: 'crm', file: '2.jpg' },
    description: 'Воронка сделок CRM в виде канбан-доски',
  },
  {
    key: 'crm-companies',
    route: '/#/crm/companies',
    ready: 'table.tbl tbody tr',
    article: 'docs/user/crm/companies.md',
    description: 'Список контрагентов и компаний в CRM',
  },
  {
    key: 'sales-orders',
    route: '/#/sales?type=customer_order',
    ready: 'table.tbl tbody tr',
    article: 'docs/user/trade/sales.md',
    landing: { module: 'sales', file: '1.jpg' },
    description: 'Журнал заказов покупателей в продажах',
  },
  {
    key: 'sales-stock-balances',
    route: '/#/inventory',
    ready: 'table tbody tr',
    article: 'docs/user/trade/inventory.md',
    landing: { module: 'sales', file: '2.jpg' },
    description: 'Остатки склада: в наличии, резерв и доступно',
  },
  {
    key: 'production-items',
    route: '/#/production',
    ready: 'table.tbl tbody tr',
    article: 'docs/user/production/items-bom.md',
    landing: { module: 'production', file: '1.jpg' },
    description: 'Продукция и изделия со спецификациями (BOM)',
  },
  {
    key: 'production-workplace',
    route: '/#/production/workbench',
    ready: '.page .ph',
    article: 'docs/user/production/workbench.md',
    landing: { module: 'production', file: '3.jpg' },
    description: 'Рабочее место «Выпуск продукции»',
  },
  {
    key: 'services-work-orders',
    route: '/#/work-orders',
    ready: 'table.tbl tbody tr',
    article: 'docs/user/services/work-orders.md',
    landing: { module: 'services', file: '4.jpg' },
    description: 'Журнал заказ-нарядов на услуги и ремонт',
  },
  {
    key: 'finance-payments',
    route: '/#/money',
    ready: 'table.dtbl tbody tr',
    article: 'docs/user/finance/payments.md',
    landing: { module: 'sales', file: '3.jpg' },
    description: 'Журнал оплат: приходы, расходы и остатки касс и счетов',
  },
  {
    key: 'payroll-runs',
    route: '/#/payroll',
    ready: 'table tbody tr a',
    steps: [{ click: 'table tbody tr a >> nth=0', waitFor: '.doc-lines table tbody tr' }],
    article: 'docs/user/finance/payroll.md',
    landing: { module: 'payroll', file: '2.jpg' },
    description: 'Документ «Начисление зарплаты» с расчётом по сотрудникам',
  },
  {
    key: 'transport-dispatch',
    route: '/#/trips/dispatch',
    ready: '.page .ph',
    settleMs: 500,
    article: 'docs/user/transport/dispatch.md',
    landing: { module: 'logistics', file: '3.jpg' },
    description: 'Экран диспетчера рейсов и доставок',
  },
  {
    key: 'automations-editor',
    route: '/#/automations',
    ready: 'table.tbl tbody tr td:first-child',
    steps: [{ click: 'table.tbl tbody tr:first-child td:first-child', waitFor: '.react-flow__node' }],
    settleMs: 400,
    article: 'docs/user/automations/automations.md',
    landing: { module: 'automations', file: '1.jpg' },
    description: 'Редактор правила автоматизации на холсте',
  },
  {
    key: 'documents-archive',
    route: '/#/documents',
    ready: 'header nav',
    article: 'docs/user/general/documents.md',
    landing: { module: 'docs', file: '7.jpg' },
    description: 'Раздел «Документы»: папки, заметки и файлы',
  },
  {
    key: 'whiteboards-list',
    route: '/#/whiteboards',
    ready: '.pgrid',
    article: 'docs/user/general/whiteboards.md',
    landing: { module: 'tasks', file: '4.jpg' },
    description: 'Список интерактивных досок и быстрые шаблоны',
  },
];
