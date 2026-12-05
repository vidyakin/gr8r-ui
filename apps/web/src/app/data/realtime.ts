/* Realtime: WebSocket /ws воркспейса. Событие журнала (envelope без payload) говорит, какая сущность изменилась;
   соответствующие коллекции кэша помечаются устаревшими и перечитываются (пока в полёте свои запросы — после них, чтобы
   не затереть оптимистичное состояние). Обрыв: переподключение с `?since=<id последнего события>`, сервер досылает пропущенное. */
import * as React from 'react';
import { createInvalidationBatcher } from './invalidate-batch';
import { useQueryClient } from '@tanstack/react-query';
import { readTelephonyEvent, TELEPHONY_EVENT, type TelephonyEvent, type WorkspaceTelephonyEvent } from '../crm/telephony-events';
import { apiFor, ok } from './api';
import { collectionsFor, type Engine } from './engine';

interface EventEnvelope {
  id: string;
  workspaceId: string;
  type: string;
  entity: string;
  recordId: string | null;
  actorId: string | null;
}

export function useRealtime(ws: string, engine: Engine, enabled = true) {
  const qc = useQueryClient();
  React.useEffect(() => {
    if (!enabled) return;
    let closed = false;
    let sock: WebSocket | null = null;
    let retry = 0;
    let since = '';
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    const seen = new Set<string>();

    // Сбросы кэша копятся пакетом: массовая операция шлёт тысячи событий подряд (invalidate-batch.ts)
    const batch = createInvalidationBatcher(qc);

    const onTelephony = (event: TelephonyEvent) => {
      batch.add(['ws', ws, 'telephony']);
      if (event.type === 'telephony.updated') {
        engine.refresh(['crmActivities']);
        batch.add(['ws', ws, 'leads']);
        batch.add(['ws', ws, 'cases']);
      }
      window.dispatchEvent(new CustomEvent<WorkspaceTelephonyEvent>(TELEPHONY_EVENT, { detail: { ...event, workspaceId: ws } }));
    };

    const onEvent = (e: EventEnvelope, telephony: TelephonyEvent | null) => {
      if (seen.has(e.id)) return; // дедупликация: событие может прийти и в реальном времени, и в досылке
      seen.add(e.id);
      if (seen.size > 2000) seen.delete(seen.values().next().value!);
      if (e.id > since) since = e.id;
      if (telephony) onTelephony(telephony);
      if (e.entity === 'telephony_connection' || e.entity === 'telephony_extension') batch.add(['ws', ws, 'telephony']);
      engine.refresh(collectionsFor(e.entity));
      if (e.entity === 'workspace_security') {
        engine.refresh(['members']);
        batch.add(['ws', ws, 'security']);
      }
      // Конструктор сущностей: метаданные и записи пользовательских сущностей живут в отдельных запросах
      if (e.entity === 'entity' || e.entity === 'field') batch.add(['ws', ws, 'meta']);
      if (e.entity === 'position' || e.type.startsWith('member.')) batch.add(['ws', ws]);
      if (e.entity === 'field' || e.entity === 'position' || e.type.startsWith('member.')) {
        engine.refresh(['companies', 'contacts', 'deals', 'tasks', 'projects']);
        for (const key of ['positions', 'meta', 'records', 'record', 'ref-title', 'ref-search', 'leads', 'pipelines', 'docs', 'catalog', 'cases']) {
          batch.add(['ws', ws, key]);
        }
      }
      if (e.entity === 'record') for (const k of ['records', 'record', 'ref-title', 'ref-search']) batch.add(['ws', ws, k]);
      // Каталог и производство: отдельные запросы ['ws', id, 'catalog' | 'production', …]
      if (['unit', 'product_category', 'attribute_def', 'product'].includes(e.entity)) batch.add(['ws', ws, 'catalog']);
      if (['work_center', 'defect_reason', 'manufactured_item', 'bom_line', 'product', 'workspace'].includes(e.entity)) batch.add(['ws', ws, 'production']);
      // Документы, организации, склады, счета, остатки: запросы ['ws', id, 'docs', …]; проведение меняет и среднюю себестоимость в производстве
      if (['document', 'organization', 'warehouse', 'warehouse_bin', 'bank_account', 'product', 'company', 'unit', 'cost_item', 'deal', 'sales_plan_scenario', 'appointment', 'specialist_schedule', 'contact', 'delivery', 'delivery_method', 'delivery_shipment', 'delivery_carrier_reconciliation', 'position', 'product_kind', 'cash_register', 'cash_flow_item', 'price_kind', 'price_list_link', 'discount_rule', 'promo_code', 'loyalty_card', 'loyalty_program', 'counterparty_code', 'product_partner_article'].includes(e.entity)) batch.add(['ws', ws, 'docs']);
      // Адресное хранение WMS (задача 1218) и ордерная схема (задача 1219): зоны, стеллажи, ячейки, ордера, задания, волны и остатки
      if (['wms_zone', 'wms_rack', 'wms_putaway_rule', 'wms_product_class', 'wms_order', 'wms_task', 'wms_wave', 'warehouse_bin', 'warehouse', 'document', 'product'].includes(e.entity)) batch.add(['ws', ws, 'wms']);
      if (e.entity === 'document') batch.add(['ws', ws, 'production']);
      // Заказы давальца (задача 1386): остатки давальца на экране переработки и карточка заказа
      if (e.entity === 'inward_subcontract_order') batch.add(['ws', ws, 'docs']);
      // Материалы и выпуск по операциям (задача 1388): НЗП операции и карточка заказа — ['ws', id, 'production-orders', …]
      if (e.entity === 'production_operation') batch.add(['ws', ws, 'production-orders']);
      // План производства: карточка, потребности, журнал и «Заказы по плану» — ['ws', id, 'production-plans', …]
      if (e.entity === 'production_plan' || e.entity === 'document') batch.add(['ws', ws, 'production-plans']);
      // Сигналы MRP: ['ws', id, 'mrp-signals', …]
      if (e.entity === 'mrp_signal') batch.add(['ws', ws, 'mrp-signals']);
      // Автопарк (задача 1210): события fleet_* (машины, документы, путевые листы, топливо, ТО, ремонты, штрафы), должности водителей;
      // рейсы (задача 1211) — fleet_trip; доставки меняют экран диспетчера
      if (e.entity.startsWith('fleet_') || e.entity === 'position' || e.entity === 'delivery') batch.add(['ws', ws, 'fleet']);
      // Заявки на перевозку и экономика рейса (задача 1223): ['ws', id, 'transport-orders', …]
      if (e.entity.startsWith('transport_') || e.entity.startsWith('fleet_')) {
        batch.add(['ws', ws, 'transport-orders']);
        batch.add(['ws', ws, 'fleet', 'trips', 'analytics']);
      }
      if (e.entity === 'document') batch.add(['ws', ws, 'fleet', 'trips', 'analytics']);
      // Шаблоны проектов: ['ws', id, 'project-templates', …]
      if (e.entity === 'project_template') batch.add(['ws', ws, 'project-templates']);
      // Шаблоны КП: ['ws', id, 'doc-templates', …]
      if (e.entity === 'doc_template') batch.add(['ws', ws, 'doc-templates']);
      // Отчёты услуг лежат под 'docs'; задачи и записи времени меняют план, факт и просрочку (задача 1097)
      if (e.entity === 'task' || e.entity === 'time_log' || e.entity === 'member') batch.add(['ws', ws, 'docs', 'service-reports']);
      // Планирование загрузки: графики, ресурсы, операции и документы меняют план
      if (['work_calendar', 'resource', 'document', 'task'].includes(e.entity)) batch.add(['ws', ws, 'planning']);
      // Прайсы поставщиков: ['ws', id, 'supplier-prices', …]; применение меняет цены товаров (виды цен и карточка товара — под 'docs' и 'catalog')
      if (e.entity.startsWith('supplier_price')) {
        batch.add(['ws', ws, 'supplier-prices']);
        batch.add(['ws', ws, 'docs']);
        batch.add(['ws', ws, 'catalog']);
      }
      // Лиды (задача 1175): запросы ['ws', id, 'leads', …]; конвертация и объединение меняют лиды, контрагентов, контакты, сделки и касания
      if (['lead', 'lead_status', 'lead_form', 'crm_activity', 'company', 'contact', 'deal'].includes(e.entity)) batch.add(['ws', ws, 'leads']);
      if (e.entity === 'ic_sync') batch.add(['ws', ws, 'ic-sync']);
      if (e.entity === 'ic_link') batch.add(['ws', ws, 'ic-links']);
      if (e.entity === 'ic_export') batch.add(['ws', ws, 'ic-export-schedule']);
      // Обращения клиентов (docs/architecture/cases.md): запросы ['ws', id, 'cases', …]; письма, касания, клиенты и заказ-наряды входят в ленту и карточку
      if (['case', 'case_form', 'crm_activity', 'email', 'company', 'contact', 'deal', 'document'].includes(e.entity)) batch.add(['ws', ws, 'cases']);
      // Воронки продаж (задача 1176): ['ws', id, 'pipelines', …] — воронки, этапы, причины, история и отчёт; сделка меняет историю и отчёт
      if (['deal', 'deal_pipeline', 'deal_stage', 'deal_lost_reason'].includes(e.entity)) batch.add(['ws', ws, 'pipelines']);
      // Реклама (задача 1177): ['ws', id, 'ad', …] — справочники, расходы и отчёт по каналам (лиды, клиенты, сделки входят в отчёт)
      if (['lead_source', 'ad_campaign', 'ad_expense', 'lead', 'company', 'deal'].includes(e.entity)) batch.add(['ws', ws, 'ad']);
      if (e.entity === 'lead_source' || e.entity === 'ad_campaign') batch.add(['ws', ws, 'leads']);
      // Автоматизации: flow и журнал запусков
      if (e.entity === 'flow' || e.entity === 'flow_run') batch.add(['ws', ws, 'automations']);
      // Интерактивные доски: список и открытая карточка доски
      if (e.type.startsWith('whiteboard.')) batch.add(['ws', ws, 'whiteboards']);
      // Документы (база знаний и файлы): дерево и статус индексации
      if (e.type.startsWith('ai_employee_artifact.') || e.type.startsWith('ai_employee.') || e.type.startsWith('ai_adapter.') || e.type.startsWith('ai_model_profile.')) batch.add(['ws', ws, 'ai-employees']);
      if (e.type.startsWith('kb.') || e.entity === 'kb_folder' || e.entity === 'kb_item') {
        batch.add(['ws', ws, 'kb']);
        batch.add(['ws', ws, 'ai-employees', 'client-knowledge']);
      }
      if (e.entity === 'department' || e.entity === 'member') batch.add(['ws', ws, 'ai-employees']);
      // Весовая (модуль «Добыча»): журнал взвешиваний
      if (e.type.startsWith('weighing.')) batch.add(['ws', ws, 'weighings']);
      // Встроенные чаты с автопереводом: список чатов и ленты сообщений
      if (e.type.startsWith('chat.')) batch.add(['ws', ws, 'chats']);
      // Должности и виды номенклатуры (задача 1172); смена должностей участника приходит событием member.updated
      if (['position', 'product_kind'].includes(e.entity) || e.type.startsWith('member.')) batch.add(['ws', ws, 'positions']);
      // Подразделения: справочник и состав; смена подразделения участника приходит событием member.updated
      if (e.entity === 'department' || e.type.startsWith('member.')) batch.add(['ws', ws, 'departments']);
      // Согласование по маршрутам (задача 1199): процессы, задачи и маршруты; решение меняет документ или договор
      if (e.entity === 'approval' || e.entity === 'approval_route') {
        batch.add(['ws', ws, 'approvals']);
        batch.add(['ws', ws, 'docs']);
        batch.add(['ws', ws, 'billing']);
      }
      // Лицензия (задача 1205): набор модулей изменился — перечитываем всё, что принадлежит воркспейсу (раздел мог появиться или пропасть)
      if (e.entity === 'attachment') batch.add(['ws', ws, 'attachments']);
      if (e.entity === 'supplier_portal_link') batch.add(['ws', ws, 'supplier-portal']);
      if (e.entity === 'license') batch.add(['ws', ws]);
      if (e.type === 'workspace.plm_changed' || e.type === 'workspace.marking_changed') batch.add(['ws', ws, 'license']);
      if (e.entity === 'position' || e.entity === 'product_kind') batch.add(['ws', ws, 'catalog']);
      // Маркировка: настройки, коды, заказы и итог ночной синхронизации — всё живёт в запросах ['ws', id, 'marking', …]
      if (['marking_settings', 'marking_code', 'marking_order', 'marking_sync', 'organization'].includes(e.entity)) batch.add(['ws', ws, 'marking']);
      if (e.entity === 'secret') batch.add(['ws', ws, 'secrets']);
      if (e.entity === 'secret' || e.entity === 'ai_agent') batch.add(['ws', ws, 'ai-agent']);
      // Почта (задача 1092): email.received/email.linked и mailbox.synced, ящики и письма — ['ws', id, 'email', …]; статус письма меняет ленту касаний лида (ключ 'leads')
      if (e.entity === 'mailbox' || e.entity === 'email') batch.add(['ws', ws, 'email']);
      if (e.entity === 'email') batch.add(['ws', ws, 'leads']);
      // Токены доступа для агентов (задача 1285): запросы ['ws', id, 'api-tokens']
      if (e.entity === 'api_token') batch.add(['ws', ws, 'api-tokens']);
      // Объекты объектного учёта (задача 1268): карточка, список и проекты задач
      // Сметы объекта (задача 1269): вкладка «Смета» и каталог объектов
      // Бюджет объекта (задача 1270) считается по проведённым документам и платежам, поэтому любое событие документа
      // перечитывает и объекты (вкладка «Бюджет» и факт по категориям во вкладке «Смета»)
      // Процент выполнения и вехи (задача 1272): меняются от задач (закрытые статусы, веса) и вех объекта
      // Акты объекта (задача 1273): вкладка «Акты» и «Оплачено» у вех меняются от актов и оплат документов
      // Субподряд (задача 1274): акты субподрядчика меняют сводку субподряда и факт бюджета объекта
      // Прогноз прибыли (задача 1275): правки остатка и портфель объектов
      // Сводка о ходе работ по расписанию (задача 1277): настройка расписания и отправка уведомлений
      if (['object', 'object_foreman', 'object_contract', 'object_estimate', 'object_milestone', 'object_act', 'object_sub_act', 'object_forecast', 'object_report', 'document', 'task'].includes(e.entity)) batch.add(['ws', ws, 'objects']);
      // Табель прораба (задача 1271): смены объекта; подтверждение меняет объёмы сметы, бюджет, остатки и наработку техники
      if (e.entity === 'object_shift') {
        batch.add(['ws', ws, 'shifts']);
        batch.add(['ws', ws, 'objects']);
        batch.add(['ws', ws, 'estimates']);
        batch.add(['ws', ws, 'documents']);
        batch.add(['ws', ws, 'fleet']);
      }
      if (e.entity === 'brigade') {
        batch.add(['ws', ws, 'brigades']);
        batch.add(['ws', ws, 'shifts']);
      }
      if (e.entity === 'object_daily_plan') {
        batch.add(['ws', ws, 'daily-plan']);
        batch.add(['ws', ws, 'shifts']);
      }
      // Дополнительные расходы в себестоимость (задача 1385): журнал, карточка и отчёт перечитываются от документов
      // (сам документ расходов — тоже документ, а его основание — поступление или выпуск), контрагентов и статей затрат
      if (['document', 'company', 'cost_item', 'product', 'warehouse'].includes(e.entity)) batch.add(['ws', ws, 'landed-costs']);
      // Рейтинг поставщиков (задача 1276): считается на лету по документам, контрагентам и настройкам воркспейса
      if (['document', 'company', 'workspace'].includes(e.entity)) batch.add(['ws', ws, 'supplier-ratings']);
      // Название воркспейса, моя роль, состав участников
      if (e.entity === 'workspace' || e.type.startsWith('member.')) batch.add(['session']);
    };

    const connect = async () => {
      if (closed) return;
      if (!since) {
        // Точка отсчёта: последнее событие на момент загрузки, всё после него будет доставлено
        try {
          const last = await ok<{ items: { id: string }[] }>(apiFor(ws).events.$get({ query: { sort: '-id', limit: '1' } }));
          since = last.items[0]?.id ?? '';
        } catch {
          /* без точки отсчёта подключаемся как есть */
        }
        if (closed) return;
      }
      const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      sock = new WebSocket(`${proto}//${location.host}/api/ws?workspace=${ws}${since ? `&since=${since}` : ''}`);
      sock.onopen = () => {
        retry = 0;
        pingTimer = setInterval(() => sock?.readyState === WebSocket.OPEN && sock.send('ping'), 25_000);
      };
      sock.onmessage = m => {
        try {
          const msg = JSON.parse(String(m.data)) as { type: string; event?: EventEnvelope };
          const telephony = readTelephonyEvent(msg);
          if (msg.type === 'event' && msg.event) onEvent(msg.event, telephony);
          else if (telephony) onTelephony(telephony);
        } catch {
          /* не наше сообщение */
        }
      };
      sock.onclose = () => {
        clearInterval(pingTimer);
        if (closed) return;
        // После обрыва могли пропасть события и ответы — на всякий случай перечитываем всё
        engine.refresh(collectionsFor('*'));
        for (const key of ['telephony', 'leads', 'cases']) batch.add(['ws', ws, key]);
        retryTimer = setTimeout(connect, Math.min(1000 * 2 ** retry++, 15_000));
      };
    };
    void connect();

    return () => {
      closed = true;
      batch.dispose();
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      sock?.close();
    };
  }, [ws, engine, qc, enabled]);
}
