import { describe, expect, test } from 'bun:test';
import type { TelephonyRingingEvent } from '@erp/shared';
import { readTelephonyEvent } from './telephony-events';

const ringing: TelephonyRingingEvent = {
  callId: 'call-1',
  direction: 'in',
  status: 'ringing',
  phone: '+70001234567',
  memberId: null,
  extension: null,
  contact: null,
  company: null,
  lead: null,
  deal: null,
};

describe('telephony WebSocket messages', () => {
  test('reads a ringing payload from the workspace event envelope', () => {
    expect(readTelephonyEvent({ type: 'event', event: { type: 'telephony.ringing', recordId: 'call-1', payload: ringing } }))
      .toEqual({ type: 'telephony.ringing', call: ringing });
  });

  test('reads a direct status update for the matching call', () => {
    expect(readTelephonyEvent({ type: 'telephony.updated', payload: { callId: 'call-1', status: 'answered' } }))
      .toEqual({ type: 'telephony.updated', callId: 'call-1', status: 'answered' });
  });

  test('marks coalesced updates that can include other call IDs', () => {
    expect(readTelephonyEvent({ type: 'event', coalesced: 2, event: { type: 'telephony.updated', recordId: 'call-2' } }))
      .toEqual({ type: 'telephony.updated', callId: 'call-2', status: undefined, coalesced: true });
  });

  test('allows cache invalidation on an update without status and ignores incomplete ringing events', () => {
    expect(readTelephonyEvent({ type: 'event', event: { type: 'telephony.updated', recordId: 'call-1' } }))
      .toEqual({ type: 'telephony.updated', callId: 'call-1', status: undefined });
    expect(readTelephonyEvent({ type: 'telephony.ringing', payload: { callId: 'call-1' } })).toBeNull();
  });
});
