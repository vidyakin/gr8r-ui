/* Фоновый MRP-воркер (задача #1488): раз в час проверяет воркспейсы с модулем production,
   запускает многоуровневый MRP-прогон в заданный час (по умолчанию 03:00 UTC или settings.mrpHour, не чаще 1 раза в сутки),
   обновляет mrp_signals, создаёт внутренние уведомления (notifications) и события outbox (mrp.signal_created). */
import { and, eq, gte, inArray } from 'drizzle-orm';
import { events, members, modulesByWorkspace, notifications, runMrpSignals, withContext, workspaces, type Sql } from '@erp/db';

const CRITICAL_KINDS = new Set(['shortage', 'late_order', 'expedite']);

/** Проверить и выполнить фоновый прогон MRP по всем арендаторам с модулем production.
    Возвращает количество созданных критичных сигналов. */
export async function runMrpOnce(sql: Sql, at: Date = new Date(), opts: { force?: boolean } = {}): Promise<number> {
  const list = await withContext(
    sql,
    {},
    db => db.select({ id: workspaces.id, settings: workspaces.settings }).from(workspaces),
    'app_worker',
  );
  const modules = await modulesByWorkspace(sql);
  const currentHour = at.getUTCHours();
  const dayStart = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));

  let totalCritical = 0;

  for (const ws of list) {
    if (!modules.get(ws.id)?.has('production')) continue;

    const settings = (ws.settings as Record<string, unknown> | null) ?? {};
    const targetHour = typeof settings.mrpHour === 'number' && Number.isInteger(settings.mrpHour) && settings.mrpHour >= 0 && settings.mrpHour <= 23 ? settings.mrpHour : 3;
    if (!opts.force && currentHour !== targetHour) continue;

    const created = await withContext(sql, { workspaceId: ws.id }, async db => {
      if (!opts.force) {
        const [already] = await db
          .select({ id: events.id })
          .from(events)
          .where(and(eq(events.workspaceId, ws.id), eq(events.type, 'mrp.run_completed'), gte(events.createdAt, dayStart)))
          .limit(1);
        if (already) return 0;
      }

      const res = await runMrpSignals(db, { workspaceId: ws.id, role: 'admin' });
      const urgent = res.signals.filter(s => s.severity === 'critical' || CRITICAL_KINDS.has(s.kind));
      if (!urgent.length) return 0;

      // Отправляем сводное внутреннее уведомление владельцам и администраторам воркспейса
      const recipients = await db
        .select({ id: members.id })
        .from(members)
        .where(and(eq(members.workspaceId, ws.id), inArray(members.role, ['owner', 'admin'])));

      if (recipients.length) {
        const shortages = urgent.filter(s => s.kind === 'shortage').length;
        const late = urgent.filter(s => s.kind === 'late_order').length;
        const expedites = urgent.filter(s => s.kind === 'expedite').length;
        const parts: string[] = [];
        if (shortages) parts.push(`дефицит: ${shortages}`);
        if (late) parts.push(`просроченный запуск: ${late}`);
        if (expedites) parts.push(`ускорить заказ: ${expedites}`);
        const text = `MRP: обнаружено ${urgent.length} критичных сигналов`;
        const snippet = parts.join(', ').slice(0, 500);

        await db.insert(notifications).values(
          recipients.map(r => ({
            workspaceId: ws.id,
            recipientId: r.id,
            type: 'update' as const,
            text,
            snippet,
          })),
        );
      }

      return urgent.length;
    });

    totalCritical += created;
  }

  return totalCritical;
}
