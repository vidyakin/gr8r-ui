---
slug: mrp-i-mrp-ii-v-futureerp
title: "MRP I, MRP II и APS без путаницы: какой уровень планирования производства реализован в FutureERP"
seoTitle: "MRP I и MRP II в FutureERP: термины, схемы потоков и карта интерфейса"
description: "Разбираем стандарты MRP I, Closed-Loop MRP, MRP II и базовый APS на понятном языке: словарь терминов, схемы потоков данных и точная карта, где каждая функция находится в интерфейсе FutureERP."
industry: "Производство и MRP"
date: "2026-11-29"
readTime: "12 мин"
order: 11
modules: ["Производство", "Склад и торговля", "Автоматизации", "Стройка"]
---

В разговорах о производственных ERP легко утонуть в аббревиатурах: **MRP I**, **Closed-Loop MRP**, **MRP II**, **APS**, **BOM**, **Pegging**, **MOQ**, **CRP**, **ATP/CTP**. Одни вендоры называют «MRP» обычную таблицу списания материалов по рецептуре, другие — полноценный контур планирования мощностей и закупок.

В этой статье мы разложим оба международных стандарта (APICS / ASCM) на понятный русский язык, покажем на схемах, как движутся данные и документы, и дадим точную карту: **что именно уже работает в [модуле «Производство» FutureERP](/modules/production/) и в каком разделе интерфейса это открыть**.

> **Короткий итог:** производственный контур FutureERP полностью закрывает стандарт **MRP I (включая Closed-Loop MRP)** и реализует ключевые блоки **MRP II + базового APS** (планирование по конечной мощности, переналадка, альтернативные участки и расчёт CTP).

## Словарь терминов: что это значит и где находится в интерфейсе

Чтобы больше не путаться в терминах, сведём их в одну таблицу с привязкой к экранам FutureERP:

| Термин | Что означает простыми словами | Где в интерфейсе FutureERP |
| --- | --- | --- |
| **BOM** (Bill of Materials) | Спецификация изделия: из каких материалов, полуфабрикатов и операций оно состоит, включая версии по датам и аналоги | **Производство → Продукция** (`/production`) |
| **Low-Level Code Netting** | Поуровневый расчёт дефицита сверху вниз (Готовая продукция → Полуфабрикаты → Сырьё), чтобы общий компонент считался один раз со всеми потребностями | **Производство → Потребности** (`/production/needs`, флажок *«Многоуровневый MRP (BOM)»*) |
| **Lead-Time Offsetting** | Сдвиг даты запуска/заказа назад от даты потребности на срок изготовления или поставки + буфер на ОТК по рабочему календарю | **Карточка товара / изделия** (*Срок поставки / изготовления*) + **Нормы запаса** (*Буфер ОТК*) |
| **Lot Sizing (MOQ / Кратность)** | Правила округления заказа: минимальная партия (MOQ) и кратность упаковки/партии | **Каталог → Товар → Нормы запаса** (`/catalog`) |
| **Pegging** | Трассировка «откуда взялся дефицит»: цепочка от сырья через полуфабрикат до конкретного заказа покупателя или плана | **Производство → Потребности** (`/production/needs`, раскрытие строки) |
| **Action Messages (Сигналы MRP)** | Автоматические подсказки системы: что ускорить (`expedite`), отложить (`de_expedite`), отменить (`cancel`), где дефицит (`shortage`) или просроченный запуск (`late_order`) | **Производство → Потребности → Сигналы MRP** (`/production/needs`) |
| **MPS** (Master Production Schedule) | Утверждённый план выпуска готовой продукции по неделям или месяцам | **Производство → Планы производства** (`/production/plans`) |
| **CRP / Finite Capacity (APS)** | Проверка и перепланирование операций с учётом реальной конечной мощности станков и участков (часов в смене, переналадки, выходных) | **Производство → Планировщик ресурсов** (`/production/planner`) |
| **Backward Scheduling** | Обратное планирование от даты отгрузки: система считает самую позднюю дату старта операций, чтобы успеть в срок | **Производство → Планировщик ресурсов** (`/production/planner`) |
| **Setup Time & Alt Work Centers** | Время переналадки оборудования перед партией и переброс операции на альтернативный участок при перегрузке | **Производство → Ресурсы** (`/production/resources`) и спецификация изделия (`/production`) |
| **ATP / CTP** | *ATP* — доступно к обещанию по остаткам/заказам; *CTP* — реально выполнимая дата с учётом загрузки цеха и наличия материалов | **Планировщик ресурсов** (`/production/planner`, расчёт CTP) и **Сигналы MRP** (`/production/needs`) |
| **WIP (НЗП)** | Незавершённое производство: материалы и стоимость, которые уже списаны в цех, но ещё не вышли готовой продукцией | **Производство → НЗП по участкам** (`/production/wip`) |

