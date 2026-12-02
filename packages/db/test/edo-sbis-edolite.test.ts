/* Юнит-тесты адаптеров СБИС (JSON-RPC 2.0) и ЭДО Лайт (ЦРПТ REST API; задача #1531). */
import { describe, expect, test } from 'bun:test';
import {
  EdoLiteAdapter, mapEdoLiteStatus, mapSbisStatus, SbisAdapter,
  type EdoAuthContext, type EdoLiteFetch, type SbisFetch,
} from '../src/edo';

const sbisAuth = (over: Partial<EdoAuthContext> = {}): EdoAuthContext => ({
  connectionId: '01950000-0000-7000-8000-000000000002',
  provider: 'sbis',
  env: 'sandbox',
  boxId: '2BE-MY-ORG',
  fnsParticipantId: '2BE-MY-ORG',
  login: 'sbis@company.ru',
  password: 'pw',
  token: null,
  ...over,
});

const liteAuth = (over: Partial<EdoAuthContext> = {}): EdoAuthContext => ({
  connectionId: '01950000-0000-7000-8000-000000000003',
  provider: 'edo_lite',
  env: 'sandbox',
  boxId: '2LT-MY-ORG',
  fnsParticipantId: '2LT-MY-ORG',
  apiKey: 'crpt-true-api-token',
  ...over,
});

describe('SbisAdapter', () => {
  test('authenticates via JSON-RPC, caches session, sends UPD with MCHD, and polls events', async () => {
    const methods: string[] = [];
    let cachedSession = '';
    const fetchFn: SbisFetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as { method: string };
      methods.push(body.method);
      if (body.method === 'СБИС.Аутентифицировать') {
        return Response.json({ result: 'sbis-sess-1' });
      }
      if (body.method === 'СБИС.СписокНашихОрганизаций') {
        return Response.json({
          result: { НашаОрганизация: [{ ИдентификаторСПП: '2BE-1', СвЮЛ: { ИНН: '7707083893', Название: 'ООО СБИС' } }] },
        });
      }
      if (body.method === 'СБИС.ЗаписатьДокумент') {
        return Response.json({ result: { Идентификатор: 'doc-9', Вложение: [{ Идентификатор: 'att-9' }] } });
      }
      if (body.method === 'СБИС.ВыполнитьДействие') {
        return Response.json({ result: {} });
      }
      if (body.method === 'СБИС.СписокИзменений') {
        return Response.json({
          result: {
            Документ: [
              {
                Идентификатор: 'doc-in-1',
                Направление: 'Входящий',
                Тип: 'ДокОтгрВх',
                Номер: '77',
                Состояние: { Код: 3 },
                Вложение: [{ Идентификатор: 'att-in-1', Файл: { Имя: 'UPD_77.xml' } }],
                Событие: [{ Идентификатор: 'ev-99' }],
              },
            ],
          },
        });
      }
      return Response.json({ result: {} });
    };

    const adapter = new SbisAdapter(fetchFn);
    const auth = sbisAuth({
      onTokenRefresh: async tok => {
        cachedSession = tok;
      },
    });
    const testRes = await adapter.testConnection(auth);
    expect(testRes.ok).toBe(true);
    expect(cachedSession).toBe('sbis-sess-1');
    expect(testRes.boxes[0]?.boxId).toBe('2BE-1');

    const sent = await adapter.sendFormalUpd(auth, {
      toBoxId: '2BE-CP',
      fileName: 'ON_NSCHFDOPPR_SBIS.xml',
      xmlCp1251: new Uint8Array([1, 2, 3]),
      signatureBase64: 'U0lH',
      updFunction: 'СЧФДОП',
      mchdGuid: '11111111-2222-3333-4444-555555555555',
    });
    expect(sent).toEqual({ externalMessageId: 'doc-9', externalEntityId: 'att-9', status: 'sent' });

    const polled = await adapter.pollEvents(auth, null);
    expect(polled.nextCursor).toBe('ev-99');
    expect(polled.events[0]).toMatchObject({ direction: 'in', docType: 'upd', status: 'awaiting_sign', docNumber: '77' });
    expect(methods).toContain('СБИС.Аутентифицировать');
    expect(mapSbisStatus(7, 'out')).toBe('signed');
  });
});

describe('EdoLiteAdapter', () => {
  test('tests profile, sends formal UPD, rejects nonformal, and polls incoming/outgoing', async () => {
    const fetchFn: EdoLiteFetch = async (input, init) => {
      const url = String(input);
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer crpt-true-api-token');
      if (url.endsWith('/api/v1/profile/info')) {
        return Response.json({ edo_id: '2LT-123', inn: '7707083893', name: 'ООО Молоко' });
      }
      if (url.endsWith('/api/v1/outgoing-documents') && init?.method === 'POST') {
        return Response.json({ id: 'lite-out-1' });
      }
      if (url.includes('/signature')) {
        return Response.json({ ok: true });
      }
      if (url.includes('/api/v1/incoming-documents')) {
        return Response.json({ items: [{ id: 'lite-in-1', status: 'WAIT_ACCEPTANCE', number: '12', sender_inn: '7701234567' }] });
      }
      if (url.includes('/api/v1/outgoing-documents?')) {
        return Response.json({ items: [{ id: 'lite-out-1', status: 'ACCEPTED' }] });
      }
      return Response.json({});
    };

    const adapter = new EdoLiteAdapter(fetchFn);
    const auth = liteAuth();
    const conn = await adapter.testConnection(auth);
    expect(conn.ok).toBe(true);
    expect(conn.boxes[0]?.boxId).toBe('2LT-123');

    const sent = await adapter.sendFormalUpd(auth, {
      toBoxId: '2LT-CP',
      fileName: 'ON_NSCHFDOPPR_LITE.xml',
      xmlCp1251: new Uint8Array([1, 2]),
      signatureBase64: 'U0lH',
      updFunction: 'СЧФДОП',
    });
    expect(sent).toEqual({ externalMessageId: 'lite-out-1', externalEntityId: 'lite-out-1', status: 'sent' });

    await expect(
      adapter.sendNonformal(auth, { toBoxId: '2LT-CP', fileName: 'a.pdf', contentBytes: new Uint8Array([1]), signatureBase64: 'U0lH' }),
    ).rejects.toThrow('EDO Lite (CRPT) supports only formal UPD/UKD');

    const polled = await adapter.pollEvents(auth, null);
    expect(polled.events).toHaveLength(2);
    expect(polled.events[0]).toMatchObject({ direction: 'in', status: 'awaiting_sign', counterpartyInn: '7701234567' });
    expect(polled.events[1]).toMatchObject({ direction: 'out', status: 'signed' });
    expect(mapEdoLiteStatus('CLARIFICATION_REQUESTED', 'out')).toBe('amendment_requested');
  });
});
