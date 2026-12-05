# gr8r-ui — правила для Claude

Главные документы: `docs/vision.md` — цель, ниши и границы продукта, `docs/changelog.md` — что и когда добавлено, `docs/architecture.md` — оглавление предметных разделов в `docs/architecture/*.md`, и `README.md` (запуск, бэкенд, как добавить узел автоматизации). Читай только нужный раздел.

## Карта пакетов
Работаешь в пакете — сначала прочитай его `AGENTS.md` (устройство кода, куда класть новое, команды, частые ошибки), затем нужный `docs/architecture/<раздел>.md`.

| Пакет | Что внутри | Читать |
|---|---|---|
| `apps/web` | интерфейс: экраны, кэш TanStack Query, realtime, i18n | `apps/web/AGENTS.md` |
| `apps/api` | HTTP API на Hono, WebSocket, права и транзакция арендатора | `apps/api/AGENTS.md` |
| `apps/worker` | очередь jobs, outbox, автоматизации, PDF, биллинг, закрытие месяца | `apps/worker/AGENTS.md` |
| `packages/db` | схема Drizzle, миграции, RLS, доменные сервисы | `packages/db/AGENTS.md` |
| `packages/shared` | zod-схемы, типы, decimal, расчёты, узлы автоматизаций | `packages/shared/AGENTS.md` |

Задача на несколько пакетов (новая сущность от таблицы до экрана) — порядок `db` → `shared` → `api` → `web`, `AGENTS.md` каждого.

## Как работаем
- Отвечать пользователю по-русски. Комментарии в коде — на русском, коротко.
- Тексты UI — только через `t()` (`apps/web/src/i18n`): английский словарь `en/*` — источник ключей, русский перевод `ru/*` обязателен; даты и числа — через форматтеры `i18n/format.ts`. Подробности — `docs/architecture.md`, «Языки интерфейса». Демо-данные и печатные формы — по-русски, без перевода.
- Крупные задачи раздавать субагентам на Sonnet (`model: sonnet`, `isolation: worktree`), независимые — параллельно. Сводить ветки самому, проверять и пушить в `dev`, без PR.
- Ветки: работа идёт в `dev`; `main` — прод: push в `main` собирает образы и деплоит (GitHub Actions → Dokploy). В `main` сливать `dev` только по просьбе пользователя.
- Экономить токены: промпты агентам короткие, со ссылкой на `docs/architecture.md`/`README.md` вместо пересказа; не гонять все тесты и не делать попиксельных сверок без нужды.
- Проверка при сведении: `bun install`, `bun run typecheck` (5 пакетов), `bun run docs:check`, `bun run catalog:check`, тесты только по затронутому (`bun test <путь>`).
- Реестр возможностей модулей — `docs/catalog/*.json` (сводка `docs/features-matrix.md`): при добавлении заметной фичи обнови паспорт нужного модуля и запусти `bun run catalog:verify <модуль> && bun run catalog:sync` (автоматически пересоберёт `docs/features-matrix.md` и базу знаний ИИ-консультанта лендинга `knowledge.generated.ts`).
- Задача меняет общие функции (`applyStockMoves`, `saveLines`…) или M-размера — чек-листы `docs/lessons.md`: раздел «При планировании» до отдачи субагенту, «Перед пушем» при сведении.
- Пользовательская документация — `docs/user/` (правила — `docs/user/README.md`). Меняешь экран или поведение — обнови статью раздела и `verified` (`bun run docs:verify <файл>`) в том же коммите; новый раздел меню — статья или запись в `docs/user/pending.json`.
- Журнал доработок — `docs/changelog.md`: после каждой доработки, попавшей в `main`, добавь строку под датой дня — **модуль** — что изменилось, номер задачи. Пиши в том же коммите или коммите слияния; субагентам не поручать — сводку пишет тот, кто сводит.
- Сообщения коммитов — на русском. Трейлер: `Co-Authored-By: Claude <модель> <noreply@anthropic.com>` (у агентов — их модель).

## Стек и структура
- Bun workspaces. `apps/web` — React 19 + TS + Vite + Tailwind v4 + Radix (shadcn-совместимо), TanStack Query, @xyflow/react. `apps/api` — Hono + WebSocket. `apps/worker` — очередь jobs/events, автоматизации, PDF. `packages/shared` — zod-схемы, типы, decimal, BOM, узлы автоматизаций. `packages/db` — Drizzle, миграции, RLS.
- UI-кит: `apps/web/src/components/ui` и `apps/web/src/components/erp` — переиспользовать, не дублировать.
- Мультитенантность через RLS по `workspace_id`; запросы API идут под `app_user`, DDL — только воркер (`DATABASE_URL_DDL`).

## Запуск
```bash
bun install && cp .env.example .env
docker compose up -d db   # или свой Postgres 16, адреса в .env
bun run db:reset && bun run dev
```
Демо: `demo@future-erp.dev` / `demo1234`, второй арендатор `bob@acme.test` / `bob12345`.

## Состояние и открытые вопросы
- Прогресс: статусы задач — TaskFlow; что сделано по этапам — `docs/architecture/stages.md`; решения и «Фактическая реализация» каждой задачи — `docs/plans/*.md`.
- Отложено: SMS клиентам, Яндекс.Доставка (1100, часть 2), мессенджеры в CRM — WhatsApp (1173, план в `docs/plans/2026-10-21-unf-services.md`, нужно интервью). Почта (1092) и хранилище секретов (1174а) сделаны.
- Ждём от пользователя набор узлов автоматизаций.
- Варианты следующего шага: кассовый факт оплат для инвестпроектов и отчётов (ядро денег 1174 сделано — `docs/architecture/payments.md`), печать с подписью, доступ к закрытым проектам в API, деплой на настоящий VPS (прод-compose с Caddy проверен только локально — `docs/architecture/deploy.md`).
- Миграции: `drizzle-kit generate` нумерует на один меньше (нет 0028) и перезаписывает прошлый снапшот — вернуть снапшот из git, переименовать файл и тег в журнале. Снимки в `meta/` после 0088 не ведутся: 0116, 0117 написаны вручную вместе с записью в журнале.
