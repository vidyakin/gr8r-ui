/* Ночная синхронизация статусов кодов с «Честным ЗНАКом» (задача 1380, docs/plans/2026-11-07-marking.md, п. 11).
   Проход воркера, как runFleetOnce: раз в час перебираем арендаторов с модулем `marking`, у организаций с выбранными
   товарными группами проверяем час синхронизации (marking_settings.sync_hour по часовому поясу воркспейса) и запускаем
   проход, если сегодняшний успешный проход ещё не было. Сама работа и журнал — в packages/db/src/marking-sync.ts;
   повторный проход идемпотентен: неудачная попытка повторяется не чаще раза в час, успешная — раз в сутки. */
import { and, asc, eq, isNull } from 'drizzle-orm';
import {
  markingSettings, markingSyncDue, modulesByWorkspace, organizations, syncOrganizationMarkingCodes, withContext, workspaces, type Sql,
} from '@erp/db';
import { dateInTimezone, wallClock } from '@erp/shared';

/** Число запущенных проходов синхронизации за проход воркера */
export async function runMarkingSyncOnce(sql: Sql, at: Date = new Date()): Promise<number> {
  const list = await withContext(sql, {}, db => db.select({ id: workspaces.id, timezone: workspaces.timezone }).from(workspaces), 'app_worker');
  const modules = await modulesByWorkspace(sql);
  let started = 0;
  for (const ws of list) {
    if (!modules.get(ws.id)?.has('marking')) continue; // модуль «Маркировка» в тарифе выключен
    const hour = wallClock(at, ws.timezone).getUTCHours();
    const today = dateInTimezone(ws.timezone, at);
    started += await withContext(
      sql,
      { workspaceId: ws.id },
      async db => {
        // Организации с сохранёнными настройками: пустой набор групп ниже означает «маркировка выключена» — ночью не ходим в ЧЗ
        const candidates = await db.select({ organizationId: markingSettings.organizationId, syncHour: markingSettings.syncHour, groups: markingSettings.enabledGroups })
          .from(markingSettings)
          .innerJoin(organizations, and(eq(organizations.workspaceId, markingSettings.workspaceId), eq(organizations.id, markingSettings.organizationId)))
          .where(and(eq(markingSettings.workspaceId, ws.id), isNull(organizations.archivedAt)))
          .orderBy(asc(markingSettings.organizationId));
        let count = 0;
        for (const org of candidates) {
          if (!org.groups.length) continue;
          if (!await markingSyncDue(db, ws.id, org.organizationId, { syncHour: org.syncHour, hour, today, timezone: ws.timezone, at })) continue;
          try {
            await syncOrganizationMarkingCodes(db, { workspaceId: ws.id, memberId: null }, org.organizationId, 'nightly');
            count++;
          } catch {
            // один сбой (например, параллельный ручной запуск) не останавливает остальные организации и воркер
          }
        }
        return count;
      },
      'app_worker',
    );
  }
  return started;
}
