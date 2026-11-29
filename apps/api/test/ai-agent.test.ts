import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { withContext } from '@erp/db';
import { AI_AGENT_API_KEY } from '@erp/shared';
import { createApp, type AppDeps } from '../src/app';
import { addMember, admin, Client, hub, sql } from './helpers';

const settingsPath = '/ai-agent/settings';
const sessionsPath = '/ai-agent/sessions';
const statusPath = '/ai-agent/status';
const apiKey = 'test-ai-agent-secret';
const settings = { baseUrl: 'https://1.1.1.1/v1', model: 'test-chat-model', dailyTokenLimit: 25 };
const noUsage = { promptTokens: 0, completionTokens: 0 };
const previousSecretsKey = process.env.SECRETS_KEY;

beforeAll(() => { process.env.SECRETS_KEY = 'a'.repeat(64); });
afterAll(() => {
  if (previousSecretsKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = previousSecretsKey;
});

function modelTool(name: string, args: Record<string, unknown>, id = 'call_1') {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

function completion(content: string | null, toolCalls: ReturnType<typeof modelTool>[] = [], promptTokens = 17, completionTokens = 5) {
  return {
    choices: [{
      index: 0,
      finish_reason: toolCalls.length ? 'tool_calls' : 'stop',
      message: { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
    }],
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
  };
}

type Complete = NonNullable<AppDeps['aiAgentComplete']>;

async function setup(complete: Complete = async () => completion('Готово')) {
  const { app, accessCache } = createApp({ sql, hub, config: { logRequests: false }, aiAgentComplete: complete });
  const owner = new Client(app);
  await owner.signup();
  const saved = await owner.put(settingsPath, { ...settings, apiKey });
  expect(saved.status).toBe(200);

  async function invite(role: 'member' | 'guest' = 'member') {
    const client = await addMember(owner, role);
    const inAgentApp = new Client(app);
    inAgentApp.cookie = client.cookie;
    inAgentApp.workspaceId = client.workspaceId;
    inAgentApp.user = client.user;
    return inAgentApp;
  }

  return { owner, app, accessCache, invite };
}

async function newChat(client: Client): Promise<string> {
  const res = await client.post(sessionsPath);
  expect([200, 201]).toContain(res.status);
  expect(res.body.id).toBeString();
  return res.body.id;
}

const messagesPath = (sessionId: string) => `${sessionsPath}/${sessionId}/messages`;
const confirmPath = (sessionId: string, messageId: string) => `${messagesPath(sessionId)}/${messageId}/confirm`;

async function send(client: Client, sessionId: string, content: string) {
  const res = await client.post(messagesPath(sessionId), { content, locale: 'ru' });
  expect([200, 201]).toContain(res.status);
  return res.body;
}

describe('Встроенный ИИ-агент', () => {
  test('настройки доступны администратору, ключ зашифрован, сессии работают по cookie', async () => {
    const { owner, app, invite } = await setup();
    const member = await invite();
    const result = await owner.get(settingsPath);
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ settings, keySet: true, available: true });
    expect(JSON.stringify(result.body)).not.toContain(apiKey);
    expect((await member.get(settingsPath)).status).toBe(403);
    expect((await member.put(settingsPath, { ...settings, model: 'changed' })).status).toBe(403);

    const [stored] = await admin`
      select ciphertext from workspace_secrets where workspace_id = ${owner.workspaceId!} and key = ${AI_AGENT_API_KEY}
    `;
    expect(stored?.ciphertext).toMatch(/^v1:/);
    expect(stored?.ciphertext).not.toContain(apiKey);

    const token = await owner.post('/api-tokens', { name: 'MCP test', readOnly: false, canPost: true });
    expect(token.status).toBe(201);
    const tokenOnly = new Client(app, { authorization: `Bearer ${token.body.token}` });
    expect((await tokenOnly.get(statusPath, owner.workspaceId!)).status).toBe(403);
    expect((await new Client(app).get(statusPath, owner.workspaceId!)).status).toBe(401);
  });

  test('читает сразу с правами пользователя и накапливает расход всех обращений к провайдеру', async () => {
    const calls: Parameters<Complete>[1][] = [];
    const { owner, invite } = await setup(async (provider, request) => {
      expect(provider).toMatchObject({ ...settings, apiKey });
      calls.push(request);
      if (calls.length === 1) return completion(null, [modelTool('list_tasks', { query: 'Agent regression' })]);
      return completion('Вижу одну задачу', [], 11, 4);
    });
    const publicProject = await owner.project('PUBLIC');
    const privateProject = await owner.post('/projects', { key: 'PRIVATE', name: 'Private project', isPrivate: true, access: 'private' });
    expect(privateProject.status).toBe(201);
    await owner.task(publicProject.id, 'Agent regression public task');
    await owner.task(privateProject.body.id, 'Agent regression private task');

    const member = await invite();
    const session = await newChat(member);
    const result = await send(member, session, 'Какие задачи есть?');
    expect(calls).toHaveLength(2);
    const observed = calls[1]!.messages.find(m => m.role === 'tool');
    expect(JSON.stringify(observed)).toContain('Agent regression public task');
    expect(JSON.stringify(observed)).not.toContain('Agent regression private task');
    expect(result.message).toMatchObject({ content: 'Вижу одну задачу', plan: null, promptTokens: 28, completionTokens: 9 });
    const bill = { promptTokens: 28, completionTokens: 9 };
    expect(result).toMatchObject({ usage: { workspace: bill, user: bill }, limitReached: true });

    const ownerStatus = await owner.get(statusPath);
    expect(ownerStatus.body).toMatchObject({
      configured: true, dailyTokenLimit: 25, usage: { workspace: bill, user: noUsage }, limitReached: true,
    });
    const overLimit = await send(member, session, 'Продолжи после предупреждения');
    expect(calls).toHaveLength(3);
    expect(overLimit.limitReached).toBe(true);
  });

  test('чужая история скрыта от участников и других воркспейсов, в том числе при прямом чтении под RLS', async () => {
    const { app, owner, invite } = await setup();
    const session = await newChat(owner);
    const { message } = await send(owner, session, 'Личный диалог');
    const detail = await owner.get(`${sessionsPath}/${session}`);
    expect(detail.body.messages.map((row: { role: string; content: string }) => [row.role, row.content])).toEqual([
      ['user', 'Личный диалог'], ['assistant', 'Готово'],
    ]);
    const colleague = await invite();
    const other = new Client(app);
    await other.signup();

    for (const client of [colleague, other]) {
      expect((await client.get(sessionsPath)).body.items).toEqual([]);
      expect((await client.get(`${sessionsPath}/${session}`)).status).toBe(404);
      expect((await client.post(confirmPath(session, message.id))).status).toBe(404);
    }
    expect((await other.get(sessionsPath, owner.workspaceId!)).status).toBe(403);
    await withContext(sql, { userId: other.user!.id, workspaceId: other.workspaceId! }, async (_db, tx) => {
      expect(await tx`select id from ai_agent_sessions where id = ${session}`).toHaveLength(0);
      expect(await tx`select id from ai_agent_messages where id = ${message.id}`).toHaveLength(0);
    });
  });

  test('план показывает поля, а два одновременных подтверждения выполняют запись один раз', async () => {
    const title = 'Created after explicit confirmation';
    let projectId: string;
    let calls = 0;
    const { owner } = await setup(async () => ++calls === 1
      ? completion(null, [modelTool('create_task', { projectId, title, priority: 4 })])
      : completion('План готов'));
    projectId = (await owner.project('AGENT')).id;
    const session = await newChat(owner);
    const readTasks = () => owner.get(`/tasks?projectId=${projectId}&q=${encodeURIComponent(title)}`);
    const { message } = await send(owner, session, 'Создай задачу с приоритетом 4');
    expect(message.plan).toMatchObject([{ action: 'create_task', recordId: null, fields: { projectId, title, priority: 4 } }]);
    expect(message.confirmedAt).toBeNull();
    expect((await readTasks()).body.items).toEqual([]);
    const route = confirmPath(session, message.id);
    const replies = await Promise.all([owner.post(route), owner.post(route)]);
    expect(replies.some(r => r.status === 200)).toBe(true);
    for (const reply of replies) expect([200, 409]).toContain(reply.status);
    expect(replies.find(r => r.status === 200)!.body.message.confirmedAt).toBeTruthy();
    expect([200, 409]).toContain((await owner.post(route)).status);

    const tasks = (await readTasks()).body.items;
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title, projectId, priority: 4 });
    expect((await owner.get(`${sessionsPath}/${session}`)).body.messages.at(-1).confirmedAt).toBeTruthy();
  });

  test('после понижения роли запись по ранее подготовленному плану запрещена', async () => {
    let projectId: string;
    let calls = 0;
    const title = 'Must not create task as a guest';
    const { owner, invite, accessCache } = await setup(async () => ++calls === 1
      ? completion(null, [modelTool('create_task', { projectId, title })])
      : completion('План готов'));
    projectId = (await owner.project('PERMS')).id;
    const member = await invite();
    const ws = owner.workspaceId!;
    const [profile] = await admin`select id from members where workspace_id = ${ws} and user_id = ${member.user!.id}`;
    const session = await newChat(member);
    const { message } = await send(member, session, 'Создай задачу');
    expect(message.plan).toHaveLength(1);
    expect((await owner.patch(`/workspaces/${ws}/members/${profile!.id}`, { role: 'guest' })).status).toBe(200);
    accessCache.invalidate(ws);
    expect((await member.post(confirmPath(session, message.id))).status).toBe(403);
    expect((await owner.get(`/tasks?projectId=${projectId}`)).body.items).toEqual([]);
  });

  test('если последнее действие плана отклонено, предыдущие изменения и события откатываются', async () => {
    let projectId: string;
    let oldTaskId: string;
    let calls = 0;
    const title = 'Rollback after a denied second action';
    const { owner } = await setup(async () => ++calls === 1
      ? completion(null, [
          modelTool('create_task', { projectId, title }),
          modelTool('update_task', { id: oldTaskId, title: 'Изменённая задача' }, 'call_2'),
        ])
      : completion('План готов'));
    projectId = (await owner.project('ROLLBACK')).id;
    oldTaskId = (await owner.task(projectId, 'Существующая задача')).id;
    const session = await newChat(owner);
    const { message } = await send(owner, session, 'Создай задачу и измени другую');
    expect(message.plan).toHaveLength(2);
    await admin`delete from tasks where id = ${oldTaskId} and workspace_id = ${owner.workspaceId!}`;
    expect((await owner.get(`/tasks/${oldTaskId}`)).status).toBe(404);

    const readCreatedEvents = () => admin`
      select id from events where workspace_id = ${owner.workspaceId!} and type = 'task.created' order by id
    `;
    const before = await readCreatedEvents();
    const confirmed = await owner.post(confirmPath(session, message.id));
    expect(confirmed.status).toBeGreaterThanOrEqual(400);
    expect(confirmed.status).toBeLessThan(500);
    expect((await owner.get(`/tasks?projectId=${projectId}`)).body.items).toEqual([]);
    expect(await readCreatedEvents()).toEqual(before);
    expect((await owner.get(`${sessionsPath}/${session}`)).body.messages.at(-1).confirmedAt).toBeNull();
  });

  test('прогноз исчерпания учитывает проведённый расход и остаток, исключая перемещение из расхода', async () => {
    const { owner } = await setup();
    const [warehouse] = (await owner.get('/warehouses')).body.items;
    const target = await owner.post('/warehouses', { name: 'Второй склад' });
    const supplier = await owner.post('/companies', { name: 'Поставщик для прогноза' });
    const product = await owner.post('/products', { name: 'Материал для прогноза', unitCode: '006' });
    for (const response of [target, supplier, product]) expect(response.status).toBe(201);
    const costItems = await owner.get('/cost-items?kind=expense');
    const costItem = costItems.body.items[0];
    expect(costItem).toBeDefined();

    const postDocument = async (daysAgo: number, qty: number, body: Record<string, unknown>) => {
      const date = new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
      const draft = await owner.post('/documents', { date, warehouseId: warehouse.id, lines: [{ productId: product.body.id, qty, price: 20 }], ...body });
      expect(draft.status).toBe(201);
      const posted = await owner.post(`/documents/${draft.body.id}/post`);
      expect(posted.status).toBe(200);
    };
    await postDocument(20, 17, { type: 'receipt', counterpartyId: supplier.body.id });
    await postDocument(5, 10, { type: 'write_off', costItemId: costItem.id });
    await postDocument(4, 2, { type: 'stock_transfer', targetWarehouseId: target.body.id });

    const forecast = (days: number) => owner.get(`/stock/depletion-forecast?days=${days}&productId=${product.body.id}`);
    const earlier = await forecast(14);
    expect(earlier.status).toBe(200);
    expect(earlier.body.items).toEqual([]);
    const withinHorizon = await forecast(15);
    expect(withinHorizon.status).toBe(200);
    expect(withinHorizon.body).toMatchObject({ days: 15, historyDays: 30 });
    expect(withinHorizon.body.items).toHaveLength(1);
    expect(withinHorizon.body.items[0]).toMatchObject({
      productId: product.body.id, warehouseId: warehouse.id, daysUntilDepletion: 15,
    });
    expect(Number(withinHorizon.body.items[0].balance)).toBe(5);
    expect(Number(withinHorizon.body.items[0].avgPerDay)).toBeCloseTo(1 / 3, 6);
  });
});