## Часть 1. Стандарт MRP I: от спроса к материалам и закупкам

Классический **MRP I** отвечает на три вопроса: *что нужно закупить или произвести, сколько именно и к какой дате*. Главная сложность в том, что изделия состоят из полуфабрикатов, а те — из сырья, и один и тот же лист металла или крепёж может встречаться сразу на разных уровнях спецификации.

### Поток данных многоуровневого MRP в FutureERP

<figure class="h-blog-diagram">
  <svg viewBox="0 0 820 310" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Схема потока данных многоуровневого MRP I в FutureERP">
    <defs>
      <marker id="arr1" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M0,1 L9,5 L0,9 z" fill="#6366f1"/>
      </marker>
    </defs>
    <!-- Колонка 1: Источники спроса -->
    <rect x="12" y="16" width="188" height="278" rx="14" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>
    <text x="106" y="40" text-anchor="middle" font-size="12" font-weight="700" fill="#4f46e5">1. ИСТОЧНИКИ СПРОСА</text>
    <rect x="26" y="56" width="160" height="44" rx="9" fill="#eef2ff" stroke="#c7d2fe"/>
    <text x="106" y="75" text-anchor="middle" font-size="12" font-weight="600" fill="#1e1b4b">Заказы покупателей</text>
    <text x="106" y="91" text-anchor="middle" font-size="10.5" fill="#475569">даты отгрузки (ATP)</text>
    <rect x="26" y="110" width="160" height="44" rx="9" fill="#eef2ff" stroke="#c7d2fe"/>
    <text x="106" y="129" text-anchor="middle" font-size="12" font-weight="600" fill="#1e1b4b">Планы производства</text>
    <text x="106" y="145" text-anchor="middle" font-size="10.5" fill="#475569">/production/plans (MPS)</text>
    <rect x="26" y="164" width="160" height="44" rx="9" fill="#eef2ff" stroke="#c7d2fe"/>
    <text x="106" y="183" text-anchor="middle" font-size="12" font-weight="600" fill="#1e1b4b">Объекты и сметы</text>
    <text x="106" y="199" text-anchor="middle" font-size="10.5" fill="#475569">недельные планы объектов</text>
    <rect x="26" y="218" width="160" height="44" rx="9" fill="#eef2ff" stroke="#c7d2fe"/>
    <text x="106" y="237" text-anchor="middle" font-size="12" font-weight="600" fill="#1e1b4b">Нормы запаса</text>
    <text x="106" y="253" text-anchor="middle" font-size="10.5" fill="#475569">min/max, MOQ, кратность</text>

    <!-- Стрелка 1->2 -->
    <line x1="202" y1="155" x2="240" y2="155" stroke="#6366f1" stroke-width="2" marker-end="url(#arr1)"/>

    <!-- Колонка 2: Low-Level Code Netting -->
    <rect x="246" y="16" width="308" height="278" rx="14" fill="#ffffff" stroke="#6366f1" stroke-width="1.8"/>
    <text x="400" y="40" text-anchor="middle" font-size="12" font-weight="700" fill="#4f46e5">2. СКВОЗНОЙ MRP-ПРОГОН (LOW-LEVEL CODE)</text>
    <rect x="264" y="56" width="272" height="58" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>
    <text x="278" y="76" font-size="12" font-weight="700" fill="#0f172a">Уровень L0 — Готовая продукция</text>
    <text x="278" y="94" font-size="10.5" fill="#475569">Неттинг (остаток − резерв + приход) → MOQ → сдвиг даты</text>
    <line x1="400" y1="114" x2="400" y2="132" stroke="#6366f1" stroke-width="1.8" marker-end="url(#arr1)"/>
    <rect x="264" y="136" width="272" height="58" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>
    <text x="278" y="156" font-size="12" font-weight="700" fill="#0f172a">Уровень L1 — Полуфабрикаты (BOM)</text>
    <text x="278" y="174" font-size="10.5" fill="#475569">Зависимый спрос + версия BOM по дате + Pegging-ссылка</text>
    <line x1="400" y1="194" x2="400" y2="212" stroke="#6366f1" stroke-width="1.8" marker-end="url(#arr1)"/>
    <rect x="264" y="216" width="272" height="60" rx="10" fill="#f8fafc" stroke="#cbd5e1"/>
    <text x="278" y="236" font-size="12" font-weight="700" fill="#0f172a">Уровень L2 — Сырьё и комплектующие</text>
    <text x="278" y="254" font-size="10.5" fill="#475569">Проверка аналогов → lead_days + буфер ОТК по календарю</text>

    <!-- Стрелка 2->3 -->
    <line x1="556" y1="155" x2="594" y2="155" stroke="#6366f1" stroke-width="2" marker-end="url(#arr1)"/>

    <!-- Колонка 3: Результат -->
    <rect x="600" y="16" width="208" height="278" rx="14" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>
    <text x="704" y="40" text-anchor="middle" font-size="12" font-weight="700" fill="#059669">3. ЧЕРНОВИКИ ЗАКАЗОВ</text>
    <rect x="614" y="60" width="180" height="54" rx="9" fill="#ecfdf5" stroke="#a7f3d0"/>
    <text x="704" y="81" text-anchor="middle" font-size="12" font-weight="600" fill="#065f46">Заказы на производство</text>
    <text x="704" y="98" text-anchor="middle" font-size="10.5" fill="#047857">ГП и ПФ с датой старта</text>
    <rect x="614" y="130" width="180" height="54" rx="9" fill="#ecfdf5" stroke="#a7f3d0"/>
    <text x="704" y="151" text-anchor="middle" font-size="12" font-weight="600" fill="#065f46">Заказы поставщикам</text>
    <text x="704" y="168" text-anchor="middle" font-size="10.5" fill="#047857">по поставщикам + objectId</text>
    <rect x="614" y="200" width="180" height="54" rx="9" fill="#ecfdf5" stroke="#a7f3d0"/>
    <text x="704" y="221" text-anchor="middle" font-size="12" font-weight="600" fill="#065f46">Перемещения складов</text>
    <text x="704" y="238" text-anchor="middle" font-size="10.5" fill="#047857">со склада-источника</text>
  </svg>
  <figcaption>Рис. 1. Поток данных многоуровневого MRP I в FutureERP: от независимого спроса к поуровневому неттингу и связанным черновикам документов.</figcaption>
