/* PLM Exchange через HTTP: форматы, буфер, сопоставление, ревизии и атомарное применение. */
import { expect, test } from 'bun:test';
import { uuidv7 } from '@erp/db';
import { Client, admin } from './helpers';

const uploadPath = '/plm/batches/upload';
const batchesPath = '/plm/batches';
const linksPath = '/plm/links';
const settingsPath = '/production/settings';

const ref = (externalId: string, revision?: string) => ({ externalId, ...(revision && { revision }) });
const item = (externalId: string, name: string, options: Record<string, unknown> = {}) => ({ ...ref(externalId), name, unitCode: '796', ...options });
const batch = (id: string) => `${batchesPath}/${id}`;

async function enablePlm(client: Client) {
  expect((await client.patch(settingsPath, { plmEnabled: true })).status).toBe(200);
}

async function workspace(enabled = true) {
  const client = new Client();
  await client.signup();
  if (enabled) await enablePlm(client);
  return client;
}

async function create(client: Client, path: string, body: unknown) {
  const response = await client.post(path, body);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body;
}

async function uploadFile(client: Client, name: string, content: string | Uint8Array<ArrayBuffer>) {
  const form = new FormData();
  form.set('file', new Blob([content]), name);
  return client.form('POST', uploadPath, form);
}

async function apply(client: Client, id: string) {
  const response = await client.post(`${batch(id)}/apply`);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
}

