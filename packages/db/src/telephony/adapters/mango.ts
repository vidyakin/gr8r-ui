import { createHash } from 'node:crypto';
import type { CallStatus } from '@erp/shared';
import { command, downloadAudio, equalToken, eventDate, invalidToken, invalidWebhook, jsonObject, object, providerError, secondsBetween, text, webhookBody } from './common';
import type { ProviderCallEvent, TelephonyAdapter, TelephonyCredentials } from './types';

const signature = (apiKey: string, json: string, apiSalt: string) => createHash('sha256').update(apiKey + json + apiSalt).digest('hex');

function form(credentials: TelephonyCredentials, payload: Record<string, unknown>) {
  const { apiKey, apiSalt } = credentials;
  if (!apiKey || !apiSalt) throw providerError();
  const json = JSON.stringify(payload);
  return new URLSearchParams({ vpbx_api_key: apiKey, sign: signature(apiKey, json, apiSalt), json });
}

const endpoint = (credentials: TelephonyCredentials, path: string) =>
  (credentials.apiUrl || 'https://app.mango-office.ru/vpbx').replace(/\/+$/, '') + path;

function disconnectedStatus(direction: 'in' | 'out', reason: string): CallStatus {
  if (reason === '1100') return 'answered';
  if (direction === 'in') return 'missed';
  if (reason === '1121') return 'busy';
  return reason.startsWith('11') ? 'missed' : 'failed';
}

export const mangoAdapter: TelephonyAdapter = {
  async verifyAndParseWebhook(request, path, credentials) {
    const fields = new URLSearchParams(await webhookBody(request));
    const { apiKey, apiSalt } = credentials;
    const json = fields.get('json');
    if (!apiKey || !apiSalt || json === null || !equalToken(fields.get('vpbx_api_key'), apiKey)
      || !equalToken(fields.get('sign')?.toLowerCase() ?? null, signature(apiKey, json, apiSalt))) throw invalidToken();
    const payload = jsonObject(json);
    const kind = path.replace(/\/+$/, '').split('/').pop() || (
      payload.recording_id ? 'recording' : payload.call_state ? 'call' : payload.end_time ? 'summary' : ''
    );
    if (kind === 'ping') return null;
    if (kind === 'callback') {
      const commandId = text(payload.command_id);
      const result = text(payload.result);
      if (!commandId || commandId.length > 128 || !result) throw invalidWebhook();
      if (result.startsWith('10')) return null;
      return { event: 'ended', externalId: commandId, direction: 'out', status: 'failed', fromNumber: '', toNumber: '', clientPhone: '', extension: null };
    }
    const externalId = text(payload.entry_id) || text(payload.call_id);
    if (!externalId || externalId.length > 200) throw invalidWebhook();
    const from = object(payload.from);
    const to = object(payload.to);
    const fromNumber = text(from.number);
    const toNumber = text(to.number) || text(to.line_number) || text(payload.line_number);
    const direction = (text(payload.call_direction) === '2' || (payload.call_direction == null && !to.line_number && (from.extension || payload.command_id))) ? 'out' : 'in';
    const base = {
      externalId, direction, fromNumber, toNumber,
      clientPhone: (direction === 'in' ? fromNumber : toNumber).replace(/^sips?:([^@;]+)[@;].*$/i, '$1'),
      extension: text(direction === 'in' ? to.extension : from.extension) || text(payload.extension) || null,
      ...(text(payload.command_id) ? { commandId: text(payload.command_id) } : {}),
    } satisfies Partial<ProviderCallEvent>;

    if (kind === 'recording') {
      if (payload.recording_state != null && text(payload.recording_state).toLowerCase() !== 'completed') return null;
      if (payload.completion_code != null && text(payload.completion_code) !== '1000') return null;
      const recordingExternalId = text(payload.recording_id);
      if (!recordingExternalId) throw invalidWebhook();
      return { ...base, event: 'recording', status: 'ringing', recordingExternalId };
    }
    if (kind === 'summary') {
      const startedAt = eventDate(payload.create_time);
      const answeredAt = eventDate(payload.talk_time);
      const endedAt = eventDate(payload.end_time);
      const reason = text(payload.disconnect_reason);
      // Some missed-call payloads report entry_result=1 with talk_time=0.
      const status = answeredAt ? 'answered' : reason === '1100' ? 'missed' : disconnectedStatus(direction, reason);
      return {
        ...base, event: 'ended', status,
        ...(startedAt && { startedAt }), ...(answeredAt && { answeredAt }), ...(endedAt && { endedAt }),
        durationSec: secondsBetween(startedAt, endedAt) ?? 0,
        talkSec: secondsBetween(answeredAt, endedAt) ?? 0,
      };
    }
    if (kind !== 'call') throw invalidWebhook();
    const timestamp = eventDate(payload.timestamp);
    switch (text(payload.call_state).toLowerCase()) {
      case 'appeared':
      case 'ringing':
        return { ...base, event: 'ringing', status: 'ringing', ...(timestamp && { startedAt: timestamp }) };
      case 'connected':
      case 'onhold':
        // An IVR or queue can connect before an employee answers.
        if (['ivr', 'queue'].includes(text(payload.location))) return null;
        return { ...base, event: 'answered', status: 'answered', ...(timestamp && text(payload.call_state).toLowerCase() === 'connected' && { answeredAt: timestamp }) };
      case 'disconnected':
        // A leg can end during IVR, queueing or transfer. The summary closes the whole entry.
        if (text(payload.entry_id) && text(payload.location)) return null;
        return { ...base, event: 'ended', status: disconnectedStatus(direction, text(payload.disconnect_reason)), ...(timestamp && { endedAt: timestamp }) };
      default:
        throw invalidWebhook();
    }
  },

  async initiateCall(credentials, call) {
    const result = await command(endpoint(credentials, '/commands/callback'), {
      method: 'POST',
      body: form(credentials, {
        command_id: call.commandId,
        from: { extension: call.extension, ...(call.sipLogin && { number: call.sipLogin }) },
        to_number: call.phone,
      }),
    });
    if (result.result != null && !text(result.result).startsWith('10')) throw providerError();
    const externalId = text(result.entry_id) || call.commandId;
    return { externalId };
  },

  downloadRecording(credentials, recording) {
    if (!recording.recordingExternalId) throw providerError();
    return downloadAudio(endpoint(credentials, '/queries/recording/post'), {
      method: 'POST', body: form(credentials, { recording_id: recording.recordingExternalId, action: 'download' }),
    });
  },
};
