import { CALL_STATUSES, type CallStatus, type TelephonyRingingEvent } from '@erp/shared';

export const TELEPHONY_EVENT = 'erp:telephony';

export type TelephonyEvent =
  | { type: 'telephony.ringing'; call: TelephonyRingingEvent }
  | { type: 'telephony.updated'; callId?: string; status?: CallStatus; coalesced?: true };

export type WorkspaceTelephonyEvent = TelephonyEvent & { workspaceId: string };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

export function readTelephonyEvent(message: unknown): TelephonyEvent | null {
  const frame = record(message);
  const event = frame?.type === 'event' ? record(frame.event) : frame;
  const payload = record(event?.payload) ?? record(frame?.payload) ?? event;
  if (event?.type === 'telephony.ringing' && payload?.status === 'ringing' && payload.direction === 'in'
    && typeof payload.callId === 'string' && typeof payload.phone === 'string'
    && (payload.memberId === null || typeof payload.memberId === 'string')) {
    return { type: 'telephony.ringing', call: payload as unknown as TelephonyRingingEvent };
  }
  if (event?.type === 'telephony.updated') {
    const callId = payload?.callId ?? event.recordId;
    const status = CALL_STATUSES.find(value => value === payload?.status);
    return {
      type: 'telephony.updated',
      callId: typeof callId === 'string' ? callId : undefined,
      status,
      ...(typeof frame?.coalesced === 'number' && frame.coalesced > 1 ? { coalesced: true } : {}),
    };
  }
  return null;
}
