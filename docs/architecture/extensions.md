# Архитектура расширений и подмены форм (ядро vs кастомизация)

Дата: 2026-12-24  
Связанные документы: [on-premise-custom-builds.md](./on-premise-custom-builds.md), [licensing.md](./licensing.md), [metadata.md](./metadata.md)

## 1. Цель и главное правило

При поставке FutureERP разным клиентам (включая on-premise на их серверах) возникают уникальные пожелания: свои поля, расчёты, печатные формы, интеграции и изменённые экраны карточек.

**Главное правило:** **ядро платформы никогда не форкается под клиента.**  
Все клиенты работают на одной ветке `main` и обновляются из одних и тех же версий `@erp/shared`, `@erp/db`, `@erp/api`, `@erp/worker`, `@erp/web`. Клиентская специфика живёт в изолированном слое кастомизации и не мешает централизованным обновлениям.

---

## 2. Три уровня кастомизации

Перед написанием кода любую доработку пропускаем через фильтр:

| Уровень | Когда применять | Где живёт | Влияние на обновления ядра |
|---|---|---|---|
| **1. Конфигурация** | Свои поля, справочники, печатные формы, этикетки, роли, маршруты согласований, автоматизации (80–90% задач) | В БД клиента (`meta`, `doc-templates`, `approvals`, `automations`, `positions`, `licensing`) | **Нулевое** — всё переживает любые обновления |
| **2. Внешний сервис** | Нестандартные интеграции, парсеры, Telegram-боты, сложные выгрузки | Отдельный микросервис/репозиторий клиента, работающий через REST API, `webhooks` и `api-tokens` | **Нулевое** — ядро не меняется |
| **3. Слой расширений (`extensions/`)** | Уникальная бизнес-логика, расчёты, таблицы, вкладки или **переопределённые формы** прямо внутри интерфейса ERP | Изолированный пакет `extensions/<client>/` (или отдельный приватный git-репозиторий, подключаемый на этапе сборки) | **Минимальное** — обновление ядра не затрагивает файлы расширения, совместимость проверяется TypeScript-контрактами |

---

## 3. Структура пакета расширения

Каждый клиент с Уровнем 3 получает изолированный модуль с единым манифестом:

```text
extensions/<client>/
  package.json          # @erp/ext-<client>
  manifest.ts           # метаданные: id, version, coreVersionRange, dependsOnModules
  db/
    schema.ts           # таблицы строго с префиксом ext_<client>_*
    migrations/         # свои SQL-миграции (отдельно от packages/db/drizzle)
  api/
    index.ts            # Hono-роутер (/api/ext/<client>/*), подписки на events и document-hooks
  worker/
    index.ts            # (опционально) фоновые задачи BullMQ / jobs
  web/
    index.ts            # маршруты, пункты меню, вкладки (slots) и подмена форм (formOverrides)
    forms/              # кастомные формы, реализующие контракты ядра
```

---

## 4. Изоляция базы данных

1. **Таблицы ядра не изменяются** клиентскими миграциями (если нужны дополнительные поля — используются пользовательские поля `meta` либо отдельная таблица-расширение `ext_<client>_<entity>` с FK на `id` основной записи).
2. **Префикс всех клиентских таблиц:** `ext_<client>_*` с обязательным вызовом `SELECT app_secure_tenant_table('public.ext_<client>_...'::regclass);` для RLS и грантов.
3. **Раздельный журнал миграций:** клиентские миграции хранятся в `extensions/<client>/db/migrations/` и применяются **после** миграций ядра (`packages/db/drizzle/*.sql`), в отдельной таблице `ext_migrations`. Это гарантирует отсутствие конфликтов номеров (`0199`, `0200`, …) при обновлении ядра.

---

## 5. Бэкенд и воркер

В `apps/api` предусматривается единая точка регистрации расширений (`apps/api/src/extensions.ts`):

