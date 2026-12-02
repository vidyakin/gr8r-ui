/* Точка входа воркера: опрос jobs + outbox, ускорение по LISTEN erp_events. */
import { demoResetConfigFromEnv, purgeTenantsOnce, resetDemoOnce, scheduleBankSyncs, createSql, databaseUrl, ddlDatabaseUrl, EVENTS_CHANNEL, listenChannel } from '@erp/db';
import { scheduleEmailSyncs } from './email-sync';
import { closeBrowser } from './pdf/render';
import { runAttachmentGcOnce } from './attachment-gc';
import { scheduleFlowsOnce } from './flows/triggers';
import { runApprovalOverdueOnce } from './approval-overdue';
import { runCaseSlaOnce } from './case-sla';
import { runBillingOnce } from './billing';
import { runLoyaltyExpirationOnce } from './loyalty-expiration';
import { runDealOverdueOnce } from './deal-overdue';
import { runNextContactsOnce } from './next-contacts';
import { runObjectReportsOnce } from './object-reports';
import { runAppointmentsOnce } from './appointments';
import { runCarrierSyncOnce } from './delivery-carriers';
import { runFleetOnce } from './fleet';
import { runMarkingSyncOnce } from './marking-sync';
import { runEdoSyncOnce } from './edo-sync';
import { runMrpOnce } from './mrp';
import { scheduleIcSyncs } from './integrations-1c-sync';
import { runIcExportsOnce } from './integrations-1c';
import { processWebhookDeliveriesOnce } from './webhooks';
import { defaultOptions, processEventsOnce, processJobsOnce, requeueStale } from './worker';

const pollMs = Number(process.env.WORKER_POLL_MS ?? 1000);
const sql = createSql(databaseUrl(), { max: 5 });
// DDL (индексы полей конструктора) — отдельное подключение роли-владельца; у API его нет
const ddlUrl = ddlDatabaseUrl();
const ddl = ddlUrl ? createSql(ddlUrl, { max: 2 }) : null;
const o = defaultOptions({ concurrency: Number(process.env.WORKER_CONCURRENCY ?? 4), ddl });
const demoReset = demoResetConfigFromEnv(); // публичное демо с ежедневным сбросом; без DEMO_RESET_EMAIL/PASSWORD выключено

let stopping = false;
let wake: (() => void) | null = null;
const sleep = () => new Promise<void>(res => {
  const t = setTimeout(res, pollMs);
  wake = () => {
    clearTimeout(t);
    res();
  };
});

// Новое событие в outbox → просыпаемся сразу, не дожидаясь следующего опроса
const stopListening = await listenChannel(databaseUrl(), EVENTS_CHANNEL, () => wake?.());
if (!ddl) o.log('DATABASE_URL_DDL is not set: DDL jobs (field indexes) will fail until it is configured');
o.log(`started as ${o.workerId}, poll ${pollMs} ms, concurrency ${o.concurrency}`);

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  o.log(`${signal}: shutting down`);
  wake?.();
  await stopListening();
  await closeBrowser();
  await ddl?.end({ timeout: 5 });
  await sql.end({ timeout: 5 });
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

