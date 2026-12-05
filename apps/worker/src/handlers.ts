/* Обработчики воркера. События outbox → запуск автоматизаций (flows/triggers.ts). Задачи jobs: служебная noop, DDL по белому списку
   (индексы полей конструктора), PDF печатных форм, ZIP-архив выгрузки счетов, закрытие периода (production.close_period)
   и выполнение запусков автоматизаций (flow.run). */
import { and, eq, inArray } from 'drizzle-orm';
import { BANK_SYNC_JOB, EMAIL_SEND_JOB, syncMailbox, sendQueuedEmail, buildPrintData, OBJECT_REPORT_JOB, runScheduledObjectReport, renderContractDocxFile, renderContractHtml, renderDocumentHtml, settlementActHtml, transportWaybillPrintData, DISTRIBUTE_JOB, GEOCODE_JOB, OPTIMIZE_JOB, executeRoutingRun, runGeocode, createFieldIndex, integrationRuntime, processYooPayment, syncConnection, YOOKASSA_PAYMENT_JOB, addVersion, createAttachment, contractFiles, documentExports, documentFiles, documents, dropFieldIndex, entities, events, fields, getEstimateImport, isUuid, jobs, processDeliveryNotification, saveEstimateImportAi, withContext, type Db, type Sql } from '@erp/db';
import { DELIVERY_CARRIER_TRACK_JOB, DELIVERY_NOTIFY_JOB, FIELD_TYPES, renderPrintForm, renderTransportWaybill, TransientError, type EstimatePdfRegion, type EstimateTableFile, type FieldType, type PrintForm } from '@erp/shared';
import { IC_SYNC_JOB, registerIcChange, loadRequestForHook, markRequestHookSent, MARKING_POLL_DOCUMENT_JOB, MARKING_POLL_ORDER_JOB } from '@erp/db';
import { runCarrierTrackJob } from './delivery-carriers';
import { extractEstimateRegions, extractEstimateRows } from './ai/estimate-extract';
import { resolveWorkspaceLlmConfig } from './ai/llm';
import { sync1cChannel } from './integrations-1c-sync';
import { runClosePeriod } from './production-closing';
import { MARKING_POLL_MAX_TRIES, runMarkingPollOrder, scheduleMarkingPoll } from './marking-orders';
import { MARKING_DOCUMENT_POLL_MAX_TRIES, runMarkingPollDocument, scheduleMarkingDocumentPoll } from './marking-docs';
import { executeRun } from './flows/engine';
import { startRunsForEvent } from './flows/triggers';
import { enqueueWebhooksForEvent } from './webhooks';
import { renderPdf } from './pdf/render';
import { archiveStoreFromEnv, pdfStoreFromEnv, type PdfStore } from './pdf/storage';
import { createZip, type ZipEntry } from './pdf/zip';
import { handleKbIndexItem, KB_INDEX_JOB } from './kb-index';
import { telephonyJobHandlers } from './telephony';

export type EventRow = typeof events.$inferSelect;
export type JobRow = typeof jobs.$inferSelect;

/** Вызывается для каждого события из outbox внутри транзакции (под ролью app_worker, RLS обходится).
    Подбирает опубликованные включённые flow с подходящим триггером и ставит их запуски в очередь; сами шаги выполняет задача flow.run
    под ролью app_user в контексте арендатора. */
export async function handleEvent(event: EventRow, db: Db): Promise<void> {
  await registerIcChange(db, event);
  await startRunsForEvent(db, event);
  await enqueueWebhooksForEvent(db, event);
}

/** Что получает обработчик задачи. Транзакцию на время долгой операции держать нельзя (CREATE INDEX CONCURRENTLY ждёт
    все открытые транзакции), поэтому чтение метаданных — короткие вызовы `read`, а DDL идёт на своём подключении */
export interface JobContext {
  /** Короткая транзакция под ролью app_worker (BYPASSRLS) */
  read: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
  /** Подключение роли-владельца (DATABASE_URL_DDL); null — не настроено */
  ddl: Sql | null;
  /** Пул рантайма: задачи арендатора открывают из него транзакции под app_user */
  sql: Sql;
}

export const makeJobContext = (sql: Sql, ddl: Sql | null): JobContext => ({ read: fn => withContext(sql, {}, fn, 'app_worker'), ddl, sql });

