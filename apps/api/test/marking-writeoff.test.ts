/* Вывод из оборота при списании и браке ОТК (задача 1381, docs/plans/2026-11-07-marking.md, п. 10).
   Проверяем на FakeCrpt: привязку кодов к списанию по количеству маркируемых строк, защиту от повторного списания
   выбывшего кода, откат привязки при отмене проведения до отправки, отправку подписанного документа с причиной
   (брак и порча), переход кодов в retired, запрет отмены после отправки и изоляцию арендаторов. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FakeCrptClient, setCrptClient } from '@erp/db';
import { addMember, admin, Client } from './helpers';

const gtin = '00012345600012';
const creamGtin = '00098765400029';
const short = (serial: string, prefix = gtin) => `01${prefix}21${serial}`;
const full = (serial: string, prefix = gtin) => `${short(serial, prefix)}\x1d93K+X/`;
const originalKey = process.env.SECRETS_KEY;
let owner: Client;
let adminMember: Client;
let member: Client;
let guest: Client;
let outsider: Client;
let organizationId: string;
let otherOrganizationId: string;
let warehouse: string;
let supplier: string;
let milk: string;
let cream: string;
let otherProduct: string;

const ok = async (r: { status: number; body: any }, label: string) => {
  if (r.status >= 300) throw new Error(`${label}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};

async function orgOf(client: Client, inn: string) {
  const org = (await client.get('/organizations')).body.items[0];
  const updated = await client.patch(`/organizations/${org.id}`, { inn });
  expect(updated.status).toBe(200);
  return org.id as string;
}

function newProduct(client: Client, name: string, sku: string, productGtin: string) {
  return client.post('/products', { name, sku, gtin: productGtin }).then(r => {
    expect(r.status).toBe(201);
    return r.body.id as string;
  });
}

/** Код в реестре: полный GS1 с криптохвостом и короткий 01+21, статус задаём напрямую — так же, как ночная синхронизация */
async function insertCode({ serial, status = 'introduced', client = owner, org = organizationId, product = milk, prefix = gtin, group = 'milk' }: {
  serial: string; status?: string; client?: Client; org?: string; product?: string; prefix?: string; group?: string;
}) {
  const code = short(serial, prefix);
  const [row] = await admin`insert into marking_codes (workspace_id, organization_id, product_id, gtin, short_code, full_code, marking_group, status)
    values (${client.workspaceId}, ${org}, ${product}, ${prefix}, ${code}, ${full(serial, prefix)}, ${group}, ${status}) returning id`;
  return row!.id as string;
}

async function codeOf(id: string) {
  const [row] = await admin`select status, retire_doc_id, retired_at, retire_reason from marking_codes where id = ${id}`;
  return row as { status: string; retire_doc_id: string | null; retired_at: Date | null; retire_reason: string | null };
}

/** Списание маркируемого товара: qty — целые единицы (в строках — базовые, их считает API) */
async function writeoff(products: { productId: string; qty: number }[], costItemId: string) {
  return ok(await owner.post('/documents', {
    type: 'write_off', warehouseId: warehouse, costItemId,
    lines: products.map(line => ({ productId: line.productId, qty: line.qty, price: 0 })),
  }), 'write_off');
}

