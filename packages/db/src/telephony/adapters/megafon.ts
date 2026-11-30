import type { CallStatus } from '@erp/shared';
import { command, downloadAudio, duration, equalToken, eventDate, invalidToken, invalidWebhook, jsonObject, providerError, text, webhookBody } from './common';
import type { TelephonyAdapter } from './types';

function historyStatus(status: string): CallStatus {
  switch (status.toLowerCase()) {
    case 'success': case 'answered': return 'answered';
    case 'busy': return 'busy';
    case 'missed': case 'cancel': case 'cancelled': case 'notavailable': return 'missed';
    default: return 'failed';
  }
}

export const megafonAdapter: TelephonyAdapter = {
  async verifyAndParseWebhook(request, _path, credentials) {
    const raw = await webhookBody(request);
    const fields = request.headers.get('content-type')?.includes('application/json') ? jsonObject(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (!equalToken(text(fields.crm_token), credentials.apiSalt ?? credentials.apiKey)) throw invalidToken();
    const cmd = text(fields.cmd).toLowerCase();
    if (cmd === 'ping') return null;
    const phone = text(fields.phone);
    const type = text(fields.type).toUpperCase();
    const direction = text(fields.direction).toLowerCase() === 'out' || ['OUT', 'OUTGOING'].includes(type) ? 'out' : 'in';
    const extension = text(fields.ext) || text(fields.user) || null;
    const line = text(fields.diversion) || text(fields.telnum) || extension || '';
    const externalId = text(fields.callid) || text(fields.call_id);
    if (cmd === 'contact') {
      if (!phone) throw invalidWebhook();
      return { event: 'route_lookup', externalId, direction: 'in', status: 'ringing', fromNumber: phone, toNumber: '', clientPhone: phone, extension };
    }
    if (!externalId || externalId.length > 200) throw invalidWebhook();
    const base = {
      externalId, direction, fromNumber: direction === 'in' ? phone : line,
      toNumber: direction === 'in' ? line : phone, clientPhone: phone, extension,
    } as const;
    const startedAt = eventDate(fields.start);
    const timestamp = eventDate(fields.timestamp);
    if (cmd === 'history') {
      const durationSec = duration(fields.duration);
      const status = historyStatus(text(fields.status));
      const endedAt = eventDate(fields.end) ?? (startedAt && durationSec !== undefined ? new Date(startedAt.getTime() + durationSec * 1000) : timestamp);
      const talkSec = duration(fields.talk_duration) ?? (status === 'answered' ? durationSec : undefined);
      const recordingUrl = text(fields.link);
      return {
        ...base, event: 'ended', status,
        ...(startedAt && { startedAt }), ...(endedAt && { endedAt }),
        ...(durationSec !== undefined && { durationSec }), ...(talkSec !== undefined && { talkSec }),
        ...(recordingUrl && { recordingUrl }),
      };
    }
    if (cmd !== 'event') throw invalidWebhook();
    switch (type) {
      case 'INCOMING': case 'OUTGOING':
        return { ...base, event: 'ringing', status: 'ringing', ...((startedAt ?? timestamp) && { startedAt: startedAt ?? timestamp! }) };
      case 'ACCEPTED': case 'TRANSFERRED':
        return { ...base, event: 'answered', status: 'answered', ...(timestamp && { answeredAt: timestamp }) };
      case 'COMPLETED': case 'CANCELLED':
        return {
          ...base, event: 'ended', status: type === 'COMPLETED' ? 'answered' : 'missed',
          ...(type === 'CANCELLED' && { provisionalEnd: true }), ...(timestamp && { endedAt: timestamp }),
        };
      default:
        throw invalidWebhook();
    }
  },

  async initiateCall(credentials, call) {
    if (!credentials.apiUrl || !credentials.apiKey) throw providerError();
    const url = new URL(credentials.apiUrl);
    if (url.pathname === '/') url.pathname = '/sys/crm_api.wcgp';
    const result = await command(url.href, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd: 'makeCall', token: credentials.apiKey, phone: call.phone, user: call.sipLogin || call.extension }),
    });
    if (result.error || result.success === false) throw providerError();
    const externalId = text(result.callid) || text(result.call_id);
    return externalId ? { externalId } : {};
  },

  downloadRecording(_credentials, recording) {
    if (!recording.recordingUrl) throw providerError();
    return downloadAudio(recording.recordingUrl);
  },
};