/** Хранилище PDF (PDF_STORE=db по умолчанию; s3 — заготовка); тесты подменяют его */
export const pdfRuntime: { store: PdfStore; render: typeof renderPdf } = { store: pdfStoreFromEnv(), render: renderPdf };

/** Хранилище архивов выгрузки (ZIP) — тот же bytea, что у PDF, но своя таблица (document_exports) */
export const archiveRuntime: { store: PdfStore } = { store: archiveStoreFromEnv() };

/** Имя файла счёта внутри архива: номер счёта без небезопасных символов (буквы любого алфавита остаются);
    одинаковые номера не сливаются — к второму добавляется порядковый номер */
export function archiveFileName(number: string | null, documentId: string, used: Set<string>): string {
  const base = (number ?? '').trim().replace(/[^\p{L}\p{N}._-]+/gu, '_') || `invoice-${documentId.slice(0, 8)}`;
  let name = `${base}.pdf`;
  for (let i = 2; used.has(name); i++) name = `${base}-${i}.pdf`;
  used.add(name);
  return name;
}

/** Поле, по которому строится индекс, — по метаданным из БД, а не по содержимому задачи: из payload берётся только uuid поля */
async function loadIndexTarget(job: JobRow, h: JobContext) {
  const fieldId = (job.payload as { fieldId?: unknown }).fieldId;
  if (!isUuid(fieldId)) throw new Error('index job: payload.fieldId must be a uuid');
  return h.read(async db => {
    const [row] = await db
      .select({ id: fields.id, key: fields.key, type: fields.type, filterable: fields.filterable, archivedAt: fields.archivedAt, entityId: entities.id, entityKey: entities.key, entityArchivedAt: entities.archivedAt })
      .from(fields)
      .innerJoin(entities, eq(entities.id, fields.entityId))
      .where(and(eq(fields.id, fieldId), eq(fields.workspaceId, job.workspaceId)))
      .limit(1);
    const eligible = !!row && row.filterable && !row.archivedAt && !row.entityArchivedAt && FIELD_TYPES.includes(row.type as FieldType);
    return { fieldId, eligible, target: row ? { fieldId, key: row.key, type: row.type as FieldType, entityId: row.entityId, entityKey: row.entityKey } : null };
  });
}

const needDdl = (h: JobContext) => {
  if (!h.ddl) throw new Error('DATABASE_URL_DDL is not configured: the worker cannot run DDL');
  return h.ddl;
};

/** Дублирование заявки на модули в вебхук лидов оператора (OPERATOR_LEAD_HOOK_URL, задача 1208); тесты подменяют fetch и адрес */
export const requestHookRuntime: { fetch: (input: string, init: RequestInit) => Promise<Response>; url: () => string | undefined } = { fetch: (input, init) => fetch(input, init), url: () => process.env.OPERATOR_LEAD_HOOK_URL?.trim() || undefined };

/** Реестр обработчиков фоновых задач по jobs.type. Задачи работают по состоянию метаданных на момент выполнения
    (а не на момент постановки), поэтому порядок задач и повторы безопасны */
