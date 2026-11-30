import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { crmCalls, getFileStore, MemoryFileStore, setFileStore, telephonyConnections, telephonyExtensions, withContext } from '@erp/db';
import { Hub } from '../src/realtime';
import { addMember, admin, app, Client, ddl, sql } from './helpers';
import { defaultOptions, processJobsOnce } from '../../worker/src/worker';

const owner = new Client();
const other = new Client();
const visitor = new Client();
let employee: Client;
let memberId: string;
const previousSecretsKey = process.env.SECRETS_KEY;

beforeAll(async () => {
  process.env.SECRETS_KEY = 'a'.repeat(64);
  await owner.signup({ workspaceName: 'Телефония' });
  await other.signup({ workspaceName: 'Другая телефония' });
  employee = await addMember(owner);
  const { items } = (await owner.get('/members')).body;
  memberId = items.find((member: { email: string }) => member.email === employee.user!.email).id;
});

afterAll(() => {
  if (previousSecretsKey === undefined) delete process.env.SECRETS_KEY;
  else process.env.SECRETS_KEY = previousSecretsKey;
});

async function connection(provider: string, settings: Record<string, unknown> = {}, client = owner) {
  const res = await client.post('/telephony/connections', { provider, ...settings });
  expect(res.status).toBe(201);
  return res.body as { id: string; webhookToken: string };
}

const hookPath = (provider: string, token: string, suffix = '') => `/hooks/telephony/${provider}/${token}${suffix}`;
const genericHook = (token: string, input: Record<string, unknown>, headers?: Record<string, string>) =>
  visitor.req('POST', hookPath('generic', token), { json: input, headers });
const leadPhone = '+79110002001';

function postedForm(path: string, form: Record<string, string>) {
  return app.request(path, { method: 'POST', body: new URLSearchParams(form) });
}

test('0162 activates forced RLS and connections, extensions and calls are scoped to the authenticated workspace', async () => {
  const tables = await admin`select relname, relrowsecurity, relforcerowsecurity from pg_class
    where relname in ('crm_calls', 'telephony_connections', 'telephony_extensions') order by relname`;
  expect([...tables]).toEqual(['crm_calls', 'telephony_connections', 'telephony_extensions'].map(relname => ({
    relname, relrowsecurity: true, relforcerowsecurity: true,
  })));
  const one = await connection('generic', { autoCreateLead: false });
  const two = await connection('generic', { autoCreateLead: false }, other);
  expect(one.webhookToken).toMatch(/^[\w-]{43}$/);
  expect(one.webhookToken).not.toBe(two.webhookToken);
  const mapping = await owner.post('/telephony/extensions', { connectionId: one.id, memberId, extension: '101' });
  expect(mapping.status).toBe(200);
  expect((await employee.get('/telephony/connections')).status).toBe(403);
  expect((await employee.get('/telephony/extensions')).status).toBe(403);
  expect((await visitor.get('/telephony/calls')).status).toBe(401);
  expect((await other.post('/telephony/extensions', { connectionId: two.id, memberId, extension: '404' })).status).toBe(422);
  expect((await other.del(`/telephony/extensions/${mapping.body.id}`)).status).toBe(404);
  expect((await other.del(`/telephony/connections/${one.id}`)).status).toBe(404);

  const sameExternal = { event: 'ringing', externalId: 'same-id', fromNumber: '+79110001001' };
  expect((await genericHook(one.webhookToken, sameExternal)).status).toBe(200);
  expect((await genericHook(two.webhookToken, { ...sameExternal, fromNumber: '+79110001002' })).status).toBe(200);
  const own = (await owner.get('/telephony/calls')).body.items[0];
  expect((await employee.get(`/telephony/calls/${own.id}`)).status).toBe(200);
  expect((await other.get(`/telephony/calls/${own.id}`)).status).toBe(404);
  expect((await other.get(`/telephony/calls/${own.id}/recording`)).status).toBe(404);
  expect((await other.post(`/telephony/calls/${own.id}/transcribe`)).status).toBe(404);
  expect((await other.get('/telephony/calls')).body.items).toMatchObject([{ externalId: 'same-id', fromNumber: '+79110001002' }]);

  await withContext(sql, { workspaceId: other.workspaceId }, async db => {
    expect((await db.select().from(telephonyConnections)).map(row => row.id)).toEqual([two.id]);
    expect(await db.select().from(telephonyExtensions)).toEqual([]);
    expect((await db.select().from(crmCalls)).map(row => row.workspaceId)).toEqual([other.workspaceId!]);
  });
  expect((await owner.del(`/telephony/connections/${one.id}`)).status).toBe(204);
  expect((await owner.get(`/telephony/calls/${own.id}`)).body.connectionId).toBeNull();
  expect((await genericHook(one.webhookToken, sameExternal)).status).toBe(404);
});

