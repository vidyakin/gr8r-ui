/* Выпуск продукции: коды в строках, отчёт о нанесении и ввод в оборот (задача 1379, план п. 9).
   Тесты идут через API и FakeCrpt: подбор и замена кодов, ВСД и даты партии для молочки, нанесение → ввод в оборот,
   откат привязки при отмене проведения до отправки, отчёт «Не введено в оборот» и изоляция арендаторов. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FakeCrptClient, setCrptClient, type CrptDocumentResult, type CrptDocumentState } from '@erp/db';
import { accessCache, addMember, admin, Client, drainJobs } from './helpers';

const gtin = '00012345600012';
const short = (serial: string) => `01${gtin}21${serial}`;
const originalKey = process.env.SECRETS_KEY;
const crpt = new FakeCrptClient();

/** ЧЗ, который принимает отчёт не сразу: проверяем опрос документа воркером (`marking.poll_document`) */
class HoldCrptClient extends FakeCrptClient {
  override async submitUtilisation(): Promise<CrptDocumentResult> {
    return { documentId: 'fake-utilisation-hold', state: { status: 'processing' } };
  }

  override async getDocumentStatus(): Promise<CrptDocumentState> {
    return { status: 'accepted' };
  }
}

let owner: Client;
let member: Client;
let outsider: Client;
let organizationId: string;
let otherOrganization: string;
let productId: string;
let otherProduct: string;
let warehouseId: string;
let itemId: string;

/** Заказ на производство + черновик выпуска на qty штук маркируемого товара */
async function makeRelease(qty: number): Promise<{ id: string; lines: any[] }> {
  const order = await owner.post('/production-orders', {
    items: [{ itemId, qty: String(qty) }],
    targetWarehouseId: warehouseId,
    date: '2026-12-01',
  });
  expect(order.status).toBe(201);
  const posted = await owner.post(`/documents/${order.body.id}/post`);
  expect(posted.status).toBe(200);
  const orderItemId = (await owner.get(`/production-orders/${order.body.id}`)).body.items[0].id;
  const release = await owner.post(`/production-orders/${order.body.id}/production`, {
    date: '2026-12-02',
    targetWarehouseId: warehouseId,
    lines: [{ orderItemId, qty: String(qty) }],
  });
  expect(release.status).toBe(201);
  return { id: release.body.id, lines: release.body.lines };
}

/** Партия и даты строки продукции: маркировка молочки без них не уходит в ЧЗ */
async function setBatch(release: { id: string; lines: any[] }, vsd: string | null = 'VSD-0001') {
  const patch = await owner.patch(`/documents/${release.id}`, {
    lines: release.lines.map((l: any) => ({
      id: l.id, productId: l.productId, qty: l.qty, price: l.price,
      ...(l.stockRole === 'in' ? { batchNumber: 'REL-1', batchProducedAt: '2026-12-01', batchExpiresAt: '2027-01-01' } : {}),
    })),
  });
  expect(patch.status).toBe(200);
  if (vsd) {
    const line = patch.body.lines.find((l: any) => l.stockRole === 'in');
    const res = await owner.post(`/marking/production/${release.id}/attach`, { lines: [{ lineId: line.id, vsdUuid: vsd }] });
    expect(res.status).toBe(200);
  }
}

async function insertCode({ client = owner, org = organizationId, product = productId, serial, status = 'printed', group = 'milk' }: {
  client?: Client; org?: string; product?: string; serial: string; status?: string; group?: string;
}) {
  const code = short(serial);
  const [row] = await admin`insert into marking_codes (workspace_id, organization_id, product_id, gtin, short_code, full_code, marking_group, status)
    values (${client.workspaceId}, ${org}, ${product}, ${gtin}, ${code}, ${code + '\x1d93K+X/'}, ${group}, ${status}) returning id`;
  return row!.id as string;
}

/** Явный список кодов: тесты не зависят от того, какие свободные коды остались от предыдущих сценариев */
async function attachList(docId: string, serials: string[]) {
  const state = await owner.get(`/marking/production/${docId}`);
  const line = state.body.lines[0];
  return owner.post(`/marking/production/${docId}/attach`, { lines: [{ lineId: line.lineId, codes: serials.map(short) }] });
}

