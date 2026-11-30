import { createHash } from 'node:crypto';
import { describe, expect, spyOn, test } from 'bun:test';
import { telephonyAdapters } from '@erp/db';

const credentials = { apiKey: 'provider-secret', apiSalt: null, apiUrl: 'https://1.1.1.1/vpbx', webhookToken: 'url-token' };
const mango = { ...credentials, apiSalt: 'mango-salt' };

function mangoWebhook(fields: Record<string, unknown>, sign?: string) {
  const json = JSON.stringify(fields);
  return new Request('http://localhost/hooks/telephony/mango/url-token', {
    method: 'POST', body: new URLSearchParams({
      vpbx_api_key: mango.apiKey,
      sign: sign ?? createHash('sha256').update(mango.apiKey + json + mango.apiSalt).digest('hex'),
      json,
    }),
  });
}

const form = (fields: Record<string, string>) => new Request('http://localhost/hooks/telephony/megafon/url-token', {
  method: 'POST', body: new URLSearchParams({ crm_token: credentials.apiKey, ...fields }),
});
const generic = (fields: unknown, headers?: Record<string, string>, token = 'url-token') =>
  new Request(`http://localhost/hooks/telephony/generic/${token}`, { method: 'POST', headers, body: JSON.stringify(fields) });

describe('Mango Office VPBX', () => {
  test('verifies the exact JSON bytes and normalizes call, summary and recording events', async () => {
    const adapter = telephonyAdapters.mango;
    const base = {
      entry_id: 'group-1', call_id: 'leg-1', from: { number: '79112223344' },
      to: { extension: 101, number: '78002223344' },
    };
    const call = { ...base, call_state: 'Appeared', timestamp: 1700000000 };
    await expect(adapter.verifyAndParseWebhook(mangoWebhook(call, 'f'.repeat(64)), 'events/call', mango))
      .rejects.toMatchObject({ status: 401 });
    expect(await adapter.verifyAndParseWebhook(mangoWebhook(call), 'events/call/', mango)).toMatchObject({
      event: 'ringing', externalId: 'group-1', direction: 'in', clientPhone: '79112223344', extension: '101',
      startedAt: new Date(1700000000000),
    });
    expect(await adapter.verifyAndParseWebhook(mangoWebhook({ ...call, call_state: 'Connected', location: 'ivr' }), 'events/call', mango)).toBeNull();
    expect(await adapter.verifyAndParseWebhook(mangoWebhook({ ...call, call_state: 'Disconnected', location: 'abonent' }), 'events/call', mango)).toBeNull();
    const summary = { ...base, call_direction: 1, create_time: 1700000000, talk_time: 1700000005, end_time: 1700000030, entry_result: 1 };
    expect(await adapter.verifyAndParseWebhook(mangoWebhook(summary), 'events/summary', mango)).toMatchObject({
      event: 'ended', externalId: 'group-1', status: 'answered', durationSec: 30, talkSec: 25,
    });
    expect(await adapter.verifyAndParseWebhook(mangoWebhook({ ...summary, talk_time: 0 }), 'events/summary', mango)).toMatchObject({ status: 'missed', talkSec: 0 });
    const recording = { entry_id: 'group-1', recording_id: 'rec-1', recording_state: 'Completed', completion_code: 1000 };
    expect(await adapter.verifyAndParseWebhook(mangoWebhook(recording), 'events/recording', mango))
      .toMatchObject({ event: 'recording', externalId: 'group-1', recordingExternalId: 'rec-1' });
    expect(await adapter.verifyAndParseWebhook(mangoWebhook({ ...recording, recording_state: 'Started' }), 'events/recording', mango)).toBeNull();
  });

  test('signs callback and recording requests and follows the temporary recording link with GET', async () => {
    const calls: { path: string; method: string | undefined; body: RequestInit['body'] }[] = [];
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (url, options) => {
      const path = new URL(String(url)).pathname;
      calls.push({ path, method: options?.method, body: options?.body });
      if (path.endsWith('/callback')) return Response.json({ result: 1000 });
      if (path.endsWith('/post')) return new Response(null, { status: 302, headers: { location: 'https://8.8.8.8/audio.mp3' } });
      return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'audio/mp3' } });
    }) as typeof fetch);
    try {
      const adapter = telephonyAdapters.mango;
      expect(await adapter.initiateCall(mango, { commandId: 'cmd-1', phone: '+79112223344', extension: '101', sipLogin: null })).toEqual({ externalId: 'cmd-1' });
      expect(await adapter.downloadRecording(mango, { recordingExternalId: 'rec-1', recordingUrl: null })).toEqual({ data: new Uint8Array([1, 2, 3]), mime: 'audio/mpeg' });
      expect(calls.map(({ path, method }) => [path, method])).toEqual([
        ['/vpbx/commands/callback', 'POST'], ['/vpbx/queries/recording/post', 'POST'], ['/audio.mp3', 'GET'],
      ]);
      for (const { body } of calls.slice(0, 2)) {
        const fields = body as URLSearchParams;
        expect(fields.get('vpbx_api_key')).toBe(mango.apiKey);
        expect(fields.get('sign')).toBe(createHash('sha256').update(mango.apiKey + fields.get('json') + mango.apiSalt).digest('hex'));
      }
      expect(JSON.parse((calls[0]!.body as URLSearchParams).get('json')!)).toEqual({
        command_id: 'cmd-1', from: { extension: '101' }, to_number: '+79112223344',
      });
      expect(calls[2]!.body).toBeUndefined();
    } finally {
      fetchMock.mockRestore();
    }
  });
});

