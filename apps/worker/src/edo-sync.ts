/* Периодическая синхронизация статусов и входящих документов ЭДО в фоновом воркере (задача #1529). */
import { and, asc, eq, isNull } from 'drizzle-orm';
import {
  edoConnections, edoSyncDue, modulesByWorkspace, organizations, syncEdoConnection, withContext, workspaces, type Sql,
} from '@erp/db';

/** Число запущенных проходов синхронизации ЭДО за тик воркера */
export async function runEdoSyncOnce(sql: Sql, at: Date = new Date()): Promise<number> {
  const list = await withContext(sql, {}, db => db.select({ id: workspaces.id }).from(workspaces), 'app_worker');
  const modules = await modulesByWorkspace(sql);
  let started = 0;

  for (const ws of list) {
    if (!modules.get(ws.id)?.has('trade')) continue;
    started += await withContext(
      sql,
      { workspaceId: ws.id },
      async db => {
        const conns = await db
          .select({
            id: edoConnections.id,
            enabled: edoConnections.enabled,
            syncEnabled: edoConnections.syncEnabled,
            syncIntervalMin: edoConnections.syncIntervalMin,
            lastSyncAt: edoConnections.lastSyncAt,
          })
          .from(edoConnections)
          .innerJoin(organizations, and(eq(organizations.workspaceId, edoConnections.workspaceId), eq(organizations.id, edoConnections.organizationId)))
          .where(and(eq(edoConnections.workspaceId, ws.id), eq(edoConnections.enabled, true), eq(edoConnections.syncEnabled, true), isNull(organizations.archivedAt)))
          .orderBy(asc(edoConnections.id));

        let count = 0;
        for (const conn of conns) {
          if (!edoSyncDue(conn, at)) continue;
          try {
            await syncEdoConnection(db, { workspaceId: ws.id, memberId: null }, conn.id, 'scheduled');
            count++;
          } catch {
            // Сбой одного подключения (или параллельный ручной запуск) не останавливает остальные
          }
        }
        return count;
      },
      'app_worker',
    );
  }
  return started;
}
