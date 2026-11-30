/* Демо маркировки «Честный ЗНАК» (задача 1383, шаг 6 плана docs/plans/2026-11-07-marking.md).

   Проверяем, что сид создаёт живой сквозной сценарий на тестовом контуре без сети: настройки, два заказа кодов,
   печать части этикеток, выпуск молочки с партией и ВСД, нанесение и ввод в оборот, списание брака с выводом кода,
   реализацию с подобранными кодами и ночной проход синхронизации с одним переданным и одним выбывшим кодом.
   Сид запускается на чистом воркспейсе, поэтому не зависит от демо-данных и проверяет идемпотентность повторным вызовом. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { withContext } from '@erp/db';
import { seedMarking } from '../../../packages/db/src/seed-marking';
import { admin, Client, sql } from './helpers';

let client: Client;
let workspaceId: string;
let memberId: string;

/** Запуск сида в транзакции арендатора — как в runSeed и createTenant */
function runSeed() {
  return withContext(sql, { workspaceId, userId: client.user!.id }, db => seedMarking(db, workspaceId, memberId));
}

beforeAll(async () => {
  client = new Client();
  await client.signup({ workspaceName: 'Маркировка: демо' });
  workspaceId = client.workspaceId!;
  const [member] = await admin`select id from members where workspace_id = ${workspaceId} and user_id = ${client.user!.id}`;
  if (!member) throw new Error('seed test: the workspace owner is missing');
  memberId = member.id as string;
});

