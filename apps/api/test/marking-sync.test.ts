/* Ночная синхронизация статусов кодов с ЧЗ и экраны реестра (задача 1380, docs/plans/2026-11-07-marking.md, п. 11 и 13).
   Проверяем на FakeCrpt: переход introduced → transferred → retired, журнал событий кода, истёкший токен,
   идемпотентность ночного прохода, RLS журнала синхронизаций и чтение новых экранов (обзор, документы, журнал). */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { FakeCrptClient, setCrptClient } from '@erp/db';
import { runMarkingSyncOnce } from '../../worker/src/marking-sync';
import { addMember, admin, Client, sql } from './helpers';

const gtin = '00012345600012';
const short = (serial: string) => `01${gtin}21${serial}`;
const originalKey = process.env.SECRETS_KEY;
let owner: Client;
let outsider: Client;
let manager: Client;
let guest: Client;
let organizationId: string;
let otherOrganizationId: string;
let productId: string;
let otherProductId: string;

async function orgOf(client: Client, inn: string) {
  const org = (await client.get('/organizations')).body.items[0];
  const updated = await client.patch(`/organizations/${org.id}`, { inn });
  expect(updated.status).toBe(200);
  return org.id as string;
}

async function newProduct(client: Client, sku: string) {
  const res = await client.post('/products', { name: sku, sku });
  expect(res.status).toBe(201);
  return res.body.id as string;
}

async function insertCode({ serial, status = 'introduced', client = owner, org = organizationId, product = productId, group = 'milk', ownerInn = null, lastError = null }: {
  serial: string;
  status?: string;
  client?: Client;
  org?: string;
  product?: string;
  group?: string;
  ownerInn?: string | null;
  lastError?: string | null;
}) {
  const code = short(serial);
  const [row] = await admin`insert into marking_codes (workspace_id, organization_id, product_id, gtin, short_code, full_code, marking_group, status, owner_inn, last_error)
    values (${client.workspaceId}, ${org}, ${product}, ${gtin}, ${code}, ${code + '\x1d93K+X/'}, ${group}, ${status}, ${ownerInn}, ${lastError}) returning id`;
  return row!.id as string;
}

async function saveSettings(client: Client, org: string, json: Record<string, unknown>) {
  const res = await client.put(`/marking/settings/${org}`, json);
  expect(res.status).toBe(200);
  return res.body;
}

/** Синхронизация вручную: возвращает запись журнала (в том числе при истёкшем токене — там не 500, а статус). */
async function runSync(client: Client, org = organizationId) {
  const res = await client.post('/marking/sync', { organizationId: org });
  expect(res.status).toBe(200);
  return res.body;
}

async function codesByShort(serials: string[]) {
  const out = new Map<string, { id: string; status: string; ownerInn: string | null; retiredAt: string | null; retireReason: string | null; ownerChangedAt: string | null; lastCheckedAt: string | null; lastError: string | null }>();
  for (const serial of serials) {
    const res = await owner.get(`/marking/codes?q=${encodeURIComponent(short(serial))}`);
    const item = res.body.items.find((row: { shortCode: string }) => row.shortCode === short(serial));
    if (item) out.set(serial, item);
  }
  return out;
}

