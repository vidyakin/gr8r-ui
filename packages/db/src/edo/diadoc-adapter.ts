/* HTTP/JSON адаптер Контур.Диадок (REST API V3/V4/V7, МЧД, УПД 5.03; задача #1527). */
import { DomainError } from '../errors';
import type {
  AmendmentEdoRequest, EdoAdapter, EdoAuthContext, EdoCounterpartyBoxResult, EdoOrgBox, EdoRemoteEvent, EdoSendResult,
  RejectEdoRequest, SendBuyerTitleRequest, SendFormalUpdRequest, SendNonformalRequest,
} from './adapter';
import {
  buildMchdPayload, DIADOC_UPD_503_VERSION, mapDiadocEvents, parseContentDispositionFileName,
  type DiadocBoxEvent, type DiadocEntity,
} from './diadoc-mapper';

export type DiadocFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

const DIADOC_URLS = {
  sandbox: 'https://diadoc-api-test.kontur.ru',
  production: 'https://diadoc-api.kontur.ru',
} as const;

const TOKEN_TTL_MS = 20 * 60 * 60 * 1000; // Токен Диадока живёт 24 часа; обновляем с запасом (20 ч)

interface DiadocOrg {
  OrgId?: string;
  Inn?: string;
  Kpp?: string;
  FullName?: string;
  ShortName?: string;
  FnsParticipantId?: string;
  IsRoaming?: boolean;
  Boxes?: Array<{ BoxId?: string; Title?: string }>;
}

const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

export class DiadocAdapter implements EdoAdapter {
  readonly provider = 'diadoc' as const;

  constructor(private readonly fetchFn: DiadocFetch = fetch) {}

  private baseUrl(ctx: EdoAuthContext): string {
    return DIADOC_URLS[ctx.env];
  }

  private requireDevKey(ctx: EdoAuthContext): string {
    const key = ctx.developerKey?.trim();
    if (!key) throw new DomainError(422, 'edo_diadoc_dev_key_missing', 'EDO_DIADOC_DEV_KEY is not configured');
    return key;
  }

  private authHeader(devKey: string, token?: string | null): string {
    return token
      ? `DiadocAuth ddauth_api_client_id=${devKey}, ddauth_token=${token}`
      : `DiadocAuth ddauth_api_client_id=${devKey}`;
  }

  /** Авторизация по логину и паролю (POST /V3/Authenticate?type=password) */
  private async authenticate(ctx: EdoAuthContext): Promise<string> {
    const devKey = this.requireDevKey(ctx);
    if (!ctx.login || !ctx.password) {
      throw new DomainError(422, 'edo_credentials_missing', 'Diadoc login and password are required');
    }
    const res = await this.fetchFn(`${this.baseUrl(ctx)}/V3/Authenticate?type=password`, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader(devKey),
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
      },
      body: JSON.stringify({ Login: ctx.login, Password: ctx.password }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new DomainError(401, 'edo_auth_failed', `Diadoc auth failed (${res.status}): ${text.slice(0, 200)}`);
    }
    const raw = (await res.text()).trim();
    const token = raw.startsWith('"') && raw.endsWith('"') ? (JSON.parse(raw) as string) : raw;
    if (!token) throw new DomainError(401, 'edo_auth_failed', 'Diadoc returned empty auth token');
    ctx.token = token;
    if (ctx.onTokenRefresh) {
      await ctx.onTokenRefresh(token, new Date(Date.now() + TOKEN_TTL_MS));
    }
    return token;
  }

  /** Выполняет авторизованный запрос к Диадоку; при 401 один раз обновляет токен */
  private async request(ctx: EdoAuthContext, path: string, init: RequestInit = {}): Promise<Response> {
    const devKey = this.requireDevKey(ctx);
    const token = ctx.token || (await this.authenticate(ctx));
    const call = (tok: string) =>
      this.fetchFn(`${this.baseUrl(ctx)}${path}`, {
        ...init,
        headers: {
          Accept: 'application/json',
          ...(init.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
          ...(init.headers ?? {}),
          Authorization: this.authHeader(devKey, tok),
        },
      });

    let res = await call(token);
    if (res.status === 401 && ctx.login && ctx.password) {
      const refreshed = await this.authenticate(ctx);
      res = await call(refreshed);
    }
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new DomainError(res.status === 401 ? 401 : 502, 'edo_diadoc_error', `Diadoc ${path} failed (${res.status}): ${errText.slice(0, 300)}`);
    }
    return res;
  }

