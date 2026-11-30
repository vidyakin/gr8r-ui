import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { runAiCompletion, withContext } from '@erp/db';
import { aiRunCost } from '@erp/shared';
import { admin, Client, sql } from './helpers';

test('стоимость учитывает обе цены и дробные доли микроцента без float', () => {
  expect(aiRunCost({ inputPricePer1m: '0.123456', outputPricePer1m: '2.000001' }, 3, 1)).toBe('0.000002370369');
});

test('ключ хранится зашифрованным, исходящие запросы не перенаправляются, журнал и бюджет работают', async () => {
  const originalKey = process.env.SECRETS_KEY;
  process.env.SECRETS_KEY = randomBytes(32).toString('hex');
  const value = 'test-provider-token-123';
  try {
    const owner = new Client();
    await owner.signup();
    const config = { name: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: value };
    expect((await owner.post('/ai-adapters', { ...config, baseUrl: 'https://api.openai.com.example.com/v1' })).body.error.code).toBe('ai_provider_origin');
    const created = await owner.post('/ai-adapters', config);
    expect(created.status).toBe(201);
    expect(created.body.hasApiKey).toBe(true);
    expect(JSON.stringify(created.body)).not.toContain(value);
    expect(created.body.secretName).toBeUndefined();
    const adapterPath = '/ai-adapters/' + created.body.id;
    expect((await owner.get(adapterPath)).body).toEqual(created.body);
    const moved = await owner.put(adapterPath, { ...config, apiKey: undefined, baseUrl: 'https://api.openai.com/alternate' });
    expect(moved.body.error.code).toBe('ai_provider_key_required');
    const key = 'ai-provider.' + created.body.id;
    const [stored] = await admin`select ciphertext from workspace_secrets where workspace_id = ${owner.workspaceId} and key = ${key}`;
    expect(stored?.ciphertext).toStartWith('v1:');
    expect(stored?.ciphertext).not.toContain(value);
    expect((await owner.get('/secrets')).body.items).toEqual([]);
    expect((await owner.put('/secrets/' + key, { value: 'replacement' })).body.error.code).toBe('secret_reserved');

    const peer = new Client();
    await peer.signup();
    expect((await peer.get('/ai-adapters')).body).toEqual([]);
    const profile = {
      adapterId: created.body.id, name: 'Model', modelId: 'test-model',
      inputPricePer1m: '1', outputPricePer1m: '2', maxTokens: 10, temperature: '0.2', monthlyBudgetLimit: '0.000100',
    };
    expect((await peer.post('/ai-model-profiles', profile)).status).toBe(404);
    const saved = await owner.post('/ai-model-profiles', profile);
    expect(saved.status).toBe(201);
    expect((await owner.get('/ai-model-profiles/' + saved.body.id)).body).toEqual(saved.body);
    const scope = { workspaceId: owner.workspaceId!, modelProfileId: saved.body.id as string };
    let calls = 0;
    const provider = (async (url, init) => {
      calls++;
      expect(String(url)).toBe('https://api.openai.com/v1/chat/completions');
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer ' + value);
      return Response.json({ choices: [{ message: { content: 'Echo: ' + value } }], usage: { prompt_tokens: 25, completion_tokens: 5 } });
    }) as typeof fetch;
    const run = () => withContext(sql, { userId: owner.user!.id, workspaceId: scope.workspaceId }, db =>
      runAiCompletion(db, scope, [{ role: 'user', content: 'Hi' }], { fetchImpl: provider }));
    const response = await run();
    expect(response.content).toBe('Echo: [redacted]');
    expect(response.run.costUsd).toBe('0.000035000000');
    const blocked = await run();
    expect(blocked.run.errorCode).toBe('ai_budget_exceeded');
    expect(calls).toBe(1);
    expect((await admin`select id from ai_employee_runs where workspace_id = ${scope.workspaceId}`).length).toBe(2);
  } finally {
    if (originalKey === undefined) delete process.env.SECRETS_KEY;
    else process.env.SECRETS_KEY = originalKey;
  }
});
