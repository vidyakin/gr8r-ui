/* УПД с маркировкой и подбор кодов в реализации (задача 1382, docs/plans/2026-11-07-marking.md, п. 12).

   Проверяем весь путь: подбор и сканирование кодов поэкземплярного товара (как серийных номеров), запрет подбора
   для объёмно-сортового учёта, требование полного набора при проведении, освобождение привязки при отмене проведения,
   скачивание XML УПД формата 5.03 (коды КИЗ для молочки, GTIN и количество для косметики) и изоляцию арендаторов. */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { setCrptClient } from '@erp/db';
import { addMember, admin, Client } from './helpers';

const gtin = '00012345600012';
const creamGtin = '04630160171485';
const short = (serial: string, code = gtin) => `01${code}21${serial}`;
let owner: Client;
let member: Client;
let outsider: Client;
let organizationId: string;
let warehouseId: string;
let customerId: string;
let milk: string;
let cream: string;
let plain: string;

/** Код в реестре: статус `introduced` — продукция введена в оборот и ещё наша */
async function insertCode({ org = organizationId, product = milk, serial, status = 'introduced', group = 'milk', codeGtin = gtin }: {
  org?: string; product?: string; serial: string; status?: string; group?: string; codeGtin?: string;
}) {
  const code = short(serial, codeGtin);
  const [row] = await admin`insert into marking_codes (workspace_id, organization_id, product_id, gtin, short_code, full_code, marking_group, status)
    values (${owner.workspaceId}, ${org}, ${product}, ${codeGtin}, ${code}, ${code + '\x1d93K+X/'}, ${group}, ${status}) returning id`;
  return row!.id as string;
}

const mk = async (client: Client, path: string, body: Record<string, unknown>) => {
  const r = await client.post(path, body);
  if (r.status >= 300) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};
/** Документ маркируемого товара: поступление на склад и реализация покупателю */
const receipt = async (lines: Record<string, unknown>[]) =>
  mk(owner, '/documents', { type: 'receipt', date: '2026-12-01', priceIncludesVat: false, counterpartyId: customerId, warehouseId, lines });
const realization = async (lines: Record<string, unknown>[]) =>
  mk(owner, '/documents', { type: 'realization', date: '2026-12-02', priceIncludesVat: false, counterpartyId: customerId, warehouseId, lines });
const post = (client: Client, id: string) => client.post(`/documents/${id}/post`);
const unpost = (id: string) => owner.post(`/documents/${id}/unpost`);
const view = (client: Client, id: string) => client.get(`/marking/shipment/${id}`);
const lineOf = async (id: string, index = 0) => (await owner.get(`/documents/${id}`)).body.lines[index];
const codeRows = async (ids: string[]) => admin`select id, shipment_doc_id, shipment_line_id, status from marking_codes where workspace_id = ${owner.workspaceId} and id = any(${ids}::uuid[]) order by short_code`;
const eventsOf = async (ids: string[]) => admin`select event_type, document_id, from_status, to_status, payload from marking_events
  where workspace_id = ${owner.workspaceId} and code_id = any(${ids}::uuid[]) order by seq`;