test('JSON, XML и XLSX дают один канонический пакет, включая маршрут, нормы, аналоги и вложения', async () => {
  const client = await workspace();
  const json = await client.get('/plm/template?format=json');
  const xlsx = await client.get('/plm/template?format=xlsx');
  expect(json.status).toBe(200);
  expect(json.headers.get('content-disposition')).toContain('plm-exchange.json');
  expect(xlsx.status).toBe(200);
  expect(xlsx.headers.get('content-disposition')).toContain('plm-exchange.xlsx');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <plmExchange source="example-plm" externalBatchId="example-001">
      <ecn><number>ECN-001</number></ecn>
      <items>
        <item externalId="assembly-001" revision="A" code="PLM-001" sku="PLM-001" kind="product" unitCode="796"><name>Сборочная единица</name></item>
        <item externalId="material-001" sku="PLM-M001" name="Заготовка" kind="material" unitCode="796"/>
        <item externalId="material-002" sku="PLM-M002" name="Заготовка-замена" kind="material" unitCode="796"/>
      </items>
      <boms><bom batchQty="1"><item externalId="assembly-001" revision="A"/>
        <lines><line qty="2" stageExternalId="assembly"><component externalId="material-001"/></line></lines>
      </bom></boms>
      <routings><routing><item externalId="assembly-001" revision="A"/>
        <stages><stage externalId="assembly" name="Сборка"/></stages>
        <operations><operation name="Сборка изделия" hours="0.5" setupHours="0.25" stageExternalId="assembly"/></operations>
      </routing></routings>
      <substitutes><substitute ratio="1" priority="1"><product externalId="material-001"/><substitute externalId="material-002"/></substitute></substitutes>
      <attachments><attachment filename="drawing.pdf"><item externalId="assembly-001" revision="A"/></attachment></attachments>
    </plmExchange>`;

  const jsonBatch = await create(client, uploadPath, json.body);
  for (const [name, bytes] of [
    ['exchange.json', new Uint8Array(json.bytes)],
    ['exchange.xml', xml],
    ['exchange.xlsx', new Uint8Array(xlsx.bytes)],
  ] as const) {
    const staged = await uploadFile(client, name, bytes);
    expect(staged.status, JSON.stringify(staged.body)).toBe(201);
    expect(staged.body).toMatchObject({ status: 'pending', filename: name, externalBatchId: 'example-001', ecnNumber: 'ECN-001', summary: { conflicts: 0, attachments: 1 } });
    expect(staged.body.payload).toEqual(jsonBatch.payload);
    expect(staged.body.diff).toEqual(jsonBatch.diff);
  }
  const listed = await client.get(`${batchesPath}?source=example-plm&status=pending&limit=2`);
  expect(listed.body).toMatchObject({ total: 4, limit: 2 });
  expect(listed.body.items).toHaveLength(2);
  expect(listed.body.items[0]).not.toHaveProperty('payload');
  expect((await client.get(batch(jsonBatch.id))).body).toMatchObject({ id: jsonBatch.id, payload: jsonBatch.payload, mappings: [] });
  await apply(client, jsonBatch.id);

  const [stored] = await admin`select i.id, i.production_kind_id, s.name as stage, s.is_final
    from manufactured_items i join production_stages s on s.kind_id = i.production_kind_id
    where i.workspace_id = ${client.workspaceId} and i.code = 'PLM-001'`;
  expect(stored).toMatchObject({ stage: 'Сборка', is_final: true });
  const lines = await admin`select kind, setup_hours, hours, stage_id from bom_lines where item_id = ${stored!.id} order by sort_order`;
  expect([...lines]).toEqual([
    { kind: 'material', setup_hours: '0.000', hours: '0.000', stage_id: expect.any(String) },
    { kind: 'work', setup_hours: '0.250', hours: '0.500', stage_id: lines[0]!.stage_id },
  ]);
  const [substitute] = await admin`select ratio, priority from product_substitutes where workspace_id = ${client.workspaceId}`;
  expect(substitute).toEqual({ ratio: '1.000000', priority: 1 });

  const repeat = await create(client, uploadPath, json.body);
  expect(repeat.diff.positions.map((row: { matchedRule: string }) => row.matchedRule)).toEqual(['plm_link', 'plm_link', 'plm_link']);
  expect(repeat.summary).toMatchObject({ newItems: 0, updatedItems: 0, bomLines: { added: 0, removed: 0, changed: 0 } });
  await apply(client, repeat.id);
  const kinds = await admin`select id from production_kinds where workspace_id = ${client.workspaceId} and name like 'PLM %'`;
  expect(kinds).toHaveLength(1);
});

test('отклоняет некорректный формат, отсутствующую ссылку и неверный код единицы', async () => {
  const client = await workspace();
  expect((await uploadFile(client, 'broken.xlsx', 'not a workbook')).status).toBe(400);
  expect((await uploadFile(client, 'broken.xml', '<plmExchange source="broken"><items></plmExchange>')).status).toBe(400);
  expect((await client.post(uploadPath, { source: 'broken', items: [] })).body.error.code).toBe('validation_error');

  const missing = await client.post(uploadPath, {
    source: 'reference', items: [item('main', 'Main')],
    boms: [{ item: ref('main'), lines: [{ component: ref('missing'), qty: '1' }] }],
  });
  expect(missing.status).toBe(422);
  expect(missing.body.error.code).toBe('invalid_reference');

  const staged = await create(client, uploadPath, { source: 'unit', items: [item('material', 'Material', { unitCode: '123456' })] });
  expect(staged.diff.conflicts).toEqual([expect.objectContaining({ code: 'invalid_reference', details: { unitCode: '123456' } })]);
  expect((await client.post(`${batch(staged.id)}/apply`)).status).toBe(422);
});

test('обнаруживает циклы в пакете и через прежние строки ERP, оставляя оба пакета в буфере', async () => {
  const client = await workspace();
  const input = {
    source: 'cycles', items: [item('a', 'Деталь А', { code: 'CYCLE-A' }), item('b', 'Деталь Б', { code: 'CYCLE-B' })],
    boms: [
      { item: ref('a'), lines: [{ component: ref('b'), qty: '1' }] },
      { item: ref('b'), lines: [{ component: ref('a'), qty: '1' }] },
    ],
  };
  const staged = await create(client, uploadPath, input);
  expect(staged.diff.conflicts).toContainEqual(expect.objectContaining({ code: 'bom_cycle' }));
  const blocked = await client.post(`${batch(staged.id)}/apply`);
  expect(blocked.status).toBe(422);
  expect(blocked.body.error.code).toBe('bom_cycle');
  expect((await client.get(batch(staged.id))).body.status).toBe('pending');
  expect(await admin`select id from manufactured_items where workspace_id = ${client.workspaceId} and code like 'CYCLE-%'`).toHaveLength(0);

  const a = await create(client, '/manufactured-items', { code: 'CYCLE-A', name: 'Деталь А' });
  const b = await create(client, '/manufactured-items', { code: 'CYCLE-B', name: 'Деталь Б', kind: 'semi' });
  await create(client, `/manufactured-items/${a.id}/lines`, { kind: 'semi', childItemId: b.id, qty: '1' });
  const throughErp = await create(client, uploadPath, {
    ...input, boms: [{ item: ref('b'), lines: [{ component: ref('a'), kind: 'semi', qty: '1' }] }],
  });
  expect(throughErp.diff.conflicts).toContainEqual(expect.objectContaining({ code: 'bom_cycle' }));
  expect((await client.post(`${batch(throughErp.id)}/apply`)).body.error.code).toBe('bom_cycle');
  const children = await admin`select child_item_id from bom_lines where item_id = ${a.id}`;
  expect([...children]).toEqual([{ child_item_id: b.id }]);
  expect(await admin`select id from bom_lines where item_id = ${b.id}`).toHaveLength(0);
});

test('после включения PLM переиспользует товары и спецификации простого режима по code, sku и имени', async () => {
  const client = await workspace(false);
  const codeProduct = await create(client, '/products', { name: 'Изделие из ERP', sku: 'OLD-CATALOG' });
  const skuProduct = await create(client, '/products', { name: 'Позиция с артикулом', sku: 'OLD-SKU' });
  const namedProduct = await create(client, '/products', { name: 'Позиция по имени' });
  const oldMaterial = await create(client, '/products', { name: 'Заготовка', sku: 'RAW' });
  const removedProduct = await create(client, '/products', { name: 'Устаревшая заготовка' });
  const codeSpec = await create(client, '/manufactured-items', { name: 'Спецификация ERP', code: 'OLD-CODE', productId: codeProduct.id });
  const skuSpec = await create(client, '/manufactured-items', { name: 'Спецификация ERP по артикулу', productId: skuProduct.id });
  const namedSpec = await create(client, '/manufactured-items', { name: 'Позиция по имени', productId: namedProduct.id });
  const currentLine = await create(client, `/manufactured-items/${codeSpec.id}/lines`, { kind: 'material', productId: oldMaterial.id, qty: '1' });
  const removedLine = await create(client, `/manufactured-items/${codeSpec.id}/lines`, { kind: 'material', productId: removedProduct.id, qty: '5' });
  const workLine = await create(client, `/manufactured-items/${codeSpec.id}/lines`, { kind: 'work', operation: 'Ручная работа', hours: '1' });
  await enablePlm(client);

  const packet = {
    source: 'simple-mode', items: [
      item('code', 'Изделие из PLM', { code: 'OLD-CODE', revision: 'A' }),
      item('sku', 'Изделие по артикулу из PLM', { sku: 'OLD-SKU', kind: 'product' }),
      item('name', 'Позиция по имени', { kind: 'product' }),
      item('raw', 'Заготовка из PLM', { sku: 'RAW' }),
      item('new', 'Добавленная заготовка', { sku: 'NEW-RAW' }),
    ],
    boms: [{ item: ref('code', 'A'), lines: [{ component: ref('raw'), qty: '2' }, { component: ref('new'), qty: '1' }] }],
  };
  const staged = await create(client, uploadPath, packet);
  expect(staged.diff.positions.slice(0, 3)).toEqual([
    expect.objectContaining({ productId: codeProduct.id, specificationId: codeSpec.id, matchedRule: 'code' }),
    expect.objectContaining({ productId: skuProduct.id, specificationId: skuSpec.id, matchedRule: 'sku' }),
    expect.objectContaining({ productId: namedProduct.id, specificationId: namedSpec.id, matchedRule: 'name' }),
  ]);
  expect(staged.diff.newRevisions).toEqual([{ item: ref('code', 'A'), previousRevisions: [''] }]);
  expect(staged.summary).toMatchObject({ newItems: 1, bomLines: { added: 1, removed: 1, changed: 1 }, conflicts: 0 });
  expect(staged.diff.boms[0].changed[0]).toMatchObject({ id: currentLine.id, before: { qty: '1.000' }, after: { qty: '2.000' } });
  expect(staged.diff.boms[0].removed[0].id).toBe(removedLine.id);
  await apply(client, staged.id);

  const specs = await admin`select id, revision, product_id from manufactured_items where workspace_id = ${client.workspaceId} and id in ${admin([codeSpec.id, skuSpec.id, namedSpec.id])}`;
  expect(specs).toHaveLength(3);
  expect(specs.find(s => s.id === codeSpec.id)).toEqual({ id: codeSpec.id, product_id: codeProduct.id, revision: 'A' });
  const lines = await admin`select id, qty from bom_lines where item_id = ${codeSpec.id}`;
  expect(lines).toHaveLength(3);
  expect(lines).toContainEqual({ id: currentLine.id, qty: '2.000' });
  expect(lines).toContainEqual({ id: workLine.id, qty: workLine.qty });
  expect(lines.some(l => l.id === removedLine.id)).toBe(false);
  const existing = await admin`select id from products where workspace_id = ${client.workspaceId}
    and name in ('Изделие из PLM', 'Изделие по артикулу из PLM', 'Позиция по имени', 'Заготовка из PLM')`;
  expect(existing.map(p => p.id).sort()).toEqual([codeProduct.id, skuProduct.id, namedProduct.id, oldMaterial.id].sort());

  const next = await create(client, uploadPath, {
    ...packet, items: [item('code', 'Изделие из PLM', { revision: 'B', kind: 'product' })], boms: [],
  });
  expect(next.diff.positions[0]).toMatchObject({ matchedRule: 'plm_link', productId: codeProduct.id, specificationId: null });
  expect(next.diff.newRevisions).toEqual([{ item: ref('code', 'B'), previousRevisions: ['A'] }]);
  await apply(client, next.id);
  const versions = await admin`select code, revision, product_id from manufactured_items where product_id = ${codeProduct.id} order by revision`;
  expect([...versions]).toEqual([{ code: 'OLD-CODE', revision: 'A', product_id: codeProduct.id }, { code: 'OLD-CODE', revision: 'B', product_id: codeProduct.id }]);
});

test('ручные link и create, пересчёт unit_factor, аудит и удаление только собственной связи', async () => {
  const client = await workspace();
  const other = await workspace();
  const decoy = await create(client, '/products', { name: 'Провод PLM' });
  const target = await create(client, '/products', { name: 'Провод ERP', unitCode: '003', sku: 'WIRE-ERP', price: '17.00' });
  const foreign = await create(other, '/products', { name: 'Чужой товар' });
  const staged = await create(client, uploadPath, {
    source: 'manual', items: [item('assembly', 'Жгут', { code: 'HARNESS' }), item('wire', 'Провод PLM', { unitCode: '006' }), item('new-wire', 'Провод PLM')],
    boms: [{ item: ref('assembly'), lines: [{ component: ref('wire'), qty: '2.5' }] }],
  });
  expect(staged.diff.positions[1]).toMatchObject({ productId: decoy.id, matchedRule: 'name' });
  expect(staged.diff.conflicts.some((c: { code: string }) => c.code === 'plm_unit_conflict')).toBe(true);
  expect((await other.get(batch(staged.id))).status).toBe(404);
  expect((await client.patch(`${batch(staged.id)}/mappings`, { mappings: [{ ...ref('wire'), action: 'link', entityId: foreign.id, unitFactor: '1000' }] })).status).toBe(422);
  const patched = await client.patch(`${batch(staged.id)}/mappings`, {
    mappings: [{ ...ref('wire'), action: 'link', entityId: target.id, unitFactor: '1000' }, { ...ref('new-wire'), action: 'create' }],
  });
  expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  expect(patched.body.mappings).toHaveLength(2);
  expect(patched.body.diff.conflicts).toEqual([]);
  expect(patched.body.diff.positions[1]).toMatchObject({ productId: target.id, matchedBy: 'manual' });
  expect(patched.body.diff.boms[0].added[0]).toMatchObject({ productId: target.id, qty: '2.500', unitFactor: '1000.000000', unitCode: '003' });

  const applied = await apply(client, staged.id);
  expect(applied).toMatchObject({ status: 'applied', appliedBy: client.user!.id, appliedAt: expect.any(String) });
  const [line] = await admin`select unit_factor, unit_code, qty from bom_lines where workspace_id = ${client.workspaceId} and product_id = ${target.id}`;
  expect(line).toEqual({ unit_factor: '1000.000000', unit_code: '003', qty: '2.500' });
  const [product] = await admin`select unit_code, price, sku from products where id = ${target.id}`;
  expect(product).toEqual({ unit_code: '003', price: '17.00', sku: 'WIRE-ERP' });

  const links = (await client.get(`${linksPath}?source=manual`)).body.items;
  const wire = links.find((link: { externalId: string }) => link.externalId === 'wire');
  const created = links.find((link: { externalId: string }) => link.externalId === 'new-wire');
  expect(wire).toMatchObject({ entityId: target.id, matchedBy: 'manual' });
  expect(created).toMatchObject({ matchedBy: 'manual', matchedRule: 'none' });
  expect(created.entityId).not.toBe(decoy.id);
  expect((await other.get(linksPath)).body.items).toEqual([]);
  expect((await other.del(`${linksPath}/${wire.id}`)).status).toBe(404);
  expect((await client.del(`${linksPath}/${wire.id}`)).status).toBe(200);
  expect((await client.get(`${linksPath}?source=manual`)).body.items).not.toContainEqual(expect.objectContaining({ id: wire.id }));
  expect((await client.get(`/products/${target.id}`)).status).toBe(200);
});

test('две ревизии одной позиции в пакете получают разные спецификации и один складской товар', async () => {
  const client = await workspace();
  const staged = await create(client, uploadPath, {
    source: 'revisions',
    items: [
      item('part', 'Деталь А', { kind: 'product', sku: 'VERSIONS', code: 'VERSION-CODE', revision: 'A' }),
      item('part', 'Деталь Б', { kind: 'product', revision: 'B' }),
    ],
  });
  expect(staged.diff.conflicts).toEqual([]);
  expect(staged.diff.newRevisions).toEqual([{ item: ref('part', 'B'), previousRevisions: ['A'] }]);
  await apply(client, staged.id);
  const specs = await admin`select i.code, i.name, i.revision, p.id as product_id
    from manufactured_items i join products p on p.id = i.product_id
    where i.workspace_id = ${client.workspaceId} and p.sku = 'VERSIONS' order by i.revision`;
  expect([...specs]).toEqual([
    { code: 'VERSION-CODE', name: 'Деталь А', revision: 'A', product_id: expect.any(String) },
    { code: 'VERSION-CODE', name: 'Деталь Б', revision: 'B', product_id: specs[0]!.product_id },
  ]);
});

test('отклонённый пакет становится недоступен для применения и редактирования', async () => {
  const client = await workspace();
  const staged = await create(client, uploadPath, { source: 'reject', items: [item('never', 'Не импортируется', { sku: 'REJECT-ME' })] });
  expect((await client.post(`${batch(staged.id)}/reject`)).body.status).toBe('rejected');
  expect((await client.get(batch(staged.id))).body).toMatchObject({ status: 'rejected', appliedAt: null, appliedBy: null });
  expect((await client.post(`${batch(staged.id)}/apply`)).status).toBe(409);
  expect((await client.patch(`${batch(staged.id)}/mappings`, { mappings: [] })).status).toBe(409);
  expect(await admin`select id from products where workspace_id = ${client.workspaceId} and sku = 'REJECT-ME'`).toHaveLength(0);
});

test('устаревший Diff требует пересчёта, а параллельное применение срабатывает один раз', async () => {
  const client = await workspace();
  const staged = await create(client, uploadPath, { source: 'stale', items: [item('one', 'Товар PLM', { sku: 'STALE' })] });
  const existing = await create(client, '/products', { name: 'Товар ERP', sku: 'STALE' });
  const stale = await client.post(`${batch(staged.id)}/apply`);
  expect(stale.status).toBe(409);
  expect(stale.body.error.code).toBe('plm_preview_changed');
  expect((await client.get(`/products/${existing.id}`)).body.name).toBe('Товар ERP');
  const refreshed = await client.patch(`${batch(staged.id)}/mappings`, { mappings: [] });
  expect(refreshed.body.diff.positions[0]).toMatchObject({ matchedRule: 'sku', productId: existing.id });
  const responses = await Promise.all([client.post(`${batch(staged.id)}/apply`), client.post(`${batch(staged.id)}/apply`)]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  expect((await client.get(`/products/${existing.id}`)).body.name).toBe('Товар PLM');
});

test('параллельная правка обычного BOM и применение PLM не создают цикл', async () => {
  const client = await workspace();
  const a = await create(client, '/manufactured-items', { code: 'PARALLEL-A', name: 'А', kind: 'semi' });
  const b = await create(client, '/manufactured-items', { code: 'PARALLEL-B', name: 'Б', kind: 'semi' });
  const staged = await create(client, uploadPath, {
    source: 'parallel', items: [item('a', 'А', { code: a.code, kind: 'semi' }), item('b', 'Б', { code: b.code, kind: 'semi' })],
    boms: [{ item: ref('b'), lines: [{ component: ref('a'), qty: '1' }] }],
  });
  expect(staged.diff.conflicts).toEqual([]);
  const [manual, imported] = await Promise.all([
    client.post(`/manufactured-items/${a.id}/lines`, { kind: 'semi', childItemId: b.id, qty: '1' }),
    client.post(`${batch(staged.id)}/apply`),
  ]);
  if (manual.status === 201) expect(imported.body.error.code).toBe('plm_preview_changed');
  else {
    expect(imported.status).toBe(200);
    expect(manual.body.error.code).toBe('bom_cycle');
  }
  const edges = await admin`select id from bom_lines where item_id in (${a.id}, ${b.id}) and kind = 'semi'`;
  expect(edges).toHaveLength(1);
});

test('при выключенном PLM все маршруты отдают 403 module_disabled', async () => {
  const client = await workspace(false);
  const id = uuidv7();
  const routes = [
    ['GET', '/plm'], ['GET', batchesPath], ['GET', batch(id)], ['GET', '/plm/template'], ['POST', uploadPath],
    ['PATCH', `${batch(id)}/mappings`], ['POST', `${batch(id)}/apply`], ['POST', `${batch(id)}/reject`],
    ['GET', linksPath], ['DELETE', `${linksPath}/${id}`],
  ];
  for (const [method, path] of routes) {
    const res = await client.req(method!, path!);
    expect(res.status, path).toBe(403);
    expect(res.body.error.code, path).toBe('module_disabled');
  }
});