test('persists no plaintext keys, preserves secrets on edit and deletes them with the connection', async () => {
  const { id, webhookToken } = await connection('generic', { apiKey: 'pbx-key', apiSalt: 'pbx-salt', sttApiKey: 'stt-key' });
  const settings = (await owner.get('/telephony/connections')).body.items.find((item: { id: string }) => item.id === id);
  expect(settings).toMatchObject({ hasApiKey: true, hasApiSalt: true, hasSttApiKey: true });
  expect(JSON.stringify(settings)).not.toMatch(/pbx-key|pbx-salt|stt-key|apiKeySecret|apiSaltSecret|sttApiKeySecret/);
  const secrets = await admin`select ciphertext from workspace_secrets where workspace_id = ${owner.workspaceId!} and key like ${`telephony.${id}.%`}`;
  expect(secrets).toHaveLength(3);
  expect(JSON.stringify(secrets)).not.toMatch(/pbx-key|pbx-salt|stt-key/);
  const edited = await owner.post('/telephony/connections', { id, provider: 'generic', name: 'Обновлено' });
  expect(edited.body).toMatchObject({ webhookToken, hasApiKey: true });
  const repoint = await owner.post('/telephony/connections', { id, provider: 'generic', apiUrl: 'https://1.1.1.1/dial' });
  expect(repoint.status).toBe(422);
  expect(repoint.body.error.code).toBe('telephony_key_required');
  const event = { event: 'ringing', externalId: 'generic-secret', fromNumber: '+79110001111' };
  expect((await genericHook(webhookToken, event)).status).toBe(401);
  expect((await genericHook(webhookToken, event, { 'X-Telephony-Token': 'pbx-key' })).status).toBe(200);
  expect((await owner.del(`/telephony/connections/${id}`)).status).toBe(204);
  expect(await admin`select key from workspace_secrets where workspace_id = ${owner.workspaceId!} and key like ${`telephony.${id}.%`}`).toHaveLength(0);
});

test('a missed call creates a lead, call activity and callback task once and exposes the call on the activity', async () => {
  const { id, webhookToken } = await connection('generic');
  expect((await owner.post('/telephony/extensions', { connectionId: id, memberId, extension: '202' })).status).toBe(200);
  const ringing = { event: 'ringing', externalId: 'missed-1', fromNumber: '8 (911) 000-20-01', extension: '202' };
  expect((await genericHook(webhookToken, ringing)).status).toBe(200);
  const ended = { ...ringing, event: 'ended', status: 'missed', durationSec: 15 };
  const repeats = await Promise.all([genericHook(webhookToken, ended), genericHook(webhookToken, ended)]);
  expect(repeats.map(res => res.status)).toEqual([200, 200]);
  expect((await genericHook(webhookToken, ringing)).status).toBe(200);
  const calls = (await owner.get(`/telephony/calls?q=${encodeURIComponent(leadPhone)}`)).body;
  expect(calls).toMatchObject({ total: 1, stats: { missed: 1, inbound: 1, durationSec: 15 } });
  const [call] = calls.items;
  expect(call).toMatchObject({ status: 'missed', phoneNorm: leadPhone, memberId, recordingStatus: 'none' });
  const lead = (await owner.get(`/leads/${call.leadId}`)).body;
  expect(lead).toMatchObject({ phoneNorm: leadPhone, source: 'Звонок', ownerId: memberId });
  const activities = (await owner.get(`/crm-activities?leadId=${call.leadId}`)).body.items;
  expect(activities).toHaveLength(2);
  expect(activities).toContainEqual(expect.objectContaining({
    id: call.activityId, type: 'call', call: expect.objectContaining({ id: call.id, status: 'missed', durationSec: 15 }),
  }));
  expect(activities).toContainEqual(expect.objectContaining({ type: 'task', subject: 'Перезвонить', done: false }));
});