</figure>

### Как это работает в интерфейсе FutureERP

1. **Спецификации (BOM), версии по датам и аналоги материалов** — **Производство → Продукция** (`/production`).
   Для каждого изделия задаётся состав материалов, полуфабрикатов, работ и отходов, поддерживаются формулы от параметров изделия (длина, ширина, цвет). Если с 1 числа следующего месяца меняется рецептура, вы задаёте диапазон дат действия (`valid_from` / `valid_to`), и MRP автоматически подхватит нужную версию спецификации на дату выпуска. В карточке товара (**Каталог**, `/catalog`) можно указать **аналоги с приоритетом и коэффициентом замены** — при дефиците основного сырья система проверит свободный остаток заменителей.
2. **Политики партионности (Lot Sizing)** — **Каталог → Карточка товара → Нормы запаса** (`/catalog`).
   Помимо `min` / `max` и способа пополнения (*Закупка / Производство / Перемещение*), задаются **MOQ** (минимальная партия), **кратность партии** (например, упаковками по 10 шт.) и **буфер на приёмку / ОТК** в днях.
3. **Сквозной расчёт и Pegging** — **Производство → Потребности** (`/production/needs`, вкладка *«Потребности в запасах»*).
   Включите флажок **«Многоуровневый MRP (BOM)»** (и при работе со строительными объектами — **«Учитывать объекты»**). Система пройдёт уровни `L0 → L1 → L2`, отметит уровень каждой строки бейджем `L0 / L1 / L2`, а при раскрытии строки покажет **Pegging** — точную цепочку, ради какого заказа покупателя или плана возникла потребность. На шаге *«Планирование»* можно скорректировать поставщика, участок и дату и одной кнопкой создать пакет черновиков.