  async testConnection(ctx: EdoAuthContext): Promise<{ ok: boolean; boxes: EdoOrgBox[]; error?: string }> {
    try {
      const res = await this.request(ctx, '/GetMyOrganizations?outputFormat=json');
      const data = (await res.json()) as { Organizations?: DiadocOrg[] };
      const boxes: EdoOrgBox[] = [];
      for (const org of data.Organizations ?? []) {
        for (const box of org.Boxes ?? []) {
          if (!box.BoxId) continue;
          boxes.push({
            boxId: box.BoxId,
            fnsParticipantId: org.FnsParticipantId ?? '',
            title: box.Title || org.ShortName || org.FullName || box.BoxId,
            inn: org.Inn ?? '',
            kpp: org.Kpp || undefined,
          });
        }
      }
      return { ok: true, boxes };
    } catch (err) {
      return { ok: false, boxes: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async findCounterpartyBox(ctx: EdoAuthContext, inn: string, kpp?: string): Promise<EdoCounterpartyBoxResult> {
    const qs = new URLSearchParams({ inn: inn.trim(), outputFormat: 'json' });
    if (kpp?.trim()) qs.set('kpp', kpp.trim());
    const res = await this.request(ctx, `/GetOrganizationsByInnKpp?${qs.toString()}`);
    const data = (await res.json()) as { Organizations?: DiadocOrg[] };
    const org = (data.Organizations ?? []).find(o => o.Boxes && o.Boxes.length > 0);
    const boxId = org?.Boxes?.[0]?.BoxId ?? null;
    if (!org || !boxId) {
      return { found: false, boxId: null, fnsParticipantId: null, roamingStatus: 'not_found' };
    }
    return {
      found: true,
      boxId,
      fnsParticipantId: org.FnsParticipantId ?? null,
      roamingStatus: org.IsRoaming ? 'invited' : 'active',
    };
  }

  async sendFormalUpd(ctx: EdoAuthContext, req: SendFormalUpdRequest): Promise<EdoSendResult> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    const poa = buildMchdPayload(req.mchdGuid);
    const res = await this.request(ctx, '/V3/PostMessage', {
      method: 'POST',
      body: JSON.stringify({
        FromBoxId: ctx.boxId,
        ToBoxId: req.toBoxId,
        DocumentAttachments: [
          {
            TypeNamedId: 'UniversalTransferDocument',
            Function: req.updFunction,
            Version: DIADOC_UPD_503_VERSION,
            SignedContent: {
              Content: toBase64(req.xmlCp1251),
              Signature: req.signatureBase64,
              ...(poa ? { PowerOfAttorney: poa } : {}),
            },
            ...(req.comment ? { Comment: req.comment } : {}),
          },
        ],
      }),
    });
    const data = (await res.json()) as { MessageId?: string; Entities?: DiadocEntity[] };
    const entity = (data.Entities ?? []).find(e => e.EntityType === 'Attachment' && e.EntityId);
    if (!data.MessageId || !entity?.EntityId) {
      throw new DomainError(502, 'edo_diadoc_error', 'Diadoc PostMessage did not return MessageId/EntityId');
    }
    return { externalMessageId: data.MessageId, externalEntityId: entity.EntityId, status: 'sent' };
  }

  async sendNonformal(ctx: EdoAuthContext, req: SendNonformalRequest): Promise<EdoSendResult> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    const poa = buildMchdPayload(req.mchdGuid);
    const metadata: Array<{ Key: string; Value: string }> = [{ Key: 'FileName', Value: req.fileName }];
    if (req.docNumber) metadata.push({ Key: 'DocumentNumber', Value: req.docNumber });
    if (req.docDate) metadata.push({ Key: 'DocumentDate', Value: req.docDate });

    const res = await this.request(ctx, '/V3/PostMessage', {
      method: 'POST',
      body: JSON.stringify({
        FromBoxId: ctx.boxId,
        ToBoxId: req.toBoxId,
        DocumentAttachments: [
          {
            TypeNamedId: 'Nonformalized',
            Metadata: metadata,
            SignedContent: {
              Content: toBase64(req.contentBytes),
              Signature: req.signatureBase64,
              ...(poa ? { PowerOfAttorney: poa } : {}),
            },
            ...(req.comment ? { Comment: req.comment } : {}),
          },
        ],
      }),
    });
    const data = (await res.json()) as { MessageId?: string; Entities?: DiadocEntity[] };
    const entity = (data.Entities ?? []).find(e => e.EntityType === 'Attachment' && e.EntityId);
    if (!data.MessageId || !entity?.EntityId) {
      throw new DomainError(502, 'edo_diadoc_error', 'Diadoc PostMessage did not return MessageId/EntityId');
    }
    return { externalMessageId: data.MessageId, externalEntityId: entity.EntityId, status: 'sent' };
  }

  async pollEvents(ctx: EdoAuthContext, cursor: string | null): Promise<{ events: EdoRemoteEvent[]; nextCursor: string | null }> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    const qs = new URLSearchParams({ boxId: ctx.boxId });
    if (cursor) qs.set('afterEventId', cursor);
    const res = await this.request(ctx, `/V7/GetNewEvents?${qs.toString()}`);
    const data = (await res.json()) as { Events?: DiadocBoxEvent[] };
    const rawEvents = data.Events ?? [];
    const nextCursor = rawEvents.length > 0 ? (rawEvents[rawEvents.length - 1]?.EventId ?? cursor) : cursor;
    return { events: mapDiadocEvents(rawEvents, ctx.boxId), nextCursor };
  }