beforeAll(async () => {
  process.env.SECRETS_KEY = '42'.repeat(32);
  setCrptClient(new FakeCrptClient());
  owner = new Client();
  outsider = new Client();
  await Promise.all([owner.signup(), outsider.signup()]);
  await Promise.all([owner.patch('/production/settings', { markingEnabled: true }), outsider.patch('/production/settings', { markingEnabled: true })]);
  [organizationId, otherOrganizationId] = await Promise.all([orgOf(owner, '7707083893'), orgOf(outsider, '7736207543')]);
  [productId, otherProductId] = await Promise.all([newProduct(owner, 'MILK-SYNC'), newProduct(outsider, 'MILK-SYNC')]);
  [manager, guest] = await Promise.all([addMember(owner, 'member'), addMember(owner, 'guest')]);
  // Молочка требует отраслевой опции: включаем её и две группы (синхронизация идёт только по включённым)
  expect((await owner.patch(`/workspaces/${owner.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
  await saveSettings(owner, organizationId, { enabledGroups: ['milk', 'cosmetics'], apiKey: 'fake-api-key', syncHour: 3 });
});

afterAll(() => {
  setCrptClient();
  if (originalKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = originalKey;
});

describe('Маркировка: ночная синхронизация и реестр', () => {
  test('ручная синхронизация: introduced → transferred и retired, события кода, итог в настройках', async () => {
    const transferId = await insertCode({ serial: 'TRANSFER-100' });
    const retireId = await insertCode({ serial: 'RETIRE-100' });
    const keepId = await insertCode({ serial: 'KEEP-100' });
    // Код в статусе transferred тоже участвует: он может выбыть позже
    const oldTransferredId = await insertCode({ serial: 'TRANSFER-OLD', status: 'transferred', ownerInn: '7701234567' });
    // Не в обороте: коды до ввода и конечные статусы синхронизация не трогает
    await insertCode({ serial: 'TRANSFER-PRINTED', status: 'printed' });
    await insertCode({ serial: 'TRANSFER-DONE', status: 'retired' });

    const run = await runSync(manager);
    expect(run).toMatchObject({ trigger: 'manual', status: 'ok', checkedCount: 4, transferredCount: 1, retiredCount: 1, updatedCount: 2 });
    expect(run.finishedAt).toBeTruthy();
    expect(run.errorMessage).toBeNull();

    const codes = await codesByShort(['TRANSFER-100', 'RETIRE-100', 'KEEP-100', 'TRANSFER-OLD', 'TRANSFER-PRINTED']);
    expect(codes.get('TRANSFER-100')).toMatchObject({ status: 'transferred', ownerInn: '7701234567' });
    expect(codes.get('TRANSFER-100')!.ownerChangedAt).toBeTruthy();
    expect(codes.get('RETIRE-100')).toMatchObject({ status: 'retired', retireReason: 'PRODUCT_SOLD' });
    expect(codes.get('RETIRE-100')!.retiredAt).toBeTruthy();
    // Код с KEEP остаётся в обороте, но отметка проверки обновляется: он «спрошен» у ЧЗ
    expect(codes.get('KEEP-100')).toMatchObject({ status: 'introduced', ownerInn: '7707083893', lastError: null });
    expect(codes.get('KEEP-100')!.lastCheckedAt).toBeTruthy();
    expect(codes.get('TRANSFER-OLD')).toMatchObject({ status: 'transferred', ownerInn: '7701234567' });
    expect(codes.get('TRANSFER-PRINTED')).toMatchObject({ status: 'printed' });
    expect(codes.get('TRANSFER-PRINTED')!.lastCheckedAt).toBeNull();

    // История кода: событие синхронизации с прежним статусом, актор отсутствует, seq сериализуется строкой
    const history = await owner.get(`/marking/codes/${transferId}/events`);
    expect(history.status).toBe(200);
    expect(history.body.code).toMatchObject({ id: transferId, status: 'transferred' });
    expect(history.body.items).toEqual([
      expect.objectContaining({ eventType: 'sync.transferred', fromStatus: 'introduced', toStatus: 'transferred', actorName: null }),
    ]);
    expect(typeof history.body.items[0].seq).toBe('string');
    const retiredHistory = await owner.get(`/marking/codes/${retireId}/events`);
    expect(retiredHistory.body.items).toEqual([expect.objectContaining({ eventType: 'sync.retired', toStatus: 'retired' })]);
    expect((await owner.get(`/marking/codes/${keepId}/events`)).body.items).toEqual([]);

    // Итог прохода — в настройках организации: интерфейс показывает срок и результат
    const settings = (await owner.get('/marking/settings')).body.find((row: { organizationId: string }) => row.organizationId === organizationId);
    expect(settings.lastSyncAt).toBeTruthy();
    expect(settings.lastSyncSummary).toMatchObject({ runId: run.id, trigger: 'manual', status: 'ok', checked: 4, transferred: 1, retired: 1 });
    expect(settings.lastError).toBeNull();

    // Повторный проход не дублирует события: переданный код уже в статусе transferred
    const again = await runSync(manager);
    expect(again.status).toBe('ok');
    expect(again.transferredCount).toBe(0);
    expect(again.retiredCount).toBe(0);
    expect(again.updatedCount).toBe(0);
    expect((await owner.get(`/marking/codes/${transferId}/events`)).body.items).toHaveLength(1);

    // Журнал: последняя запись — этот ручной проход, у строки есть имя организации
    const runs = await owner.get('/marking/sync-runs?limit=10');
    expect(runs.status).toBe(200);
    expect(runs.body.items[0]).toMatchObject({ id: again.id, trigger: 'manual', status: 'ok', organizationName: expect.any(String) });
    expect(runs.body.total).toBeGreaterThanOrEqual(2);
    // Уже переданный код проверили (отметка сверки обновилась), но событие не пишется: статус не менялся
    expect(codes.get('TRANSFER-OLD')!.lastCheckedAt).toBeTruthy();
    expect((await owner.get(`/marking/codes/${oldTransferredId}/events`)).body.items).toEqual([]);
  });

  test('истёкший токен True API закрывает проход статусом token_expired и понятной ошибкой', async () => {
    const expiredOrganization = otherOrganizationId;
    // Настройки второй организации (свой воркспейс): группа и токен, полученный подписью
    expect((await outsider.patch(`/workspaces/${outsider.workspaceId}`, { industryOptions: ['food'] })).status).toBe(200);
    const settings = await saveSettings(outsider, expiredOrganization, { enabledGroups: ['milk'] });
    expect(settings).toMatchObject({ hasApiKey: false, hasTrueToken: false });
    const challenge = (await outsider.post('/marking/auth/challenge', { organizationId: expiredOrganization })).body;
    const verified = await outsider.post('/marking/auth/verify', { organizationId: expiredOrganization, challengeId: challenge.challengeId, signature: challenge.dataBase64 });
    expect(verified.status).toBe(200);
    expect(verified.body.hasTrueToken).toBe(true);
    const codeId = await insertCode({ client: outsider, org: expiredOrganization, product: otherProductId, serial: 'TRANSFER-TOKEN' });

    // Время жизни токена подошло к концу: проход не падает, а пишет в журнал причину
    await admin`update marking_settings set true_token_expires_at = now() - interval '5 minutes'
      where workspace_id = ${outsider.workspaceId} and organization_id = ${expiredOrganization}`;
    const run = await runSync(outsider, expiredOrganization);
    expect(run).toMatchObject({ status: 'token_expired', trigger: 'manual', checkedCount: 0, updatedCount: 0 });
    expect(run.errorMessage).toContain('token has expired');
    // В ответе нет ни секретов, ни адресов ЧЗ
    expect(JSON.stringify(run)).not.toContain('fake-crpt.');

    const settingsAfter = (await outsider.get('/marking/settings')).body[0];
    expect(settingsAfter.lastError).toContain('token has expired');
    // Неудачный проход не сдвигает срок последней успешной синхронизации
    expect(settingsAfter.lastSyncAt).toBeNull();
    expect(settingsAfter.lastSyncSummary).toMatchObject({ status: 'token_expired', runId: run.id });
    expect((await codesByShortFor(outsider, 'TRANSFER-TOKEN')).status).toBe('introduced');
    expect((await codesByShortFor(outsider, 'TRANSFER-TOKEN')).id).toBe(codeId);
    const expiredRuns = await outsider.get('/marking/sync-runs?status=token_expired');
    expect(expiredRuns.body.items).toEqual([expect.objectContaining({ id: run.id, status: 'token_expired' })]);
    expect(expiredRuns.body.items[0].finishedAt).toBeTruthy();

    // Гость не запускает синхронизацию, но обзор читает
    expect((await guest.post('/marking/sync', { organizationId })).status).toBe(403);
    expect((await guest.get('/marking/overview')).status).toBe(200);
    expect((await outsider.post('/marking/sync', { organizationId })).status).toBe(404);
  });

  test('обзор: счётчики статусов, активные ошибки, последний синк и карточки подключений', async () => {
    await insertCode({ serial: 'KEEP-ERROR', lastError: 'CRPT returned no information for this code' });
    const overview = await owner.get('/marking/overview');
    expect(overview.status).toBe(200);
    const body = overview.body;
    expect(body.counts).toMatchObject({ received: 0, printed: 1, introduced: 2, transferred: 2, retired: 2 });
    expect(body.total).toBe(Object.values(body.counts as Record<string, number>).reduce((sum, n) => sum + n, 0));
    expect(body.errors).toEqual({ codes: 1, documents: 0 });
    expect(body.lastSync).toMatchObject({ id: expect.any(String), status: 'ok', trigger: 'manual' });
    expect(body.connections).toEqual([
      expect.objectContaining({ organizationId, hasApiKey: true, credentialsUsable: true, enabledGroups: ['milk', 'cosmetics'] }),
    ]);

    // Фильтр по организации: чужие коды и организация без кодов не смешиваются
    const filtered = await owner.get(`/marking/overview?organizationId=${organizationId}`);
    expect(filtered.body.counts).toEqual(body.counts);
    const empty = await outsider.get(`/marking/overview?organizationId=${otherOrganizationId}`);
    expect(empty.body.counts).toMatchObject({ received: 0, printed: 0, introduced: 1, transferred: 0, retired: 0 });
    expect(empty.body.connections).toEqual([
      expect.objectContaining({ organizationId: otherOrganizationId, hasApiKey: false, hasTrueToken: true, credentialsUsable: false }),
    ]);
    expect(empty.body.lastSync).toMatchObject({ status: 'token_expired' });
    expect((await owner.get('/marking/overview?organizationId=bogus')).status).toBe(400);
  });

  test('документы ЧЗ: реестр с фильтрами по виду и статусу, ошибки видны', async () => {
    const [accepted] = await admin`insert into marking_documents (workspace_id, organization_id, doc_type, marking_group, status, codes_count)
      values (${owner.workspaceId}, ${organizationId}, 'introduce', 'milk', 'accepted', 3) returning id`;
    const [rejected] = await admin`insert into marking_documents (workspace_id, organization_id, doc_type, marking_group, status, codes_count, error_message)
      values (${owner.workspaceId}, ${organizationId}, 'retire', 'milk', 'rejected', 2, 'Codes are not in circulation') returning id`;
    await admin`insert into marking_documents (workspace_id, organization_id, doc_type, marking_group, status, codes_count)
      values (${outsider.workspaceId}, ${otherOrganizationId}, 'introduce', 'milk', 'accepted', 1)`;

    const all = await owner.get('/marking/documents?limit=50');
    expect(all.status).toBe(200);
    expect(all.body.items.map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining([accepted!.id, rejected!.id]));
    expect(all.body.items.every((row: { sourceDocNumber: string | null }) => row.sourceDocNumber === null)).toBe(true);

    const rejectedOnly = await owner.get('/marking/documents?status=rejected');
    expect(rejectedOnly.body.total).toBe(1);
    expect(rejectedOnly.body.items[0]).toMatchObject({ id: rejected!.id, docType: 'retire', codesCount: 2, errorMessage: 'Codes are not in circulation' });

    const introduce = await owner.get('/marking/documents?docType=introduce&status=accepted');
    expect(introduce.body.items.map((row: { id: string }) => row.id)).toEqual([accepted!.id]);
    // RLS: документы второго арендатора не видны
    expect((await owner.get(`/marking/documents?organizationId=${otherOrganizationId}`)).body.total).toBe(0);
    expect((await owner.get('/marking/documents?status=unknown')).status).toBe(400);

    // Обзор считает отклонённые документы ошибкой
    expect((await owner.get('/marking/overview')).body.errors).toEqual({ codes: 1, documents: 1 });
  });

  test('ночной проход: час синхронизации, идемпотентность и отсутствие повторов в журнале', async () => {
    // Проход идёт по всем организациям с включёнными группами: настраиваем обе организации теста.
    await saveSettings(owner, organizationId, { syncHour: 5 });
    await saveSettings(outsider, otherOrganizationId, { syncHour: 5 });
    // 03:00 по Москве — раньше настроенного часа: ночной проход ещё не наступил
    const early = new Date(Date.UTC(2026, 10, 30, 0, 0));
    await runMarkingSyncOnce(sql, early);
    const nightly = async () => (await admin`select organization_id, status, started_at from marking_sync_runs
      where workspace_id = ${owner.workspaceId} and trigger = 'nightly' order by started_at`)
      .map(row => ({ organizationId: row.organization_id as string, status: row.status as string }));
    expect(await nightly()).toHaveLength(0);

    // Наступил час синхронизации: первый проход запускает по одному разу на организацию
    await saveSettings(owner, organizationId, { syncHour: 0 });
    const started = await runMarkingSyncOnce(sql, new Date());
    expect(started).toBeGreaterThanOrEqual(1);
    const afterFirst = await nightly();
    expect(afterFirst.filter(row => row.organizationId === organizationId)).toHaveLength(1);
    expect(afterFirst[0]).toMatchObject({ status: 'ok' });
    // Повтор в тот же день ничего не запускает: успешный проход уже был
    expect(await runMarkingSyncOnce(sql, new Date())).toBe(0);
    expect((await nightly()).filter(row => row.organizationId === organizationId)).toHaveLength(1);
    // Ручной запуск не считается ночным и не мешает журналу ночных проходов
    expect((await admin`select count(*)::int as n from marking_sync_runs
      where workspace_id = ${owner.workspaceId} and trigger = 'manual'`)[0].n).toBeGreaterThanOrEqual(2);
  });

  test('RLS и составной ключ журнала синхронизаций', async () => {
    expect((await admin`select count(*)::int as n from marking_sync_runs where workspace_id = ${owner.workspaceId}`)[0].n).toBeGreaterThan(0);
    // Составной FK: организация чужого арендатора в журнал не записывается
    await expect(admin`insert into marking_sync_runs (workspace_id, organization_id, trigger)
      values (${owner.workspaceId}, ${otherOrganizationId}, 'manual')`).rejects.toMatchObject({ code: '23503' });
    // Параллельный проход на ту же организацию отсекает частичный уникальный индекс
    const [running] = await admin`insert into marking_sync_runs (workspace_id, organization_id, trigger, status)
      values (${owner.workspaceId}, ${organizationId}, 'manual', 'running') returning id`;
    const conflict = await owner.post('/marking/sync', { organizationId });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe('marking_sync_running');
    // Зависший проход не блокирует организацию навсегда: старше 30 минут закрывается ошибкой и пропускает новый запуск
    await admin`update marking_sync_runs set started_at = now() - interval '2 hours' where id = ${running!.id}`;
    const recovered = await runSync(owner);
    expect(recovered.status).toBe('ok');
    const stale = await admin`select status, error_message from marking_sync_runs where id = ${running!.id}`;
    expect(stale[0]).toMatchObject({ status: 'error', error_message: 'The synchronization run did not finish' });
  });
});

async function codesByShortFor(client: Client, serial: string) {
  const res = await client.get(`/marking/codes?q=${encodeURIComponent(short(serial))}`);
  return res.body.items.find((row: { shortCode: string }) => row.shortCode === short(serial)) as { id: string; status: string };
}
