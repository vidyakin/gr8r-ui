/* Токены доступа агентов (задача 1285, docs/architecture/agent-tokens.md): какие разделы открывает каждый корневой
   путь TENANT_PATHS при запросе по токену. В отличие от SECTION_OF_API_PATH (должности, только пути одного раздела)
   здесь закрыты и общие пути — интерфейс токеном не пользуется. Каждый корень TENANT_PATHS обязан попасть ровно в один
   из TOKEN_PATH_SECTIONS, TOKEN_OPEN_PATHS или TOKEN_SESSION_ONLY_PATHS (полноту проверяет тест apps/api/test/api-tokens.test.ts). */
import type { PositionSection } from './positions';

/** Корень пути API (`/documents/abc` → `/documents`): по нему ищется соответствие в TOKEN_PATH_SECTIONS и MODULE_OF_PATH */
export const tokenApiRoot = (path: string) => '/' + (path.split('/')[1] ?? '');

/**
 * Корневой путь API → разделы, пересечение которых с sections токена даёт доступ.
 * /documents — документы всех торговых/складских/финансовых/сервисных/производственных разделов.
 */
/** Справочники, которые читают все предметные разделы (контрагенты, номенклатура, склады, организации) */
const REFERENCE_SECTIONS: PositionSection[] = ['catalog', 'crm', 'trade', 'stock', 'services', 'deliveries', 'production', 'finance'];

