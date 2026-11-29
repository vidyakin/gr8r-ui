import { afterAll, beforeAll, expect, test } from 'bun:test';
import { emailRuntime, getFileStore, MemoryFileStore, setFileStore, type OutMail } from '@erp/db';
import { scheduleFlowsOnce } from '../../worker/src/flows/triggers';
import { defaultOptions, processJobsOnce } from '../../worker/src/worker';
import { readTable } from '../src/xlsx';
import { Client, ddl, sql } from './helpers';

const owner = new Client();
const other = new Client();
const sent: OutMail[] = [];
let previousTransport: typeof emailRuntime.transportFor;
let previousStore: ReturnType<typeof getFileStore>;
let previousSecretsKey: string | undefined;
let warehouseId: string;
let categoryId: string;
let supplierId: string;
let foreignCompanyId: string;

async function create(c: Client, path: string, input: Record<string, unknown>) {
  const res = await c.post<{ id: string }>(path, input);
  if (res.status !== 201) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body.id;
}

async function postDocument(c: Client, type: string, warehouseId: string, companyId: string, items: [string, number][]) {
  const lines = items.map(([productId, qty]) => ({ productId, qty, price: 100 }));
  const id = await create(c, '/documents', { type, warehouseId, counterpartyId: companyId, lines });
  const res = await c.post(`/documents/${id}/post`);
  if (res.status !== 200) throw new Error(`post ${type}: ${res.status} ${JSON.stringify(res.body)}`);
}

async function createFlow(subject: string, params: Record<string, unknown>, cron?: string) {
  const id = await create(owner, '/flows', {
    name: subject,
    graph: {
      nodes: [
        { id: 'trigger', type: cron ? 'trigger.schedule' : 'trigger.manual', position: { x: 0, y: 0 }, params: cron ? { cron } : {} },
        { id: 'report', type: 'action.send_stock_report', position: { x: 200, y: 0 }, params: { subject, text: 'См. вложение', ...params } },
      ],
      edges: [{ id: 'send', source: 'trigger', target: 'report' }],
    },
  });
  expect((await owner.post(`/flows/${id}/publish`, { enable: true })).status).toBe(200);
  if (!cron) expect((await owner.post(`/flows/${id}/run`)).status).toBe(201);
  return id;
}

async function finishFlow(flowId: string) {
  const options = defaultOptions({ log: () => {}, ddl });
  for (let i = 0; i < 20; i++) {
    if (!(await processJobsOnce(sql, options))) break;
  }
  const { items } = (await owner.get(`/flow-runs?flowId=${flowId}`)).body;
  expect(items).toHaveLength(1);
  return (await owner.get(`/flow-runs/${items[0].id}`)).body;
}

beforeAll(async () => {
  previousSecretsKey = process.env.SECRETS_KEY;
  previousTransport = emailRuntime.transportFor;
  previousStore = getFileStore();
  process.env.SECRETS_KEY = 'c'.repeat(64);
  setFileStore(new MemoryFileStore());
  emailRuntime.transportFor = () => ({
    sendMail: async mail => {
      sent.push(mail);
      return { messageId: mail.messageId };
    },
    verify: async () => {},
    close: () => {},
  });
  await owner.signup({ workspaceName: 'Рассылка остатков' });
  await other.signup({ workspaceName: 'Другая компания' });
  expect((await owner.patch('/billing/timezone', { timezone: 'Europe/Moscow' })).status).toBe(200);
  await create(owner, '/mailboxes', {
    kind: 'shared', email: 'robot@example.com', smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: 'ssl',
    smtpUser: 'robot@example.com', password: 'stock-report-test',
  });

  const buyerId = await create(owner, '/companies', { name: 'Покупатель' });
  supplierId = await create(owner, '/companies', { name: 'Поставщик', isCustomer: false, isSupplier: true });
  foreignCompanyId = await create(other, '/companies', { name: 'Чужой покупатель', isSupplier: true });
  await create(other, '/contacts', { name: 'Чужой контакт', companyId: foreignCompanyId, email: 'foreign@example.com' });
  const foreignWarehouse = await create(other, '/warehouses', { name: 'Чужой склад', code: 'FOREIGN' });
  const foreignProduct = await create(other, '/products', { name: 'Чужой товар', sku: 'FOREIGN' });
  await postDocument(other, 'receipt', foreignWarehouse, foreignCompanyId, [[foreignProduct, 100]]);
  await create(owner, '/contacts', { name: 'Покупатель', companyId: buyerId, email: 'buyer@example.com' });
  await create(owner, '/contacts', { name: 'Поставщик', companyId: supplierId, email: 'supplier@example.com' });
  const archived = await create(owner, '/contacts', { name: 'Бывший покупатель', companyId: buyerId, email: 'archived@example.com' });
  expect((await owner.del(`/contacts/${archived}`)).status).toBe(200);

  warehouseId = await create(owner, '/warehouses', { name: 'Основной для рассылки', code: 'SEND' });
  const otherWarehouse = await create(owner, '/warehouses', { name: 'Склад вне фильтра', code: 'OTHER' });
  categoryId = await create(owner, '/product-categories', { name: 'Инструменты' });
  const childId = await create(owner, '/product-categories', { name: 'Ручные', parentId: categoryId });
  const partial = await create(owner, '/products', { name: 'Отвёртка; «Про»', sku: '=1+1', categoryId: childId });
  const reserved = await create(owner, '/products', { name: 'Зарезервировано', sku: 'RES', categoryId });
  const outside = await create(owner, '/products', { name: 'Вне категории', sku: 'OUT' });
  await postDocument(owner, 'receipt', warehouseId, supplierId, [[partial, 10.125], [reserved, 2], [outside, 10]]);
  await postDocument(owner, 'receipt', otherWarehouse, supplierId, [[partial, 20]]);
  await postDocument(owner, 'customer_order', warehouseId, buyerId, [[partial, 3.25], [reserved, 2]]);
});

