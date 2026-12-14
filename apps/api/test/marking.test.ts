import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { decryptSecret, FakeCrptClient, recordMarkingEvent, setCrptClient, withContext } from '@erp/db';
import { accessCache, addMember, admin, Client, sql } from './helpers';

const gtin = '00012345600012';
const short = (serial: string) => `01${gtin}21${serial}`;
const originalKey = process.env.SECRETS_KEY;
let owner: Client;
let outsider: Client;
let manager: Client;
let member: Client;
let organizationId: string;
let otherOrganization: string;
let productId: string;
let otherProduct: string;

class TestCrptClient extends FakeCrptClient {
  failProbe = false;
  pings = 0;
  reads = 0;

  override async ping(connection: Parameters<FakeCrptClient['ping']>[0]) {
    this.pings++;
    if (this.failProbe) throw new Error('Sensitive upstream response');
    await super.ping(connection);
  }

  override async cisesInfo(...args: Parameters<FakeCrptClient['cisesInfo']>) {
    this.reads++;
    return super.cisesInfo(...args);
  }
}
const crpt = new TestCrptClient();
const settingsPath = () => `/marking/settings/${organizationId}`;

async function orgOf(client: Client, inn: string) {
  const res = await client.get('/organizations');
  const org = res.body.items[0];
  const updated = await client.patch(`/organizations/${org.id}`, { inn });
  expect(updated.status).toBe(200);
  return org.id as string;
}