```ts
export interface ApiExtension {
  id: string;
  /** Монтируется на /api/ext/<id> под цепочкой сессия → членство → RLS */
  routes?: Hono<AppEnv>;
  /** Реакция на доменные события (document.posted, product.updated и т. д.) */
  onEvent?: (event: DomainEvent, db: Db) => Promise<void>;
  /** Хуки проведения/валидации документов (перед или после записи в ядре) */
  documentHooks?: DocumentHook[];
}
```

* При старте сервера подключаются только расширения, перечисленные в `BUILD_EXTENSIONS` / `ACTIVE_EXTENSIONS`.
* Роуты расширения автоматически проходят ту же проверку сессии, прав и RLS, что и маршруты ядра.
* Любые ошибки хука логируются и не должны оставлять БД в несогласованном состоянии (выполнение внутри транзакции для синхронных проверок или через `events` для асинхронных реакций).

---

## 6. Фронтенд: слоты и «подмена» форм по контракту (как в расширениях 1С)

### 6.1. Принцип

Вместо правки исходного файла страницы ядра (например, `ProductPage.tsx` или `DocumentPage.tsx`), ядро объявляет **строгий TypeScript-контракт формы** (`FormContract`).  
Клиентское расширение может **заменить любую зарегистрированную форму своей реализацией**, если она принимает и соблюдает этот контракт.

```text
Ядро: <EntityFormSlot id="document.sales" default={DocumentPage} props={contractProps} />
                                      │
          ┌───────────────────────────┴───────────────────────────┐
          ▼                                                       ▼
  Расширение НЕ задаёт override                          Расширение задаёт override
  → рендерится стандартный DocumentPage                  → рендерится CustomSalesForm(contractProps)
                                                           (внутри ErrorBoundary с откатом на ядро)
```

### 6.2. Интерфейс контракта и реестра

```ts
// packages/shared/src/extensions.ts
export interface FormContractBase<TModel, TActions, TMeta = Record<string, unknown>> {
  /** Текущая загруженная запись (или null для создания) */
  model: TModel | null;
  /** Состояние загрузки / сохранения */
  loading: boolean;
  saving: boolean;
  /** Права текущего пользователя (рассчитаны ядром) */
  permissions: {
    canWrite: boolean;
    canPost: boolean;
    canSeeCost: boolean;
    canDelete: boolean;
  };
  /** Стандартные операции ядра — кастомная форма НЕ ходит в БД в обход API */
  actions: TActions;
  /** Дополнительный контекст (тип документа, ID воркспейса, маршрут и т. д.) */
  meta: TMeta;
  /** Функция возврата к списку / закрытия */
  onClose: () => void;
  /** Рендер дополнительных вкладок из других расширений (слоты) */
  renderSlot: (slotId: string, ctx: unknown) => React.ReactNode;
}
```

### 6.3. Пример реестра подмен и точек расширения

```ts
// apps/web/src/app/extensions/registry.tsx
export interface WebExtension {
  id: string;
  /** Подмена любых форм ядра по их contract ID */
  formOverrides?: Partial<{
    'product.card': React.ComponentType<ProductFormContract>;
    'document.card': React.ComponentType<DocumentFormContract>;
    'object.card': React.ComponentType<ObjectFormContract>;
    'tender.card': React.ComponentType<TenderFormContract>;
    'deal.card': React.ComponentType<DealFormContract>;
    'company.card': React.ComponentType<CompanyFormContract>;
    [key: string]: React.ComponentType<any> | undefined;
  }>;
  /** Дополнительные вкладки внутри существующих карточек */
  tabs?: Array<{
    slot: 'product.tabs' | 'document.tabs' | 'object.tabs' | 'tender.tabs' | 'company.tabs';
    id: string;
    label: string;
    component: React.ComponentType<{ entityId: string; canWrite: boolean }>;
  }>;
  /** Новые разделы в меню и маршруты */
  routes?: Array<{ path: string; component: React.ComponentType }>;
  navItems?: Array<{ group: string; id: string; label: string; path: string; icon?: React.ComponentType }>;
}
```

