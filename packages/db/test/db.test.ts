import { describe, expect, test } from 'bun:test';
import { sql as dsql } from 'drizzle-orm';
import { createSql, databaseUrl, adminDatabaseUrl, isUuid, uuidv7, withContext } from '../src';
import { seed as demoSeed, seedCrm } from '@erp/shared/demo';
import { DEMO_USER, OTHER_USER, runSeed } from '../src/seed';
import { HISTORY_MONTHS } from '../src/seed-history';

const V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('uuid v7', () => {
  test('code generator: version/variant bits, monotonic order, time-sortable', () => {
    const ids = Array.from({ length: 5000 }, () => uuidv7());
    expect(ids.every(i => V7.test(i))).toBe(true);
    expect([...ids].sort()).toEqual(ids); // монотонны даже внутри одной миллисекунды
    expect(new Set(ids).size).toBe(ids.length);
    const later = uuidv7(Date.now() + 60_000);
    expect(later > ids.at(-1)!).toBe(true);
    // первые 48 бит — время в мс
    const ts = parseInt(ids[0]!.replace(/-/g, '').slice(0, 12), 16);
    expect(Math.abs(ts - Date.now())).toBeLessThan(5000);
  });

  test('isUuid', () => {
    expect(isUuid(uuidv7())).toBe(true);
    expect(isUuid('nope')).toBe(false);
    expect(isUuid(null)).toBe(false);
  });

  test('database function uuid_generate_v7(): version 7, increasing across calls', async () => {
    const admin = createSql(adminDatabaseUrl(), { max: 1 });
    const rows = await admin`select uuid_generate_v7()::text as id from generate_series(1, 200)`;
    const ids = rows.map(r => r.id as string);
    expect(ids.every(i => V7.test(i))).toBe(true);
    const a = (await admin`select uuid_generate_v7()::text as id`)[0]!.id as string;
    await new Promise(r => setTimeout(r, 5));
    const b = (await admin`select uuid_generate_v7()::text as id`)[0]!.id as string;
    expect(b > a).toBe(true);
    await admin.end();
  });
});

