# Архитектура платформы gr8r

Документ фиксирует решения для перехода от фронтенд-шаблона к многоарендной платформе (задачи, CRM,
каталог, документы продаж и закупок, склад, автоматизации, конструктор сущностей). Любой новый код
следует этим решениям; меняя решение — обнови нужный раздел в том же коммите.

Разделы лежат отдельными файлами в `docs/architecture/` — читай только нужный. Устройство кода пакетов — в
`AGENTS.md` в корне каждого пакета (`apps/*`, `packages/*`).

## Основа

- [Стек и монорепозиторий](architecture/stack.md)
- [Арендаторы и доступ](architecture/tenancy.md) — RLS, роли, авторизация
- [Деплой и арендаторы оператора](architecture/deploy.md) — VPS, создание, удаление, выгрузка арендаторов
- [On-premise: кастомные сборки и защита исходного кода](architecture/on-premise-custom-builds.md)
- [Public REST API v1 и исходящие вебхуки](architecture/api.md) — Bearer-токены, OpenAPI, права токена
- [Аналитика активности (Umami)](architecture/analytics.md) — кто куда заходил и какие окна открывают; что собирается, чего нет, как включить
- [Токены доступа агентов](architecture/agent-tokens.md) — агент от имени сотрудника, сужение прав, Bearer, экран «Доступ для агентов»
- [MCP-сервер](architecture/mcp.md) — /mcp для Claude и Cursor, инструменты чтения поверх API с правами токена
- [ИИ-сотрудники](architecture/ai-employees.md) — провайдеры, изоляция знаний, команды и артефакты
- [Модули и тарифы](architecture/licensing.md) — каталог модулей, тарифы, доп. модули арендатора, запрет в интерфейсе, API и воркере
- [Отраслевые опции воркспейса](architecture/industry-options.md) — бесплатные настройки вида (пищевое производство, строительство): что прячут и где хранятся
- [Общие соглашения по данным](architecture/data-conventions.md) — id, деньги, мягкое удаление, аудит
- [Конструктор сущностей](architecture/metadata.md) — метаданные + JSONB
- [Фронтенд на сервере](architecture/frontend-server.md) — TanStack Query, realtime
- [Вторая левая панель](architecture/second-sidebar.md)
- [Языки интерфейса](architecture/i18n.md)
- [Этапы](architecture/stages.md) — что сделано и следующие шаги
- Пользовательская документация (справка и сайт) — `docs/user/README.md`: формат статей, `bun run docs:check`, `docs:verify`; план — `docs/plans/2026-10-30-user-docs.md`

## Задачи и автоматизации

- [Модули задач](architecture/task-modules.md)
- [Учёт времени и нормы работ](architecture/time-tracking.md)
- [Автоматизации](architecture/automations.md)

## Каталог, документы, склад

