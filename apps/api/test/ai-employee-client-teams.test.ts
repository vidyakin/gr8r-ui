import { expect, test } from 'bun:test';
import { MemoryFileStore, setFileStore } from '@erp/db';
import { addMember, admin, Client } from './helpers';

test('мастер переиспользует папку и роли, удерживает границы заказчиков и учитывает закрытость проекта', async () => {
  setFileStore(new MemoryFileStore());
  const owner = new Client();
  await owner.signup();
  const member = await addMember(owner);
  const [factoryA, factoryB] = await Promise.all([
    owner.post('/companies', { name: 'Завод А' }),
    owner.post('/companies', { name: 'Завод Б' }),
  ]);
  expect(factoryA.status).toBe(201);
  expect(factoryB.status).toBe(201);
  const confidential = await owner.post('/projects', { key: 'PRIVATE', name: 'Закрытое внедрение', isPrivate: true });
  expect(confidential.status).toBe(201);
  const modelAdapter = await owner.post('/ai-adapters', { provider: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1' });
  const profile = await owner.post('/ai-model-profiles', {
    adapterId: modelAdapter.body.id, name: 'Model', modelId: 'model', maxTokens: 2048,
    temperature: '0.2', inputPricePer1m: '1', outputPricePer1m: '2', monthlyBudgetLimit: null,
  });
  expect(profile.status).toBe(201);
  const path = '/ai-employees/bootstrap-client-team';
  const request = {
    companyId: factoryA.body.id, projectId: confidential.body.id, locale: 'ru', modelProfileId: profile.body.id,
    roles: ['implementation_consultant', 'solution_architect'],
  };
  const failed = await owner.post(path, { ...request, modelProfileId: crypto.randomUUID() });
  expect(failed.status).toBe(422);
  expect((await admin`select id from kb_folders where workspace_id = ${owner.workspaceId}`).length).toBe(0);
  const [a, retry] = await Promise.all([owner.post(path, request), owner.post(path, request)]);
  expect(a.status).toBe(201);
  expect(retry.body).toEqual(a.body);
  expect(a.body.employeeIds).toHaveLength(2);
  const b = await owner.post(path, { ...request, companyId: factoryB.body.id, projectId: null });
  expect(b.status).toBe(201);
  expect(b.body.folderId).not.toBe(a.body.folderId);

  const aTeam = await owner.get('/ai-employees?projectId=' + confidential.body.id);
  expect(aTeam.body.map((row: { name: string }) => row.name).sort()).toEqual(['Архитектор доработок', 'Консультант внедрения']);
  expect((await member.get('/ai-employees?companyId=' + factoryA.body.id)).body).toEqual([]);
  const config = aTeam.body[0];
  expect((await owner.put('/ai-employees/' + config.id, { ...config, kbFolderIds: [b.body.folderId] })).body.error.code).toBe('ai_employee_scope');
  expect((await owner.post('/ai-employees', {
    name: 'Ручная настройка', roleTitle: 'Консультант', modelProfileId: profile.body.id,
    kbFolderIds: [b.body.folderId], companyId: factoryA.body.id, version: { systemPrompt: 'Отвечай по БЗ' },
  })).body.error.code).toBe('ai_employee_scope');

  const bDoc = await owner.post('/kb/items', { folderId: b.body.folderId, title: 'Документ Б' });
  expect(bDoc.status).toBe(201);
  expect((await owner.patch('/kb/items/' + bDoc.body.id, { folderId: a.body.folderId })).status).toBeGreaterThanOrEqual(400);
  expect((await owner.patch('/kb/folders/' + b.body.folderId, { parentId: a.body.folderId })).status).toBeGreaterThanOrEqual(400);
  const aDoc = await owner.post('/kb/items', { folderId: a.body.folderId, title: 'Внутреннее ТЗ А' });
  expect(aDoc.status).toBe(201);
  expect((await member.get('/kb/items/' + aDoc.body.id)).status).toBe(404);
  expect((await member.get('/events?recordId=' + aDoc.body.id)).body.items).toEqual([]);
  const kb = '/ai-employees/client-knowledge?companyId=';
  expect((await owner.get(kb + factoryA.body.id)).body.docs.map((row: { id: string }) => row.id)).toEqual([aDoc.body.id]);
  expect((await member.get(kb + factoryA.body.id)).body.docs).toEqual([]);
  expect((await member.get(kb + factoryB.body.id)).body.docs.map((row: { id: string }) => row.id)).toEqual([bDoc.body.id]);
});