describe('seed', () => {
  test('creates the demo workspace with all frontend data and a second isolated tenant', async () => {
    const sql = createSql(databaseUrl(), { max: 4 });
    const admin = createSql(adminDatabaseUrl(), { max: 1 });
    const logs: string[] = [];
    // точные счётчики — без истории прошлых месяцев (её объём зависит от дня месяца; проверяет demo-check.test.ts)
    await runSeed(sql, m => logs.push(m), { history: false });
    await runSeed(sql, m => logs.push(m), { history: false }); // идемпотентно
    expect(logs.filter(l => l.includes('already present'))).toHaveLength(1);

    const count = async (t: string, where = '') => Number((await admin.unsafe(`select count(*)::int as n from ${t} ${where}`))[0]!.n);
    const src = demoSeed();
    const crm = seedCrm();
    const [demo] = await admin`select id from workspaces where slug = 'future-erp'`;
    const w = `where workspace_id = '${demo!.id}'`;
    // + трое рабочих без входа бригады демо-объекта (табель прораба, задача 1271)
    expect(await count('members', w)).toBe(src.members.length + 3);
    expect(await count('projects', w)).toBe(11); // 7 демо + системные проекты модулей (production, services) + проекты двух демо-объектов (1268)
    expect(await count('tasks', w)).toBe(src.tasks.length + 3); // + задача-назначение заказ-наряда, задача операции производства и консультация по договору
    expect(await count('statuses', w)).toBe(5);
    expect(await count('teams', w)).toBe(4);
    expect(await count('comments', w)).toBe(src.comments.length);
    expect(await count('comment_reactions', w)).toBe(4);
    expect(await count('activity', w)).toBe(src.activity.length);
    expect(await count('notifications', w)).toBe(src.notifs.length);
    expect(await count('attachments', w)).toBe(src.files.length);
    expect(await count('time_logs', w)).toBe(src.timeLogs.length + 2); // + время по заказ-наряду и по консультации
    expect(await count('saved_views', w)).toBe(1);
    expect(await count('calendar_events', w)).toBe(6);
    expect(await count('companies', w)).toBe(crm.companies.length + 3); // + ИП из демо документов, физлицо из демо денег и контрагент из сконвертированного лида
    expect(await count('contacts', w)).toBe(crm.contacts.length + 1); // + контакт из сконвертированного лида
    expect(await count('deals', w)).toBe(crm.deals.length + 5); // + сделка из сконвертированного лида и четыре сервисные сделки воронки «Сервис»
    // повторные продажи (задача 1133): срок повтора у двух услуг, дата контакта у двух компаний, план продаж на текущий год
    expect(await count('products', `${w} and repeat_sale_days is not null`)).toBe(2);
    expect(await count('companies', `${w} and next_contact_date is not null`)).toBe(2);
    expect(await count('sales_plan_scenarios', w)).toBe(2);
    expect(await count('documents', `${w} and type = 'sales_plan' and status = 'posted'`)).toBe(1);
    expect(await count('sales_plan_figures', `${w} and extract(year from period_start) = extract(year from current_date)`)).toBe(36);
    expect(await count('crm_activities', w)).toBe(crm.activities.length + 10); // + касания демо-лидов (6), заметка о конвертации и три заметки о переходах сервисных сделок
    // запись на приём (задача 1171): два специалиста с разной длиной слота, услуги массажа, записи недели и один незакрытый день
    expect(await count('specialist_schedules', w)).toBe(2);
    expect(await count('specialist_schedules', `${w} and slot_minutes = 30`)).toBe(1);
    expect(await count('specialist_schedules', `${w} and slot_minutes = 60`)).toBe(1);
    expect(await count('products', `${w} and appointment_minutes is not null`)).toBe(2);
    expect(await count('appointments', `${w} and status = 'came' and day_line_id is null`)).toBe(2);
    expect(await count('appointments', `${w} and status in ('booked','confirmed','no_show','cancelled')`)).toBeGreaterThanOrEqual(4);

    // конструктор сущностей: системные сущности, пользовательские поля задач, «Suppliers» с записями и индексами по filterable-полям
    expect(await count('entities', `${w} and kind = 'system'`)).toBe(8); // + lead и case (обращения клиентов)
    const [sup] = await admin`select id from entities where workspace_id = ${demo!.id} and key = 'suppliers'`;
    expect(await count('records', `where entity_id = '${sup!.id}'`)).toBe(8);
    expect(await count('fields', `where entity_id = '${sup!.id}'`)).toBe(6);
    expect(await count('tasks', `${w} and custom ? 'story_points'`)).toBe(src.tasks.length);
    expect(await count('tasks', `${w} and custom ? 'client'`)).toBeGreaterThan(5);
    const [acmeRow] = await admin`select id from workspaces where slug = 'acme'`;
    const acme = acmeRow;
    // индексы по filterable-полям строит воркер: сид только ставит задачи (DDL у него нет)
    expect(await count('jobs', `where workspace_id = '${demo!.id}' and type = 'index.create' and status = 'queued'`)).toBe(3);

    // каталог и производство
    expect(await count('units', w)).toBeGreaterThanOrEqual(19);
    expect(await count('product_categories', w)).toBe(5);
    expect(await count('products', `${w} and kind = 'goods'`)).toBe(37); // + смартфон с учётом по номерам, стекло, профиль, краска, окно и его вариант, брус, заготовка, обрезок и обрезки дуба (отход); + молочка, крем и их сырьё с упаковкой (1383)
    expect(await count('products', `${w} and kind = 'service'`)).toBe(9); // + окраска подрядчиком, две услуги массажа, служебные «Работы по объекту» (1273) и «Субподрядные работы» (1274) и услуга субподряда видеонаблюдения
    expect(await count('products', `${w} and kind = 'work'`)).toBe(2);
    expect(await count('products', `${w} and kind = 'operation'`)).toBe(1);
    expect(await count('work_centers', w)).toBe(2);
    expect(await count('manufactured_items', `${w} and kind = 'product'`)).toBe(7); // + окно по замерам и разборка бруса; + изделия молочки и крема для демо маркировки (1383)
    expect(await count('manufactured_items', `${w} and kind = 'semi'`)).toBe(4);
    expect(await count('bom_lines', `${w} and kind = 'semi'`)).toBe(3);
    expect(await count('products', `where workspace_id = '${acme!.id}'`)).toBe(0);
    expect(await count('units', `where workspace_id = '${acme!.id}'`)).toBeGreaterThanOrEqual(19);
    expect(await count('entities', `where workspace_id = '${acme!.id}' and kind = 'system'`)).toBe(8); // второй арендатор тоже зарегистрирован

    // документы и склад: организация, склады, реквизиты, проведённые цепочки, остатки и резерв
    expect(await count('organizations', `${w} and name = 'ООО «Гр8р Студия»' and tax_system = 'osn' and default_vat_rate = '20' and is_default`)).toBe(1);
    expect(await count('warehouses', w)).toBe(9); // основной, цех, склад готовой продукции, служебный «в пути», склад переработчика, склад отходов, склад брака, карантин сырья (1186) и склад объекта (1268)
    expect(await count('companies', `${w} and inn <> ''`)).toBe(5);
    expect(await count('bank_accounts', `${w} and company_id is not null`)).toBe(5);
    expect(await count('documents', w)).toBe(91); // + поступление сырья, два заказа на производство, два выпуска, списание брака и реализация демо маркировки (1383) // + черновик заказа поставщику на согласовании (1199), + счёт и акт оказания услуг по подписанному акту объекта (1273), + заказ субподрядчику, поступление и перемещение фанеры, поступление услуг субподряда и списание материалов (1274); + черновик КП с двумя вариантами; + виды цен: проведённая установка цен поставщика и черновик повышения розницы; // + зарплата: начисление за прошлый месяц и черновик за текущий, две ведомости, две выплаты; // + ввод начальных остатков, + 5 документов платёжного календаря (4 заявки на расход и оплата заявки), + 12 документов денег (оплаты, подотчёт, акты физлица); // + проведённый план продаж, + поступление и продажа смартфона, ремонтный и гарантийный заказ-наряды, заказ покупателя на окно, цепочка разборки, документы переработки и факт инвестпроекта
    // скидки и лояльность (задача 1179): 4 правила (одно только по промокоду), промокод, программа, три карты и три движения баллов
    expect(await count('discount_rules', w)).toBe(4);
    expect(await count('discount_rules', `${w} and promo_only and not stackable`)).toBe(1);
    expect(await count('discount_rules', `${w} and stackable`)).toBe(1);
    expect(await count('promo_codes', `${w} and usage_limit = 100`)).toBe(1);
    expect(await count('loyalty_programs', `${w} and accrual_pct = 5 and jsonb_array_length(cumulative_scale) = 3`)).toBe(1);
    expect(await count('loyalty_cards', w)).toBe(3);
    expect(await count('loyalty_cards', `${w} and kind = 'discount' and discount_pct = 5`)).toBe(1);
    expect(await count('loyalty_transactions', w)).toBe(3);
    expect(Number((await admin`select coalesce(sum(points), 0)::float as s from loyalty_transactions where workspace_id = ${demo!.id}`)[0]!.s)).toBe(1350);
    expect(await count('price_kinds', `${w} and archived_at is null`)).toBe(5); // «Розничная», «Закупочная», «Оптовая», «Дилерская» и цены поставщика
    expect(await count('product_prices', `${w} and document_id is not null`)).toBeGreaterThan(0);
    expect(await count('documents', `${w} and type = 'payment_request' and state = 'approved'`)).toBe(1);
    expect(await count('documents', `${w} and type = 'payment_request' and state = 'paid'`)).toBe(1);
    // деньги: касса, движения, взаиморасчёты и подотчёт
    expect(await count('cash_registers', w)).toBe(1);
    expect(await count('cash_moves', w)).toBeGreaterThan(8);
    // начальные остатки введены раньше всех оплат: остаток денег ни в один день не отрицательный
    expect(await count('documents', `${w} and type = 'opening_balance' and status = 'posted'`)).toBe(1);
    expect(await count('documents', `${w} and type = 'payroll' and status = 'posted'`)).toBe(1);
    expect(await count('documents', `${w} and type = 'payroll_statement' and status = 'posted'`)).toBe(2);
    expect(await count('payroll_moves', w)).toBeGreaterThan(0);
    const daily = await admin.unsafe(`select date::text as d, sum(case when direction = 'in' then amount else -amount end)::float as s from cash_moves ${w} and account_kind in ('cash','bank') group by date order by date`);
    let running = 0;
    for (const r of daily) {
      running += Number(r.s);
      expect(running).toBeGreaterThan(0);
    }
    expect(await count('settlement_moves', w)).toBeGreaterThan(5);
    expect(await count('accountable_moves', w)).toBe(2);
    // инвестпроекты: утверждённый с фактом (поле документа и статья проекта) и черновик
    expect(await count('investment_projects', `${w} and status = 'approved'`)).toBe(1);
    expect(await count('investment_projects', `${w} and status = 'draft'`)).toBe(1);
    expect(await count('documents', `${w} and investment_project_id is not null and status = 'posted'`)).toBe(3);
    expect(await count('investment_cost_items', w)).toBe(1);
    expect(await count('documents', `${w} and status = 'posted' and number is not null`)).toBe(82); // + пять проведённых документов субподряда (1274); + семь документов демо маркировки (1383)
    expect(await count('documents', `${w} and based_on_id is not null`)).toBe(21); // + два выпуска по заказам маркировки (1383)
    // доставка (задача 1100): два способа, три доставки в разных статусах, расход «Доставка» у доставленной, два курьера, веса у двух товаров
    expect(await count('delivery_methods', w)).toBe(2);
    expect(await count('deliveries', w)).toBe(8); // три доставки сида доставок + пять на заказах для рейсов (1211)
    expect(await count('deliveries', `${w} and status = 'delivered' and expense_amount is not null`)).toBe(2); // вторая — точка рейса, вручённая в сиде рейсов
    expect(await count('deliveries', `${w} and status = 'assigned'`)).toBe(2); // планового рейса
    expect(await count('deliveries', `${w} and status = 'in_transit'`)).toBe(3); // заказ-наряд и две точки рейса в пути
    expect(await count('member_positions', `${w} and position_id in (select id from positions where functions @> array['courier'])`)).toBe(2);
    // должности (задача 1172, 1210): пять должностей (в том числе «Водитель»), восемь назначений (курьеры — ещё и водители), три вида номенклатуры; виды у мебели, монтажа и двух услуг массажа
    expect(await count('positions', w)).toBe(6); // + «Бухгалтерия» (1199)
    expect(await count('member_positions', w)).toBe(9); // + держатель «Бухгалтерии»
    // автопарк (задача 1210): четыре машины, путевые листы, заправки, документы со сроками
    expect(await count('fleet_vehicles', w)).toBe(4);
    expect(await count('fleet_waybills', w)).toBe(7);
    expect(await count('fleet_fuel_entries', w)).toBe(3);
    expect(await count('fleet_documents', w)).toBe(12);
    // рейсы (задача 1211): три рейса (в пути, план, междугородний), доставки в точках, путевые листы привязаны к рейсам
    expect(await count('fleet_trips', w)).toBe(3);
    expect(await count('fleet_trips', `${w} and status = 'in_transit'`)).toBe(1);
    expect(await count('fleet_trip_stops', `${w} and delivery_id is not null`)).toBeGreaterThanOrEqual(3);
    expect(await count('fleet_waybills', `${w} and trip_id is not null`)).toBeGreaterThanOrEqual(1);
    expect(await count('product_kinds', w)).toBe(3);
    expect(await count('position_product_kinds', w)).toBe(1);
    expect(await count('products', `${w} and product_kind_id is not null`)).toBeGreaterThan(5);
    expect(await count('products', `${w} and weight_kg is not null`)).toBe(1); // вес задан у стула «Лофт»
    expect(await count('cost_items', `${w} and system_key = 'dostavka'`)).toBe(1);
    expect(await count('deliveries', `${w} and line_id is not null`)).toBe(1); // строка-услуга добавлена в черновик заказа
    expect(await count('documents', `${w} and type in ('stock_transfer','write_off','inventory_count')`)).toBe(11); // + списание брака маркировки (1383) // + брусья в цех и передача переработчику; + перемещение фанеры на склад объекта и списание материалов субподрядчику (1274)
    // производство: заказ на производство и выпуск со списанием материалов
    expect(await count('documents', `${w} and type = 'production_order'`)).toBe(7); // + заказы молочки и крема (1383)
    expect(await count('documents', `${w} and type = 'production'`)).toBe(6); // + выпуски молочки и крема (1383)
    expect(await count('production_items', w)).toBe(13); // + разборка и переработка (заказ, выпуск, отчёт переработчика); + позиции заказов и выпусков маркировки (1383)
    expect(await count('production_components', `${w} and kind = 'material'`)).toBe(32); // + сырьё и упаковка заказов и выпусков маркировки (1383)
    // разборка: спецификация разборки, выходные продукты в заказе и выпуске
    expect(await count('manufactured_items', `${w} and mode = 'disassembly'`)).toBe(1);
    expect(await count('bom_lines', `${w} and kind = 'output'`)).toBe(2);
    expect(await count('production_components', `${w} and kind = 'output'`)).toBe(4);
    // этап 8: переработка давальческого сырья — заказ, приём, выпуск, отчёт и остатки давальцев
    expect(await count('documents', `${w} and type = 'tolling_receipt'`)).toBe(1);
    expect(await count('documents', `${w} and type = 'tolling_report'`)).toBe(1);
    expect(await count('documents', `${w} and type = 'customer_order' and operation = 'processing'`)).toBe(1);
    expect(await count('documents', `${w} and type = 'supplier_order' and operation = 'processing'`)).toBe(1);
    expect(await count('customer_stock_balances', w)).toBe(3); // давальческое сырьё и продукция по заказу на переработку
    expect(await count('customer_stock_moves', w)).toBe(8); // приём 2, выпуск 5, отчёт 1
    expect(await count('processing_service_costs', w)).toBe(1); // себестоимость услуги у отчёта; текущий месяц открыт — доли косвенных ещё нет
    expect(await count('warehouses', `${w} and counterparty_id is not null`)).toBe(1); // склад переработчика
    expect(await count('production_components', `${w} and owner_kind = 'customer'`)).toBe(4); // сырьё давальца в снимке заказа и в выпуске
    // этап 7: параметры спецификации, вариант товара и калькуляция заказа
    expect(await count('products', `${w} and parent_product_id is not null`)).toBe(1); // вариант окна
    expect(await count('bom_lines', `${w} and kind = 'expense'`)).toBe(1); // расход подрядчику
    expect(await count('bom_lines', `${w} and qty_expr is not null`)).toBe(2); // формулы количества
    expect(await count('bom_lines', `${w} and condition is not null`)).toBe(1); // условие строки
    expect(await count('manufactured_items', `${w} and jsonb_array_length(params) > 0`)).toBe(1); // окно по замерам
    expect(await count('order_calculations', w)).toBe(1); // калькуляция заказа на окно
    expect(await count('order_calculation_lines', w)).toBe(6); // стекло, профиль, краска, расход, работа и накладные
    // операции, исполнители и сдельный наряд: назначение операции, задача исполнителя и наряд за день
    expect(await count('operations', w)).toBe(3); // операция сборки + нормы двух работ
    expect(await count('operation_rates', w)).toBe(2);
    expect(await count('production_operations', w)).toBe(1);
    expect(await count('documents', `${w} and type = 'piecework_order'`)).toBe(1);
    expect(await count('piecework_lines', w)).toBe(1);
    // закрытие периода: прочие затраты, косвенные затраты месяца, закрытый месяц и корректировки себестоимости
    expect(await count('documents', `${w} and type = 'other_costs'`)).toBe(2); // + монтаж инвестпроекта (по статье проекта)
    expect(await count('documents', `${w} and type = 'other_costs' and status = 'posted'`)).toBe(2);
    expect(await count('other_cost_lines', w)).toBe(3);
    expect(await count('period_costs', w)).toBe(7); // + затраты на зарплату прошлого месяца по способам отражения; // услуга со статьёй + две строки прочих затрат; + оборудование и монтаж инвестпроекта (в незакрытых месяцах)
    expect(await count('production_cost_closings', `${w} and status = 'done'`)).toBe(HISTORY_MONTHS); // закрыты прошлые месяцы, текущий открыт
    expect(await count('stock_cost_adjustments', w)).toBe(0); // выпуски базового сида — в открытом текущем месяце; корректировки закрытий даёт история (demo-check.test.ts)
    // план производства и нормы запаса: демо-план с недельными периодами и четыре строки норм
    expect(await count('production_plans', w)).toBe(1);
    expect(await count('production_plan_lines', w)).toBe(3);
    expect(await count('stock_levels', w)).toBe(4);
    expect(await count('stock_levels', `${w} and warehouse_id is null`)).toBe(1);
    expect(await count('stock_levels', `${w} and replenishment = 'transfer'`)).toBe(1);
    // виды производства и этапы: пример с тремя этапами
    expect(await count('production_kinds', w)).toBe(1);
    expect(await count('production_stages', w)).toBe(3);
    expect(await count('production_stages', `${w} and is_final`)).toBe(1);
    // планирование загрузки: сменные графики, праздники, ключевые ресурсы и норматив
    expect(await count('work_calendars', w)).toBe(2);
    expect(await count('work_calendars', `${w} and is_default`)).toBe(1);
    expect(await count('workspace_holidays', w)).toBe(3);
    expect(await count('resources', w)).toBe(3);
    expect(await count('product_resources', w)).toBe(2); // операция сборки и работа «Монтаж»
    expect(await count('document_resources', w)).toBe(1); // ресурс работы в закладке «Ресурсы» заказ-наряда
    // договоры и тарифные планы: договор обслуживания с тарифным планом
    expect(await count('tariff_plans', w)).toBe(1);
    expect(await count('tariff_plan_lines', w)).toBe(2);
    expect(await count('tariff_plan_lines', `${w} and is_subscription`)).toBe(1);
    expect(await count('contracts', w)).toBe(1);
    expect(await count('contracts', `${w} and is_service and periodicity = 'month' and billing_day = 1`)).toBe(1);
    expect(await count('documents', `${w} and contract_id is not null`)).toBe(1);
    // заказ-наряд: вид по умолчанию с состояниями, материалы и назначение
    expect(await count('documents', `${w} and type = 'work_order'`)).toBe(3); // + ремонтный и гарантийный
    expect(await count('work_order_kinds', w)).toBe(3); // по умолчанию, «Ремонт» и «Гарантийный ремонт»
    expect(await count('document_states', w)).toBe(18);
    expect(await count('work_order_materials', w)).toBe(2); // + запчасть гарантийного ремонта
    expect(await count('work_order_assignments', w)).toBe(1);
    expect(await count('cost_items', w)).toBe(22); // + статья «Оплата труда»; // 11 системных (с «Гарантийный ремонт», «Доставка» и тремя статьями автопарка) + электроэнергия и аренда демо + 6 статей инвестпроектов + статья подотчёта
    expect(await count('stock_balances', `${w} and qty > 0`)).toBe(36); // + смартфоны на основном складе; + сырьё, упаковка, молочка и крем демо маркировки (1383)
    // резервы: заказ покупателя, продукция под заказ и материалы заказов на производство
    expect(await count('stock_reservations', w)).toBe(11); // + резерв под заказ окна
    expect(await count('stock_reservations', `${w} and production_component_id is not null`)).toBe(8);
    expect(await count('production_placements', w)).toBe(3);
    expect(await count('documents', `where workspace_id = '${acme!.id}'`)).toBe(0);
    expect(await count('organizations', `where workspace_id = '${acme!.id}'`)).toBe(1);
    expect(await count('warehouses', `where workspace_id = '${acme!.id}'`)).toBe(1);

    // дерево подзадач и зависимости сохранены, id участников в подзадачах — настоящие uuid
    const [wf] = await admin`select subtasks, deps, plan_hours from tasks where title = 'Нарисовать макеты главной страницы'`;
    expect(wf!.subtasks).toHaveLength(4);
    expect(wf!.subtasks[3].assignee).toMatch(V7);
    const [handoff] = await admin`select deps from tasks where title = 'Подготовить передачу разработчикам'`;
    expect(handoff!.deps).toHaveLength(2);
    expect(Number(wf!.plan_hours)).toBe(24);

    // деньги — numeric
    const [{ sum }] = await admin`select sum(d.amount)::text as sum from deals d join deal_stages s on s.id = d.stage_id join deal_pipelines p on p.id = d.pipeline_id where s.category = 'won' and p.is_default and d.workspace_id = ${demo!.id}`;
    expect(sum).toBe(crm.deals.filter(d => d.stage === 'won').reduce((a, d) => a + d.amount, 0).toFixed(2));

    // демо-пользователь и второй арендатор
    const [demoUser] = await admin`select id from users where email = ${DEMO_USER.email}`;
    const [bob] = await admin`select id from users where email = ${OTHER_USER.email}`;
    expect(demoUser).toBeDefined();
    expect(bob).toBeDefined();
    const bobsWs = await withContext(sql, { userId: bob!.id }, db => db.execute(dsql`select id, name from workspaces`));
    expect(bobsWs).toHaveLength(1);
    expect(bobsWs[0]!.name).toBe('Acme Corp');
    const demoWsList = await withContext(sql, { userId: demoUser!.id }, db => db.execute(dsql`select name from workspaces`));
    expect(demoWsList.map((r: any) => r.name)).toEqual(['FutureERP Studio']);
    expect(await Bun.password.verify(DEMO_USER.password, (await admin`select password_hash from users where id = ${demoUser!.id}`)[0]!.password_hash)).toBe(true);

    await sql.end();
    await admin.end();
  }, 60_000);
});