beforeAll(async () => {
  owner = new Client();
  outsider = new Client();
  await Promise.all([owner.signup({ workspaceName: 'Маркировка: отгрузка' }), outsider.signup({ workspaceName: 'Чужой WS' })]);
  await Promise.all([owner.patch('/production/settings', { markingEnabled: true }), outsider.patch('/production/settings', { markingEnabled: true })]);
  member = await addMember(owner);
  organizationId = (await owner.get('/organizations')).body.items[0].id;
  expect((await owner.patch(`/organizations/${organizationId}`, {
    inn: '7707083893', kpp: '773101001', legalAddress: 'г Москва, ул. Складская, д. 1', directorName: 'Иванов Пётр Сергеевич',
  })).status).toBe(200);
  // молочка требует отраслевой опции; включаем обе группы, чтобы проверить оба вида учёта
  expect((await owner.patch(`/workspaces/${owner.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
  expect((await owner.put(`/marking/settings/${organizationId}`, { enabledGroups: ['milk', 'cosmetics'] })).status).toBe(200);
  warehouseId = (await owner.get('/warehouses')).body.items[0].id;
  customerId = (await mk(owner, '/companies', { name: 'ООО «Розница»', inn: '7736207543', kpp: '773601001' })).id;
  milk = (await mk(owner, '/products', { name: 'Молоко 3,2% 1 л', sku: 'MILK-01', unitCode: '796', price: 60, purchasePrice: 40 })).id;
  cream = (await mk(owner, '/products', { name: 'Крем для рук 75 мл', sku: 'CREAM-01', unitCode: '796', price: 300, purchasePrice: 150 })).id;
  plain = (await mk(owner, '/products', { name: 'Шапка вязаная', sku: 'HAT-01', unitCode: '796', price: 500, purchasePrice: 200 })).id;
  expect((await owner.post('/marking/products/bulk', { productIds: [milk], markingEnabled: true, markingGroup: 'milk' })).status).toBe(200);
  expect((await owner.post('/marking/products/bulk', { productIds: [cream], markingEnabled: true, markingGroup: 'cosmetics' })).status).toBe(200);
  expect((await owner.patch(`/products/${milk}`, { gtin })).status).toBe(200);
  expect((await owner.patch(`/products/${cream}`, { gtin: creamGtin })).status).toBe(200);
  // остаток на складе: поступление маркируемого товара коды не требует (они появляются в выпуске)
  // партия обязательна: маркируемая молочка учитывается партиями
  const stock = await receipt([
    { productId: milk, qty: 5, price: 60, batchNumber: 'B-MILK-1', batchProducedAt: '2026-11-28', batchExpiresAt: '2026-12-20' },
    { productId: cream, qty: 10, price: 300 },
  ]);
  const posted = await post(owner, stock.id);
  if (posted.status !== 200) throw new Error(`receipt: ${posted.status} ${JSON.stringify(posted.body)}`);
});

afterAll(() => setCrptClient());

describe('Подбор кодов в реализации', () => {
  let docId: string;
  let milkLine: string;
  let codes: string[];

  test('подбор идёт по количеству строки из свободных кодов в обороте', async () => {
    codes = [await insertCode({ serial: 'AAA111' }), await insertCode({ serial: 'BBB222' })];
    await insertCode({ serial: 'CCC333' });
    const doc = await realization([{ productId: milk, qty: 2, price: 60 }, { productId: plain, qty: 1, price: 500 }]);
    docId = doc.id;
    milkLine = (await lineOf(docId, 0)).id;
    const before = await view(owner, docId);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ docId, editable: true, marked: true, ready: false });
    expect(before.body.lines[0]).toMatchObject({ lineId: milkLine, mode: 'instance', needed: 2, attached: 0, available: 3, markingGroup: 'milk', gtin });
    // немаркируемая строка кодов не требует
    expect(before.body.lines[1]).toMatchObject({ mode: null, needed: null, attached: 0 });

    const picked = await member.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, pick: true });
    expect(picked.status).toBe(200);
    expect(picked.body.ready).toBe(true);
    expect(picked.body.lines[0]).toMatchObject({ attached: 2, available: 1 });
    // подобраны два свободных кода в порядке идентификаторов
    expect(picked.body.lines[0].codes.map((code: { shortCode: string }) => code.shortCode)).toEqual([short('AAA111'), short('BBB222')]);
    const rows = await codeRows(codes);
    expect(rows.map((row: any) => row.shipment_doc_id)).toEqual([docId, docId]);
    expect(rows.map((row: any) => row.shipment_line_id)).toEqual([milkLine, milkLine]);
    // статус кода не меняется: переход к покупателю увидит ночная синхронизация
    expect(rows.map((row: any) => row.status)).toEqual(['introduced', 'introduced']);
    const events = await eventsOf(codes);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ event_type: 'shipment_attached', document_id: docId, from_status: 'introduced', to_status: 'introduced' });
    expect((events[0] as any).payload).toMatchObject({ lineId: milkLine });
  });

  test('сканер заменяет набор строки: лишний код и чужой товар отклоняются', async () => {
    const third = (await admin`select id from marking_codes where workspace_id = ${owner.workspaceId} and short_code = ${short('CCC333')}`)[0]!.id as string;
    // замена набора: два других кода
    // полный GS1-код сканера разбирается до короткого кода; набор строки хранится в порядке идентификаторов
    const swapped = await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('CCC333'), `]d2${short('AAA111')}\x1d93K+X/`] });
    expect(swapped.status).toBe(200);
    expect(swapped.body.lines[0].codes.map((code: { shortCode: string }) => code.shortCode)).toEqual([short('AAA111'), short('CCC333')]);
    // освобождённый код вернулся в свободный остаток, в журнале — shipment_detached
    const detached = await eventsOf(codes);
    expect(detached.filter((row: any) => row.event_type === 'shipment_detached')).toHaveLength(1);
    expect((await codeRows([codes[1]!]))[0]).toMatchObject({ shipment_doc_id: null, shipment_line_id: null });
    codes = [codes[0]!, third];

    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('NOPE'), short('AAA111')] })).body.error.code).toBe('marking_code_not_found');
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('AAA111'), short('BBB222'), short('CCC333')] })).body.error.code).toBe('marking_codes_excess');
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('AAA111'), short('AAA111')] })).body.error.code).toBe('marking_code_duplicate');
    // код другого товара и код не в обороте
    await insertCode({ serial: 'ZZZ999', product: cream, group: 'cosmetics', codeGtin: creamGtin });
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('ZZZ999', creamGtin)] })).body.error.code).toBe('marking_code_wrong_product');
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: ['01' + gtin + '21NOTINCIRCULATION'] })).body.error.code).toBe('marking_code_not_found');
    await insertCode({ serial: 'RET777', status: 'retired' });
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('RET777')] })).body.error.code).toBe('marking_code_not_in_circulation');
    // код другой организации того же воркспейса
    const spare = (await owner.post('/organizations', { name: 'Вторая организация', inn: '7707083903' })).body.id;
    await insertCode({ serial: 'OTHERORG', org: spare });
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, codes: [short('OTHERORG')] })).body.error.code).toBe('marking_code_wrong_organization');
  });

  test('объёмно-сортовой товар кодов не требует: в УПД уходят GTIN и количество', async () => {
    const volumeDoc = await realization([{ productId: cream, qty: 3, price: 300 }]);
    const line = (await lineOf(volumeDoc.id, 0)).id;
    const state = await view(owner, volumeDoc.id);
    expect(state.body.lines[0]).toMatchObject({ mode: 'volume', needed: null, gtin: creamGtin });
    const r = await owner.post(`/marking/shipment/${volumeDoc.id}/attach`, { lineId: line, pick: true });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('marking_volume_no_codes');
    // проведение объёмно-сортовой строки кодов не ждёт
    expect((await post(owner, volumeDoc.id)).status).toBe(200);
    expect((await unpost(volumeDoc.id)).status).toBe(200);
  });

  test('немаркируемая строка и чужая строка кодов не принимают', async () => {
    const plainLine = (await lineOf(docId, 1)).id;
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: plainLine, pick: true })).body.error.code).toBe('marking_product_not_marked');
    const otherDoc = await realization([{ productId: milk, qty: 1, price: 60 }]);
    const foreignLine = (await lineOf(otherDoc.id, 0)).id;
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: foreignLine, pick: true })).body.error.code).toBe('invalid_reference');
    // ни кодов, ни подбора — ошибка схемы запроса
    const empty = await owner.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine });
    expect(empty.status).toBe(400);
    expect(empty.body.error.code).toBe('validation_error');
  });

  test('проведение требует полного набора кодов, отмена проведения освобождает привязку', async () => {
    // в документе одна строка: набираем один код из двух — проведения нет
    await insertCode({ serial: 'FULL001' });
    await insertCode({ serial: 'FULL002' });
    const partial = await realization([{ productId: milk, qty: 2, price: 60 }]);
    const line = (await lineOf(partial.id, 0)).id;
    expect((await owner.post(`/marking/shipment/${partial.id}/attach`, { lineId: line, codes: [short('FULL001')] })).status).toBe(200);
    const blocked = await post(owner, partial.id);
    expect(blocked.status).toBe(422);
    expect(blocked.body.error).toMatchObject({ code: 'marking_shipment_codes_required', details: { needed: 2, attached: 1 } });
    expect((await owner.post(`/marking/shipment/${partial.id}/attach`, { lineId: line, codes: [short('FULL001'), short('FULL002')] })).status).toBe(200);
    expect((await post(owner, partial.id)).status).toBe(200);
    // проведённый документ коды не меняет
    expect((await owner.post(`/marking/shipment/${partial.id}/attach`, { lineId: line, pick: true })).body.error.code).toBe('not_draft');
    expect((await view(owner, partial.id)).body.editable).toBe(false);
    // отмена проведения: коды свободны и уходят событием shipment_detached
    expect((await unpost(partial.id)).status).toBe(200);
    const full = (await admin`select id from marking_codes where workspace_id = ${owner.workspaceId} and short_code in (${short('FULL001')}, ${short('FULL002')})`) as { id: string }[];
    expect(full).toHaveLength(2);
    const rows = await codeRows(full.map(row => row.id));
    expect(rows.map((row: any) => [row.shipment_doc_id, row.shipment_line_id, row.status])).toEqual([[null, null, 'introduced'], [null, null, 'introduced']]);
    const detached = (await eventsOf(full.map(row => row.id))).filter((row: any) => row.event_type === 'shipment_detached');
    expect(detached).toHaveLength(2);
    // освобождённые коды снова привязываются: документ остался черновиком и коды свободны
    const again = await owner.post(`/marking/shipment/${partial.id}/attach`, { lineId: line, codes: [short('FULL001'), short('FULL002')] });
    expect(again.status).toBe(200);
    expect((await post(owner, partial.id)).status).toBe(200);
  });

  test('соседний арендатор не видит и не меняет чужую отгрузку (RLS)', async () => {
    expect((await view(outsider, docId)).status).toBe(404);
    expect((await outsider.post(`/marking/shipment/${docId}/attach`, { lineId: milkLine, pick: true })).status).toBe(404);
    expect((await outsider.get(`/marking/shipment/${docId}/upd-xml`)).status).toBe(404);
    // недоступный документ не отдаёт и просмотр чужому участнику без прав
    const guest = await addMember(owner, 'guest');
    expect((await view(guest, docId)).status).toBe(200);
  });
});

describe('УПД XML с маркировкой', () => {
  let docId: string;
  let xml: string;

  test('документ собирается после проведения: КИЗ для молочки, GTIN и количество для косметики', async () => {
    await insertCode({ serial: 'UPD001' });
    await insertCode({ serial: 'UPD002' });
    const doc = await realization([{ productId: milk, qty: 2, price: 60 }, { productId: cream, qty: 4, price: 300 }]);
    docId = doc.id;
    const line = (await lineOf(docId, 0)).id;
    expect((await owner.post(`/marking/shipment/${docId}/attach`, { lineId: line, codes: [short('UPD001'), short('UPD002')], })).status).toBe(200);
    // до проведения файла нет: УПД требует номера документа
    const early = await owner.get(`/marking/shipment/${docId}/upd-xml`);
    expect(early.status).toBe(422);
    expect(early.body.error.code).toBe('marking_upd_not_posted');
    expect((await post(owner, docId)).status).toBe(200);

    const res = await owner.get(`/marking/shipment/${docId}/upd-xml`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/xml; charset=windows-1251');
    const disposition = res.headers.get('content-disposition') ?? '';
    expect(disposition).toContain('attachment; filename="ON_NSCHFDOPPR_000_000_');
    expect(disposition).toContain('.xml"');
    // байты действительно windows-1251: декодируем как однобайтовую кодировку
    xml = new TextDecoder('windows-1251').decode(res.bytes);
    expect(xml.startsWith('<?xml version="1.0" encoding="windows-1251"?>')).toBe(true);
    expect(xml).toContain('ВерсФорм="5.03"');
    expect(xml).toContain('КНД="1115131"');
    expect(xml).toContain('Функция="СЧФДОП"');
    expect(xml).toContain('НаимЭконСубСост="');
    expect(xml).toContain('ООО «Розница»');
    expect(xml).toContain('ИННЮЛ="7707083893"');
    // коды экземпляров молочки — элементами КИЗ
    expect(xml).toContain(`<КИЗ>${short('UPD001')}</КИЗ>`);
    expect(xml).toContain(`<КИЗ>${short('UPD002')}</КИЗ>`);
    // косметика — объёмно-сортовой учёт: GTIN и количество, без кодов экземпляров
    expect(xml).toContain(`ГТИН="${creamGtin}"`);
    expect(xml).toContain('<НомСредИдентТов КолВедМарк="4"/>');
    expect(xml).toContain('НаимТов="Крем для рук 75 мл"');
    expect(xml).toContain('<Должн>');
    expect(xml).toContain('Фамилия="Иванов"');
    // концы файла: закрывающие теги документа и файла обмена
    expect(xml.trimEnd().endsWith('</Файл>')).toBe(true);
  });

  test('альтернативная передача объёмно-сортового учёта — количество в НомУпак', async () => {
    const res = await owner.get(`/marking/shipment/${docId}/upd-xml?volumeForm=package`);
    expect(res.status).toBe(200);
    const packed = new TextDecoder('windows-1251').decode(res.bytes);
    expect(packed).toContain(`<НомУпак>02${creamGtin}374</НомУпак>`);
    expect(packed).not.toContain('КолВедМарк');
    expect(packed).not.toContain('ГТИН=');
  });

  test('без подписанта в карточке организации УПД не собирается', async () => {
    expect((await owner.patch(`/organizations/${organizationId}`, { directorName: '' })).status).toBe(200);
    const res = await owner.get(`/marking/shipment/${docId}/upd-xml`);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('upd_signer_required');
    expect((await owner.patch(`/organizations/${organizationId}`, { directorName: 'Иванов Пётр Сергеевич' })).status).toBe(200);
  });

  test('коды, привязанные к отгруженному документу, не уходят во второй УПД', async () => {
    const other = await realization([{ productId: milk, qty: 1, price: 60 }]);
    const line = (await lineOf(other.id, 0)).id;
    const r = await owner.post(`/marking/shipment/${other.id}/attach`, { lineId: line, codes: [short('UPD001')] });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('marking_code_already_shipped');
  });
});