## Часть 2. Closed-Loop MRP: управление по исключениям («Сигналы MRP»)

На практике план меняется каждый день: клиент сдвинул дату отгрузки, поставщик задерживает металл, заказ отменился. Вручную перепроверять сотни строк невозможно — поэтому в стандарте **Closed-Loop MRP** система сама ищет отклонения и приносит плановику **Action / Exception Messages**.

<figure class="h-blog-diagram">
  <svg viewBox="0 0 820 220" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Схема замкнутого контура Closed-Loop MRP и сигналов MRP">
    <defs>
      <marker id="arr2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M0,1 L9,5 L0,9 z" fill="#4f46e5"/>
      </marker>
    </defs>
    <!-- Шаг 1 -->
    <rect x="14" y="34" width="165" height="106" rx="12" fill="#eef2ff" stroke="#6366f1" stroke-width="1.5"/>
    <text x="96" y="60" text-anchor="middle" font-size="12" font-weight="700" fill="#312e81">Ночной MRP-воркер</text>
    <text x="96" y="79" text-anchor="middle" font-size="10.5" fill="#475569">или ручной запуск</text>
    <text x="96" y="96" text-anchor="middle" font-size="10.5" fill="#475569">«Запустить пересчёт»</text>
    <text x="96" y="118" text-anchor="middle" font-size="10" fill="#4f46e5">/production/needs</text>

    <line x1="181" y1="87" x2="215" y2="87" stroke="#4f46e5" stroke-width="2" marker-end="url(#arr2)"/>

    <!-- Шаг 2 -->
    <rect x="221" y="20" width="212" height="134" rx="12" fill="#ffffff" stroke="#e2e8f0" stroke-width="1.5"/>
    <text x="327" y="42" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Движок сигналов MRP</text>
    <text x="236" y="64" font-size="11" fill="#dc2626" font-weight="600">● shortage / late_order</text>
    <text x="236" y="80" font-size="10" fill="#475569">дефицит или просроченный запуск (ATP)</text>
    <text x="236" y="100" font-size="11" fill="#d97706" font-weight="600">● expedite</text>
    <text x="236" y="115" font-size="10" fill="#475569">заказ приходит позже даты дефицита</text>
    <text x="236" y="135" font-size="11" fill="#475569" font-weight="600">● de_expedite / cancel</text>
    <text x="236" y="148" font-size="10" fill="#64748b">приходит слишком рано / нет спроса</text>

    <line x1="435" y1="87" x2="469" y2="87" stroke="#4f46e5" stroke-width="2" marker-end="url(#arr2)"/>

    <!-- Шаг 3 -->
    <rect x="475" y="20" width="154" height="134" rx="12" fill="#fffbeb" stroke="#fcd34d" stroke-width="1.5"/>
    <text x="552" y="44" text-anchor="middle" font-size="12" font-weight="700" fill="#92400e">Оповещения</text>
    <text x="552" y="68" text-anchor="middle" font-size="10.5" fill="#78350f">Уведомления в системе</text>
    <text x="552" y="88" text-anchor="middle" font-size="10.5" fill="#78350f">Триггер автоматизаций</text>
    <text x="552" y="104" text-anchor="middle" font-size="10" fill="#b45309">trigger.mrp_signal</text>
    <text x="552" y="128" text-anchor="middle" font-size="10.5" fill="#78350f">Realtime на экране</text>

    <line x1="631" y1="87" x2="665" y2="87" stroke="#4f46e5" stroke-width="2" marker-end="url(#arr2)"/>

    <!-- Шаг 4 -->
    <rect x="671" y="34" width="135" height="106" rx="12" fill="#ecfdf5" stroke="#10b981" stroke-width="1.5"/>
    <text x="738" y="60" text-anchor="middle" font-size="12" font-weight="700" fill="#065f46">Быстрые действия</text>
    <text x="738" y="80" text-anchor="middle" font-size="10.5" fill="#047857">Перенос срока заказа</text>
    <text x="738" y="97" text-anchor="middle" font-size="10.5" fill="#047857">Создание черновика</text>
    <text x="738" y="114" text-anchor="middle" font-size="10.5" fill="#047857">Отмена лишнего заказа</text>

    <!-- Обратная дуга (замкнутый контур) -->
    <path d="M738,142 L738,194 L96,194 L96,144" fill="none" stroke="#6366f1" stroke-width="1.8" stroke-dasharray="5 4" marker-end="url(#arr2)"/>
    <text x="417" y="186" text-anchor="middle" font-size="11" font-weight="600" fill="#4f46e5">Изменённые даты и заказы сразу попадают в следующий прогон MRP</text>
  </svg>
  <figcaption>Рис. 2. Замкнутый контур Closed-Loop MRP: от фонового расчёта и сигналов к действиям в один клик и пересчёту.</figcaption>