test('Mango subpaths reject an invalid signature and keep the summary authoritative', async () => {
  const key = 'mango-key';
  const salt = 'mango-salt';
  const { webhookToken } = await connection('mango', { apiKey: key, apiSalt: salt, downloadRecordings: false });
  const parties = { entry_id: 'mango-entry', from: { number: '79110003001' }, to: { extension: '101' } };
  const start = { ...parties, call_state: 'Appeared', timestamp: 1700000000 };
  const summary = { ...parties, call_direction: 1, create_time: 1700000000, talk_time: 1700000002, end_time: 1700000030 };
  const send = (kind: string, event: object, bad = false) => {
    const json = JSON.stringify(event);
    return postedForm(hookPath('mango', webhookToken, `/events/${kind}`), {
      vpbx_api_key: key, json, sign: bad ? '0'.repeat(64) : createHash('sha256').update(key + json + salt).digest('hex'),
    });
  };
  expect((await send('summary', summary, true)).status).toBe(401);
  expect((await owner.get('/telephony/calls?q=79110003001')).body.total).toBe(0);
  expect((await send('recording', { entry_id: 'mango-entry', recording_state: 'Completed', recording_id: 'test-recording' })).status).toBe(200);
  expect((await send('summary/', summary)).status).toBe(200);
  expect((await send('call', start)).status).toBe(200);
  expect((await owner.get('/telephony/calls?q=79110003001')).body.items).toMatchObject([
    { externalId: 'mango-entry', status: 'answered', durationSec: 30, talkSec: 28, recordingStatus: 'none' },
  ]);
});

test('Megafon smart routing finds a formatted contact number and the owner extension', async () => {
  const { id, webhookToken } = await connection('megafon', { apiKey: 'megafon', smartRouting: true });
  expect((await owner.post('/telephony/extensions', { connectionId: id, memberId, extension: '303' })).status).toBe(200);
  const contact = await owner.post('/contacts', { name: 'Клиент ВАТС', phone: '8 (911) 000-40-01', ownerId: memberId });
  expect(contact.status).toBe(201);
  const respond = (fields: Record<string, string>) => postedForm(hookPath('megafon', webhookToken), { cmd: 'contact', crm_token: 'megafon', ...fields });
  const res = await respond({ phone: '+79110004001' });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ user: '303' });
  expect(await (await respond({ phone: '+79119999999' })).json()).toEqual({});
  expect((await respond({ phone: '+79110004001', crm_token: 'wrong' })).status).toBe(401);

  const call = { phone: '+79110004001', callid: 'mega-contact', ext: '303' };
  expect((await respond({ ...call, cmd: 'event', type: 'CANCELLED' })).status).toBe(200);
  expect((await respond({ ...call, cmd: 'event', type: 'ACCEPTED' })).status).toBe(200);
  expect((await respond({ ...call, cmd: 'history', type: 'in', status: 'Success', duration: '30' })).status).toBe(200);
  const matching = (await owner.get(`/telephony/calls?contactId=${contact.body.id}`)).body.items;
  expect(matching).toMatchObject([{ status: 'answered', durationSec: 30, memberId, leadId: null }]);
  expect((await owner.get(`/crm-activities?contactId=${contact.body.id}`)).body.items.map((item: { type: string }) => item.type)).toEqual(['call']);
});

