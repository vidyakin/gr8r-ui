/* JSON-RPC 2.0 адаптер СБИС (Saby Docs / online.sbis.ru; задача #1531). */
import type { EdoDocType, EdoDocumentStatus } from '@erp/shared';
import { DomainError } from '../errors';
import type {
  AmendmentEdoRequest, EdoAdapter, EdoAuthContext, EdoCounterpartyBoxResult, EdoOrgBox, EdoRemoteEvent, EdoSendResult,
  RejectEdoRequest, SendBuyerTitleRequest, SendFormalUpdRequest, SendNonformalRequest,
} from './adapter';

export type SbisFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const SBIS_URLS = {
  sandbox: 'https://fix-online.sbis.ru/service/?srv=1',
  production: 'https://online.sbis.ru/service/?srv=1',
} as const;

const SBIS_AUTH_URLS = {
  sandbox: 'https://fix-online.sbis.ru/auth/service/',
  production: 'https://online.sbis.ru/auth/service/',
} as const;

const SBIS_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const USER_AGENT = 'FutureERP/1.0';
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

export function mapSbisStatus(code: number | string | undefined, direction: 'out' | 'in'): EdoDocumentStatus {
  const n = Number(code);
  if (n === 7) return 'signed'; // Выполнение завершено успешно
  if (n === 8 || n === 9) return 'rejected'; // Завершено с отрицательным результатом / отклонено
  if (n === 10 || n === 11) return 'amendment_requested';
  if (n === 12) return 'revoked';
  if (n === 3 || n === 4) return direction === 'in' ? 'awaiting_sign' : 'delivered';
  return direction === 'in' ? 'awaiting_sign' : 'sent';
}

interface SbisRpcResponse<T = unknown> {
  result?: T;
  error?: { code?: number; message?: string; details?: string };
}

export class SbisAdapter implements EdoAdapter {
  readonly provider = 'sbis' as const;
  private reqSeq = 1;

  constructor(private readonly fetchFn: SbisFetch = fetch) {}

