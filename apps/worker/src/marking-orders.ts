/* Задача воркера marking.poll_order: забрать готовые коды заказа из СУЗ в реестр (п. 7 плана, задача 1378).

   Работает под ролью app_user в контексте арендатора: RLS действует, секреты доступов читаются тем же путём, что в API.
   СУЗ готовит заказ не сразу, поэтому задача не падает на «ещё не готово», а переносит следующую попытку на минуту вперёд;
   после POLL_MAX_TRIES попыток заказ остаётся в `polling`, а последняя попытка завершается ошибкой (видно в журнале задач).
   Ошибка связи СУЗ — обычная ошибка задачи: она повторяется с экспоненциальной паузой. */
import { jobs, MARKING_POLL_ORDER_JOB, pollMarkingOrder, withContext, type MarkingPollResult, type Sql } from '@erp/db';

/** Сколько раз переносить опрос (минута на попытку — примерно полчаса ожидания выдачи) */
const POLL_MAX_TRIES = 30;
const POLL_DELAY_MS = 60_000;

export async function runMarkingPollOrder(sql: Sql, workspaceId: string, orderId: string): Promise<MarkingPollResult> {
  return withContext(sql, { workspaceId }, db => pollMarkingOrder(db, workspaceId, orderId), 'app_user');
}

/** Планирование следующей попытки: заказ ещё в работе у СУЗ */
export async function scheduleMarkingPoll(sql: Sql, workspaceId: string, orderId: string, tries: number): Promise<void> {
  await withContext(sql, {}, db => db.insert(jobs).values({
    workspaceId,
    type: MARKING_POLL_ORDER_JOB,
    payload: { orderId, tries },
    runAt: new Date(Date.now() + POLL_DELAY_MS),
    maxAttempts: 5,
  }), 'app_worker');
}

export const MARKING_POLL_MAX_TRIES = POLL_MAX_TRIES;
