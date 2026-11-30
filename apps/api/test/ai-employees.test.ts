import { expect, test } from 'bun:test';
import { MemoryFileStore, setFileStore, replaceKbChunks, retrieveKbChunksForRag, searchKbFts, withContext } from '@erp/db';
import { addMember, Client, sql } from './helpers';

test('агент Завода А читает свои подпапки и не видит чанки Завода Б или другого арендатора', async () => {
  setFileStore(new MemoryFileStore());
  const owner = new Client();
  await owner.signup();
  const tenant = new Client();
  await tenant.signup();
  const context = (client: Client) => ({ workspaceId: client.workspaceId!, userId: client.user!.id });
  const folder = async (client: Client, name: string, parentId?: string) => {
    const result = await client.post('/kb/folders', { name, parentId });
    expect(result.status).toBe(201);
    return result.body.id as string;
  };
  const note = async (client: Client, folderId: string, content: string) => {
    const result = await client.post('/kb/items', { folderId, title: 'Спецификация', plainText: content });
    expect(result.status).toBe(201);
    await withContext(sql, context(client), db => replaceKbChunks(db, client.workspaceId!, result.body.id, [
      { chunkIndex: 0, content, embedding: [1, 2, 3] },
    ]));
    return result.body.id as string;
  };
  const factoryA = await folder(owner, 'Завод А');
  const partsA = await folder(owner, 'Цех А', factoryA);
  const factoryB = await folder(owner, 'Завод Б');
  const external = await folder(tenant, 'Чужой воркспейс');
  const docA = await note(owner, partsA, 'Спецификация А маркер_только_завод_а');
  const docB = await note(owner, factoryB, 'Спецификация Б маркер_только_завод_б');
  await note(tenant, external, 'Спецификация маркер_чужой_воркспейс');

  await withContext(sql, context(owner), async db => {
    const params = { q: 'спецификация', folderScope: [factoryA, external] };
    expect((await searchKbFts(db, owner.workspaceId!, params)).map(hit => hit.itemId)).toEqual([docA]);
    expect((await retrieveKbChunksForRag(db, owner.workspaceId!, { ...params, q: 'zzz', queryEmbedding: [1, 2, 3] })).map(chunk => chunk.itemId)).toEqual([docA]);
    expect(await retrieveKbChunksForRag(db, owner.workspaceId!, { ...params, folderScope: [] })).toEqual([]);
  });

  const payloads: string[] = [];
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    payloads.push(await request.text());
    return Response.json({ choices: [{ message: { content: 'По данным [1], источник доступен. Ссылка [99] выдумана.' } }], usage: { prompt_tokens: 10, completion_tokens: 4 } });
  } });
  const oldOrigins = process.env.AI_EMPLOYEE_PROVIDER_ORIGINS;
  const baseUrl = provider.url.origin;
  process.env.AI_EMPLOYEE_PROVIDER_ORIGINS = baseUrl;
  try {
    const adapter = await owner.post('/ai-adapters', { provider: 'vllm', name: 'Тестовый', baseUrl });
    expect(adapter.status).toBe(201);
    const profile = await owner.post('/ai-model-profiles', {
      adapterId: adapter.body.id, name: 'Тестовый', modelId: 'test', maxTokens: 512,
      temperature: '0.2', inputPricePer1m: '0', outputPricePer1m: '0', monthlyBudgetLimit: null,
    });
    expect(profile.status).toBe(201);
    const details = { name: 'Завод А', roleTitle: 'Консультант', kbFolderIds: [factoryA], modelProfileId: profile.body.id };
    const created = await owner.post('/ai-employees', { ...details, version: { systemPrompt: 'Инструкция v1' } });
    expect(created.status).toBe(201);
    const base = '/ai-employees/' + created.body.id;
    expect((await tenant.get(base)).status).toBe(404);
    const chat = await owner.post(base + '/chat', { question: 'спецификация' });
    expect(chat.status).toBe(200);
    expect(chat.body.errorCode).toBeNull();
    expect(chat.body.citations.map((source: { itemId: string }) => source.itemId)).toEqual([docA]);
    expect(payloads[0]).toContain('маркер_только_завод_а');
    expect(payloads[0]).not.toContain('маркер_только_завод_б');
    expect(payloads[0]).not.toContain('маркер_чужой_воркспейс');
    expect((await owner.get('/ai-agent/sessions/' + chat.body.sessionId)).status).toBe(404);
    const colleague = await addMember(owner);
    expect((await colleague.get(base + '/chat/' + chat.body.sessionId)).status).toBe(404);
    const [visible] = await withContext(sql, context(colleague), (_, tx) =>
      tx`select count(*)::int as count from ai_agent_messages where session_id = ${chat.body.sessionId}`);
    expect(visible?.count).toBe(0);

    const version = await owner.post(base + '/versions', { systemPrompt: 'Инструкция v2' });
    expect(version.status).toBe(201);
    expect(version.body.versionNum).toBe(2);
    expect((await owner.post(base + '/chat', { question: 'спецификация', sessionId: chat.body.sessionId })).status).toBe(200);
    expect(payloads[1]).toContain('Инструкция v1');
    expect((await owner.post(base + '/chat', { question: 'спецификация' })).status).toBe(200);
    expect(payloads[2]).toContain('Инструкция v2');
    expect((await owner.post(base + '/versions/' + created.body.currentVersionId + '/activate')).status).toBe(200);
    expect((await owner.put(base, { ...details, kbFolderIds: [] })).status).toBe(200);
    expect((await owner.get(base + '/chat/' + chat.body.sessionId)).body.every((message: { role: string }) => message.role === 'user')).toBe(true);
    const noKnowledge = await owner.post(base + '/chat', { question: 'спецификация' });
    expect(noKnowledge.body.citations).toEqual([]);
    expect(payloads[3]).not.toContain('маркер_только_завод_а');
    expect(payloads[3]).toContain('Инструкция v1');

    expect((await owner.put(base, details)).status).toBe(200);
    const expected = await owner.get(base + '/samples');
    expect(expected.body.documents.map((doc: { id: string }) => doc.id)).toEqual([docA]);
    expect((await owner.post(base + '/samples', { kind: 'spec', itemId: docB })).body.error.code).toBe('ai_employee_sample_source');
    const sample = await owner.post(base + '/samples', { kind: 'spec', itemId: docA });
    expect(sample.status).toBe(201);
    const ids = [sample.body.id];
    for (const title of ['Пример протокола', 'Пример ТЗ']) {
      const createdSample = await owner.post(base + '/samples', { title, kind: 'protocol', content: '## Результат\n- Решение проверено.\n\nСледующие шаги:\n1. Вы согласуете изменения.' });
      expect(createdSample.status).toBe(201);
      ids.push(createdSample.body.id);
    }
    expect((await owner.post(base + '/compose-instruction', { sampleIds: ids.slice(0, 2) })).status).toBe(400);
    const draft = await owner.post(base + '/compose-instruction', { sampleIds: ids });
    expect(draft.status).toBe(200);
    expect(draft.body.styleProfileJson).toMatchObject({ sampleCount: 3, headings: true, numberedLists: true, closingActions: true });
    expect(draft.body.systemPrompt).toContain('Инструкция v1');
    expect(draft.body.systemPrompt).not.toContain('маркер_только_завод_а');
    expect((await owner.post(base + '/versions', draft.body)).body.styleProfileJson).toEqual(draft.body.styleProfileJson);
    expect((await owner.post(base + '/versions', draft.body)).body.error.code).toBe('ai_employee_version_changed');
    const sandbox = await owner.post(base + '/test-run', { question: 'Покажи спецификацию' });
    expect(sandbox.status).toBe(200);
    expect(sandbox.body.run).toMatchObject({ promptTokens: 10, completionTokens: 4, costUsd: '0.000000000000', status: 'succeeded' });
    expect(sandbox.body.run.latencyMs).toBeGreaterThanOrEqual(0);
    expect(sandbox.body.chunks.map((chunk: { itemId: string }) => chunk.itemId)).toEqual([docA]);
    expect((await colleague.post(base + '/test-run', { question: 'спецификация' })).status).toBe(403);
  } finally {
    await provider.stop(true);
    if (oldOrigins === undefined) delete process.env.AI_EMPLOYEE_PROVIDER_ORIGINS;
    else process.env.AI_EMPLOYEE_PROVIDER_ORIGINS = oldOrigins;
  }
});