</figure>

**Где это в интерфейсе:**

- **Производство → Потребности → вкладка «Сигналы MRP»** (`/production/needs`): фильтры по статусу (*Открытые / Применённые / Скрытые*), типу и критичности (*Критично / Внимание / Инфо*). Кнопка **«Применить»** сама переносит `due_date` открытого заказа поставщику или на производство (для `expedite` / `de_expedite`), отменяет ненужный черновик (для `cancel`) или создаёт черновик заказа на пополнение (для `shortage` / `late_order`).
- **Автоматизации** (`/automations`): узел-триггер **«Сигнал MRP: дефицит или срыв срока»** (`trigger.mrp_signal`) — позволяет автоматически ставить задачу снабженцу, отправлять сообщение в Telegram или письмо при появлении критичного дефицита.

## Часть 3. Стандарт MRP II и базовый APS: мощности, сроки и себестоимость

Если **MRP I** считает только материалы (предполагая, что станки и люди «резиновые»), то **MRP II** подключает **конечную мощность оборудования (CRP)**, календарные графики, обратное планирование, контроль исполнения в цехе (WIP) и финансовую себестоимость.

### Что реализовано в FutureERP и где это открыть

1. **Объёмное планирование (MPS) и «План / факт»** — **Производство → Планы производства** (`/production/plans`) и **Заказы по плану** (`/production/plan-orders`).
   План ведётся по неделям или месяцам, утверждается и автоматически разворачивается в потребность по материалам, полуфабрикатам и часам участков. В карточке плана работает вкладка **«План / факт»** — видно, сколько запланировано, заказано и фактически выпущено.
2. **Участки, ресурсы, переналадка и альтернативные маршруты** — **Производство → Ресурсы** (`/production/resources`) и **Участки** (`/production`).
   У операций задаются норма часов, **время переналадки (`setup_hours`)**, индивидуальные графики работы с праздниками и **альтернативные участки**, куда операцию можно перекинуть при перегрузке основного станка.
3. **Обратное планирование, Finite Capacity (APS) и расчёт CTP** — **Производство → Планировщик ресурсов** (`/production/planner`).
   - **Обратное планирование (Backward Scheduling):** от даты сдачи заказа система рассчитывает крайний срок старта каждой операции с учётом переналадки и выходных.
   - **Пакетное перепланирование по конечной мощности (APS):** в режиме предпросмотра (`dryRun`) и применения (`apply`) система перекладывает операции в свободные слоты участков (включая альтернативные), убирая перегрузки.
   - **Расчёт CTP (Capable-to-Promise):** показывает менеджеру реальную дату, когда заказ можно пообещать клиенту с учётом загрузки цеха и доступности материалов.