- [Каталог: товары и услуги](architecture/catalog.md)
- [Штрихкоды, этикетки и ценники](architecture/barcodes.md) — внутренние EAN-13, печать этикеток и ценников
- [Виды цен и прайс-листы](architecture/pricing.md)
- [Страновые пакеты](architecture/countries.md) — валюта, НДС, налоговые режимы и печатные формы по стране организации
- [Контрагенты и организации (Россия)](architecture/counterparties.md)
- [Документы продаж и закупок](architecture/documents.md)
- [Электронный документооборот (ЭДО)](architecture/edo.md) — Контур.Диадок, СБИС, ЭДО Лайт, УПД 5.03, МЧД, браузерная подпись УКЭП (сессия #77)
- [Внутренние складские документы](architecture/internal-documents.md)
- [Склад](architecture/stock.md)
- [Договоры, тарифные планы и биллинг](architecture/billing.md)
- [Закрытие месяца](architecture/month-closing.md)

## Производство

- [Спецификации и себестоимость](architecture/production.md)
- [Параметрические спецификации, варианты и калькуляция заказа](architecture/production-parametric.md)
- [Заказы на производство и выпуск](architecture/production-orders.md)
- [Обеспечение материалов заказа на производство](architecture/production-materials.md)
- [Прослеживаемость партий](architecture/production-traceability.md)
- [Рабочее место «Выпуск продукции»](architecture/production-workplace.md)
- [Виды производства и этапы](architecture/production-stages.md)
- [Переработка](architecture/production-processing.md)
- [Разборка](architecture/production-disassembly.md)
- [Возвратные отходы и брак](architecture/production-waste.md)
- [Контроль качества и входной контроль](architecture/quality.md) — причины брака, ОТК выпуска, анализы партий, карантин и переделка
- [Рейтинг поставщиков](architecture/supplier-rating.md) — расчёт на лету по проведённым документам, настройки воркспейса
- [Распределение материалов по итогам смены](architecture/production-shift-allocation.md)
- [Операции, исполнители и сдельный наряд](architecture/piecework.md)
- [Планирование загрузки ресурсов](architecture/resource-planning.md)
- [План производства и пополнение](architecture/replenishment.md)
- [Отчёты производства](architecture/production-reports.md)
- [Маркировка «Честный ЗНАК»](architecture/marking.md) — группы ЧЗ, реестр кодов и событий, подключение True API, ночная синхронизация статусов

## Услуги

- [Заказ-наряд: работы, материалы и состояния](architecture/work-orders.md)
- [Планирование услуг по часам](architecture/service-planning.md)
- [Контроль и отчёты услуг](architecture/service-reports.md)
- [Серийные номера, ремонт и гарантия](architecture/serials-repair.md)
- [Повторные продажи и план продаж](architecture/repeat-sales.md)
- [Должности сотрудников и виды номенклатуры](architecture/positions.md)
- [Подразделения: оргструктура, руководители, руководитель подразделения сотрудника](architecture/departments.md)
- [Лиды: статусы, дубли, конвертация, вебхук форм](architecture/leads.md)
- [Телефония CRM: АТС, журнал, записи, STT и ИИ-резюме](architecture/telephony.md)
- [Обращения клиентов: SLA, приём из почты, форма сайта, заказ-наряд](architecture/cases.md)
- [Источники привлечения, рекламные кампании, отчёт по каналам](architecture/ad-campaigns.md)
- [Воронки продаж: этапы, переход сделки, история, просрочка, отчёт-воронка](architecture/pipelines.md)
- [Коммерческие предложения: варианты КП, группы строк, шаблоны КП](architecture/quotes.md)
- [Шаблоны договоров: назначения, параметры сторон, печать и PDF](architecture/contracts.md)
- [Согласование по маршрутам: маршруты, процессы, просрочка, узлы автоматизаций](architecture/approvals.md)
- [Хранилище секретов](architecture/secrets.md)
- [Почта: ящики и отправка](architecture/email.md)
- [Вложения и хранилище файлов S3: версии, лимит, квота, права как у объекта](architecture/attachments.md)
- [Запись клиентов на приём](architecture/appointments.md)
- [Доставка](architecture/delivery.md)
- [Автопарк](architecture/fleet.md) — машины, водители, документы со сроками и напоминания, путевые листы, топливо, ТО и ремонты, штрафы (модуль `transport`)
- [Рейсы](architecture/trips.md) — рейс = машина + водитель(и) + период + точки в порядке объезда, контроль вместимости, окна, статусы, доставки в рейсе, путевой лист и маршрутный лист из рейса, экран диспетчера (модуль `transport`)
- [Заявки на перевозку и маржа рейса](architecture/transport-orders.md) — заявка заказчика, тарифы по направлениям, закрепление за рейсом, счёт и акт, наёмный перевозчик и договор-заявка (модуль `transport`)
- [Маршруты и карта](architecture/routing.md) — провайдер маршрутизации (Яндекс, OSRM + VROOM, без провайдера), геокодирование адресов в фоне, «Распределить» и «Оптимизировать порядок», ETA точек, карта Leaflet (модуль `transport`)

## Финансы

- [Инвестпроекты и окупаемость](architecture/investments.md)
- [Объектный учёт: стройка, электромонтаж, EPC](architecture/construction.md) — ядро реализовано (объект, смета, бюджет, табель прораба, акты КС-2/КС-3, субподряд, прогноз прибыли), полевые работы — проект; модуль тарифа `construction`
- [Деньги: оплаты, кассы, ДДС, взаиморасчёты](architecture/payments.md)
- [Зарплата: начисление, ведомости, выплаты, расчёты с персоналом](architecture/payroll.md)
