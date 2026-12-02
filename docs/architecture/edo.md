# Электронный документооборот (ЭДО)

Сессия TaskFlow **#77** (задачи **#1526–#1532**). Предварительное исследование и сравнение операторов — [docs/research/edo-integration.md](../research/edo-integration.md).

## 1. Принципы и границы модуля

- **Интеграция через операторов из реестра ФНС.** Юридически значимый обмен УПД/счетами-фактурами (ст. 169 НК РФ) требует аккредитованного оператора ЭДО. FutureERP реализует единый внутренний контур и подключаемые адаптеры (`diadoc`, `sbis`, `edo_lite`, `fake`), аналогично адаптерам служб доставки (`delivery.md`) и телефонии (`telephony.md`).
- **Криптография только в браузере.** Закрытые ключи УКЭП на сервере не хранятся. Подписание выполняется токеном пользователя через существующий `apps/web/src/lib/cades-signer.ts` (КриптоПро ЭЦП Browser Plug-in, откреплённая подпись `CAdES-BES`; в демо и тестах — `FakeBrowserSigner`).
- **Переиспользование УПД 5.03.** Генерация исходящего УПД XML (Приказ ФНС № ЕД-7-26/970@, кодировка `windows-1251`, функции `СЧФДОП` и `ДОП`, ставки НДС УСН 5%/7%, коды «Честного ЗНАКа») переиспользует `packages/shared/src/upd-xml.ts`. Старые форматы ТОРГ-12 (551@) и Акта (552@), отменённые с 01.01.2026, не реализуются.
- **Поддержка МЧД (формат 003).** При подписании документа сотрудником (УКЭП физлица) вместе с подписью передаётся регистрационный GUID МЧД (из настроек подключения по умолчанию или выбранный в диалоге подписания).
- **Модульная принадлежность.** ЭДО работает в рамках модуля `trade` (торговля и документы) и включается по организациям; при включённом `marking` автоматически подтягивает коды маркировки в УПД.

## 2. Модель данных (Postgres + RLS)

Все таблицы мультитенантны (`workspace_id` + RLS + составные FK `(workspace_id, ...)`):

1. **`edo_connections`** — подключение организации к оператору ЭДО (уникальность `(workspace_id, organization_id, provider)`):
   - `id`, `workspace_id`, `organization_id` (FK `organizations`), `provider` (`diadoc` | `sbis` | `edo_lite` | `fake`), `env` (`sandbox` | `production`), `enabled`;
   - `box_id` (идентификатор ящика организации у оператора), `fns_participant_id` (идентификатор участника ЭДО, например `2BM-...`), `mchd_default_guid` (GUID МЧД по умолчанию);
   - `sync_enabled`, `sync_interval_min` (по умолчанию 5), `last_event_cursor`, `last_sync_at`, `last_error`.
2. **`edo_counterparty_boxes`** — кэш ящиков контрагентов и статуса роуминга (уникальность `(workspace_id, counterparty_id, provider)`):
   - `id`, `workspace_id`, `counterparty_id` (FK `counterparties`), `provider`, `box_id`, `fns_participant_id`, `roaming_status` (`active` | `invited` | `not_found` | `rejected`), `checked_at`.
3. **`edo_documents`** — реестр всех исходящих и входящих документов ЭДО:
   - `id`, `workspace_id`, `connection_id` (FK `edo_connections`), `organization_id`, `counterparty_id` (nullable для входящего с новым ИНН до сопоставления), `source_doc_id` (FK `documents`, nullable для входящего до создания «Поступления»);
   - `direction` (`out` | `in`), `doc_type` (`upd` | `ukd` | `nonformal`), `upd_function` (`СЧФДОП` | `ДОП` | null);
   - `status`: `draft` | `prepared` | `sent` | `delivered` | `awaiting_sign` | `signed` | `rejected` | `amendment_requested` | `revoked` | `error`;
   - `external_message_id`, `external_entity_id`, `file_name` (для УПД строго равен `ИдФайл`), `doc_number`, `doc_date`, `total_amount`;
   - `content_attachment_id` (точные байты XML CP1251 или PDF в S3/attachments — **неизменяемы после `prepared`**, чтобы подпись всегда совпадала с файлом), `signature_attachment_id` (`.sig`), `title2_attachment_id` (2-й титул покупателя для входящего УПД), `mchd_guid`, `rejection_reason`, `last_error`, `sent_at`, `signed_at`.
   - Частичный уникальный индекс `(workspace_id, connection_id, external_entity_id) WHERE external_entity_id IS NOT NULL` — идемпотентность входящих.