  async downloadContent(ctx: EdoAuthContext, messageId: string, entityId: string): Promise<{ bytes: Uint8Array; fileName: string }> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    const qs = new URLSearchParams({ boxId: ctx.boxId, messageId, entityId });
    const res = await this.request(ctx, `/V4/GetEntityContent?${qs.toString()}`, {
      headers: { Accept: 'application/octet-stream' },
    });
    const bytes = new Uint8Array(await res.arrayBuffer());
    const fileName = parseContentDispositionFileName(res.headers.get('content-disposition'), `${entityId}.bin`);
    return { bytes, fileName };
  }

  async sendBuyerTitle(ctx: EdoAuthContext, req: SendBuyerTitleRequest): Promise<void> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    const poa = buildMchdPayload(req.mchdGuid);
    await this.request(ctx, '/V3/PostMessagePatch', {
      method: 'POST',
      body: JSON.stringify({
        BoxId: ctx.boxId,
        MessageId: req.messageId,
        RecipientTitles: [
          {
            ParentEntityId: req.entityId,
            SignedContent: {
              Content: toBase64(req.title2XmlCp1251),
              Signature: req.signatureBase64,
              ...(poa ? { PowerOfAttorney: poa } : {}),
            },
          },
        ],
      }),
    });
  }

  async rejectDocument(ctx: EdoAuthContext, req: RejectEdoRequest): Promise<void> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    await this.request(ctx, '/V3/PostMessagePatch', {
      method: 'POST',
      body: JSON.stringify({
        BoxId: ctx.boxId,
        MessageId: req.messageId,
        SignatureDenials: [{ ParentEntityId: req.entityId, Comment: req.reason }],
      }),
    });
  }

  async requestAmendment(ctx: EdoAuthContext, req: AmendmentEdoRequest): Promise<void> {
    if (!ctx.boxId) throw new DomainError(422, 'edo_box_missing', 'Organization Diadoc boxId is not configured');
    await this.request(ctx, '/V3/PostMessagePatch', {
      method: 'POST',
      body: JSON.stringify({
        BoxId: ctx.boxId,
        MessageId: req.messageId,
        XmlAmendmentRequests: [
          {
            ParentEntityId: req.entityId,
            Comment: req.reason,
            ...(req.signatureBase64 ? { Signature: req.signatureBase64 } : {}),
          },
        ],
      }),
    });
  }
}