afterAll(() => {
  setFileStore(previousStore);
  emailRuntime.transportFor = previousTransport;
  if (previousSecretsKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = previousSecretsKey;
});

test('по расписанию рассылает CSV со свободным остатком и скрывает адреса получателей друг от друга', async () => {
  const subject = 'Свободные остатки';
  const id = await createFlow(subject, {
    warehouseIds: [warehouseId], categoryIds: [categoryId], availableOnly: true, format: 'csv',
    to: 'BUYER@example.com; direct@example.com', companyIds: [supplierId], segment: 'customers',
  }, '17 7 * * 1');
  const monday = new Date('2026-11-23T04:17:30Z');
  expect(await scheduleFlowsOnce(sql, monday)).toBe(1);
  expect(await scheduleFlowsOnce(sql, monday)).toBe(0);
  const run = await finishFlow(id);
  expect(run).toMatchObject({ status: 'succeeded', triggerKind: 'schedule' });
  expect(run.steps.find((s: { nodeId: string }) => s.nodeId === 'report').output).toMatchObject({ rowCount: 1, recipientCount: 3, format: 'csv' });
  const messages = sent.filter(m => m.subject === subject);
  expect(messages.map(m => m.to).sort()).toEqual([['BUYER@example.com'], ['direct@example.com'], ['supplier@example.com']]);
  for (const mail of messages) {
    expect(mail.cc).toEqual([]);
    expect(mail.attachments).toHaveLength(1);
    const file = mail.attachments[0]!;
    expect(file).toMatchObject({ filename: 'stock-report.csv', contentType: 'text/csv' });
    expect(readTable(file.filename, file.content)).toEqual([
      ['Warehouse', 'SKU', 'Product', 'Category', 'Unit', 'Available'],
      ['Основной для рассылки', "'=1+1", 'Отвёртка; «Про»', 'Ручные', expect.any(String), '6.875'],
    ]);
  }
  const supplierMail = await owner.get(`/emails?companyId=${supplierId}`);
  expect(supplierMail.body.items).toEqual([expect.objectContaining({ subject, status: 'sent', attachmentIds: [expect.any(String)] })]);
});

test('ручной запуск отправляет XLSX с фактическим остатком, резервом и свободным остатком', async () => {
  const subject = 'Полные остатки';
  const id = await createFlow(subject, { segment: 'suppliers' });
  const run = await finishFlow(id);
  expect(run).toMatchObject({ status: 'succeeded', triggerKind: 'manual' });
  const messages = sent.filter(m => m.subject === subject);
  expect(messages.map(m => m.to)).toEqual([['supplier@example.com']]);
  const file = messages[0]!.attachments[0]!;
  expect(file).toMatchObject({
    filename: 'stock-report.xlsx', contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const [header, ...rows] = readTable(file.filename, file.content);
  expect(header).toEqual(['Warehouse', 'SKU', 'Product', 'Category', 'Unit', 'On hand', 'Reserved', 'Available']);
  expect(rows.map(r => [r[0], r[1], ...r.slice(-3)]).sort()).toEqual([
    ['Основной для рассылки', '=1+1', '10.125', '3.250', '6.875'],
    ['Основной для рассылки', 'OUT', '10.000', '0.000', '10.000'],
    ['Основной для рассылки', 'RES', '2.000', '2.000', '0.000'],
    ['Склад вне фильтра', '=1+1', '20.000', '0.000', '20.000'],
  ]);
});

test('выбранная компания другого арендатора не становится получателем', async () => {
  const subject = 'Чужой контрагент';
  const id = await createFlow(subject, { companyIds: [foreignCompanyId] });
  const run = await finishFlow(id);
  expect(run).toMatchObject({ status: 'failed', error: expect.stringContaining('No eligible email recipients') });
  expect(sent.some(m => m.subject === subject)).toBe(false);
});