4. **`edo_events`** — неизменяемый журнал смены статусов и событий оператора (`edo_doc_id`, `event_type`, `status_from`, `status_to`, `external_event_id`, `payload` jsonb, `created_at`).
5. **`edo_sync_runs`** — журнал проходов воркера (`connection_id`, `trigger`: `scheduled` | `manual`, `status`: `running` | `ok` | `auth_expired` | `error`, `fetched_count`, `updated_count`, `error_text`, `started_at`, `finished_at`). Частичный уникальный индекс `(workspace_id, connection_id) WHERE status = 'running'` исключает параллельные проходы; зависший проход (>15 мин) закрывается ошибкой.

## 3. Хранение секретов и переменные окружения

- Учётные данные организации хранятся в `workspace_secrets` (шифрование `SECRETS_KEY`, см. `secrets.md`) под ключами:
  - `edo.<connectionId>.login`, `edo.<connectionId>.password`, `edo.<connectionId>.api_key`;
  - `edo.<connectionId>.token`, `edo.<connectionId>.token_expires_at` (кэш сессионного токена).
- Серверные переменные окружения (`apps/api/src/env.ts` и `apps/worker`):
  - `EDO_DIADOC_DEV_KEY` — ключ разработчика FutureERP (`developerKey` из партнёрской программы Контура);
  - `EDO_SANDBOX_FAKE=1` — включает `FakeEdoAdapter` для локального демо и автотестов (в проде выключен).

## 4. Единый интерфейс адаптера (`packages/db/src/edo/adapter.ts`)

```ts
export interface EdoAdapter {
  readonly provider: EdoProvider;
  testConnection(ctx: EdoAuthContext): Promise<{ ok: boolean; boxes: EdoOrgBox[]; error?: string }>;
  findCounterpartyBox(ctx: EdoAuthContext, inn: string, kpp?: string): Promise<EdoCounterpartyBoxResult>;
  sendFormalUpd(ctx: EdoAuthContext, req: SendFormalUpdRequest): Promise<EdoSendResult>;
  sendNonformal(ctx: EdoAuthContext, req: SendNonformalRequest): Promise<EdoSendResult>;
  pollEvents(ctx: EdoAuthContext, cursor: string | null): Promise<{ events: EdoRemoteEvent[]; nextCursor: string | null }>;
  downloadContent(ctx: EdoAuthContext, messageId: string, entityId: string): Promise<{ bytes: Uint8Array; fileName: string }>;
  sendBuyerTitle(ctx: EdoAuthContext, req: SendBuyerTitleRequest): Promise<void>;
  rejectDocument(ctx: EdoAuthContext, req: RejectEdoRequest): Promise<void>;
  requestAmendment(ctx: EdoAuthContext, req: AmendmentEdoRequest): Promise<void>;
}
```