export const TOKEN_PATH_SECTIONS: Map<string, PositionSection[]> = new Map<string, PositionSection[]>([
  // Задачи, проекты и всё рабочее пространство
  ['/projects', ['projects']],
  ['/statuses', ['projects']],
  ['/tasks', ['projects']],
  ['/comments', ['projects']],
  ['/time-logs', ['projects']],
  ['/saved-views', ['projects']],
  ['/project-templates', ['projects']],
  ['/calendar-events', ['projects']],
  ['/activity', ['projects']],
  ['/whiteboards', ['projects']],
  ['/chats', ['projects']],
  ['/kb', ['projects']],
  // CRM: сделки, лиды, реклама, план продаж
  ['/deals', ['crm']],
  ['/deal-pipelines', ['crm']],
  ['/deal-stages', ['crm']],
  ['/deal-lost-reasons', ['crm']],
  ['/deal-funnel', ['crm']],
  ['/crm-activities', ['crm']],
  ['/leads', ['crm']],
  ['/lead-statuses', ['crm']],
  ['/lead-forms', ['crm']],
  ['/lead-sources', ['crm']],
  ['/ad-campaigns', ['crm']],
  ['/ad-expenses', ['crm']],
  ['/ad-report', ['crm']],
  ['/sales-plan', ['crm']],
  ['/ai-chats', ['crm']],
  ['/cases', ['crm']],
  ['/case-forms', ['crm']],
  ['/case-sla-rules', ['crm']],
  ['/crm', ['crm']],
  // Торговля и склад
  ['/documents', ['trade', 'stock', 'finance', 'services', 'production', 'deliveries']],
  // Согласование по маршрутам (задача 1199): документы и договоры из торговых и финансовых разделов
  ['/approval-routes', ['trade', 'finance']],
  ['/approvals', ['trade', 'finance']],
  ['/approval-tasks', ['trade', 'finance']],
  ['/stock', ['trade', 'stock', 'production']],
  ['/wms', ['trade', 'stock']],
  ['/stock-levels', ['trade', 'stock', 'production', 'catalog']],
  ['/landed-costs', ['trade', 'stock', 'finance']],
  ['/pricing', ['trade']],
  ['/loyalty', ['trade']],
  ['/processing', ['trade']],
  // Заказы давальца (задача 1386): приёмка, партии, резерв, списание и возврат
  ['/inward-subcontract', ['production']],
  ['/processor-reports', ['trade']],
  ['/supplier-orders', ['trade']],
  ['/supplier-portal', ['trade']],
  ['/serials', ['stock', 'services']],
  ['/doc-templates', ['trade']],
  ['/objects', ['trade']],
  ['/tenders', ['trade']],
  ['/supplier-ratings', ['trade']],
  ['/estimates', ['trade']],
  ['/shifts', ['trade']],
  ['/brigades', ['trade']],
  ['/object-acts', ['trade']],
  ['/sub-acts', ['trade']],
  ['/objects-forecast', ['trade']],
  // Добыча: весовые мосты шлют взвешивания по токену агента
  ['/weighings', ['production']],
  // Услуги и заказ-наряды
  ['/work-orders', ['services']],
  ['/work-order-assignments', ['services']],
  ['/work-order-kinds', ['services']],
  ['/document-states', ['services']],
  ['/services', ['services']],
  ['/contracts', ['services']],
  ['/tariff-plans', ['services']],
  ['/billing', ['services']],
  ['/repair-items', ['services']],
  ['/appointments', ['services']],
  // Доставки
  ['/deliveries', ['deliveries']],
  ['/delivery-methods', ['deliveries']],
  // Производство
  ['/work-centers', ['production']],
  ['/manufactured-items', ['production']],
  ['/bom-lines', ['production']],
  ['/production', ['production']],
  ['/production-orders', ['production']],
  ['/production-plans', ['production']],
  ['/order-calculations', ['production']],
  ['/other-costs', ['production']],
  ['/material-allocations', ['production']],
  ['/defect-reasons', ['production']],
  // Финансы и деньги
  ['/payments', ['finance']],
  ['/payment-calendar', ['finance']],
  ['/payment-requests', ['finance']],
  ['/opening-balances', ['finance']],
  ['/bank-import', ['finance']],
  ['/cash-registers', ['finance']],
  ['/cash-flow-items', ['finance']],
  ['/investments', ['finance']],
  ['/payroll', ['finance']],
  ['/bank-connections', ['finance']],
  ['/payment-links', ['finance']],
  // Транспорт
  ['/fleet', ['transport']],
  ['/trips', ['transport']],
  ['/transport-orders', ['transport']],
  // Автоматизации
  ['/flows', ['automations']],
  ['/flow-runs', ['automations']],
  ['/integrations', ['automations']],
  // Журнал событий несёт данные записей всех разделов, секреты — интеграции автоматизаций
  ['/events', ['automations']],
  ['/secrets', ['automations']],
  ['/webhooks', ['automations']],
  // Почта: ящики и письма (отправка из карточек CRM)
  ['/mailboxes', ['crm']],
  ['/emails', ['crm']],
  // Справочники (номенклатура, контрагенты, организации, склады, статьи затрат, должности)
  ['/companies', REFERENCE_SECTIONS],
  ['/contacts', REFERENCE_SECTIONS],
  ['/units', REFERENCE_SECTIONS],
  ['/product-categories', REFERENCE_SECTIONS],
  ['/attribute-defs', REFERENCE_SECTIONS],
  ['/products', REFERENCE_SECTIONS],
  ['/organizations', REFERENCE_SECTIONS],
  ['/bank-accounts', ['catalog']],
  ['/warehouses', REFERENCE_SECTIONS],
  ['/cost-items', ['catalog']],
  ['/positions', ['catalog']],
  ['/departments', ['catalog']],
  ['/product-kinds', REFERENCE_SECTIONS],
]);

/** Пути, доступные любому токену независимо от разделов: участники, уведомления, справочники конструктора, вложения, лицензия */
export const TOKEN_OPEN_PATHS: Set<string> = new Set<string>([
  '/notifications',
  '/members',
  '/teams',
  '/entities',
  '/data',
  '/data-search',
  '/attachments',
  '/license',
]);

/** Пути, доступные только из пользовательской сессии. */
export const TOKEN_SESSION_ONLY_PATHS: ReadonlySet<string> = new Set(['/api-tokens', '/security', '/ai-agent', '/ai-employees', '/ai-adapters', '/ai-model-profiles', '/telephony', '/marking']);

/** Запрос, который проводит, оплачивает или удаляет: токену агента нужен can_post (docs/architecture/mcp.md, «Запись»).
    DELETE — всегда; POST …/post, …/unpost, …/cancel, …/decide (решение по согласованию); создание оплаты (POST /payments, /payments/from-document) */
export function isTokenPostingRequest(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m === 'DELETE') return true;
  if (m !== 'POST') return false;
  const p = path.replace(/\/+$/, '');
  return /\/(post|unpost|cancel|decide)$/.test(p) || p === '/payments' || p === '/payments/from-document';
}
