/* Заказы кодов маркировки и печать DataMatrix (п. 7–8 плана, задача 1378).

   Проверяем весь путь: создание заказа (в том числе «на основании» заказа на производство с запасом), отправка в СУЗ,
   выдача кодов воркером и вручную, идемпотентность повторного опроса, печать этикеток и выгрузку для линий нанесения.
   СУЗ имитируется `FakeCrptClient`: коды детерминированы, сеть не нужна. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FakeCrptClient, setCrptClient, type CrptConnection, type CrptOrderState } from '@erp/db';
import { parseMarkingCode } from '@erp/shared';
import { addMember, admin, Client, drainJobs } from './helpers';

const gtin = '00012345600012';
const originalKey = process.env.SECRETS_KEY;
let owner: Client;
let member: Client;
let outsider: Client;
let organizationId: string;
let otherOrganization: string;
let productId: string;
let otherProduct: string;
/** Организация воркспейса без настроек маркировки: заказ по ней запрещён */
let spareOrganizationId: string;

/** СУЗ, который сначала «ещё готовит» заказ: так проверяется состояние polling и перенос опроса */
class TestCrptClient extends FakeCrptClient {
  hold = false;
  statusCalls = 0;
  overrides?: CrptOrderState;

  override async getOrderStatus(connection: CrptConnection, orderId: string): Promise<CrptOrderState> {
    this.statusCalls++;
    if (this.overrides) return this.overrides;
    if (this.hold) return { status: 'processing', bufferStatus: 'FAKE_IN_PROGRESS' };
    return super.getOrderStatus(connection, orderId);
  }
}
const crpt = new TestCrptClient();
const settingsPath = () => `/marking/settings/${organizationId}`;

async function newProduct(client: Client, sku: string, marked: boolean | 'cosmetics' = true) {
  const res = await client.post('/products', { name: sku, sku });
  expect(res.status).toBe(201);
  const id = res.body.id as string;
  if (marked) {
    const group = marked === 'cosmetics' ? 'cosmetics' : 'milk';
    expect((await client.post('/marking/products/bulk', { productIds: [id], markingEnabled: true, markingGroup: group })).status).toBe(200);
    expect((await client.patch(`/products/${id}`, { gtin })).status).toBe(200);
  }
  return id;
}

/** Заказ на производство: позиция выпуска — изделие, у которого есть товар каталога (по нему и заказываются коды).
    withProduct = false — изделие без товара: в заказе нет количества нашего товара (проверка «пустого» основания). */
async function productionOrder(client: Client, product: string, qty: number, withProduct = true) {
  const item = await client.post('/manufactured-items', { name: `Изделие ${product}`, ...(withProduct ? { productId: product } : {}) });
  expect(item.status).toBe(201);
  const res = await client.post('/production-orders', { items: [{ itemId: item.body.id, qty }] });
  expect(res.status).toBe(201);
  return res.body as { id: string; number: string };
}

/** Заказ кодов, отправленный в СУЗ и опрошенный вручную: коды в реестре */
async function orderWithCodes(client: Client, quantity: number) {
  const created = await client.post('/marking/orders', { organizationId, productId, quantity });
  expect(created.status).toBe(201);
  expect((await client.post(`/marking/orders/${created.body.id}/submit`)).body.status).toBe('sent');
  const polled = await client.post(`/marking/orders/${created.body.id}/poll`);
  expect(polled.body).toMatchObject({ status: 'received', receivedCount: quantity });
  return created.body.id as string;
}

