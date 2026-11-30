/* Задача воркера marking.poll_document: опрос документа ЧЗ выпуска (задача 1379, docs/plans/2026-11-07-marking.md, п. 9).

   СУЗ/True API обрабатывают отчёт о нанесении и ввод в оборот не сразу. Пока документ в статусе `sent`/`processing`,
   задача переносится на минуту; после принятия отчёта сервис (`packages/db/src/marking-production.ts`) сам переводит
   коды `printed → applied` и готовит ввод в оборот, после принятия ввода — `applied → introduced`. Ввод отправляется
   по токену True API (подпись пользователя для него не нужна: ключи на сервере не хранятся).

   Работает под ролью app_user в контексте арендатора, как marking.poll_order: RLS действует, секреты читаются тем же путём. */
import { jobs, MARKING_POLL_DOCUMENT_JOB, pollMarkingDocumentById, withContext, type ProductionMarkingState, type Sql } from '@erp/db';

/** Сколько раз переносить опрос (минута на попытку — примерно полчаса ожидания обработки документа) */
const POLL_MAX_TRIES = 30;
const POLL_DELAY_MS = 60_000;

export async function runMarkingPollDocument(sql: Sql, workspaceId: string, documentId: string): Promise<ProductionMarkingState> {
  return withContext(sql, { workspaceId }, db => pollMarkingDocumentById(db, { workspaceId, memberId: null }, documentId), 'app_user');
}

/** Планирование следующей попытки: ЧЗ ещё обрабатывает документ */
export async function scheduleMarkingDocumentPoll(sql: Sql, workspaceId: string, documentId: string, tries: number): Promise<void> {
  await withContext(sql, {}, db => db.insert(jobs).values({
    workspaceId,
    type: MARKING_POLL_DOCUMENT_JOB,
    payload: { documentId, tries },
    runAt: new Date(Date.now() + POLL_DELAY_MS),
    maxAttempts: 5,
  }), 'app_worker');
}

export const MARKING_DOCUMENT_POLL_MAX_TRIES = POLL_MAX_TRIES;
