/* Юнит-тесты адаптера Контур.Диадок (REST API, авто-рефреш токена, МЧД, события; задача #1527). */
import { describe, expect, test } from 'bun:test';
import {
  DiadocAdapter, DIADOC_UPD_503_VERSION, mapDiadocStatus, parseContentDispositionFileName,
  type DiadocFetch, type EdoAuthContext,
} from '../src/edo';

const mkAuth = (over: Partial<EdoAuthContext> = {}): EdoAuthContext => ({
  connectionId: '01950000-0000-7000-8000-000000000001',
  provider: 'diadoc',
  env: 'sandbox',
  boxId: 'box-my-org',
  fnsParticipantId: '2BM-7707083893',
  login: 'edo@company.ru',
  password: 'secret-password',
  token: null,
  developerKey: 'dev-key-123',
  ...over,
});

describe('DiadocAdapter', () => {
  test('authenticates, caches token via onTokenRefresh, and loads organization boxes', async () => {
    const calls: string[] = [];
    let refreshedToken = '';
    const fetchFn: DiadocFetch = async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith('/V3/Authenticate?type=password')) {
        expect((init?.headers as Record<string, string>).Authorization).toBe('DiadocAuth ddauth_api_client_id=dev-key-123');
        return new Response('"tok-abc-1"', { status: 200 });
      }
      if (url.endsWith('/GetMyOrganizations?outputFormat=json')) {
        expect((init?.headers as Record<string, string>).Authorization).toBe('DiadocAuth ddauth_api_client_id=dev-key-123, ddauth_token=tok-abc-1');
        return Response.json({
          Organizations: [
            {
              Inn: '7707083893',
              Kpp: '773601001',
              ShortName: 'ООО Ромашка',
              FnsParticipantId: '2BM-7707083893',
              Boxes: [{ BoxId: 'box-1', Title: 'Основной ящик' }],
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const adapter = new DiadocAdapter(fetchFn);
    const res = await adapter.testConnection(
      mkAuth({
        onTokenRefresh: async tok => {
          refreshedToken = tok;
        },
      }),
    );
    expect(res.ok).toBe(true);
    expect(refreshedToken).toBe('tok-abc-1');
    expect(res.boxes).toEqual([
      { boxId: 'box-1', fnsParticipantId: '2BM-7707083893', title: 'Основной ящик', inn: '7707083893', kpp: '773601001' },
    ]);
    expect(calls).toHaveLength(2);
  });

  test('refreshes expired token automatically on 401 and retries request', async () => {
    let attempts = 0;
    const fetchFn: DiadocFetch = async input => {
      const url = String(input);
      if (url.includes('/V3/Authenticate')) return new Response('tok-fresh-2', { status: 200 });
      attempts++;
      if (attempts === 1) return new Response('Unauthorized', { status: 401 });
      return Response.json({
        Organizations: [{ FnsParticipantId: '2BM-CP', IsRoaming: true, Boxes: [{ BoxId: 'cp-box-9' }] }],
      });
    };

    const adapter = new DiadocAdapter(fetchFn);
    const cp = await adapter.findCounterpartyBox(mkAuth({ token: 'tok-expired' }), '7701234567', '770101001');
    expect(attempts).toBe(2);
    expect(cp).toEqual({ found: true, boxId: 'cp-box-9', fnsParticipantId: '2BM-CP', roamingStatus: 'invited' });
  });

  test('sends formal UPD 5.03 with MCHD GUID and nonformal PDF', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchFn: DiadocFetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ MessageId: 'msg-42', Entities: [{ EntityId: 'ent-77', EntityType: 'Attachment' }] });
    };

    const adapter = new DiadocAdapter(fetchFn);
    const auth = mkAuth({ token: 'tok-valid' });
    const updRes = await adapter.sendFormalUpd(auth, {
      toBoxId: 'cp-box-1',
      fileName: 'ON_NSCHFDOPPR_TEST.xml',
      xmlCp1251: new Uint8Array([60, 63, 120]),
      signatureBase64: 'U0lH',
      updFunction: 'СЧФДОП',
      mchdGuid: '11111111-2222-3333-4444-555555555555',
    });
    expect(updRes).toEqual({ externalMessageId: 'msg-42', externalEntityId: 'ent-77', status: 'sent' });
    const att = (bodies[0]!.DocumentAttachments as Array<Record<string, unknown>>)[0]!;
    expect(att.TypeNamedId).toBe('UniversalTransferDocument');
    expect(att.Version).toBe(DIADOC_UPD_503_VERSION);
    expect((att.SignedContent as Record<string, unknown>).PowerOfAttorney).toEqual({
      FullId: { RegistrationNumber: '11111111-2222-3333-4444-555555555555' },
    });

    await adapter.sendNonformal(auth, {
      toBoxId: 'cp-box-1',
      fileName: 'contract.pdf',
      contentBytes: new Uint8Array([37, 80, 68, 70]),
      signatureBase64: 'U0lH',
      docNumber: 'Д-15',
    });
    const nf = (bodies[1]!.DocumentAttachments as Array<Record<string, unknown>>)[0]!;
    expect(nf.TypeNamedId).toBe('Nonformalized');
  });

  test('polls incoming UPD and status patch events and downloads entity content', async () => {
    const fetchFn: DiadocFetch = async input => {
      const url = String(input);
      if (url.includes('/V7/GetNewEvents')) {
        return Response.json({
          Events: [
            {
              EventId: 'ev-101',
              MessageId: 'm-in-1',
              Message: {
                MessageId: 'm-in-1',
                FromBoxId: 'supplier-box',
                ToBoxId: 'box-my-org',
                Entities: [
                  {
                    EntityId: 'e-in-1',
                    EntityType: 'Attachment',
                    FileName: 'ON_NSCHFDOPPR_IN.xml',
                    DocumentInfo: {
                      TypeNamedId: 'UniversalTransferDocument',
                      DocumentNumber: '45',
                      DocumentDate: '2026-12-02',
                      TotalSum: '12500.00',
                      DocflowStatus: { PrimaryStatus: { StatusText: 'Требуется подпись' } },
                    },
                  },
                ],
              },
            },
            {
              EventId: 'ev-102',
              MessageId: 'm-out-1',
              Patch: {
                MessageId: 'm-out-1',
                Entities: [
                  {
                    EntityId: 'e-out-1',
                    EntityType: 'Attachment',
                    DocumentInfo: {
                      TypeNamedId: 'UniversalTransferDocument',
                      DocflowStatus: { PrimaryStatus: { StatusText: 'Документооборот завершен' } },
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      if (url.includes('/V4/GetEntityContent')) {
        return new Response(new Uint8Array([10, 20, 30]), {
          status: 200,
          headers: { 'Content-Disposition': "attachment; filename*=UTF-8''UPD_45.xml" },
        });
      }
      return Response.json({});
    };

    const adapter = new DiadocAdapter(fetchFn);
    const auth = mkAuth({ token: 'tok-valid' });
    const polled = await adapter.pollEvents(auth, 'ev-100');
    expect(polled.nextCursor).toBe('ev-102');
    expect(polled.events).toHaveLength(2);
    expect(polled.events[0]).toMatchObject({ direction: 'in', docType: 'upd', status: 'awaiting_sign', docNumber: '45' });
    expect(polled.events[1]).toMatchObject({ direction: 'out', status: 'signed' });

    const dl = await adapter.downloadContent(auth, 'm-in-1', 'e-in-1');
    expect(dl.fileName).toBe('UPD_45.xml');
    expect(dl.bytes).toEqual(new Uint8Array([10, 20, 30]));
  });

  test('maps Diadoc statuses and Content-Disposition filenames accurately', () => {
    expect(mapDiadocStatus('Отказ в подписи', 'out')).toBe('rejected');
    expect(mapDiadocStatus('Запрошено уточнение', 'out')).toBe('amendment_requested');
    expect(mapDiadocStatus('Аннулирован', 'out')).toBe('revoked');
    expect(parseContentDispositionFileName('attachment; filename="act_1.pdf"', 'fb.bin')).toBe('act_1.pdf');
  });
});