beforeAll(async () => {
  process.env.SECRETS_KEY = '43'.repeat(32);
  setCrptClient(crpt);
  owner = new Client();
  outsider = new Client();
  await Promise.all([owner.signup(), outsider.signup()]);
  await Promise.all([owner.patch('/production/settings', { markingEnabled: true }), outsider.patch('/production/settings', { markingEnabled: true })]);
  member = await addMember(owner);
  const org = (await owner.get('/organizations')).body.items[0];
  organizationId = org.id;
  otherOrganization = (await outsider.get('/organizations')).body.items[0].id;
  expect((await owner.patch(`/organizations/${organizationId}`, { inn: '7707083893' })).status).toBe(200);
  expect((await outsider.patch(`/organizations/${otherOrganization}`, { inn: '7736207543' })).status).toBe(200);
  // молочка требует отраслевой опции; запас при заказе — 12 % (проверяется в расчёте «на основании»)
  expect((await owner.patch(`/workspaces/${owner.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
  const saved = await owner.put(settingsPath(), {
    enabledGroups: ['milk'], orderReservePct: 12, omsId: 'oms-id', omsConnection: 'oms-connection',
  });
  expect(saved.status).toBe(200);
  const auth = await owner.post('/marking/auth/challenge', { organizationId });
  expect((await owner.post('/marking/auth/verify', {
    organizationId,
    challengeId: auth.body.challengeId,
    signature: auth.body.dataBase64,
    omsChallengeId: auth.body.omsChallenge.challengeId,
    omsSignature: auth.body.omsChallenge.dataBase64,
  })).status).toBe(200);
  const spare = await owner.post('/organizations', { name: 'Вторая организация', inn: '7707083903' });
  expect(spare.status).toBe(201);
  spareOrganizationId = spare.body.id;
  productId = await newProduct(owner, 'MILK-01');
  // у второго арендатора своя группа и свой маркируемый товар: проверяем изоляцию заказов и кодов
  expect((await outsider.put(`/marking/settings/${otherOrganization}`, { enabledGroups: ['cosmetics'], omsId: 'oms', omsConnection: 'conn' })).status).toBe(200);
  const otherAuth = await outsider.post('/marking/auth/challenge', { organizationId: otherOrganization });
  expect((await outsider.post('/marking/auth/verify', {
    organizationId: otherOrganization,
    challengeId: otherAuth.body.challengeId,
    signature: otherAuth.body.dataBase64,
    omsChallengeId: otherAuth.body.omsChallenge.challengeId,
    omsSignature: otherAuth.body.omsChallenge.dataBase64,
  })).status).toBe(200);
  otherProduct = await newProduct(outsider, 'MILK-02', 'cosmetics');
});

afterAll(() => {
  setCrptClient();
  if (originalKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = originalKey;
});

describe('Заказы кодов маркировки', () => {
  test('заказ создаётся только на маркируемый товар включённой группы и с целым количеством', async () => {
    const created = await owner.post('/marking/orders', { organizationId, productId, quantity: 5 });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      organizationId, productId, quantity: 5, status: 'draft', serialMethod: 'operator', receivedCount: 0,
      gtin, markingGroup: 'milk', productName: 'MILK-01', productionOrderId: null,
    });
    expect(created.body.externalOrderId).toBeNull();

    const unmarked = await newProduct(owner, 'MILK-UNMARKED', false);
    expect((await owner.post('/marking/orders', { organizationId, productId: unmarked, quantity: 5 })).body.error.code).toBe('marking_product_not_marked');
    // у организации нет настроек маркировки — заказ кодов по её товару запрещён
    expect((await owner.post('/marking/orders', { organizationId: spareOrganizationId, productId, quantity: 5 })).body.error.code)
      .toBe('marking_group_disabled');
    expect((await owner.post('/marking/orders', { organizationId, productId, quantity: 0 })).status).toBe(400);
    expect((await owner.post('/marking/orders', { organizationId, productId })).body.error.code).toBe('marking_order_quantity_required');
    expect((await owner.post('/marking/orders', { organizationId: otherOrganization, productId, quantity: 5 })).status).toBe(404);
    // черновик заказа — рабочее действие участника, отправка в СУЗ — платное, только admin
    const draft = await member.post('/marking/orders', { organizationId, productId, quantity: 2 });
    expect(draft.status).toBe(201);
    expect((await member.post(`/marking/orders/${draft.body.id}/submit`)).status).toBe(403);
    expect((await member.post(`/marking/orders/${draft.body.id}/cancel`)).status).toBe(403);
    expect((await member.post('/marking/codes/print', { format: '58x40', codeIds: [crypto.randomUUID()] })).status).toBe(404);
  });

  test('заказ «на основании» заказа на производство: выпуск плюс запас, количество сверяется', async () => {
    const doc = await productionOrder(owner, productId, 100);
    const based = await owner.post('/marking/orders', { organizationId, productId, productionOrderId: doc.id });
    expect(based.status).toBe(201);
    // 100 × 1.12 = 112: округление вверх целочисленной арифметикой, без 112.00000000001 → 113
    expect(based.body).toMatchObject({ quantity: 112, productionOrderId: doc.id, productionOrderNumber: doc.number });
    const explicit = await owner.post('/marking/orders', { organizationId, productId, productionOrderId: doc.id, quantity: 112 });
    expect(explicit.status).toBe(201);
    // форма показывает то же число до создания заказа (предупреждение о платных кодах точное)
    const basis = await owner.get(`/marking/orders/basis?organizationId=${organizationId}&productId=${productId}&productionOrderId=${doc.id}`);
    expect(basis.body).toMatchObject({ baseQty: 100, reservePct: 12, quantity: 112, productionOrderNumber: doc.number });
    expect((await member.get(`/marking/orders/basis?organizationId=${organizationId}&productId=${productId}&productionOrderId=${doc.id}`)).status).toBe(403);
    const mismatch = await owner.post('/marking/orders', { organizationId, productId, productionOrderId: doc.id, quantity: 100 });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error).toMatchObject({ code: 'marking_order_quantity_mismatch', details: { suggested: 112, quantity: 100 } });

    const canceled = await owner.post(`/marking/orders/${explicit.body.id}/cancel`);
    expect(canceled.body.status).toBe('cancelled');
    expect((await owner.post(`/marking/orders/${explicit.body.id}/submit`)).body.error.code).toBe('marking_order_not_sendable');
    expect((await owner.post(`/marking/orders/${explicit.body.id}/cancel`)).body.error.code).toBe('marking_order_not_cancellable');

    // заказ на производство другой организации и без количества этого товара
    expect((await owner.post('/marking/orders', { organizationId, productId, productionOrderId: crypto.randomUUID() })).status).toBe(404);
    const empty = await productionOrder(owner, productId, 5, false);
    expect((await owner.post('/marking/orders', { organizationId, productId, productionOrderId: empty.id })).body.error.code).toBe('marking_order_basis_empty');
  });

  test('отправка ставит задачу воркеру, а первый опрос показывает промежуточный статус СУЗ', async () => {
    const created = await owner.post('/marking/orders', { organizationId, productId, quantity: 3 });
    const sent = await owner.post(`/marking/orders/${created.body.id}/submit`);
    expect(sent.status).toBe(200);
    expect(sent.body.status).toBe('sent');
    expect(sent.body.externalOrderId).toStartWith('fake-');
    const queued = await admin`select type, payload from jobs
      where workspace_id = ${owner.workspaceId} and type = 'marking.poll_order' and payload->>'orderId' = ${created.body.id}`;
    expect(queued).toHaveLength(1);
    // повторная отправка отправленного заказа запрещена — второй заказ стоил бы денег
    expect((await owner.post(`/marking/orders/${created.body.id}/submit`)).body.error.code).toBe('marking_order_not_sendable');

    crpt.hold = true;
    try {
      const polling = await owner.post(`/marking/orders/${created.body.id}/poll`);
      expect(polling.body).toMatchObject({ status: 'polling', fetched: 0 });
      const [row] = await admin`select status, buffer_status from marking_orders where id = ${created.body.id}`;
      expect(row).toMatchObject({ status: 'polling', buffer_status: 'FAKE_IN_PROGRESS' });
    } finally {
      crpt.hold = false;
    }
    const done = await owner.post(`/marking/orders/${created.body.id}/poll`);
    expect(done.body).toMatchObject({ status: 'received', receivedCount: 3, inserted: 3 });
  });

  test('воркер переносит незавершённый опрос, не заваливая задачу', async () => {
    const created = await owner.post('/marking/orders', { organizationId, productId, quantity: 2 });
    crpt.hold = true;
    try {
      await owner.post(`/marking/orders/${created.body.id}/submit`);
      await drainJobs();
      const [order] = await admin`select status from marking_orders where id = ${created.body.id}`;
      expect(order.status).toBe('polling');
      // следующая попытка — отдельная задача через минуту, счётчик попыток сохранён
      const [job] = await admin`select status, payload, run_at > now() as later from jobs
        where workspace_id = ${owner.workspaceId} and type = 'marking.poll_order' and payload->>'orderId' = ${created.body.id}
        order by created_at desc limit 1`;
      expect(job).toMatchObject({ status: 'queued', later: true });
      expect(job.payload).toMatchObject({ orderId: created.body.id, tries: 1 });
    } finally {
      crpt.hold = false;
    }
    expect((await owner.post(`/marking/orders/${created.body.id}/poll`)).body).toMatchObject({ status: 'received', receivedCount: 2 });
  });

  test('воркер забирает коды блоками: повторный опрос не дублирует реестр', async () => {
    const created = await owner.post('/marking/orders', { organizationId, productId, quantity: 7 });
    await owner.post(`/marking/orders/${created.body.id}/submit`);
    // та же задача, что ставит отправка, выполняется воркером: коды попадают в реестр без ручного опроса
    await drainJobs();
    const [order] = await admin`select status, received_count, external_order_id from marking_orders where id = ${created.body.id}`;
    expect(order).toMatchObject({ status: 'received', received_count: 7 });
    const codes = await owner.get(`/marking/codes?orderId=${created.body.id}`);
    expect(codes.body).toMatchObject({ total: 7 });
    for (const code of codes.body.items) {
      expect(code).toMatchObject({ status: 'received', gtin, markingGroup: 'milk', orderId: created.body.id });
      // код — валидная GS1-строка: 01+GTIN, 21+серия и криптохвост 91/92
      const parsed = parseMarkingCode(code.fullCode);
      expect(parsed?.gtin).toBe(gtin);
      expect(code.shortCode).toBe(parsed?.shortCode);
      expect(Object.keys(parsed?.crypto ?? {})).toEqual(['91', '92']);
    }
    // повторный опрос (повторная выдача того же блока) новых кодов не создаёт
    const again = await owner.post(`/marking/orders/${created.body.id}/poll`);
    expect(again.body).toMatchObject({ status: 'received', receivedCount: 7, inserted: 0 });
    expect((await owner.get(`/marking/codes?orderId=${created.body.id}`)).body.total).toBe(7);
    // события получения записаны по одному на код этого заказа
    const receivedEvents = await admin`select count(*)::int as n from marking_events e
      join marking_codes c on c.workspace_id = e.workspace_id and c.id = e.code_id
      where e.workspace_id = ${owner.workspaceId} and e.event_type = 'received' and c.order_id = ${created.body.id}`;
    expect(receivedEvents[0].n).toBe(7);
  });

  test('печать DataMatrix: этикетки трёх форматов и перевод кодов в «Напечатан»', async () => {
    const orderId = await orderWithCodes(owner, 4);
    for (const format of ['58x40', '43x25', 'a4'] as const) {
      const printed = await owner.post('/marking/codes/print', { format, orderId });
      expect(printed.status).toBe(200);
      expect(printed.headers.get('content-type')).toContain('text/html');
      const html = printed.body as string;
      expect(html).toContain('<svg viewBox');
      expect(html).toContain('MILK-01');
      expect(html).toContain('01' + gtin);
      expect(html).toContain(format === 'a4' ? 'size:A4' : format.replace('x', 'mm '));
      // предпросмотр этикетки не должен тянуть внешние ресурсы: страница печатается и в PDF воркера
      expect(html).not.toMatch(/(?:src|href)="https?:/);
    }
    const codes = await owner.get(`/marking/codes?orderId=${orderId}`);
    expect(codes.body.items.every((code: { status: string }) => code.status === 'printed')).toBe(true);
    const events = await admin`select from_status, to_status from marking_events
      where workspace_id = ${owner.workspaceId} and event_type = 'print' and code_id = ${codes.body.items[0].id}`;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ from_status: 'received', to_status: 'printed' });
    // перепечатка разрешена, новых событий не создаёт
    const reprint = await owner.post('/marking/codes/print', { format: 'a4', orderId });
    expect(reprint.status).toBe(200);
    const after = await admin`select count(*)::int as n from marking_events
      where workspace_id = ${owner.workspaceId} and event_type = 'print' and code_id = ${codes.body.items[0].id}`;
    expect(after[0].n).toBe(1);
  });

  test('выгрузка CSV и TXT для линий нанесения: статус меняется только по запросу', async () => {
    const csvOrder = await orderWithCodes(owner, 2);
    const csv = await owner.post('/marking/codes/export', { format: 'csv', orderId: csvOrder });
    expect(csv.status).toBe(200);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    expect(csv.headers.get('content-disposition')).toContain('marking-codes-');
    // файл для Excel: UTF-8 с BOM (BOM снимает TextDecoder, поэтому смотрим на байты)
    expect([...csv.bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = (csv.body as string).split('\r\n');
    expect(lines[0]).toBe('Код;GTIN;Серийный номер;Товар;Артикул;Партия;Годен до');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(gtin);
    expect(lines[1]).toContain('MILK-01');
    // CSV-выгрузка по умолчанию приравнивается к печати
    const printed = await owner.get(`/marking/codes?orderId=${csvOrder}`);
    expect(printed.body.items.every((code: { status: string }) => code.status === 'printed')).toBe(true);

    const txtOrder = await orderWithCodes(owner, 3);
    const txt = await owner.post('/marking/codes/export', { format: 'txt', orderId: txtOrder, markPrinted: false });
    expect(txt.headers.get('content-type')).toContain('text/plain');
    const rows = (txt.body as string).trimEnd().split('\r\n');
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(parseMarkingCode(row)?.gtin).toBe(gtin);
    const kept = await owner.get(`/marking/codes?orderId=${txtOrder}`);
    expect(kept.body.items.every((code: { status: string }) => code.status === 'received')).toBe(true);

    // смешанная выборка отклоняется: отпечатать код в обороте нельзя
    const selected = await owner.post('/marking/codes/export', { format: 'txt', codeIds: kept.body.items.map((code: { id: string }) => code.id) });
    expect(selected.status).toBe(200);
    await admin`update marking_codes set status = 'applied' where id = ${kept.body.items[0].id}`;
    const blocked = await owner.post('/marking/codes/print', { format: '58x40', codeIds: kept.body.items.map((code: { id: string }) => code.id) });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error).toMatchObject({ code: 'marking_code_not_printable', details: { count: 1 } });
    // заказ целиком больше лимита печати — ошибка с подсказкой, без частичной печати
    expect((await owner.post('/marking/codes/print', { format: 'a4', orderId: csvOrder, codeIds: [] })).status).toBe(400);
  });

  test('заказ больше одного листа печатается партиями: следующая печать забирает оставшиеся коды', async () => {
    const created = await owner.post('/marking/orders', { organizationId, productId, quantity: 501 });
    const orderId = created.body.id as string;
    // коды кладём напрямую: проверяем партию, а не выдачу СУЗ (она покрыта выше); 501 > лимита печати 500
    const tail = '\x1d91' + 'A'.repeat(44) + '\x1d92' + 'B'.repeat(44);
    const rows = Array.from({ length: 501 }, (_, i) => {
      const shortCode = `01${gtin}21P${String(i).padStart(11, '0')}`;
      return {
        workspace_id: owner.workspaceId, organization_id: organizationId, product_id: productId, gtin,
        short_code: shortCode, full_code: shortCode + tail, marking_group: 'milk', order_id: orderId,
      };
    });
    await admin`insert into marking_codes ${admin(rows, 'workspace_id', 'organization_id', 'product_id', 'gtin', 'short_code', 'full_code', 'marking_group', 'order_id')}`;
    const first = await owner.post('/marking/codes/print', { format: '58x40', orderId });
    expect(first.status).toBe(200);
    expect(first.headers.get('x-marking-count')).toBe('500');
    expect(first.headers.get('x-marking-printed')).toBe('500');
    expect(first.headers.get('x-marking-truncated')).toBe('1');
    expect((first.body as string).match(/<article>/g)).toHaveLength(500);
    const second = await owner.post('/marking/codes/print', { format: '58x40', orderId });
    expect(second.headers.get('x-marking-count')).toBe('1');
    expect(second.headers.get('x-marking-truncated')).toBe('0');
    const printed = await admin`select status, count(*)::int as n from marking_codes
      where workspace_id = ${owner.workspaceId} and order_id = ${orderId} group by status`;
    expect(printed).toHaveLength(1);
    expect(printed[0]).toMatchObject({ status: 'printed', n: 501 });
    // выгрузка отдаёт все коды заказа (10 000 в лимите), ничего не обрезая
    const tooMany = await owner.post('/marking/codes/export', { format: 'txt', orderId });
    expect(tooMany.status).toBe(200);
    expect((tooMany.body as string).trimEnd().split('\r\n')).toHaveLength(501);
  });

  test('RLS и организации: чужие заказы и коды недоступны', async () => {
    const otherOrder = await outsider.post('/marking/orders', { organizationId: otherOrganization, productId: otherProduct, quantity: 2 });
    expect(otherOrder.status).toBe(201);
    const ownerOrders = await owner.get('/marking/orders');
    expect(ownerOrders.body.items.some((row: { id: string }) => row.id === otherOrder.body.id)).toBe(false);
    expect(JSON.stringify(ownerOrders.body)).not.toContain('MILK-02');
    // чужой заказ нельзя ни отправить, ни отменить, ни опросить
    expect((await owner.post(`/marking/orders/${otherOrder.body.id}/submit`)).status).toBe(404);
    expect((await owner.post(`/marking/orders/${otherOrder.body.id}/poll`)).status).toBe(404);
    expect((await owner.post(`/marking/orders/${otherOrder.body.id}/cancel`)).status).toBe(404);
    // коды чужого заказа нельзя распечатать даже по известному id
    expect((await outsider.post(`/marking/orders/${otherOrder.body.id}/submit`)).body.status).toBe('sent');
    expect((await outsider.post(`/marking/orders/${otherOrder.body.id}/poll`)).body).toMatchObject({ status: 'received', receivedCount: 2 });
    const foreignCodes = await outsider.get(`/marking/codes?orderId=${otherOrder.body.id}`);
    expect((await owner.post('/marking/codes/print', { format: '58x40', codeIds: foreignCodes.body.items.map((c: { id: string }) => c.id) }))
      .body.error.code).toBe('marking_codes_not_found');
    // и не попадают в реестр владельца
    expect((await owner.get(`/marking/codes?orderId=${otherOrder.body.id}`)).body.total).toBe(0);
  });
});