  private async authenticate(ctx: EdoAuthContext): Promise<string> {
    if (ctx.apiKey?.trim()) return ctx.apiKey.trim();
    if (!ctx.login || !ctx.password) {
      throw new DomainError(422, 'edo_credentials_missing', 'SBIS login and password (or access token) are required');
    }
    const res = await this.fetchFn(SBIS_AUTH_URLS[ctx.env], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json-rpc; charset=utf-8', 'User-Agent': USER_AGENT },
      body: JSON.stringify({
        jsonrpc: '2.0',
        protocol: 4,
        method: 'СБИС.Аутентифицировать',
        params: { Параметр: { Логин: ctx.login, Пароль: ctx.password } },
        id: this.reqSeq++,
      }),
    });
    if (!res.ok) throw new DomainError(401, 'edo_auth_failed', `SBIS auth HTTP ${res.status}`);
    const body = (await res.json()) as SbisRpcResponse<string>;
    if (body.error || !body.result) {
      throw new DomainError(401, 'edo_auth_failed', body.error?.message ?? 'SBIS authentication failed');
    }
    ctx.token = body.result;
    if (ctx.onTokenRefresh) {
      await ctx.onTokenRefresh(body.result, new Date(Date.now() + SBIS_TOKEN_TTL_MS));
    }
    return body.result;
  }

  private async rpc<T>(ctx: EdoAuthContext, method: string, params: Record<string, unknown>): Promise<T> {
    const token = ctx.token || (await this.authenticate(ctx));
    const call = (tok: string) => {
      const authHeader: Record<string, string> = ctx.apiKey?.trim()
        ? { 'X-SBISAccessToken': tok }
        : { 'X-SBISSessionID': tok };
      return this.fetchFn(SBIS_URLS[ctx.env], {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json-rpc; charset=utf-8',
          'User-Agent': USER_AGENT,
          ...authHeader,
        },
        body: JSON.stringify({ jsonrpc: '2.0', protocol: 4, method, params, id: this.reqSeq++ }),
      });
    };

    let res = await call(token);
    if (res.status === 401 && ctx.login && ctx.password) {
      res = await call(await this.authenticate(ctx));
    }
    if (!res.ok) {
      throw new DomainError(res.status === 401 ? 401 : 502, 'edo_sbis_error', `SBIS ${method} HTTP ${res.status}`);
    }
    const body = (await res.json()) as SbisRpcResponse<T>;
    if (body.error) {
      throw new DomainError(502, 'edo_sbis_error', `SBIS ${method}: ${body.error.message ?? body.error.details ?? 'RPC error'}`);
    }
    return body.result as T;
  }

  async testConnection(ctx: EdoAuthContext): Promise<{ ok: boolean; boxes: EdoOrgBox[]; error?: string }> {
    try {
      const data = await this.rpc<{ НашаОрганизация?: Array<{ СвЮЛ?: { ИНН?: string; КПП?: string; Название?: string }; ИдентификаторСПП?: string }> }>(
        ctx,
        'СБИС.СписокНашихОрганизаций',
        {},
      );
      const boxes: EdoOrgBox[] = (data?.НашаОрганизация ?? []).map((o, idx) => ({
        boxId: o.ИдентификаторСПП || `sbis-org-${idx}`,
        fnsParticipantId: o.ИдентификаторСПП || '',
        title: o.СвЮЛ?.Название || o.ИдентификаторСПП || 'СБИС',
        inn: o.СвЮЛ?.ИНН || '',
        kpp: o.СвЮЛ?.КПП || undefined,
      }));
      return { ok: true, boxes };
    } catch (err) {
      return { ok: false, boxes: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async findCounterpartyBox(ctx: EdoAuthContext, inn: string, kpp?: string): Promise<EdoCounterpartyBoxResult> {
    const data = await this.rpc<{ ИдентификаторСПП?: string; Роуминг?: string } | null>(ctx, 'СБИС.ИнформацияОКонтрагенте', {
      Участник: { СвЮЛ: { ИНН: inn.trim(), ...(kpp?.trim() ? { КПП: kpp.trim() } : {}) } },
    });
    if (!data?.ИдентификаторСПП) {
      return { found: false, boxId: null, fnsParticipantId: null, roamingStatus: 'not_found' };
    }
    return {
      found: true,
      boxId: data.ИдентификаторСПП,
      fnsParticipantId: data.ИдентификаторСПП,
      roamingStatus: data.Роуминг === 'Приглашен' ? 'invited' : 'active',
    };
  }

  private async writeAndSend(
    ctx: EdoAuthContext,
    toBoxId: string,
    fileName: string,
    bytes: Uint8Array,
    signatureBase64: string,
    docKind: string,
    mchdGuid?: string | null,
  ): Promise<EdoSendResult> {
    const written = await this.rpc<{ Идентификатор?: string; Вложение?: Array<{ Идентификатор?: string }> }>(ctx, 'СБИС.ЗаписатьДокумент', {
      Документ: {
        Тип: docKind,
        Контрагент: { ИдентификаторСПП: toBoxId },
        Вложение: [
          {
            Файл: { Имя: fileName, ДвоичныеДанные: toBase64(bytes) },
            Подпись: [
              {
                Файл: { Имя: `${fileName}.sig`, ДвоичныеДанные: signatureBase64 },
                ...(mchdGuid ? { Доверенность: { Номер: mchdGuid } } : {}),
              },
            ],
          },
        ],
      },
    });
    const docId = written?.Идентификатор;
    const entityId = written?.Вложение?.[0]?.Идентификатор ?? docId;
    if (!docId || !entityId) {
      throw new DomainError(502, 'edo_sbis_error', 'SBIS did not return document identifier');
    }
    await this.rpc(ctx, 'СБИС.ВыполнитьДействие', {
      Документ: { Идентификатор: docId, Этап: [{ Название: 'Отправка', Действие: [{ Название: 'Отправить' }] }] },
    });
    return { externalMessageId: docId, externalEntityId: entityId, status: 'sent' };
  }

  async sendFormalUpd(ctx: EdoAuthContext, req: SendFormalUpdRequest): Promise<EdoSendResult> {
    return this.writeAndSend(ctx, req.toBoxId, req.fileName, req.xmlCp1251, req.signatureBase64, 'ДокОтгрИсх', req.mchdGuid);
  }

  async sendNonformal(ctx: EdoAuthContext, req: SendNonformalRequest): Promise<EdoSendResult> {
    return this.writeAndSend(ctx, req.toBoxId, req.fileName, req.contentBytes, req.signatureBase64, 'ДоговорИсх', req.mchdGuid);
  }

  async pollEvents(ctx: EdoAuthContext, cursor: string | null): Promise<{ events: EdoRemoteEvent[]; nextCursor: string | null }> {
    const data = await this.rpc<{
      Документ?: Array<{
        Идентификатор?: string;
        Направление?: string;
        Тип?: string;
        Номер?: string;
        Дата?: string;
        Сумма?: string;
        Состояние?: { Код?: number | string };
        Контрагент?: { СвЮЛ?: { ИНН?: string; КПП?: string } };
        Вложение?: Array<{ Идентификатор?: string; Файл?: { Имя?: string } }>;
        Событие?: Array<{ Идентификатор?: string; ДатаВремя?: string }>;
      }>;
    }>(ctx, 'СБИС.СписокИзменений', {
      Фильтр: { ...(cursor ? { ИдентификаторСобытия: cursor } : {}) },
    });

    const events: EdoRemoteEvent[] = [];
    let nextCursor = cursor;

    for (const d of data?.Документ ?? []) {
      const msgId = d.Идентификатор;
      const att = d.Вложение?.[0];
      const entityId = att?.Идентификатор ?? msgId;
      const lastEv = d.Событие?.[d.Событие.length - 1];
      const evId = lastEv?.Идентификатор ?? `${msgId}:${d.Состояние?.Код ?? ''}`;
      if (!msgId || !entityId) continue;
      nextCursor = evId;

      const direction: 'out' | 'in' = d.Направление === 'Входящий' ? 'in' : 'out';
      const docType: EdoDocType = (d.Тип ?? '').includes('Отгр') ? 'upd' : 'nonformal';
      events.push({
        externalEventId: evId,
        externalMessageId: msgId,
        externalEntityId: entityId,
        direction,
        docType,
        status: mapSbisStatus(d.Состояние?.Код, direction),
        fileName: att?.Файл?.Имя,
        docNumber: d.Номер,
        docDate: d.Дата,
        totalAmount: d.Сумма,
        counterpartyInn: d.Контрагент?.СвЮЛ?.ИНН,
        counterpartyKpp: d.Контрагент?.СвЮЛ?.КПП,
        occurredAt: lastEv?.ДатаВремя || new Date().toISOString(),
        raw: d as unknown as Record<string, unknown>,
      });
    }
    return { events, nextCursor };
  }

  async downloadContent(ctx: EdoAuthContext, messageId: string, entityId: string): Promise<{ bytes: Uint8Array; fileName: string }> {
    const doc = await this.rpc<{ Вложение?: Array<{ Идентификатор?: string; Файл?: { Имя?: string; ДвоичныеДанные?: string } }> }>(
      ctx,
      'СБИС.ПрочитатьДокумент',
      { Документ: { Идентификатор: messageId } },
    );
    const att = (doc?.Вложение ?? []).find(a => a.Идентификатор === entityId) ?? doc?.Вложение?.[0];
    const b64 = att?.Файл?.ДвоичныеДанные;
    if (!b64) throw new DomainError(404, 'edo_content_missing', 'SBIS attachment content is empty');
    return {
      bytes: new Uint8Array(Buffer.from(b64, 'base64')),
      fileName: att?.Файл?.Имя || `${entityId}.xml`,
    };
  }

  async sendBuyerTitle(ctx: EdoAuthContext, req: SendBuyerTitleRequest): Promise<void> {
    await this.rpc(ctx, 'СБИС.ВыполнитьДействие', {
      Документ: {
        Идентификатор: req.messageId,
        Этап: [
          {
            Название: 'Утверждение',
            Действие: [{ Название: 'Утвердить' }],
            Вложение: [
              {
                Идентификатор: req.entityId,
                Файл: { ДвоичныеДанные: toBase64(req.title2XmlCp1251) },
                Подпись: [{ Файл: { ДвоичныеДанные: req.signatureBase64 }, ...(req.mchdGuid ? { Доверенность: { Номер: req.mchdGuid } } : {}) }],
              },
            ],
          },
        ],
      },
    });
  }

  async rejectDocument(ctx: EdoAuthContext, req: RejectEdoRequest): Promise<void> {
    await this.rpc(ctx, 'СБИС.ВыполнитьДействие', {
      Документ: {
        Идентификатор: req.messageId,
        Этап: [{ Название: 'Утверждение', Действие: [{ Название: 'Отклонить', Комментарий: req.reason }] }],
      },
    });
  }

  async requestAmendment(ctx: EdoAuthContext, req: AmendmentEdoRequest): Promise<void> {
    await this.rpc(ctx, 'СБИС.ВыполнитьДействие', {
      Документ: {
        Идентификатор: req.messageId,
        Этап: [{ Название: 'Утверждение', Действие: [{ Название: 'ЗапроситьУточнение', Комментарий: req.reason }] }],
      },
    });
  }
}
