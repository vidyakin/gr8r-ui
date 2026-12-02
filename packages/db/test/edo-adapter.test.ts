/* Юнит-тесты фундамента ЭДО: схемы валидации, FakeEdoAdapter и резолвер адаптеров (задача #1526). */
import { afterEach, describe, expect, test } from 'bun:test';
import { EDO_LOCKING_STATUSES, edoConnectionUpsert, edoDocumentsQuery, edoOutgoingPrepare, edoOutgoingSend } from '@erp/shared';
import { edoSyncDue, FakeEdoAdapter, resolveEdoAdapter, setEdoAdapterOverride, type EdoAuthContext } from '../src/edo';

const authCtx: EdoAuthContext = {
  connectionId: '01950000-0000-7000-8000-000000000001',
  provider: 'fake',
  env: 'sandbox',
  boxId: null,
  fnsParticipantId: null,
};

afterEach(() => {
  setEdoAdapterOverride(null);
});

describe('EDO shared schemas', () => {
  test('validates edoConnectionUpsert with MCHD GUID and secrets', () => {
    const ok = edoConnectionUpsert.safeParse({
      organizationId: '01950000-0000-7000-8000-000000000010',
      provider: 'diadoc',
      env: 'sandbox',
      mchdDefaultGuid: '11111111-2222-3333-4444-555555555555',
      login: 'user@example.ru',
      password: 'secret',
    });
    expect(ok.success).toBe(true);

    const badMchd = edoConnectionUpsert.safeParse({
      organizationId: '01950000-0000-7000-8000-000000000010',
      provider: 'diadoc',
      mchdDefaultGuid: 'not-a-guid',
    });
    expect(badMchd.success).toBe(false);
  });

  test('coerces pagination in edoDocumentsQuery and exposes locking statuses', () => {
    const parsed = edoDocumentsQuery.parse({ direction: 'out', limit: '25', offset: '10' });
    expect(parsed.limit).toBe(25);
    expect(parsed.offset).toBe(10);
    expect(EDO_LOCKING_STATUSES.has('sent')).toBe(true);
    expect(EDO_LOCKING_STATUSES.has('draft')).toBe(false);
  });

  test('validates outgoing prepare and send schemas', () => {
    expect(edoOutgoingPrepare.safeParse({ sourceDocId: '01950000-0000-7000-8000-000000000010' }).success).toBe(true);
    expect(edoOutgoingSend.safeParse({ signatureBase64: 'U0lHTkFUVVJF' }).success).toBe(true);
    expect(edoOutgoingSend.safeParse({ signatureBase64: 'not base64!!!' }).success).toBe(false);
  });
});

describe('FakeEdoAdapter and resolveEdoAdapter', () => {
  test('produces deterministic box IDs, counterparty lookup, and send IDs', async () => {
    const adapter = new FakeEdoAdapter();
    const conn = await adapter.testConnection(authCtx);
    expect(conn.ok).toBe(true);
    expect(conn.boxes[0]?.boxId).toMatch(/^fake-box-/);

    const found1 = await adapter.findCounterpartyBox(authCtx, '7707083893', '773601001');
    const found2 = await adapter.findCounterpartyBox(authCtx, '7707083893', '773601001');
    expect(found1.found).toBe(true);
    expect(found1.roamingStatus).toBe('active');
    expect(found1.boxId).toBe(found2.boxId);

    const notFound = await adapter.findCounterpartyBox(authCtx, '0000000000');
    expect(notFound.found).toBe(false);
    expect(notFound.roamingStatus).toBe('not_found');

    const sent = await adapter.sendFormalUpd(authCtx, {
      toBoxId: found1.boxId!,
      fileName: 'ON_NSCHFDOPPR_TEST.xml',
      xmlCp1251: new Uint8Array([1, 2, 3]),
      signatureBase64: 'AAAA',
      updFunction: 'СЧФДОП',
    });
    expect(sent.status).toBe('sent');
    expect(sent.externalMessageId).toMatch(/^fake-msg-/);
  });

  test('resolves FakeEdoAdapter for fake/sandbox-fake and real adapters for production', () => {
    expect(resolveEdoAdapter('fake', 'sandbox', {})?.provider).toBe('fake');
    expect(resolveEdoAdapter('diadoc', 'sandbox', { EDO_SANDBOX_FAKE: '1' })?.provider).toBe('fake');
    expect(resolveEdoAdapter('diadoc', 'production', { EDO_SANDBOX_FAKE: '1' })?.provider).toBe('diadoc');
    expect(resolveEdoAdapter('sbis', 'production', {})?.provider).toBe('sbis');
    expect(resolveEdoAdapter('edo_lite', 'production', {})?.provider).toBe('edo_lite');
  });

  test('edoSyncDue respects enabled, syncEnabled, and syncIntervalMin', () => {
    const now = new Date('2026-12-02T12:00:00Z');
    expect(edoSyncDue({ enabled: false, syncEnabled: true, syncIntervalMin: 5, lastSyncAt: null }, now)).toBe(false);
    expect(edoSyncDue({ enabled: true, syncEnabled: false, syncIntervalMin: 5, lastSyncAt: null }, now)).toBe(false);
    expect(edoSyncDue({ enabled: true, syncEnabled: true, syncIntervalMin: 5, lastSyncAt: null }, now)).toBe(true);
    expect(edoSyncDue({ enabled: true, syncEnabled: true, syncIntervalMin: 5, lastSyncAt: new Date('2026-12-02T11:57:00Z') }, now)).toBe(false);
    expect(edoSyncDue({ enabled: true, syncEnabled: true, syncIntervalMin: 5, lastSyncAt: new Date('2026-12-02T11:54:00Z') }, now)).toBe(true);
  });
});