export const jobHandlers: Record<string, (job: JobRow, h: JobContext) => Promise<void>> = {
  ...telephonyJobHandlers,
  /** Служебная задача для проверки очереди */
  noop: async () => {},
  [IC_SYNC_JOB]: async (job, h) => {
    const channelId = job.payload.channelId;
    if (!isUuid(channelId)) throw new Error('1c.sync job: payload.channelId must be a uuid');
    await sync1cChannel(h.sql, job, channelId);
  },
  /** Исходящее письмо (задача 1092): SMTP через nodemailer. Временная ошибка — повтор с паузой (до 5 попыток), затем failed;
      окончательная (пароль, адрес, вложение) — сразу failed без повтора. PDF печатной формы собирается здесь же */
  [EMAIL_SEND_JOB]: async (job, h) => {
    const emailId = (job.payload as { emailId?: unknown }).emailId;
    if (!isUuid(emailId)) throw new Error('email.send job: payload.emailId must be a uuid');
    await sendQueuedEmail(h.sql, job.workspaceId, emailId, { attempts: job.attempts, maxAttempts: job.maxAttempts }, {
      renderPrintPdf: async (db, m) => {
        const html = await renderDocumentHtml(db, m.documentId, m.form, { templateId: m.templateId, memberId: m.memberId });
        const bytes = await pdfRuntime.render(html, m.form);
        const [doc] = await db.select({ number: documents.number }).from(documents).where(eq(documents.id, m.documentId)).limit(1);
        return { filename: `${doc?.number ?? 'document'}-${m.form}.pdf`.replace(/[^\p{L}\p{N}._-]+/gu, '_'), data: bytes };
      },
    });
  },
  /** Входящие письма INBOX: курсор и идемпотентность обеспечивает сервис арендатора */
  'email.sync': async (job, h) => {
    const mailboxId = (job.payload as { mailboxId?: unknown }).mailboxId;
    if (!isUuid(mailboxId)) throw new Error('email.sync job: payload.mailboxId must be a uuid');
    await syncMailbox(h.sql, job.workspaceId, mailboxId);
  },
  /** Уведомление клиенту о доставке (задача 1217): email / SMS / мессенджер с журналом */
  [DELIVERY_NOTIFY_JOB]: async (job, h) => {
    const notificationId = (job.payload as { notificationId?: unknown }).notificationId;
    if (!isUuid(notificationId)) throw new Error('delivery.notify job: payload.notificationId must be a uuid');
    await processDeliveryNotification(h.sql, job.workspaceId, notificationId, { attempts: job.attempts, maxAttempts: job.maxAttempts });
  },
  /** Синхронизация трекинга отправления ТК (задача 1215) */
  [DELIVERY_CARRIER_TRACK_JOB]: async (job, h) => {
    const deliveryId = (job.payload as { deliveryId?: unknown }).deliveryId;
    if (!isUuid(deliveryId)) throw new Error('delivery.carrier_track job: payload.deliveryId must be a uuid');
    await runCarrierTrackJob(h.sql, job.workspaceId, deliveryId);
  },
  /** Заявка арендатора на модули → лид в вебхук лидов оператора. Адрес не задан — ничего не делает; не 2xx или сбой сети — ошибка, задача повторится */
  'module_request.notify': async (job, h) => {
    const url = requestHookRuntime.url();
    if (!url) return;
    const id = (job.payload as { requestId?: unknown }).requestId;
    if (!isUuid(id)) throw new Error('module_request.notify: payload.requestId must be a uuid');
    const r = await h.read(db => loadRequestForHook(db, id));
    if (!r || r.hookSentAt) return;
    const contact = r.contact.trim();
    const body = {
      name: `${r.workspaceName}: заявка на модули`,
      company: r.workspaceName,
      [contact.includes('@') ? 'email' : 'phone']: contact,
      comment: [`Модули: ${r.modules.join(', ')}`, r.comment, `Арендатор: ${r.workspaceSlug}${r.requestedBy ? `, от ${r.requestedBy}` : ''}`].filter(Boolean).join('\n'),
      utm_source: 'erp-module-request',
    };
    const res = await requestHookRuntime.fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`lead hook responded ${res.status}`);
    await h.read(db => markRequestHookSent(db, id));
  },
  /** Построить индекс по выражению для поля сущности. Пропускается, если поле уже не требует индекса (удалено, скрыто, не filterable) */
  'index.create': async (job, h) => {
    const { eligible, target } = await loadIndexTarget(job, h);
    if (!eligible || !target) return;
    await createFieldIndex(needDdl(h), target);
  },
  /** Удалить индекс поля. Пропускается, если поле снова требует индекса (восстановлено раньше, чем сработала задача) */
  'index.drop': async (job, h) => {
    const { fieldId, eligible } = await loadIndexTarget(job, h);
    if (eligible) return;
    await dropFieldIndex(needDdl(h), fieldId);
  },
  /** Загрузка операций банка по подключению через общий импорт выписки. Ошибка ключа записывается в подключение без повтора,
      временный сбой банка — повтор с паузой. Повторная загрузка того же окна дублей не создаёт (ключ документа) */
  [BANK_SYNC_JOB]: async (job, h) => {
    const connectionId = (job.payload as { connectionId?: unknown }).connectionId;
    if (!isUuid(connectionId)) throw new Error('bank.sync job: payload.connectionId must be a uuid');
    await syncConnection(h.sql, job.workspaceId, connectionId, integrationRuntime.deps);
  },
  /** Проверка платежа ЮКассы после вебхука: статус перепроверяется запросом к API, успех → «Поступление на счёт». Идемпотентно */
  [YOOKASSA_PAYMENT_JOB]: async (job, h) => {
    const paymentId = (job.payload as { paymentId?: unknown }).paymentId;
    if (typeof paymentId !== 'string' || !paymentId || paymentId.length > 64) throw new Error('yookassa.payment job: payload.paymentId must be a string');
    await processYooPayment(h.sql, job.workspaceId, paymentId, integrationRuntime.deps);
  },
  /** Геокодирование адреса доставки или точки рейса (задача 1213); временный сбой провайдера — повтор, на последней попытке — статус ошибки */
  [GEOCODE_JOB]: async (job, h) => {
    const p = job.payload as { kind?: unknown; id?: unknown };
    if ((p.kind !== 'delivery' && p.kind !== 'stop') || !isUuid(p.id)) throw new Error('routing.geocode job: payload.kind and payload.id are required');
    await runGeocode(h.sql, job.workspaceId, p.kind, p.id, job.attempts >= job.maxAttempts);
  },
  /** «Распределить» на день и «Оптимизировать порядок» рейса: ошибка записывается в запуск, задача не повторяется (рейсы не должны задвоиться) */
  [DISTRIBUTE_JOB]: async (job, h) => {
    const p = job.payload as { runId?: unknown; vehicleIds?: unknown };
    if (!isUuid(p.runId)) throw new Error('routing.distribute job: payload.runId must be a uuid');
    await executeRoutingRun(h.sql, job.workspaceId, p.runId, { vehicleIds: Array.isArray(p.vehicleIds) ? p.vehicleIds.filter(isUuid) : null });
  },
  [OPTIMIZE_JOB]: async (job, h) => {
    const p = job.payload as { runId?: unknown; reorder?: unknown };
    if (!isUuid(p.runId)) throw new Error('routing.optimize job: payload.runId must be a uuid');
    await executeRoutingRun(h.sql, job.workspaceId, p.runId, { reorder: p.reorder !== false });
  },
  /** Сводка о ходе объекта по расписанию (задача 1277): уведомления получателям, ссылка на объект, last_sent_at.
      Повтор задачи в том же окне ничего не делает: расписание перепроверяется по времени воркспейса */
  [OBJECT_REPORT_JOB]: async (job, h) => {
    const p = job.payload as { scheduleId?: unknown; at?: unknown };
    if (!isUuid(p.scheduleId)) throw new Error('object.progress_report job: payload.scheduleId must be a uuid');
    if (!job.workspaceId) return;
    // окно проверяется на момент постановки задачи: задержка очереди не сдвигает день и время отправки
    const at = typeof p.at === 'string' && !Number.isNaN(Date.parse(p.at)) ? new Date(p.at) : new Date();
    await withContext(h.sql, { workspaceId: job.workspaceId, system: true }, db => runScheduledObjectReport(db, p.scheduleId as string, at));
  },
  /** Заказ кодов маркировки: СУЗ готовит его не сразу — незавершённый опрос переносим на минуту вперёд.
      Готовые коды попадают в реестр (`marking_codes`) блоки по 1000, повторный опрос не дублирует их */
  [MARKING_POLL_ORDER_JOB]: async (job, h) => {
    const payload = job.payload as { orderId?: unknown; tries?: unknown };
    if (!isUuid(payload.orderId)) throw new Error('marking.poll_order job: payload.orderId must be a uuid');
    const tries = typeof payload.tries === 'number' && Number.isInteger(payload.tries) && payload.tries >= 0 ? payload.tries : 0;
    const result = await runMarkingPollOrder(h.sql, job.workspaceId, payload.orderId);
    if (result.status !== 'sent' && result.status !== 'polling') return;
    if (tries >= MARKING_POLL_MAX_TRIES) throw new Error('marking.poll_order job: the CRPT order is still not ready');
    await scheduleMarkingPoll(h.sql, job.workspaceId, payload.orderId, tries + 1);
  },
  /** Документ ЧЗ выпуска (отчёт о нанесении, ввод в оборот): пока ЧЗ его обрабатывает, опрос переносится на минуту.
      Принятый отчёт переводит коды в `applied` и готовит ввод в оборот; принятый ввод — в `introduced` */
  [MARKING_POLL_DOCUMENT_JOB]: async (job, h) => {
    const payload = job.payload as { documentId?: unknown; tries?: unknown };
    if (!isUuid(payload.documentId)) throw new Error('marking.poll_document job: payload.documentId must be a uuid');
    const tries = typeof payload.tries === 'number' && Number.isInteger(payload.tries) && payload.tries >= 0 ? payload.tries : 0;
    const state = await runMarkingPollDocument(h.sql, job.workspaceId, payload.documentId);
    const document = state.documents.find(row => row.id === payload.documentId);
    if (!document || (document.status !== 'sent' && document.status !== 'processing')) return;
    if (tries >= MARKING_DOCUMENT_POLL_MAX_TRIES) throw new Error('marking.poll_document job: CRPT is still processing the document');
    await scheduleMarkingDocumentPoll(h.sql, job.workspaceId, payload.documentId, tries + 1);
  },
  /** Выполнение (или продолжение после задержки / повтора) запуска автоматизации */
  'flow.run': async (job, h) => {
    const runId = (job.payload as { runId?: unknown }).runId;
    if (!isUuid(runId)) throw new Error('flow.run job: payload.runId must be a uuid');
    await executeRun(h.sql, job.workspaceId, runId);
  },
  /** Индексация документа раздела «Документы» (извлечение текста, чанкинг и опциональные эмбеддинги) */
  [KB_INDEX_JOB]: handleKbIndexItem,
  /** Закрытие периода: косвенные затраты распределяются на выпуски, себестоимость цепочки пересчитывается.
      Результат и предупреждения — в production_cost_closings.totals; ошибка месяца не мешает остальным месяцам периода */
  'production.close_period': async (job, h) => {
    const payload = job.payload as { month?: unknown; through?: unknown; reopen?: unknown };
    await runClosePeriod(h.sql, job.workspaceId, { month: payload.month as string, through: payload.through as string | undefined, reopen: payload.reopen === true });
  },
  /** Печатная форма документа → PDF (headless Chromium). Данные и шаблон те же, что у предпросмотра в браузере.
      Ошибка формирования не повторяется вслепую: файл помечается failed с текстом ошибки, форму можно запросить заново */
  'document.pdf': async (job, h) => {
    const fileId = (job.payload as { fileId?: unknown }).fileId;
    if (!isUuid(fileId)) throw new Error('document.pdf job: payload.fileId must be a uuid');
    const file = await h.read(async db => (await db.select().from(documentFiles).where(eq(documentFiles.id, fileId)).limit(1))[0]);
    if (!file) return; // документ удалён вместе с файлом
    try {
      // та же страница, что в предпросмотре браузера (денежные формы и обычные печатные формы)
      const html = await h.read(db => renderDocumentHtml(db, file.documentId, file.form as PrintForm, { templateId: file.templateId, memberId: file.requestedBy }));
      const bytes = await pdfRuntime.render(html, file.form as PrintForm);
      await h.read(db => pdfRuntime.store.save(db, { id: file.id, workspaceId: file.workspaceId }, bytes));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await h.read(db => db.update(documentFiles).set({ status: 'failed', error: msg.slice(0, 1000), finishedAt: new Date() }).where(eq(documentFiles.id, file.id)));
    }
  },
  /** Договор без документа → PDF (шаблон с назначением «Договор»); файл лежит в contract_files. Ошибка не повторяется вслепую */
  'contract.pdf': async (job, h) => {
    const fileId = (job.payload as { fileId?: unknown }).fileId;
    if (!isUuid(fileId)) throw new Error('contract.pdf job: payload.fileId must be a uuid');
    const file = await h.read(async db => (await db.select().from(contractFiles).where(eq(contractFiles.id, fileId)).limit(1))[0]);
    if (!file) return; // договор удалён вместе с файлом
    try {
      const html = await h.read(db => renderContractHtml(db, { contractId: file.contractId, purpose: 'contract', templateId: file.templateId, memberId: file.requestedBy }));
      const bytes = await pdfRuntime.render(html, 'invoice'); // договор — A4 портрет
      await h.read(db => db.update(contractFiles).set({ status: 'ready', data: Buffer.from(bytes), size: bytes.length, error: null, finishedAt: new Date() }).where(eq(contractFiles.id, file.id)));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await h.read(db => db.update(contractFiles).set({ status: 'failed', error: msg.slice(0, 1000), finishedAt: new Date() }).where(eq(contractFiles.id, file.id)));
    }
  },
  /** DOCX-шаблон договора (задача 1195): заполнение реквизитами, результат — вложение договора/документа;
      повторная генерация той же пары (объект + шаблон) добавляет новую версию того же вложения */
  'document.docx': async (job, h) => {
    const p = job.payload as { attachmentId?: unknown; entityType?: unknown; entityId?: unknown; contractId?: unknown; documentId?: unknown; templateId?: unknown; requestedBy?: unknown; name?: unknown };
    if (!isUuid(p.entityId) || !isUuid(p.templateId)) throw new Error('document.docx job: payload.entityId and payload.templateId must be uuids');
    const entityType = p.entityType === 'document' ? 'document' : 'contract';
    try {
      // рендер под app_worker (RLS обходится), содержимое шаблона и данные договора читаются напрямую
      const bytes = await h.read(db => renderContractDocxFile(db, { contractId: p.contractId as string, documentId: (p.documentId as string) ?? null, templateId: p.templateId as string }));
      const name = `${String(p.name ?? 'document').replace(/\.docx$/i, '')}.docx`;
      const memberId = isUuid(p.requestedBy) ? (p.requestedBy as string) : '';
      // вложение кладём под app_user от имени заказчика (RLS и лимиты места) — как шаг автоматизации
      await withContext(h.sql, { workspaceId: job.workspaceId, system: true }, async db => {
        if (isUuid(p.attachmentId)) await addVersion(db, { workspaceId: job.workspaceId!, memberId, role: 'member' }, p.attachmentId as string, { name, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: bytes });
        else await createAttachment(db, { workspaceId: job.workspaceId!, memberId, role: 'member' }, entityType, p.entityId as string, { name, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', data: bytes });
      });
    } catch (e) {
      // ошибка не повторяется вслепую: вложение создаём с пометкой в имени не нужно — просто логируем и падаем без повторов
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`document.docx failed: ${msg.slice(0, 500)}`);
    }
  },
  /** ИИ-разметка импорта сметы из документа (docx): читает estimate_imports, зовёт модель через
      OpenAI-совместимый API (ai/llm.ts), пишет результат. Нет AI_API_KEY — сразу done без разметки
      (фронт уходит на сопоставление колонок); сеть/429/5xx — TransientError (повтор задачи),
      кривой ответ модели — done с ai_error (тоже fallback, повторять бессмысленно) */
  'estimate.ai_extract': async (job, h) => {
    const p = job.payload as { importId?: unknown; regions?: EstimatePdfRegion[] };
    if (!isUuid(p.importId)) throw new Error('estimate.ai_extract job: payload.importId must be a uuid');
    const importId = p.importId as string;
    const row = await h.read(db => getEstimateImport(db, job.workspaceId!, importId));
    if (row.status !== 'pending') return; // уже размечен: повтор задачи после успеха ничего не делает
    const save = (result: Awaited<ReturnType<typeof extractEstimateRows>> | null, error: string | null) =>
      h.read(async db => {
        await saveEstimateImportAi(db, job.workspaceId!, importId, result, error);
        if (p.regions) await db.update(jobs).set({ payload: { importId } }).where(eq(jobs.id, job.id));
      });
    const cfg = await h.read(db => resolveWorkspaceLlmConfig(db, job.workspaceId!));
    if (!cfg) {
      await save(null, 'AI is not configured: set AI_API_KEY');
      return;
    }
    let result;
    try {
      result = p.regions
        ? await extractEstimateRegions(p.regions, row.hint, cfg)
        : await extractEstimateRows(row.table as EstimateTableFile, row.hint, cfg);
    } catch (e) {
      if (e instanceof TransientError && job.attempts < job.maxAttempts) throw e;
      await save(null, (e instanceof Error ? e.message : String(e)).slice(0, 500));
      return;
    }
    await save(result, null);
  },
  /** Акт сверки взаиморасчётов → PDF. Акт не документ учёта, поэтому файл лежит в document_exports (contentType application/pdf).
      Ошибка формирования не повторяется вслепую: файл помечается failed с текстом, акт можно заказать заново */
  'settlement.act_pdf': async (job, h) => {
    const p = job.payload as { exportId?: unknown; companyId?: unknown; side?: unknown; from?: unknown; to?: unknown; contractId?: unknown; organizationId?: unknown };
    if (!isUuid(p.exportId) || !isUuid(p.companyId)) throw new Error('settlement.act_pdf job: payload.exportId and payload.companyId must be uuids');
    const exportId = p.exportId;
    const row = await h.read(async db => (await db.select().from(documentExports).where(eq(documentExports.id, exportId)).limit(1))[0]);
    if (!row) return;
    try {
      const html = await h.read(db =>
        settlementActHtml(db, job.workspaceId, p.companyId as string, {
          side: p.side === 'supplier' ? 'supplier' : 'customer',
          from: typeof p.from === 'string' ? p.from : undefined,
          to: typeof p.to === 'string' ? p.to : undefined,
          contractId: isUuid(p.contractId) ? p.contractId : null,
          organizationId: isUuid(p.organizationId) ? p.organizationId : null,
        }),
      );
      const bytes = await pdfRuntime.render(html, 'invoice'); // акт — A4 портрет
      await h.read(db => archiveRuntime.store.save(db, { id: row.id, workspaceId: row.workspaceId }, bytes));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await h.read(db => db.update(documentExports).set({ status: 'failed', error: msg.slice(0, 1000), finishedAt: new Date() }).where(eq(documentExports.id, row.id)));
    }
  },
  /** Транспортная накладная → PDF (1214). Файл — в document_exports, как акт сверки; ошибка помечает файл failed, накладную можно заказать заново */
  'transport.waybill_pdf': async (job, h) => {
    const p = job.payload as { exportId?: unknown; waybillId?: unknown };
    if (!isUuid(p.exportId) || !isUuid(p.waybillId)) throw new Error('transport.waybill_pdf job: payload.exportId and payload.waybillId must be uuids');
    const exportId = p.exportId;
    const row = await h.read(async db => (await db.select().from(documentExports).where(eq(documentExports.id, exportId)).limit(1))[0]);
    if (!row) return;
    try {
      const html = await h.read(async db => renderTransportWaybill(await transportWaybillPrintData(db, p.waybillId as string)));
      const bytes = await pdfRuntime.render(html, 'invoice'); // A4 портрет
      await h.read(db => archiveRuntime.store.save(db, { id: row.id, workspaceId: row.workspaceId }, bytes));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await h.read(db => db.update(documentExports).set({ status: 'failed', error: msg.slice(0, 1000), finishedAt: new Date() }).where(eq(documentExports.id, row.id)));
    }
  },
  /** Выгрузка счетов одним ZIP-архивом: PDF печатных форм (та же печать, что у document.pdf) складываются в архив.
      Ошибка формирования не повторяется вслепую: архив помечается failed с текстом ошибки, выгрузку можно заказать заново */
  'billing.export_zip': async (job, h) => {
    const exportId = (job.payload as { exportId?: unknown }).exportId;
    if (!isUuid(exportId)) throw new Error('billing.export_zip job: payload.exportId must be a uuid');
    const row = await h.read(async db => (await db.select().from(documentExports).where(eq(documentExports.id, exportId)).limit(1))[0]);
    if (!row) return; // выгрузка удалена
    if (!row.documentIds.length) {
      await h.read(db => archiveRuntime.store.save(db, { id: row.id, workspaceId: row.workspaceId }, createZip([])));
      return;
    }
    try {
      const docs = await h.read(async db =>
        db.select({ id: documents.id, number: documents.number }).from(documents).where(and(eq(documents.workspaceId, row.workspaceId), inArray(documents.id, row.documentIds))),
      );
      const byId = new Map(docs.map(d => [d.id, d]));
      const used = new Set<string>();
      const entries: ZipEntry[] = [];
      for (const id of row.documentIds) {
        const doc = byId.get(id);
        if (!doc) continue; // счёт удалён после заказа выгрузки
        const html = await h.read(async db => renderPrintForm('invoice', await buildPrintData(db, doc.id)));
        const bytes = await pdfRuntime.render(html, 'invoice');
        entries.push({ name: archiveFileName(doc.number, doc.id, used), data: bytes });
      }
      await h.read(db => archiveRuntime.store.save(db, { id: row.id, workspaceId: row.workspaceId }, createZip(entries)));
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await h.read(db => db.update(documentExports).set({ status: 'failed', error: msg.slice(0, 1000), finishedAt: new Date() }).where(eq(documentExports.id, row.id)));
    }
  },
};
