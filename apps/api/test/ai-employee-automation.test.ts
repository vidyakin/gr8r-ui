import { expect, test } from 'bun:test';
import { executeRun } from '../../worker/src/flows/engine';
import { runAiEmployeeAction } from '../../worker/src/flows/ai-employee';
import { defaultOptions, processEventsOnce } from '../../worker/src/worker';
import { addMember, admin, Client, ensureMemoryFileStore, sql } from './helpers';

type Node = [id: string, type: string, params: Record<string, unknown>];
async function publish(owner: Client, name: string, spec: Node[]) {
  const graph = {
    nodes: spec.map(([id, type, params], index) => ({ id, type, params, position: { x: index * 200, y: 0 } })),
    edges: spec.slice(1).map(([target], index) => ({ id: 'edge-' + index, source: spec[index]![0], target, sourceHandle: null })),
  };
  const created = await owner.post('/flows', { name, graph });
  expect(created.status).toBe(201);
  expect((await owner.post('/flows/' + created.body.id + '/publish', { enable: true })).status).toBe(200);
  return created.body.id as string;
}

test('ассистенты отделов, детерминированный узел, ручное подтверждение и отчёт расходов', async () => {
  ensureMemoryFileStore();
  const owner = new Client();
  await owner.signup();
  const ws = owner.workspaceId!;
  const colleague = await addMember(owner);
  const outsider = await addMember(owner);
  const [ownerMember] = await admin`select id from members where workspace_id = ${ws} and user_id = ${owner.user!.id}`;
  const [colleagueMember] = await admin`select id from members where workspace_id = ${ws} and user_id = ${colleague.user!.id}`;
  const [dept] = await admin`insert into departments (workspace_id, name) values (${ws}, 'Внедрение') returning id`;
  await admin`insert into department_members (workspace_id, department_id, member_id)
    values (${ws}, ${dept!.id}, ${ownerMember!.id}), (${ws}, ${dept!.id}, ${colleagueMember!.id})`;
  const project = await owner.project('AI', 'Внедрение');
  const company = await owner.post('/companies', { name: 'Завод' });
  const folder = await owner.post('/kb/folders', { name: 'База ассистента' });
  const questions: string[] = [];
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: async request => {
    if (request.method === 'GET') return Response.json({ data: [{ id: 'test' }] });
    questions.push(await request.text());
    return Response.json({
      choices: [{ message: { content: JSON.stringify({
        title: 'Проверить проект', contentMd: 'Сверить требования.', tasks: [], next: 'skip-approval',
      }) } }],
      usage: { prompt_tokens: 20, completion_tokens: 10 },
    });
  } });
  const oldOrigins = process.env.AI_EMPLOYEE_PROVIDER_ORIGINS;
  process.env.AI_EMPLOYEE_PROVIDER_ORIGINS = provider.url.origin;
  try {
    const adapter = await owner.post('/ai-adapters', { provider: 'vllm', name: 'Test', baseUrl: provider.url.origin });
    expect((await owner.post('/ai-adapters/' + adapter.body.id + '/check')).status).toBe(200);
    const model = {
      adapterId: adapter.body.id, name: 'Linear budget', modelId: 'test', maxTokens: 1000, temperature: '0.2',
      inputPricePer1m: '100', outputPricePer1m: '100', monthlyBudgetLimit: null,
    };
    const configured = await owner.post('/ai-model-profiles', model);
    const profileId = configured.body.id as string;
    const employee = await owner.post('/ai-employees', {
      name: 'Ассистент внедрения', roleTitle: 'Консультант', modelProfileId: profileId,
      companyId: company.body.id, projectId: project.id, departmentIds: [dept!.id], kbFolderIds: [folder.body.id],
      version: { systemPrompt: 'Готовь ТЗ', outputSchemaKind: 'tz' },
    });
    expect(employee.status).toBe(201);
    const id = employee.body.id as string;
    const base = '/ai-employees/' + id;
    expect((await outsider.get('/ai-employees')).body).toEqual([]);
    expect((await outsider.post(base + '/chat', { question: 'Подготовь черновик' })).status).toBe(404);
    expect((await colleague.get('/ai-employees')).body[0]).toMatchObject({ id, canChat: true });
    const chat = await colleague.post(base + '/chat', { question: 'Подготовь черновик' });
    expect(chat.body.errorCode).toBeNull();
    expect((await colleague.get('/ai-employees/usage')).status).toBe(403);

    const flowId = await publish(owner, 'Согласование черновика', [
      ['start', 'trigger.manual', {}],
      ['generate', 'action.ai_employee_run', { employeeId: id, question: 'Подготовь проверку' }],
      ['task', 'action.create_task', { projectId: project.id, title: '{{steps.generate.result.title}}', description: '{{steps.generate.result.contentMd}}' }],
    ]);
    const started = await owner.post('/flows/' + flowId + '/run');
    expect(started.status).toBe(201);
    const runId = started.body.runId as string;
    await executeRun(sql, ws, runId);
    const waiting = await owner.get('/flow-runs/' + runId);
    expect(waiting.body.status).toBe('waiting');
    const output = waiting.body.steps.find((step: { nodeId: string }) => step.nodeId === 'generate').output;
    expect(output).toMatchObject({ status: 'pending_approval', result: { title: 'Проверить проект', proposedTasks: 0 } });
    expect(output.next).toBeUndefined();
    expect((await admin`select id from tasks where project_id = ${project.id}`).length).toBe(0);
    const cached = await runAiEmployeeAction(sql, ws, owner.user!.id, ownerMember!.id, 'generate', {
      trigger: { kind: 'manual', firedAt: new Date().toISOString() }, steps: {}, flow: { id: flowId, name: 'Согласование черновика' },
      run: { id: runId }, now: new Date().toISOString(),
    }, id, 'Повтор');
    expect(cached).toEqual(output);
    expect(questions).toHaveLength(2);

    const asset = base + '/artifacts/' + output.artifactId + '/decision';
    expect((await owner.post(asset, { action: 'approve' })).body.status).toBe('approved');
    await admin`update flow_runs set state = state - 'resumeAt' where id = ${runId}`;
    await executeRun(sql, ws, runId);
    const done = await owner.get('/flow-runs/' + runId);
    expect(done.body.status).toBe('succeeded');
    const [task] = await admin`select title, description from tasks where project_id = ${project.id}`;
    expect(task).toMatchObject({ title: 'Проверить проект', description: 'Сверить требования.' });
    expect(questions).toHaveLength(2);

    expect((await owner.put('/ai-model-profiles/' + profileId, { ...model, monthlyBudgetLimit: '0.007' })).status).toBe(200);
    const usage = await owner.get('/ai-employees/usage?usdRubRate=90');
    expect(usage.status).toBe(200);
    expect(usage.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ dimension: 'department', id: dept!.id, promptTokens: '40', completionTokens: '20', costUsd: '0.006000000000', costRub: '0.54' }),
      expect.objectContaining({ dimension: 'company', id: company.body.id, runs: 2 }),
      expect.objectContaining({ dimension: 'employee', id, runs: 2 }),
    ]));
    expect(usage.body.budgets[0]).toMatchObject({ id: profileId, state: 'near' });
    expect((await owner.put('/ai-model-profiles/' + profileId, model)).status).toBe(200);

    const eventFlow = await publish(owner, 'Новая запись БЗ', [
      ['start', 'trigger.kb_item_created', { folderId: folder.body.id }],
      ['generate', 'action.ai_employee_run', { employeeId: id, question: 'Обработай {{trigger.record.title}}' }],
    ]);
    const note = await owner.post('/kb/items', { folderId: folder.body.id, title: 'Актуальная инструкция' });
    expect(note.status).toBe(201);
    const worker = defaultOptions({ log: () => {} });
    // Предыдущие тесты могут оставить в общем outbox больше одной пачки событий.
    for (let i = 0; i < 20; i++) {
      if (!await processEventsOnce(sql, worker)) break;
    }
    const events = await owner.get('/flow-runs?flowId=' + eventFlow);
    expect(events.body.items).toHaveLength(1);
    await executeRun(sql, ws, events.body.items[0].id);
    expect(questions).toHaveLength(3);
    expect(questions[2]).toContain('Актуальная инструкция');
    expect((await owner.get('/flow-runs/' + events.body.items[0].id)).body.status).toBe('succeeded');
  } finally {
    await provider.stop(true);
    if (oldOrigins === undefined) delete process.env.AI_EMPLOYEE_PROVIDER_ORIGINS;
    else process.env.AI_EMPLOYEE_PROVIDER_ORIGINS = oldOrigins;
  }
}, 15_000);