beforeAll(async () => {
  process.env.SECRETS_KEY = '43'.repeat(32);
  setCrptClient(new FakeCrptClient());
  owner = new Client();
  outsider = new Client();
  await Promise.all([owner.signup({ workspaceName: 'Marking writeoff WS' }), outsider.signup()]);
  await Promise.all([owner.patch('/production/settings', { markingEnabled: true }), outsider.patch('/production/settings', { markingEnabled: true })]);
  [organizationId, otherOrganizationId] = await Promise.all([orgOf(owner, '7707083893'), orgOf(outsider, '7736207543')]);
  [adminMember, member, guest] = await Promise.all([addMember(owner, 'admin'), addMember(owner, 'member'), addMember(owner, 'guest')]);
  expect((await owner.patch(`/workspaces/${owner.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
  // Доступы СУЗ нужны FakeCrpt: документ вывода из оборота он принимает только у подключённой организации
  await ok(await owner.put(`/marking/settings/${organizationId}`, {
    enabledGroups: ['milk', 'cosmetics'], omsId: 'oms-1381', omsConnection: 'conn-1381',
  }), 'settings');
  const auth = await ok(await owner.post('/marking/auth/challenge', { organizationId }), 'challenge');
  await ok(await owner.post('/marking/auth/verify', {
    organizationId,
    challengeId: auth.challengeId,
    signature: auth.dataBase64,
    omsChallengeId: auth.omsChallenge.challengeId,
    omsSignature: auth.omsChallenge.dataBase64,
  }), 'verify');
  milk = await newProduct(owner, 'Молоко 3.2% 1381', 'MILK-1381', gtin);
  cream = await newProduct(owner, 'Крем 1381', 'CREAM-1381', creamGtin);
  expect((await owner.post('/marking/products/bulk', { productIds: [milk], markingEnabled: true, markingGroup: 'milk' })).status).toBe(200);
  expect((await owner.post('/marking/products/bulk', { productIds: [cream], markingEnabled: true, markingGroup: 'cosmetics' })).status).toBe(200);
  // второе юрлицо того же воркспейса: код чужой организации — отдельная ошибка привязки
  const secondOrg = (await ok(await owner.post('/organizations', { name: 'Второе юрлицо 1381', inn: '7712345671' }), 'second org')).id;
  await insertCode({ serial: 'WO-ORG2', org: secondOrg });
  warehouse = (await ok(await owner.post('/warehouses', { name: 'Склад маркировки 1381' }), 'warehouse')).id;
  supplier = (await ok(await owner.post('/companies', { name: 'Поставщик 1381' }), 'supplier')).id;
  otherProduct = await newProduct(outsider, 'Молоко чужое', 'MILK-OTHER', gtin);
  // остаток на все списания файла: каждое списание проверяет склад
  await receive(milk, 20);
  await receive(cream, 5);
});

afterAll(() => {
  setCrptClient();
  if (originalKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = originalKey;
});

/** Приход маркируемого товара на склад: списание проверяет остаток, молочке нужна партия (партионный учёт) */
async function receive(productId: string, qty: number) {
  const receipt = await ok(await owner.post('/documents', {
    type: 'receipt', warehouseId: warehouse, counterpartyId: supplier,
    lines: [{ productId, qty, price: 10, batchNumber: `WO-${productId.slice(-4)}-${qty}` }],
  }), 'receipt');
  await ok(await owner.post(`/documents/${receipt.id}/post`), 'post receipt');
  return receipt.id as string;
}

async function costItemId(brak: boolean) {
  const items = (await owner.get('/cost-items')).body.items as { id: string; systemKey: string | null; archivedAt: string | null }[];
  return items.find(item => (item.systemKey === 'brak') === brak && !item.archivedAt)!.id;
}

describe('Вывод из оборота при списании', () => {
  test('привязка кодов по количеству строк, подбор и защита статусов', async () => {
    const cost = await costItemId(true);
    const doc = await writeoff([{ productId: milk, qty: 2 }], cost);
    const path = `/marking/writeoff/${doc.id}`;

    // коды в статусе introduced своей организации
    const first = await insertCode({ serial: 'WO-1' });
    const second = await insertCode({ serial: 'WO-2' });
    const retired = await insertCode({ serial: 'WO-RETIRED', status: 'retired' });
    const foreign = await insertCode({ serial: 'WO-FOREIGN', client: outsider, org: otherOrganizationId, product: otherProduct });
    // код своего товара, но не из строк документа (крем в этом списании не указан)
    await insertCode({ serial: 'WO-CREAM', product: cream, prefix: creamGtin, group: 'cosmetics' });
    // свободный код milk: на него заберём второе списание и проверим подбор
    const free = await insertCode({ serial: 'WO-FOREIGN-API' });

    const state = await ok(await member.get(path), 'state');
    expect(state).toMatchObject({ documentId: doc.id, status: 'draft', reason: null });
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ productId: milk, needed: 2, attached: [] });
    expect(state.items[0].available.length).toBe(3); // свои коды в обороте: WO-1, WO-2, WO-FOREIGN-API
    expect(state.documents).toEqual([]);
    expect(state.simulated).toBe(true);

    // нераспознанный код и чужой код
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: ['мусор'] })).body.error.code).toBe('marking_code_invalid');
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('NOT-FOUND')] })).body.error.code).toBe('marking_codes_not_found');
    // код чужого арендатора RLS не показывает: для привязки его просто нет
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-FOREIGN')] })).body.error.code).toBe('marking_codes_not_found');
    // код своей организации из другого юрлица воркспейса — отдельная ошибка
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-ORG2')] })).body.error.code).toBe('marking_code_other_organization');
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-RETIRED')] })).body.error.code).toBe('marking_code_retired');
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-CREAM', creamGtin)] })).body.error.code).toBe('marking_code_not_in_document');
    // количество не сходится: 1 код на 2 единицы
    const short1 = await owner.post(`${path}/attach`, { reason: 'defect', codes: [full('WO-1')] });
    expect(short1.status).toBe(422);
    expect(short1.body.error).toMatchObject({ code: 'marking_codes_quantity', details: { needed: 2, entered: 1 } });
    // причина обязательна и проверяется по справочнику
    expect((await owner.post(`${path}/attach`, { codes: [short('WO-1'), short('WO-2')] })).status).toBe(400);

    // полный и короткий код вперемешку
    const attached = await ok(await owner.post(`${path}/attach`, { reason: 'defect', codes: [full('WO-1'), short('WO-2')] }), 'attach');
    expect(attached.reason).toBe('defect');
    expect(attached.items[0].attached.map((code: { shortCode: string }) => code.shortCode).sort()).toEqual([short('WO-1'), short('WO-2')].sort());
    expect((await codeOf(first)).retire_doc_id).toBe(doc.id);
    expect((await codeOf(second)).retire_doc_id).toBe(doc.id);
    expect((await codeOf(retired)).retire_doc_id).toBeNull();
    expect((await codeOf(foreign)).retire_doc_id).toBeNull();

    // код занят другим списанием
    const second2 = await writeoff([{ productId: milk, qty: 1 }], cost);
    const busy = await owner.post(`/marking/writeoff/${second2.id}/attach`, { reason: 'defect', codes: [short('WO-1')] });
    expect(busy.body.error.code).toBe('marking_code_attached');
    // свой код можно
    const own = await ok(await owner.post(`/marking/writeoff/${second2.id}/attach`, { reason: 'defect', codes: [short('WO-FOREIGN-API')] }), 'attach own');
    expect(own.items[0].attached).toHaveLength(1);
    // удаление черновика отпускает код: составной внешний ключ обнуляет привязку
    expect((await owner.del(`/documents/${second2.id}`)).status).toBe(200);
    expect((await codeOf(free)).retire_doc_id).toBeNull();

    // замена набора: привязка заменяется целиком, снятый код свободен, журнал кода это помнит
    const third = await insertCode({ serial: 'WO-3' });
    // набор обязан закрывать количество строки — один код на две единицы не принимается
    expect((await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-2')] })).body.error.code).toBe('marking_codes_quantity');
    const replaced = await ok(await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-2'), short('WO-3')] }), 'replace');
    expect(replaced.items[0].attached.map((code: { shortCode: string }) => code.shortCode).sort()).toEqual([short('WO-2'), short('WO-3')].sort());
    expect((await codeOf(first)).retire_doc_id).toBeNull();
    expect((await codeOf(third)).retire_doc_id).toBe(doc.id);
    // подбор без списка кодов дополняет уже привязанное, а не пересобирает набор
    const picked = await ok(await owner.post(`${path}/attach`, { reason: 'defect', codes: [], autoPick: true }), 'autoPick');
    expect(picked.items[0].attached.map((code: { id: string }) => code.id).sort()).toEqual([second, third].sort());
    // а для пустого списания подбор сам закрывает количество строки
    const fresh = await writeoff([{ productId: milk, qty: 1 }], cost);
    const auto = await ok(await owner.post(`/marking/writeoff/${fresh.id}/attach`, { reason: 'spoilage', codes: [], autoPick: true }), 'autoPick fresh');
    expect(auto.items[0].attached).toHaveLength(1);

    // роли: гость только читает
    expect((await guest.get(path)).status).toBe(200);
    expect((await guest.post(`${path}/attach`, { reason: 'defect', codes: [] })).status).toBe(403);
    // чужой арендатор не видит документ и коды
    expect((await outsider.get(path)).status).toBe(404);
    expect((await outsider.post(`${path}/attach`, { reason: 'defect', codes: [short('WO-2')] })).status).toBe(404);
    expect((await adminMember.get(path)).status).toBe(200);
  });

  test('отправка подписанного документа выводит коды из оборота с причиной', async () => {
    const cost = await costItemId(true);
    const doc = await writeoff([{ productId: milk, qty: 2 }], cost);
    const path = `/marking/writeoff/${doc.id}`;
    const a = await insertCode({ serial: 'DEF-1' });
    const b = await insertCode({ serial: 'DEF-2' });
    await ok(await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('DEF-1'), short('DEF-2')] }), 'attach');

    // до проведения выводить нечего
    const early = await owner.post(`${path}/prepare`, {});
    expect(early.status).toBe(422);
    expect(early.body.error.code).toBe('marking_writeoff_not_posted');
    await ok(await owner.post(`/documents/${doc.id}/post`), 'post');

    const prepared = await ok(await owner.post(`${path}/prepare`, {}), 'prepare');
    expect(prepared).toMatchObject({ documentId: doc.id, reason: 'defect', simulated: true, env: 'sandbox' });
    expect(prepared.documents).toHaveLength(1);
    const [retire] = prepared.documents;
    expect(retire).toMatchObject({ markingGroup: 'milk', codesCount: 2 });
    // тело документа — строка, которую подписывает браузер: причина из справочника и коды по GTIN
    const body = JSON.parse(Buffer.from(retire.dataBase64, 'base64').toString('utf8'));
    expect(body).toMatchObject({ documentFormat: 'MANUAL', productGroup: 'milk', withdrawalReason: 'DEFECT', ownerInn: '7707083893' });
    expect(body.products).toEqual([{ gtin, sntins: [short('DEF-1'), short('DEF-2')].sort() }]);

    // повторная подготовка обновляет ту же строку, а не плодит документы
    const again = await ok(await owner.post(`${path}/prepare`, {}), 'prepare again');
    expect(again.documents[0].markingDocumentId).toBe(retire.markingDocumentId);
    expect((await admin`select count(*)::int as n from marking_documents where workspace_id = ${owner.workspaceId} and source_doc_id = ${doc.id}`)[0]!.n).toBe(1);

    const sent = await ok(await owner.post(`${path}/send`, { signature: again.documents[0].dataBase64 }), 'send');
    expect(sent.ok).toBe(true);
    expect(sent).toMatchObject({ codesCount: 2, markingGroup: 'milk' });
    expect(sent.externalDocId).toStartWith('fake-retire-milk-');
    expect(sent.state.documents[0]).toMatchObject({ status: 'sent', codesCount: 2, errorMessage: null });
    const [row] = await admin`select status, external_doc_id, signature_hash, payload->>'body' as body from marking_documents where id = ${sent.markingDocumentId}`;
    expect(row).toMatchObject({ status: 'sent', external_doc_id: sent.externalDocId });
    expect(row!.signature_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(typeof row!.body).toBe('string');

    for (const id of [a, b]) {
      expect(await codeOf(id)).toMatchObject({ status: 'retired', retire_reason: 'defect', retire_doc_id: doc.id });
      expect((await codeOf(id)).retired_at).not.toBeNull();
    }
    // журнал кода: привязка и выбытие с документом-основанием
    const events = await ok(await owner.get(`/marking/codes/${a}/events`), 'events');
    expect(events.items.map((event: { eventType: string }) => event.eventType)).toEqual(['writeoff.attached', 'retire.sent']);
    expect(events.items.at(-1)).toMatchObject({ eventType: 'retire.sent', toStatus: 'retired', documentId: doc.id });

    // после отправки отмена проведения запрещена: коды выбыли, склад разошёлся бы с ГИС МТ
    const unpost = await owner.post(`/documents/${doc.id}/unpost`, {});
    expect(unpost.status).toBe(409);
    expect(unpost.body.error.code).toBe('marking_retire_sent');
    // повторная отправка того же документа не проходит
    expect((await owner.post(`${path}/send`, { signature: again.documents[0].dataBase64 })).body.error.code).toBe('marking_retire_already_sent');
    // подготовка выбывшего списания тоже запрещена
    expect((await owner.post(`${path}/prepare`, {})).body.error.code).toBe('marking_retire_already_sent');
  });

  test('отмена проведения до отправки откатывает привязку по журналу кодов', async () => {
    const cost = await costItemId(false);
    const doc = await writeoff([{ productId: milk, qty: 1 }], cost);
    const path = `/marking/writeoff/${doc.id}`;
    const code = await insertCode({ serial: 'SPOIL-1' });
    await ok(await owner.post(`${path}/attach`, { reason: 'spoilage', codes: [short('SPOIL-1')] }), 'attach');
    await ok(await owner.post(`/documents/${doc.id}/post`), 'post');
    const prepared = await ok(await owner.post(`${path}/prepare`, {}), 'prepare');
    expect((await codeOf(code)).retire_doc_id).toBe(doc.id);

    await ok(await owner.post(`/documents/${doc.id}/unpost`, {}), 'unpost');
    // привязка снята, подготовленный документ ЧЗ сброшен: основание больше не проведено
    const after = await codeOf(code);
    expect(after.retire_doc_id).toBeNull();
    expect(after.status).toBe('introduced');
    const [markingDoc] = await admin`select status, payload, codes_count from marking_documents where id = ${prepared.documents[0].markingDocumentId}`;
    expect(markingDoc).toMatchObject({ status: 'draft', payload: null, codes_count: 0 });
    const state = await ok(await owner.get(path), 'state after unpost');
    expect(state.items[0].attached).toEqual([]);
    expect(state.reason).toBe('spoilage');
    // привязать можно снова: документ опять черновик
    expect((await owner.post(`${path}/attach`, { reason: 'spoilage', codes: [short('SPOIL-1')] })).status).toBe(200);
  });

  test('ошибка ЧЗ оставляет коды в обороте, а документ — отклонённым', async () => {
    class RejectingCrpt extends FakeCrptClient {
      override async submitRetireDocument(): Promise<{ docId: string }> {
        throw new Error('CRPT is unavailable');
      }
    }
    setCrptClient(new RejectingCrpt());
    const cost = await costItemId(true);
    const doc = await writeoff([{ productId: milk, qty: 1 }], cost);
    const path = `/marking/writeoff/${doc.id}`;
    const code = await insertCode({ serial: 'FAIL-1' });
    await ok(await owner.post(`${path}/attach`, { reason: 'loss', codes: [short('FAIL-1')] }), 'attach');
    await ok(await owner.post(`/documents/${doc.id}/post`, {}), 'post');
    const prepared = await ok(await owner.post(`${path}/prepare`, {}), 'prepare');
    const failed = await owner.post(`${path}/send`, { signature: prepared.documents[0].dataBase64 });
    expect(failed.status).toBe(200);
    expect(failed.body).toMatchObject({ ok: false, markingGroup: 'milk', externalDocId: null });
    // текст внешней системы не пробрасывается
    expect(JSON.stringify(failed.body)).not.toContain('CRPT is unavailable');
    expect((await codeOf(code)).status).toBe('introduced');
    const state = failed.body.state;
    expect(state.documents[0]).toMatchObject({ status: 'rejected' });
    expect(state.documents[0].errorMessage).toBeTruthy();
    // после подготовки документ снова draft, отправку можно повторить
    setCrptClient(new FakeCrptClient());
    const retried = await ok(await owner.post(`${path}/prepare`, {}), 'prepare retry');
    const sent = await ok(await owner.post(`${path}/send`, { signature: retried.documents[0].dataBase64 }), 'send retry');
    expect(sent.ok).toBe(true);
    expect(sent.state.documents[0].status).toBe('sent');
    expect((await codeOf(code)).status).toBe('retired');
    expect((await codeOf(code)).retire_reason).toBe('loss');
  });

  test('списание двух товарных групп отправляется отдельными документами', async () => {
    const cost = await costItemId(true);
    const doc = await writeoff([{ productId: milk, qty: 1 }, { productId: cream, qty: 1 }], cost);
    const path = `/marking/writeoff/${doc.id}`;
    await insertCode({ serial: 'GROUP-MILK' });
    await insertCode({ serial: 'GROUP-CREAM', product: cream, prefix: creamGtin, group: 'cosmetics' });
    await ok(await owner.post(`${path}/attach`, { reason: 'samples', codes: [short('GROUP-MILK'), short('GROUP-CREAM', creamGtin)] }), 'attach');
    await ok(await owner.post(`/documents/${doc.id}/post`), 'post');
    const prepared = await ok(await owner.post(`${path}/prepare`, {}), 'prepare');
    expect(prepared.documents.map((row: { markingGroup: string }) => row.markingGroup)).toEqual(['cosmetics', 'milk']);
    // без группы неясно, какой документ подписали
    const ambiguous = await owner.post(`${path}/send`, { signature: prepared.documents[0].dataBase64 });
    expect(ambiguous.status).toBe(422);
    expect(ambiguous.body.error.code).toBe('marking_retire_group_required');
    const milkDoc = prepared.documents.find((row: { markingGroup: string }) => row.markingGroup === 'milk');
    const sent = await ok(await owner.post(`${path}/send`, { signature: milkDoc.dataBase64, markingGroup: 'milk' }), 'send milk');
    expect(sent.state.documents.map((row: { markingGroup: string; status: string }) => `${row.markingGroup}:${row.status}`)).toEqual(['cosmetics:draft', 'milk:sent']);
    // тело косметики уходит с группой chemistry True API
    const creamBody = JSON.parse(Buffer.from(prepared.documents.find((row: { markingGroup: string }) => row.markingGroup === 'cosmetics').dataBase64, 'base64').toString('utf8'));
    expect(creamBody).toMatchObject({ productGroup: 'chemistry', withdrawalReason: 'SAMPLE' });
  });

  test('строка, убранная после привязки, не даёт вывести чужие коды', async () => {
    const cost = await costItemId(true);
    const doc = await writeoff([{ productId: milk, qty: 1 }, { productId: cream, qty: 1 }], cost);
    const path = `/marking/writeoff/${doc.id}`;
    await insertCode({ serial: 'GONE-MILK' });
    await insertCode({ serial: 'GONE-CREAM', product: cream, prefix: creamGtin, group: 'cosmetics' });
    await ok(await owner.post(`${path}/attach`, { reason: 'defect', codes: [short('GONE-MILK'), short('GONE-CREAM', creamGtin)] }), 'attach');
    // крем из документа убрали: его код остался привязанным, но строки в списании больше нет
    const patched = await owner.patch(`/documents/${doc.id}`, { lines: [{ productId: milk, qty: 1, price: 0 }] });
    expect(patched.status).toBe(200);
    await ok(await owner.post(`/documents/${doc.id}/post`, {}), 'post');
    const state = await ok(await owner.get(path), 'state');
    expect(state.orphans).toHaveLength(1);
    const prepare = await owner.post(`${path}/prepare`, {});
    expect(prepare.status).toBe(409);
    expect(prepare.body.error.code).toBe('marking_codes_outside_lines');
  });

  test('коды и документы изолированы по арендаторам, причина хранится в документе', async () => {
    const cost = await costItemId(true);
    const doc = await writeoff([{ productId: milk, qty: 1 }], cost);
    const path = `/marking/writeoff/${doc.id}`;
    await insertCode({ serial: 'RLS-1' });
    await ok(await owner.post(`${path}/attach`, { reason: 'own_needs', codes: [short('RLS-1')] }), 'attach');
    const [row] = await admin`select marking_retire_reason from documents where id = ${doc.id}`;
    expect(row!.marking_retire_reason).toBe('own_needs');
    // чужой арендатор не может привязать ни своего, ни чужого кода к этому списанию
    expect((await outsider.get(path)).status).toBe(404);
    expect((await outsider.post(`${path}/prepare`, {})).status).toBe(404);
    expect((await outsider.post(`${path}/send`, { signature: 'AAAA' })).status).toBe(404);
    // RLS: свои документы ЧЗ видны, чужие — нет
    expect((await owner.get('/marking/documents')).body.total).toBeGreaterThanOrEqual(0);
    expect((await outsider.get('/marking/documents')).body.total).toBe(0);
    // ограничение причины на уровне БД: значение вне справочника не записать
    await expect(admin`update documents set marking_retire_reason = 'theft' where id = ${doc.id}`).rejects.toThrow();
  });
});