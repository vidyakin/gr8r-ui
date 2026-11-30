import { genericTelephonyWebhookSchema } from '@erp/shared';
import { command, downloadAudio, duration, equalToken, eventDate, invalidToken, invalidWebhook, jsonObject, providerError, text, webhookBody } from './common';
import type { TelephonyAdapter } from './types';

export const genericAdapter: TelephonyAdapter = {
  async verifyAndParseWebhook(request, _path, credentials) {
    if (credentials.apiKey) {
      const bearer = /^Bearer (.+)$/i.exec(request.headers.get('authorization') ?? '')?.[1] ?? null;
      if (!equalToken(request.headers.get('x-telephony-token'), credentials.apiKey) && !equalToken(bearer, credentials.apiKey)) throw invalidToken();
    } else {
      const token = new URL(request.url).pathname.split('/').find((_segment, i, parts) => i >= 2 && parts[i - 2] === 'telephony' && parts[i - 1] === 'generic');
      if (!equalToken(token ?? null, credentials.webhookToken)) throw invalidToken();
    }
    const parsed = genericTelephonyWebhookSchema.safeParse(jsonObject(await webhookBody(request)));
    if (!parsed.success) throw invalidWebhook();
    const { event, externalId, direction, fromNumber, toNumber, extension, recordingExternalId, recordingUrl } = parsed.data;
    const startedAt = eventDate(parsed.data.startedAt);
    const answeredAt = eventDate(parsed.data.answeredAt);
    const endedAt = eventDate(parsed.data.endedAt);
    const durationSec = duration(parsed.data.durationSec);
    const talkSec = duration(parsed.data.talkSec);
    if ((parsed.data.startedAt && !startedAt) || (parsed.data.answeredAt && !answeredAt) || (parsed.data.endedAt && !endedAt)
      || (parsed.data.durationSec !== undefined && durationSec === undefined) || (parsed.data.talkSec !== undefined && talkSec === undefined)) throw invalidWebhook();
    return {
      event, externalId, direction, fromNumber, toNumber, extension: extension ?? null,
      status: parsed.data.status ?? (event === 'answered' || (event === 'ended' && (answeredAt || talkSec)) ? 'answered' : event === 'ended' ? 'missed' : 'ringing'),
      clientPhone: direction === 'in' ? fromNumber : toNumber,
      ...(event === 'ended' && parsed.data.status === undefined && { inferEndedStatus: true }),
      ...(startedAt && { startedAt }), ...(answeredAt && { answeredAt }), ...(endedAt && { endedAt }),
      ...(durationSec !== undefined && { durationSec }), ...(talkSec !== undefined && { talkSec }),
      ...(recordingExternalId && { recordingExternalId }), ...(recordingUrl && { recordingUrl }),
    };
  },

  async initiateCall(credentials, call) {
    if (!credentials.apiUrl) throw providerError();
    const result = await command(credentials.apiUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(credentials.apiKey && { authorization: `Bearer ${credentials.apiKey}` }) },
      body: JSON.stringify(call),
    });
    if (result.error || result.success === false) throw providerError();
    return { externalId: text(result.externalId) || call.commandId };
  },

  downloadRecording(_credentials, recording) {
    if (!recording.recordingUrl) throw providerError();
    return downloadAudio(recording.recordingUrl);
  },
};