4. **Исполнение в цехе и финансовый контур:**
   - **Заказы на производство** (`/production/orders`), **Этапы производства** (`/production/stages`) и **Выпуск продукции** (`/production/workbench`) — поэтапный выпуск, списание материалов, учёт отходов, брака и причин брака ОТК (`/production/defect-reasons`).
   - **НЗП по участкам** (`/production/wip`) — остатки незавершённого производства в количестве и деньгах на любую дату.
   - **Сдельная оплата** (`/production/piecework`), **Закрытие месяца** (`/production/closing`) и **Отчёты производства** (`/production/reports`) — расчёт фактической себестоимости, распределение косвенных затрат и контроль маржинальности.

## Сквозной порядок работы в системе: от нормативов до себестоимости

Чтобы команда видела общую картину, вот пошаговый маршрут, в котором работают все экраны производственного модуля:

<figure class="h-blog-diagram">
  <svg viewBox="0 0 820 190" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Сквозной порядок работы в производственном модуле FutureERP">
    <defs>
      <marker id="arr3" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
        <path d="M0,1 L9,5 L0,9 z" fill="#4f46e5"/>
      </marker>
    </defs>
    <!-- Этап 1 -->
    <rect x="8" y="18" width="144" height="152" rx="12" fill="#f8fafc" stroke="#cbd5e1" stroke-width="1.5"/>
    <text x="80" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#4f46e5">1. НОРМАТИВЫ</text>
    <text x="80" y="64" text-anchor="middle" font-size="10.5" fill="#1e293b">Спецификации BOM</text>
    <text x="80" y="82" text-anchor="middle" font-size="10.5" fill="#1e293b">Версии и аналоги</text>
    <text x="80" y="100" text-anchor="middle" font-size="10.5" fill="#1e293b">MOQ, кратность</text>
    <text x="80" y="118" text-anchor="middle" font-size="10.5" fill="#1e293b">Участки и графики</text>
    <text x="80" y="146" text-anchor="middle" font-size="9.5" fill="#64748b">/production · /catalog</text>
    <line x1="154" y1="94" x2="171" y2="94" stroke="#4f46e5" stroke-width="1.8" marker-end="url(#arr3)"/>

    <!-- Этап 2 -->
    <rect x="175" y="18" width="144" height="152" rx="12" fill="#eef2ff" stroke="#a5b4fc" stroke-width="1.5"/>
    <text x="247" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#4f46e5">2. ПЛАН И СПРОС</text>
    <text x="247" y="64" text-anchor="middle" font-size="10.5" fill="#1e293b">Заказы покупателей</text>
    <text x="247" y="82" text-anchor="middle" font-size="10.5" fill="#1e293b">Планы (MPS)</text>
    <text x="247" y="100" text-anchor="middle" font-size="10.5" fill="#1e293b">Сметы объектов</text>
    <text x="247" y="118" text-anchor="middle" font-size="10.5" fill="#1e293b">Проверка CTP</text>
    <text x="247" y="146" text-anchor="middle" font-size="9.5" fill="#64748b">/production/plans</text>
    <line x1="321" y1="94" x2="338" y2="94" stroke="#4f46e5" stroke-width="1.8" marker-end="url(#arr3)"/>

    <!-- Этап 3 -->
    <rect x="342" y="18" width="144" height="152" rx="12" fill="#eef2ff" stroke="#6366f1" stroke-width="1.8"/>
    <text x="414" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#4f46e5">3. MRP И APS</text>
    <text x="414" y="64" text-anchor="middle" font-size="10.5" fill="#1e293b">Поуровневый MRP</text>
    <text x="414" y="82" text-anchor="middle" font-size="10.5" fill="#1e293b">Pegging и черновики</text>
    <text x="414" y="100" text-anchor="middle" font-size="10.5" fill="#1e293b">Сигналы MRP</text>
    <text x="414" y="118" text-anchor="middle" font-size="10.5" fill="#1e293b">Finite Capacity APS</text>
    <text x="414" y="146" text-anchor="middle" font-size="9.5" fill="#64748b">/needs · /planner</text>
    <line x1="488" y1="94" x2="505" y2="94" stroke="#4f46e5" stroke-width="1.8" marker-end="url(#arr3)"/>

    <!-- Этап 4 -->
    <rect x="509" y="18" width="144" height="152" rx="12" fill="#ecfdf5" stroke="#6ee7b7" stroke-width="1.5"/>
    <text x="581" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#059669">4. ИСПОЛНЕНИЕ</text>
    <text x="581" y="64" text-anchor="middle" font-size="10.5" fill="#064e3b">Закупки сырья</text>
    <text x="581" y="82" text-anchor="middle" font-size="10.5" fill="#064e3b">Заказы и этапы</text>
    <text x="581" y="100" text-anchor="middle" font-size="10.5" fill="#064e3b">Выпуск и НЗП</text>
    <text x="581" y="118" text-anchor="middle" font-size="10.5" fill="#064e3b">Отходы, брак, ОТК</text>
    <text x="581" y="146" text-anchor="middle" font-size="9.5" fill="#047857">/orders · /workbench</text>
    <line x1="655" y1="94" x2="672" y2="94" stroke="#4f46e5" stroke-width="1.8" marker-end="url(#arr3)"/>

    <!-- Этап 5 -->
    <rect x="676" y="18" width="136" height="152" rx="12" fill="#fffbeb" stroke="#fcd34d" stroke-width="1.5"/>
    <text x="744" y="40" text-anchor="middle" font-size="11.5" font-weight="700" fill="#b45309">5. ФИНАНСЫ</text>
    <text x="744" y="64" text-anchor="middle" font-size="10.5" fill="#78350f">Сдельная оплата</text>
    <text x="744" y="82" text-anchor="middle" font-size="10.5" fill="#78350f">Закрытие месяца</text>
    <text x="744" y="100" text-anchor="middle" font-size="10.5" fill="#78350f">Факт. себестоимость</text>
    <text x="744" y="118" text-anchor="middle" font-size="10.5" fill="#78350f">План / факт</text>
    <text x="744" y="146" text-anchor="middle" font-size="9.5" fill="#92400e">/closing · /reports</text>
  </svg>
  <figcaption>Рис. 3. Полный цикл производственного учёта в FutureERP: пять этапов от нормативной базы до фактической себестоимости.</figcaption>