describe('Демо маркировки на тестовом контуре', () => {
  test('создаёт настройки, товары, заказы, выпуск, списание, отгрузку и журнал синхронизации', async () => {
    const stats = await runSeed();
    expect(stats).toMatchObject({
      skipped: false, orders: 2, codes: 18, printed: 1, introduced: 9, retired: 2, syncChecked: 11,
    });

    const [settings] = await admin`select enabled_groups, env, order_reserve_pct, sync_hour
      from marking_settings where workspace_id = ${workspaceId}`;
    expect(settings).toMatchObject({ enabled_groups: ['milk', 'cosmetics'], env: 'sandbox', order_reserve_pct: 5, sync_hour: 3 });

    // Два реалистичных маркируемых товара с валидным GTIN: молочка с партионным учётом, крем без него
    const goods = await admin`select sku, gtin, marking_group, track_batches from products
      where workspace_id = ${workspaceId} and marking_enabled order by sku`;
    expect(goods.map(row => row.sku)).toEqual(['CRM-50ML', 'MLK-032-1L']);
    expect(goods.every(row => /^\d{14}$/.test(row.gtin as string))).toBe(true);
    expect(goods.find(row => row.sku === 'MLK-032-1L')).toMatchObject({ marking_group: 'milk', track_batches: true });
    expect(goods.find(row => row.sku === 'CRM-50ML')).toMatchObject({ marking_group: 'cosmetics', track_batches: false });

    const orders = await admin`select quantity, received_count, status from marking_orders
      where workspace_id = ${workspaceId} order by quantity desc`;
    expect([...orders]).toEqual([
      { quantity: 12, received_count: 12, status: 'received' },
      { quantity: 6, received_count: 6, status: 'received' },
    ]);

    const codes = await admin`select status, count(*)::int as n from marking_codes
      where workspace_id = ${workspaceId} group by status order by status`;
    expect([...codes]).toEqual([
      { status: 'introduced', n: 9 },
      { status: 'printed', n: 1 },
      { status: 'received', n: 5 },
      { status: 'retired', n: 2 },
      { status: 'transferred', n: 1 },
    ]);

    // Печать перевела часть полученных кодов в «Напечатан», остальные остались полученными
    const printedEvents = await admin`select count(*)::int as n from marking_events
      where workspace_id = ${workspaceId} and event_type = 'print'`;
    expect(printedEvents[0]!.n).toBe(13);

    // Документы ЧЗ: отчёт о нанесении и ввод в оборот по каждой группе плюс вывод из оборота при списании
    const documents = await admin`select doc_type, marking_group, status, codes_count from marking_documents
      where workspace_id = ${workspaceId} order by doc_type, marking_group`;
    expect([...documents]).toEqual([
      { doc_type: 'introduce', marking_group: 'cosmetics', status: 'accepted', codes_count: 3 },
      { doc_type: 'introduce', marking_group: 'milk', status: 'accepted', codes_count: 8 },
      { doc_type: 'retire', marking_group: 'milk', status: 'sent', codes_count: 1 },
      { doc_type: 'utilisation', marking_group: 'cosmetics', status: 'accepted', codes_count: 3 },
      { doc_type: 'utilisation', marking_group: 'milk', status: 'accepted', codes_count: 8 },
    ]);

    // Ночной проход: проверил коды в обороте, один передал покупателю, один выбыл из оборота
    const [sync] = await admin`select status, checked_count, updated_count, transferred_count, retired_count
      from marking_sync_runs where workspace_id = ${workspaceId}`;
    expect(sync).toMatchObject({
      status: 'ok', checked_count: 11, updated_count: 2, transferred_count: 1, retired_count: 1,
    });
    const [last] = await admin`select last_sync_at, last_sync_summary from marking_settings where workspace_id = ${workspaceId}`;
    expect(last!.last_sync_at).not.toBeNull();
    expect(last!.last_sync_summary).toMatchObject({ status: 'ok', checked: 11, transferred: 1, retired: 1 });

    // Реализация с кодами молочки и строкой крема без кодов: готова к выгрузке УПД XML
    const [shipment] = await admin`select id, status from documents
      where workspace_id = ${workspaceId} and type = 'realization' order by created_at desc limit 1`;
    expect(shipment).toMatchObject({ status: 'posted' });
    const [shipped] = await admin`select count(*)::int as n from marking_codes
      where workspace_id = ${workspaceId} and shipment_doc_id = ${shipment!.id}`;
    expect(shipped!.n).toBe(3);

    // Списание брака вывело код из оборота с причиной «Брак»
    const [writeoff] = await admin`select id, status, marking_retire_reason from documents
      where workspace_id = ${workspaceId} and type = 'write_off' order by created_at desc limit 1`;
    expect(writeoff).toMatchObject({ status: 'posted', marking_retire_reason: 'defect' });
    const [retiredCode] = await admin`select status, retire_reason, retired_at from marking_codes
      where workspace_id = ${workspaceId} and retire_reason = 'defect'`;
    expect(retiredCode!.status).toBe('retired');
    expect(retiredCode!.retired_at).not.toBeNull();

    // Остатки после выпуска, списания и отгрузки: молочка 8 − 1 − 3, крем 3 − 1
    const stock = await admin`select p.sku, sum(sb.qty)::text as qty from stock_balances sb
      join products p on p.id = sb.product_id and p.workspace_id = sb.workspace_id
      where sb.workspace_id = ${workspaceId} and p.sku in ('MLK-032-1L', 'CRM-50ML')
      group by p.sku order by p.sku`;
    expect([...stock]).toEqual([{ sku: 'CRM-50ML', qty: '2.000' }, { sku: 'MLK-032-1L', qty: '4.000' }]);
  });

  test('повторный запуск ничего не дублирует', async () => {
    const again = await runSeed();
    expect(again.skipped).toBe(true);
    const [counts] = await admin`select
      (select count(*)::int from marking_orders where workspace_id = ${workspaceId}) as orders,
      (select count(*)::int from marking_codes where workspace_id = ${workspaceId}) as codes,
      (select count(*)::int from marking_documents where workspace_id = ${workspaceId}) as documents,
      (select count(*)::int from marking_sync_runs where workspace_id = ${workspaceId}) as runs`;
    expect(counts).toEqual({ orders: 2, codes: 18, documents: 5, runs: 1 });
  });
});