test('a CRM member can place a call with their mapped extension', async () => {
  const { id } = await connection('generic', { apiUrl: 'https://1.1.1.1/telephony/dial', apiKey: 'dial-key' });
  expect((await owner.post('/telephony/extensions', { connectionId: id, memberId, extension: '404', sipLogin: 'agent' })).status).toBe(200);
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (url, options) => {
    expect(String(url)).toBe('https://1.1.1.1/telephony/dial');
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer dial-key');
    expect(JSON.parse(String(options?.body))).toMatchObject({ phone: '+79110005001', extension: '404', sipLogin: 'agent' });
    return Response.json({ externalId: 'dial-result' });
  }) as typeof fetch);
  try {
    const response = await employee.post('/telephony/call', { connectionId: id, phone: '8 (911) 000-50-01' });
    expect(response.status).toBe(202);
    expect(response.body.ok).toBe(true);
    expect(typeof response.body.callId).toBe('string');
    expect((await employee.get(`/telephony/calls/${response.body.callId}`)).body).toMatchObject({
      externalId: 'dial-result', direction: 'out', memberId, extension: '404',
    });
    expect((await other.post('/telephony/call', { connectionId: id, phone: '89110005001' })).status).toBe(422);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  } finally {
    fetchMock.mockRestore();
  }
});