### 6.4. Контракты стандартных операций (`actions`)

Каждая карточка ядра передаёт в контракт готовый набор действий:
* **`document.card`**: `save(patch)`, `post()`, `unpost()`, `cancel()`, `print(templateId)`, `duplicate()`.
* **`product.card`**: `save(patch)`, `archive()`, `restore()`, `reload()`.
* **`object.card`**: `save(patch)`, `archive()`, `restore()`.
* **`tender.card`**: `save(patch)`, `convertToObject(input)`, `ensureEstimateObject()`.

### 6.5. Гарантии безопасности и совместимости

1. **Проверка контракта при компиляции (`bun run typecheck`):** если обновление ядра изменило обязательный проп или действие в контракте, сборка клиентского расширения сразу упадёт с понятной ошибкой типов — сломанная форма не попадёт в прод.
2. **Семантическое версионирование контрактов:**
   * добавление опциональных полей в контракт — **не ломающее** обновление;
   * удаление/переименование обязательных полей — только с переходным периодом (deprecation) и повышением `contractVersion`.
3. **Защита от падений (`ErrorBoundary`):** каждая подменённая форма оборачивается в `ErrorBoundary` с понятным сообщением и кнопкой **«Открыть стандартную форму»** — пользователь никогда не заблокирован.
4. **Аварийный откат без пересборки:** флаг `SAFE_MODE=1` или отключение конкретного `formOverride` позволяет временно вернуть стандартную форму ядра для диагностики.
5. **Сохранение прав и аудита:** кастомная форма обязана работать через переданные `actions` и `permissions` (а сервер всё равно повторно проверяет права и RLS).

---

## 7. Сборка и поставка (совместимость с `on-premise-custom-builds.md`)

Подключение расширений выполняется **на этапе сборки образа** через переменную `BUILD_EXTENSIONS`:

```bash
# Базовая SaaS-сборка (только ядро)
BUILD_EXTENSIONS=

# Клиентская on-premise сборка
BUILD_MODULES=core,trade,production,construction
BUILD_EXTENSIONS=stroytech
```

* Скрипт сборки генерирует `extensions.generated.ts` для `apps/api`, `apps/worker` и `apps/web`.
* **Неиспользуемые расширения не попадают в бандл** (tree-shaking), а чужие клиентские доработки физически отсутствуют в образе заказчика.
* Обновление клиента сводится к: обновить образ ядра с его пакетом `extensions/<client>/` → применить миграции ядра → применить миграции расширения → перезапустить контейнеры.

---

## 8. Поэтапный план внедрения (без переусложнения)

| Этап | Объём работ | Результат |
|---|---|---|
| **1. Каркас реестра** (~0.5 дня) | Типы `ApiExtension`, `WebExtension`, `FormContractBase` в `packages/shared/src/extensions.ts`; пустые реестры в `apps/api` и `apps/web`; `EntityFormSlot` с `ErrorBoundary`. | Ядро готово принимать расширения без правок бизнес-логики. |
| **2. Первые контракты форм** (~0.5–1 день) | Вынести контракты для самых частых объектов: `document.card`, `product.card`, `object.card`, `tender.card`, `deal.card`. | Можно безопасно подменять ключевые карточки, соблюдая контракт. |
| **3. Миграции и сборка** (~0.5 дня) | Таблица `ext_migrations` в `packages/db`, генератор `extensions.generated.ts` по `BUILD_EXTENSIONS` в CI. | Клиентские таблицы и код полностью изолированы при обновлениях. |
| **4. Первый пилот** | Реализовать реальное расширение `@erp/ext-<client>` на первом заказчике с уникальными требованиями. | Проверенный шаблон для всех последующих внедрений. |