async function attachAuto(docId: string) {
  const state = await owner.get(`/marking/production/${docId}`);
  expect(state.status).toBe(200);
  const line = state.body.lines[0];
  const res = await owner.post(`/marking/production/${docId}/attach`, { lines: [{ lineId: line.lineId, auto: true }] });
  return { state, res };
}

async function connect() {
  const challenge = await owner.post('/marking/auth/challenge', { organizationId });
  expect(challenge.status).toBe(200);
  const verified = await owner.post('/marking/auth/verify', {
    organizationId, challengeId: challenge.body.challengeId, signature: challenge.body.dataBase64,
  });
  expect(verified.status).toBe(200);
}

beforeAll(async () => {
  process.env.SECRETS_KEY = '42'.repeat(32);
  setCrptClient(crpt);
  owner = new Client();
  outsider = new Client();
  await Promise.all([owner.signup(), outsider.signup()]);
  await Promise.all([owner.patch('/production/settings', { markingEnabled: true }), outsider.patch('/production/settings', { markingEnabled: true })]);

  const [org] = (await owner.get('/organizations')).body.items;
  organizationId = org.id;
  expect((await owner.patch(`/organizations/${organizationId}`, { inn: '7707083893' })).status).toBe(200);
  expect((await owner.patch(`/workspaces/${owner.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
  const [otherOrg] = (await outsider.get('/organizations')).body.items;
  otherOrganization = otherOrg.id;
  await outsider.patch(`/organizations/${otherOrganization}`, { inn: '7736207543' });

  expect((await owner.put(`/marking/settings/${organizationId}`, {
    enabledGroups: ['milk', 'cosmetics'],
    omsId: 'OMS-ID', omsConnection: 'OMS-CONNECTION',
  })).status).toBe(200);
  const auth = await owner.post('/marking/auth/challenge', { organizationId });
  expect((await owner.post('/marking/auth/verify', {
    organizationId,
    challengeId: auth.body.challengeId,
    signature: auth.body.dataBase64,
    omsChallengeId: auth.body.omsChallenge.challengeId,
    omsSignature: auth.body.omsChallenge.dataBase64,
  })).status).toBe(200);

  productId = (await owner.post('/products', { name: 'Кефир 1%', sku: 'KEFIR-1' })).body.id;
  expect((await owner.patch(`/products/${productId}`, { gtin })).status).toBe(200);
  expect((await owner.post('/marking/products/bulk', { productIds: [productId], markingEnabled: true, markingGroup: 'milk' })).status).toBe(200);
  itemId = (await owner.post('/manufactured-items', { name: 'Кефир 1% (изделие)', productId })).body.id;

  otherProduct = (await outsider.post('/products', { name: 'Кефир 1%', sku: 'KEFIR-1' })).body.id;
  await outsider.patch(`/products/${otherProduct}`, { gtin });
  await outsider.patch(`/workspaces/${outsider.workspaceId}`, { industryOptions: ['food'] });
  await outsider.put(`/marking/settings/${otherOrganization}`, { enabledGroups: ['milk'] });

  member = await addMember(owner, 'admin');
  warehouseId = (await owner.get('/warehouses')).body.items[0].id;
});

afterAll(() => {
  setCrptClient();
  if (originalKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = originalKey;
});

describe('Выпуск продукции: коды, нанесение и ввод в оборот', () => {
  test('автоподбор берёт напечатанные коды, количество проверяется, ВСД и даты партии нужны для отправки', async () => {
    const release = await makeRelease(3);
    const ids = [await insertCode({ serial: 'release-a1' }), await insertCode({ serial: 'release-a2' }), await insertCode({ serial: 'release-a3' })];

    const empty = await owner.get(`/marking/production/${release.id}`);
    expect(empty.body).toMatchObject({
      documentStatus: 'draft', ready: false, editable: true,
      lines: [expect.objectContaining({ expectedCodes: 3, attachedCodes: 0, requiresVsd: true, requiresBatch: true })],
    });

    // без кодов и ВСД отправка невозможна — отчёт собирается только по полному набору
    const notReady = await owner.post(`/marking/production/${release.id}/prepare`);
    expect(notReady.status).toBe(422);
    expect(notReady.body.error.code).toBe('marking_production_not_ready');
    const codes = notReady.body.error.details.problems.map((p: any) => p.code);
    expect(codes).toContain('marking_codes_missing');
    expect(codes).toContain('marking_vsd_required');
    expect(codes).toContain('marking_batch_dates_required');

    const attached = await attachAuto(release.id);
    expect(attached.res.status).toBe(200);
    expect(attached.res.body.lines[0]).toMatchObject({ attachedCodes: 3, expectedCodes: 3, vsdUuid: null });
    expect(new Set(attached.res.body.lines[0].codes.map((c: any) => c.id))).toEqual(new Set(ids));

    // повторный автоподбор не находит свободных кодов: их ровно столько, сколько нужно строке
    const again = await owner.post(`/marking/production/${release.id}/attach`, { lines: [{ lineId: attached.res.body.lines[0].lineId, auto: true }] });
    expect(again.status).toBe(200);

    // явный список другого размера отклоняется: подпись удостоверяет ровно количество строки
    const extra = await insertCode({ serial: 'release-a4' });
    const lineId = attached.res.body.lines[0].lineId;
    const mismatch = await owner.post(`/marking/production/${release.id}/attach`, {
      lines: [{ lineId, codes: [short('release-a1'), short('release-a2'), short('release-a3'), short('release-a4')] }],
    });
    expect(mismatch.status).toBe(422);
    expect(mismatch.body.error.code).toBe('marking_codes_count_mismatch');
    expect(mismatch.body.error.details).toMatchObject({ required: 3, provided: 4 });

    // даты партии и номер ВСД — через строку документа; после них документ готов
    await setBatch(release);
    const ready = await owner.get(`/marking/production/${release.id}`);
    expect(ready.body.ready).toBe(true);
    expect(ready.body.problems).toEqual([]);
    // лишний код остался свободным: строка взяла ровно три
    const [free] = await admin`select production_line_id from marking_codes where id = ${extra}`;
    expect(free!.production_line_id).toBeNull();
  });

  test('отчёт о нанесении подписывается, после принятия СУЗ коды вводятся в оборот', async () => {
    const release = await makeRelease(2);
    [await insertCode({ serial: 'release-b1' }), await insertCode({ serial: 'release-b2' })];
    await setBatch(release);
    const res = await attachList(release.id, ['release-b1', 'release-b2']);
    expect(res.status).toBe(200);
    expect(res.body.lines[0].attachedCodes).toBe(2);

    const prepared = await owner.post(`/marking/production/${release.id}/prepare`);
    expect(prepared.status).toBe(200);
    expect(prepared.body.documents).toHaveLength(1);
    expect(prepared.body.documents[0]).toMatchObject({ docType: 'utilisation', markingGroup: 'milk', simulated: true });
    expect(prepared.body.documents[0].payload.items[0]).toMatchObject({
      gtin, quantity: 2, vsdUuid: 'VSD-0001', producedAt: '2026-12-01', expiresAt: '2027-01-01',
    });

    await connect();
    const sent = await owner.post(`/marking/production/${release.id}/send`, {
      documentId: prepared.body.documents[0].documentId,
      signature: prepared.body.documents[0].dataBase64,
    });
    expect(sent.status).toBe(200);
    // FakeCrpt принимает документы сразу: отчёт о нанесении и ввод в оборот проходят в одном запросе
    expect(sent.body.lines[0]).toMatchObject({ attachedCodes: 2, introducedCodes: 2 });
    expect(sent.body.lines[0].codes.map((c: any) => c.status)).toEqual(['introduced', 'introduced']);
    expect(sent.body.documents.map((d: any) => d.docType)).toEqual(['utilisation', 'introduce']);
    expect(sent.body.documents.every((d: any) => d.status === 'accepted')).toBe(true);
    // ручной опрос документа (то же делает воркер) не падает и виден в состоянии выпуска
    const polled = await owner.post(`/marking/documents/${sent.body.documents[0].id}/poll`);
    expect(polled.status).toBe(200);
    expect(polled.body.documents.every((d: any) => d.status === 'accepted')).toBe(true);

    // в отчёте «Не введено в оборот» этой строки больше нет
    const report = await owner.get('/marking/unintroduced');
    expect(report.body.items.some((row: any) => row.documentId === release.id)).toBe(false);
    // привязка после отправки закрыта
    const blocked = await owner.post(`/marking/production/${release.id}/attach`, {
      lines: [{ lineId: sent.body.lines[0].lineId, vsdUuid: 'VSD-2' }],
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('marking_production_sent');
  });

  test('если ЧЗ обрабатывает отчёт не сразу, воркер доводит его до ввода в оборот', async () => {
    const hold = new HoldCrptClient();
    setCrptClient(hold);
    try {
      const release = await makeRelease(1);
      await insertCode({ serial: 'release-hold1' });
      await setBatch(release);
      expect((await attachList(release.id, ['release-hold1'])).status).toBe(200);
      const prepared = await owner.post(`/marking/production/${release.id}/prepare`);
      expect(prepared.status).toBe(200);
      const sent = await owner.post(`/marking/production/${release.id}/send`, {
        documentId: prepared.body.documents[0].documentId, signature: prepared.body.documents[0].dataBase64,
      });
      expect(sent.status).toBe(200);
      // отчёт ещё в работе: коды остаются напечатанными, ввод в оборот не отправлен
      expect(sent.body.documents[0].status).toBe('processing');
      expect(sent.body.lines[0].codes[0].status).toBe('printed');

      // задача опроса видит принятый отчёт, переводит коды в applied и отправляет ввод в оборот
      await drainJobs();
      const done = await owner.get(`/marking/production/${release.id}`);
      expect(done.body.lines[0].codes[0].status).toBe('introduced');
      expect(done.body.documents.find((d: any) => d.docType === 'introduce')?.status).toBe('accepted');
    } finally {
      setCrptClient(crpt);
    }
  });

  test('отмена проведения до отправки отвязывает коды, после отправки — запрещена', async () => {
    const release = await makeRelease(1);
    await insertCode({ serial: 'release-c1' });
    await setBatch(release);
    await attachAuto(release.id);
    expect((await owner.post(`/documents/${release.id}/post`)).status).toBe(200);
    const posted = await owner.get(`/marking/production/${release.id}`);
    expect(posted.body.lines[0]).toMatchObject({ attachedCodes: 1 });
    expect((await owner.post(`/documents/${release.id}/unpost`)).status).toBe(200);
    const released = await owner.get(`/marking/production/${release.id}`);
    expect(released.body.lines[0]).toMatchObject({ attachedCodes: 0 });
    const [detached] = await admin`select production_doc_id, production_line_id, status from marking_codes where short_code = ${short('release-c1')}`;
    expect(detached).toMatchObject({ production_doc_id: null, production_line_id: null, status: 'printed' });

    // проведённый и отправленный выпуск снять нельзя: коды в обороте
    const second = await makeRelease(1);
    await insertCode({ serial: 'release-c2' });
    await setBatch(second);
    await attachAuto(second.id);
    expect((await owner.post(`/documents/${second.id}/post`)).status).toBe(200);
    const prepared = await owner.post(`/marking/production/${second.id}/prepare`);
    expect(prepared.status).toBe(200);
    expect((await owner.post(`/marking/production/${second.id}/send`, {
      documentId: prepared.body.documents[0].documentId, signature: prepared.body.documents[0].dataBase64,
    })).status).toBe(200);
    const blocked = await owner.post(`/documents/${second.id}/unpost`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('marking_production_sent');
  });

  test('отчёт «Не введено в оборот» показывает проведённый выпуск без введённых кодов и ошибку ЧЗ', async () => {
    const release = await makeRelease(2);
    [await insertCode({ serial: 'release-d1' }), await insertCode({ serial: 'release-d2' })];
    await setBatch(release);
    expect((await attachList(release.id, ['release-d1', 'release-d2'])).status).toBe(200);
    expect((await owner.post(`/documents/${release.id}/post`)).status).toBe(200);

    const pending = await owner.get('/marking/unintroduced');
    const row = pending.body.items.find((item: any) => item.documentId === release.id);
    expect(row).toMatchObject({
      number: expect.any(String), quantity: 2, codes: 2, introduced: 0, pending: 2, markingGroup: 'milk', status: 'attached',
    });
    expect(pending.body.total).toBeGreaterThanOrEqual(1);

    // ошибка кода приходит из ЧЗ: отчёт о нанесении отклонён, коды получают статус rejected
    const bad = await makeRelease(1);
    await insertCode({ serial: 'REJECT-d3' });
    await setBatch(bad);
    expect((await attachList(bad.id, ['REJECT-d3'])).status).toBe(200);
    expect((await owner.post(`/documents/${bad.id}/post`)).status).toBe(200);
    const prepared = await owner.post(`/marking/production/${bad.id}/prepare`);
    expect(prepared.status).toBe(200);
    const sent = await owner.post(`/marking/production/${bad.id}/send`, {
      documentId: prepared.body.documents[0].documentId, signature: prepared.body.documents[0].dataBase64,
    });
    expect(sent.status).toBe(200);
    expect(sent.body.documents[0].status).toBe('rejected');
    expect(sent.body.lines[0].codes[0]).toMatchObject({ status: 'rejected', lastError: 'Rejected by CRPT (fake)' });
    const rejected = await owner.get('/marking/unintroduced');
    expect(rejected.body.items.find((item: any) => item.documentId === bad.id)).toMatchObject({ status: 'rejected' });
  });

  test('принятый отчёт с ошибкой по коду вводит в оборот только принятые коды', async () => {
    const release = await makeRelease(2);
    [await insertCode({ serial: 'release-ok9' }), await insertCode({ serial: 'WARN-release9' })];
    await setBatch(release);
    expect((await attachList(release.id, ['release-ok9', 'WARN-release9'])).status).toBe(200);
    const prepared = await owner.post(`/marking/production/${release.id}/prepare`);
    expect(prepared.status).toBe(200);
    const sent = await owner.post(`/marking/production/${release.id}/send`, {
      documentId: prepared.body.documents[0].documentId, signature: prepared.body.documents[0].dataBase64,
    });
    expect(sent.status).toBe(200);
    const line = sent.body.lines[0];
    expect(line.codes.find((c: any) => c.shortCode.endsWith('release-ok9'))).toMatchObject({ status: 'introduced' });
    expect(line.codes.find((c: any) => c.shortCode.endsWith('WARN-release9'))).toMatchObject({
      status: 'rejected', lastError: 'Rejected code in an accepted document (fake)',
    });
    expect(sent.body.documents.find((d: any) => d.docType === 'introduce')).toMatchObject({ status: 'accepted', codesCount: 1 });
  });

  test('RLS: чужой выпуск не виден и не привязывается, отчёт ограничен воркспейсом', async () => {
    const release = await makeRelease(1);
    expect((await outsider.get(`/marking/production/${release.id}`)).status).toBe(404);
    const state = await owner.get(`/marking/production/${release.id}`);
    const lineId = state.body.lines[0].lineId;
    expect((await outsider.post(`/marking/production/${release.id}/attach`, { lines: [{ lineId, auto: true }] })).status).toBe(404);
    const otherReport = await outsider.get('/marking/unintroduced');
    expect(otherReport.body.items.every((item: any) => item.documentId !== release.id)).toBe(true);
    // член воркспейса с правами admin видит состояние своего выпуска
    expect((await member.get(`/marking/production/${release.id}`)).status).toBe(200);
  });

  test('модуль маркировки урезанного тарифа закрывает маршруты выпуска', async () => {
    const limited = new Client();
    await limited.signup();
    const [org] = (await limited.get('/organizations')).body.items;
    await admin`insert into workspace_licenses (workspace_id, plan_id)
      select ${limited.workspaceId}, id from license_plans where key = 'basic'
      on conflict (workspace_id) do update set plan_id = excluded.plan_id`;
    accessCache.invalidate(limited.workspaceId!);
    expect((await limited.get(`/marking/production/${crypto.randomUUID()}`)).body.error.code).toBe('module_disabled');
    expect((await limited.get('/marking/unintroduced')).body.error.code).toBe('module_disabled');
    expect(org).toBeTruthy();
  });
});
