/* Локализованные данные архитектурной диаграммы связей модулей FutureERP (ru / en / es). */
import type { Locale } from '../i18n';

export type ArchLayer = 'top' | 'core' | 'bottom';

export interface ArchNode {
  id: string;
  layer: ArchLayer;
  title: string;
  sub: string;
  href?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  accent: string;
  sends: string;
  receives: string;
}

export interface ArchEdge {
  id: string;
  from: string;
  to: string;
  label?: string;
  d: string;
  lx?: number;
  ly?: number;
  bidirectional?: boolean;
}

export interface ArchCopy {
  label: string;
  title: string;
  lead: string;
  hint: string;
  layerTop: string;
  layerCore: string;
  layerBottom: string;
  busLabel: string;
  sendsLabel: string;
  receivesLabel: string;
  resetLabel: string;
  nodes: ArchNode[];
  edges: ArchEdge[];
}

/* Выверенная геометрия SVG: viewBox 0 0 1120 676
   Слой 1 (y=48..128):    3 блока (x=32, 392, 752; w=336, h=80; центры 200, 560, 920)
   Коридор 1 (y=140..194): горизонтальная шина y=166
   Слой 2 (y=266..382):   4 блока (x=32, 310, 588, 866; w=240, h=116; центры 152, 430, 708, 986; зазоры 38px)
   Верхняя дуга ядра: y=240, нижняя дуга ядра: y=412
   Единая шина данных: y=454..486 (центр y=470, рисуется поверх линий)
   Слой 3 (y=546..648):   4 блока (x=32, 310, 588, 866; w=240, h=102; центры 152, 430, 708, 986) */

const EDGES_BASE: Omit<ArchEdge, 'label'>[] = [
  // Горизонтальная цепочка ядра (зазоры 38px)
  { id: 'crm-prod', from: 'crm', to: 'prod', d: 'M 272 324 L 304 324' },
  { id: 'prod-stock', from: 'prod', to: 'stock', d: 'M 550 324 L 582 324' },
  { id: 'stock-fin', from: 'stock', to: 'fin', d: 'M 828 324 L 860 324' },
  // Сквозные дуги ядра
  { id: 'crm-stock', from: 'crm', to: 'stock', d: 'M 152 262 L 152 240 L 708 240 L 708 262', lx: 430, ly: 240, bidirectional: true },
  { id: 'crm-fin', from: 'crm', to: 'fin', d: 'M 152 386 L 152 412 L 986 412 L 986 386', lx: 569, ly: 412, bidirectional: true },
  // Ядро -> Верхний контур (короткие чистые вертикали через коридор y=166)
  { id: 'prod-olap', from: 'prod', to: 'olap', d: 'M 430 262 L 430 166 L 200 166 L 200 132' },
  { id: 'fin-olap', from: 'fin', to: 'olap', d: 'M 986 262 L 986 166 L 200 166 L 200 132' },
  { id: 'stock-branches', from: 'stock', to: 'branches', d: 'M 708 262 L 708 166 L 560 166 L 560 132' },
  { id: 'fin-branches', from: 'fin', to: 'branches', d: 'M 986 262 L 986 166 L 560 166 L 560 132' },
  { id: 'stock-approvals', from: 'stock', to: 'approvals', d: 'M 708 262 L 708 166 L 920 166 L 920 132' },
  { id: 'fin-approvals', from: 'fin', to: 'approvals', d: 'M 986 262 L 986 166 L 920 166 L 920 132' },
  // Нижний контур <-> Ядро через единую шину данных (y=470 скрыта под капсулой шины)
  { id: 'const-crm', from: 'construction', to: 'crm', d: 'M 152 542 L 152 470 L 152 386', bidirectional: true },
  { id: 'const-stock', from: 'construction', to: 'stock', d: 'M 152 542 L 152 470 L 708 470 L 708 386', bidirectional: true },
  { id: 'edo-stock', from: 'edo', to: 'stock', d: 'M 430 542 L 430 470 L 708 470 L 708 386', bidirectional: true },
  { id: 'edo-fin', from: 'edo', to: 'fin', d: 'M 430 542 L 430 470 L 986 470 L 986 386', bidirectional: true },
  { id: 'proj-crm', from: 'projects', to: 'crm', d: 'M 708 542 L 708 470 L 152 470 L 152 386', bidirectional: true },
  { id: 'proj-prod', from: 'projects', to: 'prod', d: 'M 708 542 L 708 470 L 430 470 L 430 386', bidirectional: true },
  { id: 'plat-crm', from: 'platform', to: 'crm', d: 'M 986 542 L 986 470 L 152 470 L 152 386', bidirectional: true },
  { id: 'plat-prod', from: 'platform', to: 'prod', d: 'M 986 542 L 986 470 L 430 470 L 430 386', bidirectional: true },
  { id: 'plat-fin', from: 'platform', to: 'fin', d: 'M 986 542 L 986 470 L 986 386', bidirectional: true },
];