</figure>

## Матрица зрелости: где мы находимся по стандартам

| Уровень стандарта | Ключевые требования | Статус в FutureERP |
| --- | --- | --- |
| **MRP I** | Многоуровневый BOM (версии по датам, аналоги), Low-Level Code Netting, Lead-Time Offsetting по календарю, Lot Sizing (MOQ, кратность, буфер ОТК), Pegging | **Реализовано на 100%** |
| **Closed-Loop MRP** | Автоматический расчёт исключений (`expedite`, `de_expedite`, `cancel`, `shortage`, `late_order`), фоновый воркер, уведомления, автоматизации и быстрые действия | **Реализовано на 100%** |
| **MRP II + базовый APS** | MPS, планирование по конечной мощности (CRP / Finite Capacity), обратное планирование, время переналадки, альтернативные участки, расчёт CTP, НЗП (WIP), себестоимость и план-факт | **Реализованы ключевые блоки** |
| **Тяжёлый Enterprise APS / S&OP** | Матрицы переналадок A→B (sequence-dependent setup), математический солвер оптимизации расписания, многосценарные симуляции «что-если» | Следующий горизонт развития (для заводов с тысячами операций в смену) |

## Итог

Сегодня [модуль «Производство» в FutureERP](/modules/production/) — это не просто складской учёт с рецептурами, а полноценный контур **MRP I / Closed-Loop MRP и MRP II с элементами APS**. Он связывает в единую цепочку продажи, строительные объекты, снабжение, загрузку станков и фактическую себестоимость — при этом остаётся понятным в интерфейсе и не требует месяцев консалтинга для запуска. [Запишитесь на демонстрацию](/#request), чтобы прогнать ваши реальные спецификации и заказы через многоуровневый MRP и планировщик мощностей.