async function newProduct(client: Client, sku: string) {
  const res = await client.post('/products', { name: sku, sku });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function insertCode({ client = owner, org = organizationId, product = productId, serial, status = 'received', group = 'milk' }: {
  client?: Client; org?: string; product?: string; serial: string; status?: string; group?: string;
}) {
  const code = short(serial);
  const [row] = await admin`insert into marking_codes (workspace_id, organization_id, product_id, gtin, short_code, full_code, marking_group, status)
    values (${client.workspaceId}, ${org}, ${product}, ${gtin}, ${code}, ${code + '\x1d93K+X/'}, ${group}, ${status}) returning id`;
  return row!.id as string;
}

beforeAll(async () => {
  process.env.SECRETS_KEY = '42'.repeat(32);
  setCrptClient(crpt);
  owner = new Client();
  outsider = new Client();
  await Promise.all([owner.signup(), outsider.signup()]);
  await Promise.all([owner.patch('/production/settings', { markingEnabled: true }), outsider.patch('/production/settings', { markingEnabled: true })]);
  [organizationId, otherOrganization] = await Promise.all([orgOf(owner, '7707083893'), orgOf(outsider, '7736207543')]);
  [productId, otherProduct] = await Promise.all([newProduct(owner, 'MILK-01'), newProduct(outsider, 'MILK-01')]);
  [manager, member] = await Promise.all([addMember(owner, 'admin'), addMember(owner)]);
});

afterAll(() => {
  setCrptClient();
  if (originalKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = originalKey;
});

describe('Маркировка «Честный ЗНАК»', () => {
  test('доступ к настройкам только admin/owner, группам товара — по лицензии', async () => {
    expect((await member.get('/marking/settings')).status).toBe(403);
    expect((await member.put(settingsPath(), {})).status).toBe(403);
    expect((await member.post('/marking/auth/challenge', { organizationId })).status).toBe(403);
    expect((await member.post('/marking/products/bulk', { productIds: [productId], markingEnabled: false })).status).toBe(403);
    expect((await member.post('/marking/products/import-gtin', { csv: `MILK-01;${gtin}` })).status).toBe(403);
    expect((await manager.get('/marking/settings')).body).toEqual([expect.objectContaining({
      organizationId, enabledGroups: [], env: 'sandbox', orderReservePct: 5, syncHour: 3, hasTrueToken: false,
    })]);
    expect((await member.get('/products/marking/groups')).body).toEqual([]);
    expect((await outsider.put(settingsPath(), {})).status).toBe(404);
    const limited = new Client();
    await limited.signup();
    await admin`insert into workspace_licenses (workspace_id, plan_id)
      select ${limited.workspaceId}, id from license_plans where key = 'basic'
      on conflict (workspace_id) do update set plan_id = excluded.plan_id`;
    accessCache.invalidate(limited.workspaceId!);
    expect((await limited.get('/marking/codes')).body.error.code).toBe('module_disabled');
    expect((await limited.post('/products', { name: 'Limited', gtin })).body.error.code).toBe('module_disabled');
  });

  test('молочка требует отраслевой опции, пути и типы секретов защищены', async () => {
    const blocked = await owner.put(settingsPath(), { enabledGroups: ['milk'] });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe('marking_food_required');
    expect((await owner.patch(`/workspaces/${owner.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
    const values = { omsId: 'private-oms-id', omsConnection: 'private-connection', apiKey: 'private-api-key' };
    const saved = await manager.put(settingsPath(), { ...values, enabledGroups: ['milk', 'cosmetics'], syncHour: 8, orderReservePct: 12 });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ hasOmsId: true, hasOmsConnection: true, hasOmsToken: false, hasApiKey: true, hasTrueToken: false });
    const list = await owner.get('/marking/settings');
    for (const value of Object.values(values)) expect(JSON.stringify([saved.body, list.body])).not.toContain(value);
    const key = `crpt.${organizationId}.oms_connection`;
    const [secret] = await admin`select ciphertext from workspace_secrets where workspace_id = ${owner.workspaceId} and key = ${key}`;
    expect(secret!.ciphertext).not.toContain(values.omsConnection);
    expect(decryptSecret(owner.workspaceId!, key, secret!.ciphertext)).toBe(values.omsConnection);
    expect((await owner.get('/secrets')).body.items.some((row: { key: string }) => row.key === key)).toBe(false);
    expect((await owner.put(`/secrets/${key}`, { value: 'replacement' })).body.error.code).toBe('secret_reserved');
    expect((await owner.del(`/secrets/${key}`)).body.error.code).toBe('secret_reserved');
    expect((await member.get('/products/marking/groups')).body).toEqual(['milk', 'cosmetics']);
  });

  test('FakeCrpt привязывает запрос к оператору, проверяет подключение и хранит токен в секретах', async () => {
    const res = await owner.post('/marking/auth/challenge', { organizationId });
    expect(res.status).toBe(200);
    expect(res.body.simulated).toBe(true);
    const verify = {
      organizationId,
      challengeId: res.body.challengeId,
      signature: res.body.dataBase64,
      omsChallengeId: res.body.omsChallenge.challengeId,
      omsSignature: res.body.omsChallenge.dataBase64,
    };
    expect((await manager.post('/marking/auth/verify', verify)).body.error.code).toBe('marking_challenge_invalid');
    expect((await outsider.post('/marking/auth/verify', verify)).status).toBe(404);
    expect((await owner.post('/marking/auth/verify', { ...verify, signature: 'd3Jvbmc=' })).body.error.code).toBe('marking_connection_failed');
    crpt.failProbe = true;
    try {
      const failing = await owner.post('/marking/auth/verify', verify);
      expect(failing.status).toBe(422);
      expect(JSON.stringify(failing.body)).not.toContain('Sensitive upstream response');
      expect((await owner.get('/marking/settings')).body[0].hasTrueToken).toBe(false);
    } finally {
      crpt.failProbe = false;
    }
    const checked = await owner.post('/marking/auth/verify', verify);
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({ hasTrueToken: true, hasOmsToken: true, simulated: true, lastSyncAt: null });
    expect(Date.parse(checked.body.trueTokenExpiresAt) - Date.now()).toBeGreaterThan(35_990_000);
    expect(crpt.pings).toBe(2);
    const [saved] = await admin`select ciphertext from workspace_secrets where workspace_id = ${owner.workspaceId} and key = ${`crpt.${organizationId}.true_token`}`;
    const token = decryptSecret(owner.workspaceId!, `crpt.${organizationId}.true_token`, saved!.ciphertext);
    expect(token).toStartWith('fake-crpt.');
    expect(JSON.stringify(checked.body)).not.toContain(token);
    expect((await owner.post('/marking/auth/verify', verify)).body.error.code).toBe('marking_challenge_invalid');
  });

  test('массовая разметка и карточка товара проверяют группу, GTIN и партионный учёт', async () => {
    const cream = await newProduct(owner, 'CREAM-01');
    const bulk = await manager.post('/marking/products/bulk', { productIds: [productId, cream], markingEnabled: true, markingGroup: 'milk' });
    expect(bulk.body).toEqual({ updated: 2 });
    expect((await owner.get(`/products/${productId}`)).body).toMatchObject({ markingEnabled: true, markingGroup: 'milk', trackBatches: true });
    const patch = await owner.patch(`/products/${cream}`, { gtin, markingKind: 'set', markingGroup: 'cosmetics' });
    expect(patch.body).toMatchObject({ gtin, markingKind: 'set', markingGroup: 'cosmetics' });
    expect((await owner.patch(`/products/${cream}`, { gtin: '00012345600013' })).status).toBe(400);
    expect((await owner.patch(`/products/${productId}`, { trackBatches: false })).body.trackBatches).toBe(true);
    expect((await owner.post('/marking/products/bulk', { productIds: [otherProduct], markingEnabled: true, markingGroup: 'milk' })).status).toBe(404);
    expect((await outsider.patch(`/products/${otherProduct}`, { markingEnabled: true, markingGroup: 'cosmetics' })).body.error.code).toBe('marking_group_disabled');
    expect((await owner.post('/products', { name: 'Marked service', kind: 'service', markingEnabled: true, markingGroup: 'milk' })).body.error.code).toBe('marking_goods_only');
  });

  test('CSV обновляет только свои товары и возвращает ошибки по строкам', async () => {
    const csv = ['\ufeffартикул;gtin', `"MILK-01";"${gtin}"`, 'CREAM-01;00012345600013', `MISSING;${gtin}`, `MILK-01;${gtin}`].join('\r\n');
    const imported = await owner.post('/marking/products/import-gtin', { csv });
    expect(imported.status).toBe(200);
    expect(imported.body).toEqual({ updated: 1, errors: [
      { row: 3, sku: 'CREAM-01', code: 'invalid_gtin' },
      { row: 4, sku: 'MISSING', code: 'sku_not_found' },
      { row: 5, sku: 'MILK-01', code: 'sku_duplicate' },
    ] });
    expect((await owner.get(`/products/${productId}`)).body.gtin).toBe(gtin);
    expect((await outsider.get(`/products/${otherProduct}`)).body.gtin).toBeNull();
    const quoted = await newProduct(owner, 'A;B');
    expect((await owner.post('/marking/products/import-gtin', { csv: `"A;B",${gtin}` })).body.updated).toBe(1);
    expect((await owner.get(`/products/${quoted}`)).body.gtin).toBe(gtin);
  });

  test('документ проверяет целое количество маркируемого товара в базовых единицах', async () => {
    const head = { type: 'invoice', date: '2026-11-30', organizationId };
    // Количество в упаковках переводится один раз. В базовых единицах допустимо 1, дробные 0,5 отклоняются.
    const bad = await owner.post('/documents', { ...head, lines: [{ productId, qty: 0.5, unitFactor: 2, price: 100 }] });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('marking_qty_not_integer');
    const ok = await owner.post('/documents', { ...head, lines: [{ productId, qty: 1, unitQty: 2, unitFactor: 0.5, price: 100 }] });
    expect(ok.status).toBe(201);
  });

  test('событие сохраняет старый статус, реестр фильтруется, снять группу можно только после завершения кодов', async () => {
    const codeId = await insertCode({ serial: 'local-Milk' });
    const retired = await insertCode({ serial: 'retired', status: 'retired' });
    await insertCode({ serial: 'rejected', status: 'rejected' });
    const current = await member.get(`/marking/codes?status=received&productId=${productId}&q=${encodeURIComponent(short('local-Milk') + '\x1d93K+X/')}`);
    expect(current.body).toMatchObject({ total: 1, items: [expect.objectContaining({ id: codeId, status: 'received' })] });
    const challenge = (await owner.post('/marking/auth/challenge', { organizationId })).body;
    expect((await owner.post('/marking/auth/verify', { organizationId, challengeId: challenge.challengeId, signature: challenge.dataBase64 })).status).toBe(200);
    expect(crpt.reads).toBe(1);

    const blocked = await owner.put(settingsPath(), { enabledGroups: ['cosmetics'] });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error).toMatchObject({ code: 'marking_group_has_active_codes', details: { count: 1, groups: [{ group: 'milk', count: 1 }] } });
    const workspaceId = owner.workspaceId!;
    const ctx = { userId: owner.user!.id, workspaceId };
    const retire = await withContext(sql, ctx, db => recordMarkingEvent(db, { workspaceId, memberId: null }, { codeId, eventType: 'retire', toStatus: 'retired' }));
    expect(retire).toMatchObject({ fromStatus: 'received', toStatus: 'retired' });
    expect(typeof retire.seq).toBe('bigint');
    expect((await owner.put(settingsPath(), { enabledGroups: ['cosmetics'] })).status).toBe(200);
    await expect(withContext(sql, ctx, db => recordMarkingEvent(db, { workspaceId, memberId: null }, { codeId: retired, eventType: 'reopen', toStatus: 'printed' })))
      .rejects.toMatchObject({ code: 'marking_group_disabled' });
  });

  test('RLS изолирует пять таблиц, составные FK отклоняют ссылки на чужую организацию и товар', async () => {
    const workspaceId = outsider.workspaceId!;
    await outsider.put(`/marking/settings/${otherOrganization}`, { enabledGroups: ['cosmetics'] });
    const otherCode = await insertCode({ client: outsider, org: otherOrganization, product: otherProduct, serial: 'local-Milk', group: 'cosmetics' });
    await withContext(sql, { userId: outsider.user!.id, workspaceId }, async (db, tx) => {
      await recordMarkingEvent(db, { workspaceId, memberId: null }, { codeId: otherCode, eventType: 'print', toStatus: 'printed' });
      await tx`insert into marking_documents (workspace_id, organization_id, doc_type, marking_group) values (${workspaceId}, ${otherOrganization}, 'introduce', 'cosmetics')`;
      await tx`insert into marking_orders (workspace_id, organization_id, product_id, marking_group, gtin, quantity)
        values (${workspaceId}, ${otherOrganization}, ${otherProduct}, 'cosmetics', ${gtin}, 2)`;
    });
    // у владельца тоже есть заказ кодов: проверка «видны только свои строки» не пустая
    await owner.post('/marking/orders', { organizationId, productId, quantity: 1 });
    await withContext(sql, { userId: owner.user!.id, workspaceId: owner.workspaceId }, async (_db, tx) => {
      for (const table of ['marking_settings', 'marking_codes', 'marking_events', 'marking_documents', 'marking_orders']) {
        const rows = await tx`select distinct workspace_id from ${tx(table)}`;
        expect(rows.every(row => row.workspace_id === owner.workspaceId)).toBe(true);
      }
    });
    expect((await outsider.get('/marking/codes')).body).toMatchObject({ total: 1, items: [expect.objectContaining({ id: otherCode })] });
    await expect(insertCode({ org: otherOrganization, serial: 'wrong-org' })).rejects.toMatchObject({ code: '23503' });
    await expect(insertCode({ product: otherProduct, serial: 'wrong-product' })).rejects.toMatchObject({ code: '23503' });
    await expect(insertCode({ serial: 'local-Milk' })).rejects.toMatchObject({ code: '23505' });
  });

  test('смена контура отзывает сохранённый токен и доступы', async () => {
    const changed = await owner.put(settingsPath(), { env: 'prod', omsId: 'prod-oms-id' });
    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({
      env: 'prod', hasOmsId: true, hasOmsConnection: false, hasOmsToken: false, hasApiKey: false, hasTrueToken: false, trueTokenExpiresAt: null,
    });
    expect(JSON.stringify(changed.body)).not.toContain('prod-oms-id');
  });
});