const EDGE_LABELS: Record<Locale, Partial<Record<string, string>>> = {
  ru: {
    'crm-stock': 'Резервы, цены, отгрузки',
    'crm-fin': 'Счета, оплаты, взаиморасчёты',
  },
  en: {
    'crm-stock': 'Reservations, pricing & shipments',
    'crm-fin': 'Invoices, payments & AR/AP',
  },
  es: {
    'crm-stock': 'Reservas, precios y envíos',
    'crm-fin': 'Facturas, pagos y saldos',
  },
};

function edgesFor(locale: Locale): ArchEdge[] {
  const labels = EDGE_LABELS[locale];
  return EDGES_BASE.map(e => ({ ...e, label: labels[e.id] }));
}

export const ARCH_DATA: Record<Locale, ArchCopy> = {
  ru: {
    label: 'Архитектура системы',
    title: 'Единая схема связей всех модулей',
    lead: 'Никаких ручных переносов и разрывов между отделами: каждый документ, выпуск и платёж автоматически обновляет смежные контуры.',
    hint: 'Наведите или нажмите на любой модуль, чтобы увидеть его связи',
    layerTop: 'УПРАВЛЕНИЕ, АНАЛИТИКА И ХОЛДИНГ',
    layerCore: 'СКВОЗНОЙ ОПЕРАЦИОННЫЙ КОНТУР',
    layerBottom: 'ОТРАСЛИ, РЕГУЛЯТОРИКА И ПЛАТФОРМА',
    busLabel: 'Единая шина данных · Общая НСИ, партии, документы и права доступа',
    sendsLabel: 'Передаёт',
    receivesLabel: 'Получает',
    resetLabel: 'Показать все связи',
    nodes: [
      { id: 'olap', layer: 'top', title: 'OLAP-аналитика и P&L', sub: 'Сводные кубы · Маржинальность · ДДС · KPI', x: 32, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Управленческие отчёты, план-факт и дашборды руководству', receives: 'Факт продаж, себестоимость выпусков и ДДС из всех модулей' },
      { id: 'branches', layer: 'top', title: 'Филиалы (ЦФО), ОП и ВГО', sub: 'Раздельный учёт · Intercompany · Консолидация', x: 392, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Консолидированный P&L без ВГО и встречные документы между юрлицами', receives: 'Документы, остатки и обороты всех филиалов и организаций' },
      { id: 'approvals', layer: 'top', title: 'Согласования и казначейство', sub: 'Заявки на оплату · Маршруты · Календарь', x: 752, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Утверждённые лимиты и разрешения на оплату и закупку', receives: 'Заказы поставщикам, заявки на расходы и статусы оплат' },

      { id: 'crm', layer: 'core', title: 'CRM и продажи', sub: 'Лиды · Сделки · Телефония\nЗаказы · Прайсы · Сметы', href: '/modules/crm/', x: 32, y: 266, w: 240, h: 116, accent: '#4a56e2', sends: 'Заказы в производство, резервы на склад, счета в финансы', receives: 'Актуальные остатки, цены, сроки выпуска и статусы оплат' },
      { id: 'prod', layer: 'core', title: 'Производство и PLM', sub: 'BOM и ECN · MRP I/II · APS\nЦех · ОТК · Сдельные наряды', href: '/modules/production/', x: 310, y: 266, w: 240, h: 116, accent: '#0284c7', sends: 'Потребности MRP в закупки, выпуск продукции, наряды в ЗП', receives: 'Заказы клиентов, чертежи ревизий и остатки сырья со склада' },
      { id: 'stock', layer: 'core', title: 'Склад, закупки и WMS', sub: 'Партии · FEFO · Ячейки\nЗакупки · Прайсы · Логистика', href: '/modules/warehouse/', x: 588, y: 266, w: 240, h: 116, accent: '#0d9488', sends: 'Списание материалов, отгрузки, себестоимость FIFO/средняя', receives: 'Резервы из CRM, дефицит MRP, входящие УПД и коды ЧЗ' },
      { id: 'fin', layer: 'core', title: 'Финансы и зарплата', sub: 'Банк-клиент · Расчёты\nЗарплата · Закрытие месяца', href: '/modules/finance/', x: 866, y: 266, w: 240, h: 116, accent: '#d97706', sends: 'Факт оплат, сверки, P&L, ДДС и выгрузка в 1С:Бухгалтерию', receives: 'Счета, поступления, отгрузки, сделки и начисления нарядов' },

      { id: 'construction', layer: 'bottom', title: 'Строительство и сервис', sub: 'Объекты · Сметы · ЛЗК\nКС-2/КС-3 · Заказ-наряды', href: '/modules/construction/', x: 32, y: 546, w: 240, h: 102, accent: '#ea580c', sends: 'Потребности по сметам на склад и акты выполненных работ', receives: 'Сметы из CRM, списание материалов на объекты и оплаты' },
      { id: 'edo', layer: 'bottom', title: 'ЭДО, ЧЗ и 1С:БП', sub: 'Диадок/СБИС · УПД 5.03\nЧестный ЗНАК · 1С обмен', href: '/modules/edo/', x: 310, y: 546, w: 240, h: 102, accent: '#16a34a', sends: 'Входящие УПД в приход, коды DataMatrix, обмен с 1С:БП', receives: 'Отгрузки, выпуски, счета-фактуры и платёжные поручения' },
      { id: 'projects', layer: 'bottom', title: 'Проекты, задачи и БЗ', sub: 'Гант · Канбан · Доски\nБаза знаний · Чаты', href: '/modules/tasks/', x: 588, y: 546, w: 240, h: 102, accent: '#2563eb', sends: 'Трудозатраты, сроки этапов и регламенты для сотрудников', receives: 'Автозадачи из сделок, заказов на производство и согласований' },
      { id: 'platform', layer: 'bottom', title: 'Конструктор, Flows и ИИ', sub: 'Свои объекты и поля\nСценарии · ИИ-агенты', href: '/modules/automations/', x: 866, y: 546, w: 240, h: 102, accent: '#9333ea', sends: 'Автоматические триггеры, вебхуки, кастомные реестры и ответы ИИ', receives: 'События и данные любого модуля через единое API и шину' },
    ],
    edges: edgesFor('ru'),
  },
  en: {
    label: 'System Architecture',
    title: 'One Connected Map of All Modules',
    lead: 'Zero manual re-entry between departments: every order, production release, and payment automatically updates adjacent contours.',
    hint: 'Hover or click any module to inspect its data flows',
    layerTop: 'MANAGEMENT, ANALYTICS & MULTI-ENTITY',
    layerCore: 'END-TO-END OPERATIONAL CORE',
    layerBottom: 'INDUSTRIES, INTEGRATIONS & PLATFORM',
    busLabel: 'Unified Data Bus · Shared Master Data, Batches, Documents & Permissions',
    sendsLabel: 'Outputs',
    receivesLabel: 'Inputs',
    resetLabel: 'Show all links',
    nodes: [
      { id: 'olap', layer: 'top', title: 'OLAP Analytics & P&L', sub: 'Pivot Cubes · Margins · Cash Flow · KPIs', x: 32, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Executive dashboards, P&L, and plan-vs-actual reports', receives: 'Sales actuals, production cost, and cash flows across modules' },
      { id: 'branches', layer: 'top', title: 'Branches & Intercompany', sub: 'Cost Centers · Multi-Entity · Consolidation', x: 392, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Consolidated P&L excluding intercompany turnover', receives: 'Documents, stock, and balances of all branches and entities' },
      { id: 'approvals', layer: 'top', title: 'Approvals & Treasury', sub: 'Payment Requests · Workflows · Cash Calendar', x: 752, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Approved budgets and payment/purchase authorizations', receives: 'Purchase orders, expense requests, and payment statuses' },

      { id: 'crm', layer: 'core', title: 'CRM & Sales', sub: 'Leads · Deals · Telephony\nOrders · Pricing · Estimates', href: '/en/modules/crm/', x: 32, y: 266, w: 240, h: 116, accent: '#4a56e2', sends: 'Production orders, stock reservations, and customer invoices', receives: 'Live stock availability, prices, lead times, and payment status' },
      { id: 'prod', layer: 'core', title: 'Manufacturing & PLM', sub: 'BOM & ECN · MRP I/II · APS\nShop Floor · QC · Piecework', href: '/en/modules/production/', x: 310, y: 266, w: 240, h: 116, accent: '#0284c7', sends: 'MRP shortages to purchasing, finished goods, payroll logs', receives: 'Sales orders, revision drawings, and raw material stock' },
      { id: 'stock', layer: 'core', title: 'Inventory, Purchasing & WMS', sub: 'Batches · FEFO · Bins\nSuppliers · Prices · Logistics', href: '/en/modules/warehouse/', x: 588, y: 266, w: 240, h: 116, accent: '#0d9488', sends: 'Material issues, shipments, and FIFO/average costing', receives: 'CRM reservations, MRP demand, and supplier receipts' },
      { id: 'fin', layer: 'core', title: 'Finance & Payroll', sub: 'Bank Feeds · AR/AP\nPayroll · Month-End Close', href: '/en/modules/finance/', x: 866, y: 266, w: 240, h: 116, accent: '#d97706', sends: 'Payment statuses, P&L, cash flow, and accounting sync', receives: 'Invoices, receipts, shipments, and piecework accruals' },

      { id: 'construction', layer: 'bottom', title: 'Construction & Service', sub: 'Sites · Estimates · Acts\nField Work Orders', href: '/en/modules/construction/', x: 32, y: 546, w: 240, h: 102, accent: '#ea580c', sends: 'Site material requests to warehouse and completion acts', receives: 'CRM estimates, material issues, and client payments' },
      { id: 'edo', layer: 'bottom', title: 'E-Invoicing & Sync', sub: 'EDI · Serialization Labels\nAccounting Bridge', href: '/en/modules/edo/', x: 310, y: 546, w: 240, h: 102, accent: '#16a34a', sends: 'Incoming e-invoices to stock and external accounting sync', receives: 'Shipments, production batches, and bank transactions' },
      { id: 'projects', layer: 'bottom', title: 'Projects, Tasks & Wiki', sub: 'Gantt · Kanban · Boards\nKnowledge Base · Chat', href: '/en/modules/tasks/', x: 588, y: 546, w: 240, h: 102, accent: '#2563eb', sends: 'Logged hours, milestones, and SOPs for teams', receives: 'Auto-created tasks from deals, orders, and approvals' },
      { id: 'platform', layer: 'bottom', title: 'Builder, Flows & AI', sub: 'Custom Entities & Fields\nVisual Flows · AI Agents', href: '/en/modules/automations/', x: 866, y: 546, w: 240, h: 102, accent: '#9333ea', sends: 'Automated triggers, webhooks, custom registries, and AI actions', receives: 'Real-time events from every module over the unified bus' },
    ],
    edges: edgesFor('en'),
  },
  es: {
    label: 'Arquitectura del sistema',
    title: 'Mapa conectado de todos los módulos',
    lead: 'Sin traspasos manuales entre áreas: cada pedido, orden de producción o pago actualiza automáticamente los módulos relacionados.',
    hint: 'Pasa el cursor o haz clic en un módulo para ver sus conexiones',
    layerTop: 'DIRECCIÓN, ANALÍTICA Y MULTISUCURSAL',
    layerCore: 'NÚCLEO OPERATIVO INTEGRAL',
    layerBottom: 'SECTORES, INTEGRACIONES Y PLATAFORMA',
    busLabel: 'Bus de datos unificado · Maestros, lotes, documentos y permisos compartidos',
    sendsLabel: 'Envía',
    receivesLabel: 'Recibe',
    resetLabel: 'Mostrar todo',
    nodes: [
      { id: 'olap', layer: 'top', title: 'Analítica OLAP y P&L', sub: 'Cubos dinámicos · Márgenes · Flujo de caja', x: 32, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Informes ejecutivos, P&L y desviaciones plan-real', receives: 'Ventas, costes de producción y flujos de caja de todo el ERP' },
      { id: 'branches', layer: 'top', title: 'Sucursales e Intercompany', sub: 'Centros de coste · Multiempresa · Consolidación', x: 392, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'P&L consolidado sin operaciones intragrupo', receives: 'Documentos, stock y saldos de todas las sucursales' },
      { id: 'approvals', layer: 'top', title: 'Aprobaciones y tesorería', sub: 'Solicitudes de pago · Flujos · Calendario', x: 752, y: 48, w: 336, h: 80, accent: '#7c3aed', sends: 'Presupuestos aprobados y autorizaciones de pago/compra', receives: 'Pedidos a proveedores, gastos y estados de pago' },

      { id: 'crm', layer: 'core', title: 'CRM y ventas', sub: 'Leads · Negocios · Telefonía\nPedidos · Tarifas · Presupuestos', href: '/es/modules/crm/', x: 32, y: 266, w: 240, h: 116, accent: '#4a56e2', sends: 'Órdenes a producción, reservas en almacén y facturas', receives: 'Stock en tiempo real, precios, plazos y pagos' },
      { id: 'prod', layer: 'core', title: 'Producción y PLM', sub: 'BOM y ECN · MRP I/II · APS\nTaller · Calidad · Destajo', href: '/es/modules/production/', x: 310, y: 266, w: 240, h: 116, accent: '#0284c7', sends: 'Necesidades MRP a compras, altas de producto y nómina', receives: 'Pedidos de clientes, planos de revisión y materias primas' },
      { id: 'stock', layer: 'core', title: 'Almacén, compras y WMS', sub: 'Lotes · FEFO · Ubicaciones\nProveedores · Precios · Logística', href: '/es/modules/warehouse/', x: 588, y: 266, w: 240, h: 116, accent: '#0d9488', sends: 'Consumos, envíos y valoración FIFO/coste medio', receives: 'Reservas CRM, demanda MRP y recepciones de compra' },
      { id: 'fin', layer: 'core', title: 'Finanzas y nómina', sub: 'Bancos · Cobros y pagos\nNómina · Cierre mensual', href: '/es/modules/finance/', x: 866, y: 266, w: 240, h: 116, accent: '#d97706', sends: 'Estados de pago, P&L, tesorería y puente contable', receives: 'Facturas, recepciones, envíos y partes de trabajo' },

      { id: 'construction', layer: 'bottom', title: 'Construcción y servicio', sub: 'Obras · Presupuestos\nCertificaciones · Órdenes OT', href: '/es/modules/construction/', x: 32, y: 546, w: 240, h: 102, accent: '#ea580c', sends: 'Solicitudes de material a almacén y certificaciones', receives: 'Presupuestos CRM, entregas en obra y cobros' },
      { id: 'edo', layer: 'bottom', title: 'Facturación y sync', sub: 'EDI · Trazabilidad\nIntegración contable', href: '/es/modules/edo/', x: 310, y: 546, w: 240, h: 102, accent: '#16a34a', sends: 'Facturas entrantes a almacén y sincronización contable', receives: 'Envíos, lotes de producción y movimientos bancarios' },
      { id: 'projects', layer: 'bottom', title: 'Proyectos, tareas y Wiki', sub: 'Gantt · Kanban · Pizarras\nBase de conocimiento · Chat', href: '/es/modules/tasks/', x: 588, y: 546, w: 240, h: 102, accent: '#2563eb', sends: 'Horas imputadas, hitos y procedimientos', receives: 'Tareas automáticas de negocios, pedidos y aprobaciones' },
      { id: 'platform', layer: 'bottom', title: 'Constructor, Flows e IA', sub: 'Entidades y campos propios\nFlujos visuales · Agentes IA', href: '/es/modules/automations/', x: 866, y: 546, w: 240, h: 102, accent: '#9333ea', sends: 'Disparadores, webhooks, registros propios y acciones IA', receives: 'Eventos en tiempo real de todos los módulos' },
    ],
    edges: edgesFor('es'),
  },
};