let lastStaleCheck = 0;
let lastMinute = 0;
let lastBillingHour = '';
while (!stopping) {
  try {
    if (Date.now() - lastStaleCheck > 60_000) {
      lastStaleCheck = Date.now();
      const n = await requeueStale(sql, o);
      if (n) o.log(`requeued ${n} stale job(s)`);
    }
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== lastMinute) {
      lastMinute = minute;
      const n = await scheduleFlowsOnce(sql); // автоматизации по расписанию: раз в минуту, повтор той же минуты ничего не создаёт
      if (n) o.log(`scheduled ${n} flow run(s)`);
      const icSyncs = await scheduleIcSyncs(sql);
      if (icSyncs) o.log(`queued ${icSyncs} 1C sync job(s)`);
      const icExports = await runIcExportsOnce(sql);
      if (icExports) o.log(`prepared ${icExports} scheduled 1C export(s)`);
      // сводка о ходе объекта по расписанию (задача 1277): окно дня и времени считается по часовому поясу воркспейса
      const digests = await runObjectReportsOnce(sql);
      if (digests) o.log(`queued ${digests} object report job(s)`);
      // согласование по маршрутам (задача 1199): просроченные задачи — уведомление и событие для автоматизаций
      const overdueApprovals = await runApprovalOverdueOnce(sql);
      if (overdueApprovals) o.log(`approvals overdue: ${overdueApprovals} task(s)`);
      // обращения клиентов: просрочка SLA — событие case.sla_breached и уведомление ответственному
      const caseBreaches = await runCaseSlaOnce(sql);
      if (caseBreaches) o.log(`case SLA breached: ${caseBreaches}`);
      // загрузка операций банков по API: подключения, у которых прошёл интервал (BANK_SYNC_INTERVAL_MIN, по умолчанию 60 минут), проверка раз в 5 минут
      if (minute % 5 === 0) {
        const banks = await scheduleBankSyncs(sql);
        if (banks) o.log(`queued ${banks} bank sync job(s)`);
      }
      // почта INBOX: не чаще одного раза за три минуты на ящик
      const emails = await scheduleEmailSyncs(sql);
      if (emails) o.log(`queued ${emails} email sync job(s)`);
      // удаление арендаторов: запрошенное оператором и просроченные демо (нужен DDL — индексы полей)
      if (ddl) {
        const purged = await purgeTenantsOnce(sql, ddl);
        if (purged.length) o.log(`deleted ${purged.length} tenant(s): ${purged.join(', ')}`);
        // публичное демо (DEMO_RESET_*): раз в сутки пересоздаётся из сида, чужие правки пропадают
        if (demoReset) {
          try {
            const r = await resetDemoOnce(sql, ddl, demoReset);
            if (r) o.log(`demo workspace ${demoReset.slug}: ${r}`);
          } catch (e) {
            console.error('[demo-reset] failed, retry in a minute:', e); // сбой сброса не должен останавливать очередь
          }
        }
      }
    }
    // биллинг договоров обслуживания: раз в час проверяем, не наступил ли день выставления (по часовому поясу арендатора)
    const hour = new Date().toISOString().slice(0, 13);
    if (hour !== lastBillingHour) {
      lastBillingHour = hour;
      const n = await runBillingOnce(sql);
      if (n) o.log(`issued ${n} billing invoice(s)`);
      // сгорание баллов лояльности: раз в час, по FIFO истёкших начислений, повтор не списывает дважды
      const expired = await runLoyaltyExpirationOnce(sql);
      if (expired) o.log(`expired ${expired} loyalty point lot(s)`);
      // следующий контакт с клиентом (повторные продажи): дела на сегодня по часовому поясу арендатора, повтор в тот же день ничего не создаёт
      const calls = await runNextContactsOnce(sql);
      if (calls) o.log(`created ${calls} next-contact task(s)`);
      // файлы: объекты архивных вложений и осиротевшие ключи
      const gc = await runAttachmentGcOnce(sql);
      if (gc) o.log(`attachments gc: removed ${gc} object(s)`);
      // воронки продаж: сделки, просрочившие норматив дней на этапе
      const overdue = await runDealOverdueOnce(sql);
      if (overdue) o.log(`deal stage overdue: ${overdue}`);
      // запись на приём: напоминания накануне и контроль незакрытых дней
      const appts = await runAppointmentsOnce(sql);
      // автопарк: сроки документов машин и водителей (ОСАГО, права, техосмотр…)
      const fleet = await runFleetOnce(sql);
      if (fleet) o.log(`fleet documents: ${fleet} reminder(s)`);
      // трекинг отправлений ТК (задача 1215): безопасный пропуск, если ключей нет
      const carrierTracks = await runCarrierSyncOnce(sql);
      if (carrierTracks) o.log(`queued ${carrierTracks} carrier track job(s)`);
      // фоновый MRP-прогон: расчёт сигналов и уведомления по критичным дефицитам/срывам
      const mrpCritical = await runMrpOnce(sql);
      if (mrpCritical) o.log(`mrp: ${mrpCritical} critical signal(s)`);
      // маркировка: ночная синхронизация статусов кодов с ЧЗ (час — из настроек организации, раз в сутки)
      const markingSyncs = await runMarkingSyncOnce(sql);
      if (markingSyncs) o.log(`marking sync: ${markingSyncs} organization(s)`);
      // ЭДО: периодический опрос статусов и входящих документов по активным подключениям
      const edoSyncs = await runEdoSyncOnce(sql);
      if (edoSyncs) o.log(`edo sync: ${edoSyncs} connection(s)`);
      if (appts.reminders || appts.alerts) o.log(`appointments: ${appts.reminders} reminder(s), ${appts.alerts} unclosed-day alert(s)`);
    }
    const events = await processEventsOnce(sql, o);
    const jobs = await processJobsOnce(sql, o);
    const deliveries = await processWebhookDeliveriesOnce(sql, o);
    if (events + jobs + deliveries > 0) continue; // есть работа — сразу следующий проход
  } catch (e) {
    o.log(`loop error: ${e instanceof Error ? e.message : e}`);
  }
  await sleep();
}

