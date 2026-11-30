import { expect, test } from 'bun:test';
import { MemoryFileStore, setFileStore } from '@erp/db';
import { addMember, admin, Client, drainJobs } from './helpers';

test('артефакты публикуются только после подтверждения, с идемпотентностью и переиндексацией версии', async () => {
  const owner = new Client();
  await owner.signup();
  setFileStore(new MemoryFileStore());
  const member = await addMember(owner);
  const project = await owner.project();
  const [folder, unrelated] = await Promise.all([
    owner.post('/kb/folders', { name: 'Артефакты заказчика' }),
    owner.post('/kb/folders', { name: 'Другой заказчик' }),
  ]);
  let version = 0;
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    expect((await request.json()).response_format).toEqual({ type: 'json_object' });
    version++;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({
        title: 'ТЗ',
        contentMd: '# Требования\n\n- ' + (version === 1 ? 'Первоначальный регламент' : 'Обновлённый норматив'),
        tasks: [{ title: 'Внедрить регламент', description: 'Подготовить решение <согласовано>' }],
      }) } }],
      usage: { prompt_tokens: 100, completion_tokens: 15 },
    });
  } });
  const oldOrigins = process.env.AI_EMPLOYEE_PROVIDER_ORIGINS;
  process.env.AI_EMPLOYEE_PROVIDER_ORIGINS = provider.url.origin;
  try {
    const adapter = await owner.post('/ai-adapters', { provider: 'vllm', name: 'Test', baseUrl: provider.url.origin });
    const profile = await owner.post('/ai-model-profiles', {
      adapterId: adapter.body.id, name: 'Test', modelId: 'test', maxTokens: 1000, temperature: '0.2',
      inputPricePer1m: '1', outputPricePer1m: '1', monthlyBudgetLimit: null,
    });
    const create = await owner.post('/ai-employees', {
      name: 'Архитектор', roleTitle: 'Архитектор', modelProfileId: profile.body.id, kbFolderIds: [folder.body.id], projectId: project.id,
      version: { systemPrompt: 'Подготовь ТЗ', outputSchemaKind: 'tz' },
    });
    expect(create.status).toBe(201);
    const base = '/ai-employees/' + create.body.id;
    const first = await member.post(base + '/chat', { question: 'Подготовь ТЗ' });
    expect(first.status).toBe(200);
    expect(first.body.artifactId).toBeString();
    const path = (id: string) => base + '/artifacts/' + id + '/decision';
    const draftPath = path(first.body.artifactId);
    expect((await admin`select id from kb_items where workspace_id = ${owner.workspaceId}`).length).toBe(0);
    expect((await admin`select id from tasks where project_id = ${project.id}`).length).toBe(0);
    expect((await member.post(draftPath, { action: 'create_tasks' })).status).toBe(403);
    expect((await member.post(draftPath, { action: 'submit' })).body.status).toBe('pending_approval');
    const wrongFolder = await owner.post(draftPath, { action: 'save_document', folderId: unrelated.body.id });
    expect(wrongFolder.body.error.code).toBe('ai_artifact_target');

    const save = () => owner.post(draftPath, { action: 'save_document', folderId: folder.body.id });
    const [a, b] = await Promise.all([save(), save()]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.kbItemId).toBe(b.body.kbItemId);
    expect(a.body.kbItemVersion).toBe(1);
    const tasks = await owner.post(draftPath, { action: 'create_tasks' });
    expect(tasks.status).toBe(200);
    expect(tasks.body.createdTaskIds).toHaveLength(1);
    expect((await owner.post(draftPath, { action: 'create_tasks' })).body.createdTaskIds).toEqual(tasks.body.createdTaskIds);
    await drainJobs();
    const [firstIndex] = await admin`select content from kb_chunks where item_id = ${a.body.kbItemId}`;
    expect(firstIndex?.content).toContain('Первоначальный регламент');

    const second = await member.post(base + '/chat', { question: 'Уточни ТЗ', sessionId: first.body.sessionId, artifactId: first.body.artifactId });
    expect(second.status).toBe(200);
    const approved = await owner.post(path(second.body.artifactId), { action: 'save_document', folderId: folder.body.id });
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ kbItemId: a.body.kbItemId, kbItemVersion: 2, versionNum: 2, rootId: first.body.artifactId });
    await drainJobs();
    const [newIndex] = await admin`select content from kb_chunks where item_id = ${a.body.kbItemId}`;
    expect(newIndex?.content).toContain('Обновлённый норматив');
    expect(newIndex?.content).not.toContain('Первоначальный регламент');
    expect((await owner.get('/kb/items/' + a.body.kbItemId)).body.version).toBe(2);
    expect((await admin`select id from tasks where project_id = ${project.id}`).length).toBe(1);
    expect((await owner.del(base)).status).toBe(200);
    expect((await owner.get('/kb/items/' + a.body.kbItemId)).status).toBe(200);
    expect((await owner.get('/tasks/' + tasks.body.createdTaskIds[0])).status).toBe(200);
  } finally {
    await provider.stop(true);
    if (oldOrigins === undefined) delete process.env.AI_EMPLOYEE_PROVIDER_ORIGINS;
    else process.env.AI_EMPLOYEE_PROVIDER_ORIGINS = oldOrigins;
  }
});