describe('МегаФон ВАТС', () => {
  test('authenticates event, history and contact and extracts routing phone', async () => {
    const adapter = telephonyAdapters.megafon;
    const base = { phone: '79112223344', ext: '101', callid: 'mega-1' };
    await expect(adapter.verifyAndParseWebhook(form({ ...base, crm_token: 'wrong', cmd: 'event', type: 'INCOMING' }), '', credentials))
      .rejects.toMatchObject({ status: 401 });
    expect(await adapter.verifyAndParseWebhook(form({ ...base, cmd: 'event', type: 'INCOMING' }), '', credentials)).toMatchObject({
      event: 'ringing', externalId: 'mega-1', direction: 'in', extension: '101', clientPhone: '79112223344',
    });
    expect(await adapter.verifyAndParseWebhook(form({ ...base, cmd: 'event', type: 'CANCELLED' }), '', credentials)).toMatchObject({
      event: 'ended', status: 'missed', provisionalEnd: true,
    });
    expect(await adapter.verifyAndParseWebhook(form({
      ...base, cmd: 'history', type: 'out', status: 'Success', start: '20260102T101112Z', duration: '60', link: 'https://8.8.8.8/record.mp3',
    }), '', credentials)).toMatchObject({
      event: 'ended', status: 'answered', direction: 'out', fromNumber: '101', toNumber: '79112223344',
      durationSec: 60, talkSec: 60, endedAt: new Date('2026-01-02T10:12:12Z'), recordingUrl: 'https://8.8.8.8/record.mp3',
    });
    expect(await adapter.verifyAndParseWebhook(form({ ...base, cmd: 'contact' }), '', credentials)).toMatchObject({
      event: 'route_lookup', clientPhone: '79112223344',
    });
  });

  test('uses the provider makeCall endpoint and SIP login', async () => {
    const fetchMock = spyOn(globalThis, 'fetch').mockImplementation((async (url, options) => {
      expect(String(url)).toBe('https://1.1.1.1/sys/crm_api.wcgp');
      expect(JSON.parse(String(options?.body))).toEqual({ cmd: 'makeCall', token: credentials.apiKey, phone: '+79112223344', user: 'login' });
      return Response.json({ callid: 'pbx-call' });
    }) as typeof fetch);
    try {
      expect(await telephonyAdapters.megafon.initiateCall({ ...credentials, apiUrl: 'https://1.1.1.1' }, {
        commandId: 'req-1', phone: '+79112223344', extension: '101', sipLogin: 'login',
      })).toEqual({ externalId: 'pbx-call' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      fetchMock.mockRestore();
    }
  });
});

describe('Generic webhook', () => {
  test('accepts either header with a key, otherwise authenticates the URL token and validates JSON', async () => {
    const adapter = telephonyAdapters.generic;
    const payload = { event: 'ended', externalId: 'generic-1', direction: 'out', toNumber: '+79112223344', talkSec: 15 };
    const noKey = { ...credentials, apiKey: null };
    const expected = { event: 'ended', status: 'answered', clientPhone: '+79112223344', talkSec: 15 };
    await expect(adapter.verifyAndParseWebhook(generic(payload), '', credentials)).rejects.toMatchObject({ status: 401 });
    expect(await adapter.verifyAndParseWebhook(generic(payload, { 'X-Telephony-Token': credentials.apiKey }), '', credentials)).toMatchObject(expected);
    expect(await adapter.verifyAndParseWebhook(generic(payload, { Authorization: `Bearer ${credentials.apiKey}` }), '', credentials)).toMatchObject(expected);
    expect(await adapter.verifyAndParseWebhook(generic(payload), '', noKey)).toMatchObject(expected);
    await expect(adapter.verifyAndParseWebhook(generic(payload, {}, 'wrong'), '', noKey)).rejects.toMatchObject({ status: 401 });
    await expect(adapter.verifyAndParseWebhook(generic({ ...payload, endedAt: 'nonsense' }), '', noKey)).rejects.toMatchObject({ status: 400 });
  });

  test('blocks local recording URLs and private redirects before fetch', async () => {
    const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, {
      status: 302, headers: { location: 'http://127.0.0.1/metadata' },
    }));
    try {
      const adapter = telephonyAdapters.generic;
      await expect(adapter.downloadRecording(credentials, { recordingExternalId: null, recordingUrl: 'http://[::1]/recording' }))
        .rejects.toMatchObject({ status: 502 });
      expect(fetchMock).not.toHaveBeenCalled();
      await expect(adapter.downloadRecording(credentials, { recordingExternalId: null, recordingUrl: 'https://1.1.1.1/recording' }))
        .rejects.toMatchObject({ status: 502 });
      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      fetchMock.mockRestore();
    }
  });
});