test('the worker downloads to storage, deduplicates manual transcription, serves Range and writes the BYOK summary', async () => {
  const previousStore = getFileStore();
  const storage = new MemoryFileStore();
  setFileStore(storage);
  const savedSettings = await owner.put('/ai-agent/settings', { baseUrl: 'https://8.8.8.8/v1', model: 'summary-model', apiKey: 'summary-key' });
  expect(savedSettings.status).toBe(200);
  const { webhookToken } = await connection('generic', { autoTranscribe: true, sttLanguage: 'ru', sttApiKey: 'stt-test-key' });
  const sttBase = (process.env.STT_BASE_URL || 'http://stt:8000/v1').replace(/\/+$/, '');
  const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (target, init) => {
    const url = String(target);
    if (url === 'https://1.1.1.1/recording.wav') {
      return new Response(new Uint8Array([1, 2, 3, 4]), { headers: { 'content-type': 'audio/wav' } });
    }
    if (url === `${sttBase}/audio/transcriptions`) {
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer stt-test-key');
      const form = init?.body as FormData;
      expect(form.get('language')).toBe('ru');
      expect(form.get('model')).toBe(process.env.STT_MODEL || 'istupakov/parakeet-tdt-0.6b-v3-onnx');
      expect((form.get('file') as File).name).toBe('call.wav');
      return Response.json({ text: 'Договорились отправить счёт завтра.' });
    }
    if (url === 'https://8.8.8.8/v1/chat/completions') {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer summary-key');
      const request = JSON.parse(String(init?.body));
      expect(request.model).toBe('summary-model');
      expect(request.messages[1].content).toContain('отправить счёт');
      return Response.json({ choices: [{ message: { content: JSON.stringify({
        summary: 'Обсудили оплату', agreements: ['Отправить счёт'], nextStep: 'Подготовить счёт завтра',
      }) } }] });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch);
  try {
    const ended = { event: 'ended', externalId: 'with-audio', status: 'answered', fromNumber: '+79110006001', recordingUrl: 'https://1.1.1.1/recording.wav' };
    expect((await genericHook(webhookToken, ended)).status).toBe(200);
    expect((await genericHook(webhookToken, ended)).status).toBe(200);
    const call = (await owner.get('/telephony/calls?q=79110006001')).body.items[0];
    expect(call.recordingStatus).toBe('pending');
    const opts = defaultOptions({ log: () => {}, concurrency: 10, ddl });
    expect(await processJobsOnce(sql, opts)).toBeGreaterThanOrEqual(1);
    const requests = await Promise.all([
      employee.post(`/telephony/calls/${call.id}/transcribe`),
      employee.post(`/telephony/calls/${call.id}/transcribe`),
    ]);
    expect(requests.map(res => res.status)).toEqual([202, 202]);
    expect(requests[0]!.body.jobId).toBe(requests[1]!.body.jobId);
    const queued = await admin`select type, status from jobs where workspace_id = ${owner.workspaceId!} and payload->>'callId' = ${call.id} order by type`;
    expect([...queued]).toEqual([
      { type: 'telephony.download_recording', status: 'done' }, { type: 'telephony.transcribe', status: 'queued' },
    ]);
    const partial = await employee.req('GET', `/telephony/calls/${call.id}/recording`, { headers: { Range: 'bytes=1-2' } });
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe('bytes 1-2/4');
    expect(partial.bytes).toEqual(new Uint8Array([2, 3]));
    expect((await employee.get(`/telephony/calls/${call.id}/recording`)).bytes).toEqual(new Uint8Array([1, 2, 3, 4]));
    expect((await employee.req('GET', `/telephony/calls/${call.id}/recording`, { headers: { Range: 'bytes=6-' } })).status).toBe(416);
    expect(await processJobsOnce(sql, opts)).toBeGreaterThanOrEqual(1);
    const detail = (await owner.get(`/telephony/calls/${call.id}`)).body;
    expect(detail).toMatchObject({
      recordingMime: 'audio/wav', recordingSize: 4,
      transcriptStatus: 'ready', transcript: 'Договорились отправить счёт завтра.', aiSummaryStatus: 'ready',
    });
    expect(detail.aiSummary).toContain('Следующий шаг: Подготовить счёт завтра');
    expect(detail.recordingUrl).toBeUndefined();
    expect(detail.recordingS3Key).toBeUndefined();
    const activity = (await owner.get(`/crm-activities/${call.activityId}`)).body;
    expect(activity.body).toBe(detail.aiSummary);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  } finally {
    fetchMock.mockRestore();
    setFileStore(previousStore);
  }
});

test('the realtime broker carries ringing data only to CRM sockets in the call workspace', async () => {
  const hub = new Hub(process.env.DATABASE_URL!, 10);
  const { webhookToken } = await connection('generic');
  let received!: (events: string[]) => void;
  const pushed = new Promise<string[]>(resolve => { received = resolve; });
  const delivered: string[] = [];
  const otherWorkspace: string[] = [];
  const noCrm: string[] = [];
  const socket = { userId: owner.user!.id, sessionId: 'test', crm: true };
  hub.join(owner.workspaceId!, { send(message) {
    delivered.push(message);
    if (delivered.length === 2) received(delivered);
  } }, socket);
  hub.join(owner.workspaceId!, { send: message => noCrm.push(message) }, { ...socket, crm: false });
  hub.join(other.workspaceId!, { send: message => otherWorkspace.push(message) }, socket);
  try {
    await hub.start();
    expect((await genericHook(webhookToken, { event: 'ringing', externalId: 'ws-live', fromNumber: '+79110007001' })).status).toBe(200);
    const timeout = AbortSignal.timeout(3000);
    const messages = await Promise.race([
      pushed,
      new Promise<never>((_, reject) => timeout.addEventListener('abort', () => reject(new Error('No realtime event received')), { once: true })),
    ]);
    expect(JSON.parse(messages[0]!).event).toMatchObject({
      type: 'telephony.ringing', payload: { direction: 'in', status: 'ringing', phone: '+79110007001', callId: expect.any(String) },
    });
    expect(JSON.parse(messages[1]!).event.type).toBe('telephony.updated');
    expect(noCrm).toEqual([]);
    expect(otherWorkspace).toEqual([]);
  } finally {
    await hub.stop();
  }
});

test('the journal inherits CRM record scope for calls linked to another employee’s client', async () => {
  const scope = await owner.post('/positions', { name: 'Свои звонки', sections: ['crm'], recordScope: 'own' });
  expect(scope.status).toBe(201);
  expect((await owner.put(`/positions/by-member/${memberId}`, { positionIds: [scope.body.id] })).status).toBe(200);
  try {
    const { items } = (await owner.get('/members')).body;
    const ownerId = items.find((member: { email: string }) => member.email === owner.user!.email).id;
    const contact = await owner.post('/contacts', { name: 'Клиент владельца', phone: '+79110008001', ownerId });
    expect(contact.status).toBe(201);
    const { webhookToken } = await connection('generic');
    expect((await genericHook(webhookToken, { event: 'ended', externalId: 'scoped', status: 'answered', fromNumber: '+79110008001' })).status).toBe(200);
    const call = (await owner.get('/telephony/calls?q=79110008001')).body.items[0];
    expect(call.contactId).toBe(contact.body.id);
    expect((await employee.get(`/telephony/calls/${call.id}`)).status).toBe(404);
    expect((await employee.get('/telephony/calls?q=79110008001')).body.total).toBe(0);
  } finally {
    await owner.put(`/positions/by-member/${memberId}`, { positionIds: [] });
  }
});