Реализации адаптеров:
- **`DiadocAdapter`** (#1527) — REST API Контур.Диадок (`https://diadoc-api.kontur.ru`, тестовый контур `https://diadoc-api-test.kontur.ru`). Заголовок `Authorization: DiadocAuth ddauth_api_client_id=<developerKey>, ddauth_token=<token>`. Отправка через `POST /V3/PostMessage` (структура `DocumentAttachments` + `SignedContent` + `PowerOfAttorneyToPost`), события через `GET /V7/GetNewEvents`.
- **`SbisAdapter`** (#1531) — JSON-RPC 2.0 (`https://online.sbis.ru/service/?srv=1`). Заголовок `X-SBISSessionID` / `X-SBISAccessToken`, обязательный `User-Agent`. Токен сессии кэшируется в `workspace_secrets` (жёсткий лимит СБИС: не более 5 активных сессий на пользователя и 300 вызовов auth/мин с IP).
- **`EdoLiteAdapter`** (#1531) — REST API ЭДО Лайт (ЦРПТ), переиспользует авторизацию True API ЧЗ (токен 10 ч). Хранит счётчик исходящих документов за календарный год по ИНН и предупреждает при приближении к лимиту 1000/год.
- **`FakeEdoAdapter`** (#1526) — детерминированный адаптер для демо и тестов: симулирует отправку, роуминг, подписание контрагентом, отказ и входящие УПД без сети.

## 5. Жизненный цикл документов и связь с учётом

### Исходящий поток (#1528)
1. Пользователь открывает **проведённый** документ (`sale` — реализация, акт услуг, либо `invoice`/договор в PDF) и нажимает «Отправить по ЭДО».
2. `POST /edo/outgoing/prepare` проверяет наличие ящика контрагента (при отсутствии ищет через `findCounterpartyBox`), собирает байты файла (`buildUpdXml` + `encodeCp1251` из `upd-xml.ts` либо PDF печатной формы), сохраняет их во вложения (`content_attachment_id`), создаёт/обновляет `edo_documents` в статусе `prepared` и возвращает `dataBase64` + `fileName`.
3. Браузер подписывает `dataBase64` через `CadesBrowserSigner.signDetached` (КриптоПро) или `FakeBrowserSigner` и отправляет `{ edoDocId, signatureBase64, mchdGuid }` на `POST /edo/outgoing/:id/send`.
4. Сервер сохраняет `.sig` (`signature_attachment_id`), вызывает `adapter.sendFormalUpd` / `sendNonformal`, переводит документ в `sent` и пишет `edo_events`.
5. **Ограничение проведения:** после перехода `edo_documents.status` в `sent`/`delivered`/`signed` отмена проведения связанного документа в `documents` блокируется (`409 edo_document_sent`) до аннулирования в ЭДО.

### Входящий поток (#1530)
1. Воркер получает событие нового входящего документа, скачивает XML/PDF в `attachments`, парсит УПД 5.03 (`parseUpdXml` в `@erp/shared` с декодированием CP1251 → ИНН/КПП продавца, номер, дата, строки, суммы НДС, коды маркировки ЧЗ) и создаёт `edo_documents` (`direction='in'`, `status='awaiting_sign'`).
2. В разделе `/edo` пользователь просматривает печатное представление УПД/PDF и может:
   - **Подписать:** `POST /edo/incoming/:id/prepare-title2` собирает XML 2-го титула покупателя (приказ 970@), браузер подписывает его УКЭП, `POST /edo/incoming/:id/sign` отправляет 2-й титул оператору → статус `signed`.
   - **Отклонить / запросить уточнение:** `POST /edo/incoming/:id/reject` или `request-amendment` с причиной.
   - **Создать «Поступление»:** `POST /edo/incoming/:id/create-purchase` создаёт черновик документа `purchase`, подбирает контрагента по ИНН/КПП и сопоставляет строки по `partner_codes` / артикулу / наименованию (несопоставленные строки подсвечиваются в диалоге).

## 6. API, фоновый воркер и интерфейс

- **HTTP API (`/edo/*`):**
  - `GET /edo/connections`, `PUT /edo/connections/:orgId`, `POST /edo/connections/:id/test` — только `admin`.
  - `GET /edo/counterparties/:id/box`, `POST /edo/counterparties/:id/check-box` — поиск/проверка ящика контрагента.
  - `POST /edo/outgoing/prepare`, `POST /edo/outgoing/:id/send` — права редактирования исходного документа.
  - `GET /edo/documents`, `GET /edo/documents/:id`, `GET /edo/documents/:id/preview` — реестр и карточка ЭДО.
  - `POST /edo/incoming/:id/prepare-title2`, `POST /edo/incoming/:id/sign`, `POST /edo/incoming/:id/reject`, `POST /edo/incoming/:id/create-purchase`.
  - `POST /edo/sync`, `GET /edo/sync-runs` — ручной запуск и журнал синхронизации.
- **Фоновый воркер (`apps/worker/src/edo-sync.ts`, #1529):**
  - `runEdoSyncOnce` запускается по расписанию (раз в 2–5 мин), обходит активные `edo_connections`, забирает события `pollEvents(cursor)`, обновляет статусы `edo_documents`, фиксирует `edo_events`, публикует outbox-событие `edo.document_updated` (realtime обновление кэша TanStack Query) и создаёт уведомления при подписании/отказе/новом входящем.
- **Интерфейс (`apps/web/src/app/edo/` и `settings/edo.tsx`):**
  - В карточке документа (`DocumentPage.tsx`): кнопка «Отправить по ЭДО» и статус-бейдж с переходом к истории ЭДО.
  - Раздел `/edo`: вкладки **Обзор**, **Исходящие**, **Входящие** (с счётчиком неподписанных), **Журнал синхронизации**.
  - Раздел `/settings/edo`: настройка оператора по организациям, тест подключения, GUID МЧД по умолчанию, ссылка на инструкцию по КриптоПро и МЧД.

## 7. Перспектива (Этап 4): ЭТрН / ГИС ЭПД

С 1 сентября 2026 года электронные транспортные накладные (140-ФЗ) обязательны для коммерческих автоперевозок. Архитектура `edo_connections` и браузерного подписания `cades-signer.ts` позволяет добавить контур ИС ЭПД поверх тех же подключений Диадок/СБИС как отдельное расширение модуля `transport` (титулы 1–4 из экрана рейсов `trips.md`).
