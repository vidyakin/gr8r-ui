/* REST API адаптер «ЭДО Лайт» (ЦРПТ / Честный ЗНАК; задача #1531).
   Ограничения ЦРПТ: до 1000 исходящих документов в календарный год через API на один ИНН;
   неформализованные документы наружу через API не отправляются. */
import type { EdoDocumentStatus } from '@erp/shared';
import { DomainError } from '../errors';
import type {
  AmendmentEdoRequest, EdoAdapter, EdoAuthContext, EdoCounterpartyBoxResult, EdoOrgBox, EdoRemoteEvent, EdoSendResult,
  RejectEdoRequest, SendBuyerTitleRequest, SendFormalUpdRequest, SendNonformalRequest,
} from './adapter';

export type EdoLiteFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export const EDO_LITE_ANNUAL_API_LIMIT = 1000;

const EDO_LITE_URLS = {
  sandbox: 'https://edo.sandbox.crptech.ru',
  production: 'https://edo.crpt.ru',
} as const;

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

export function mapEdoLiteStatus(raw: string | undefined, direction: 'out' | 'in'): EdoDocumentStatus {
  const s = (raw ?? '').toUpperCase();
  if (s === 'ACCEPTED' || s === 'SIGNED' || s === 'COMPLETED') return 'signed';
  if (s === 'REJECTED' || s === 'DECLINED') return 'rejected';
  if (s === 'CLARIFICATION_REQUESTED' || s === 'AMENDMENT_REQUESTED') return 'amendment_requested';
  if (s === 'ANNULLED' || s === 'REVOKED') return 'revoked';
  if (s === 'DELIVERED' || s === 'WAIT_ACCEPTANCE') return direction === 'in' ? 'awaiting_sign' : 'delivered';
  return direction === 'in' ? 'awaiting_sign' : 'sent';
}

export class EdoLiteAdapter implements EdoAdapter {
  readonly provider = 'edo_lite' as const;

  constructor(private readonly fetchFn: EdoLiteFetch = fetch) {}

  private requireBearer(ctx: EdoAuthContext): string {
    const token = ctx.token?.trim() || ctx.apiKey?.trim();
    if (!token) {
      throw new DomainError(422, 'edo_credentials_missing', 'EDO Lite requires a CRPT True API bearer token');
    }
    return token;
  }

  private async request(ctx: EdoAuthContext, path: string, init: RequestInit = {}): Promise<Response> {
    const bearer = this.requireBearer(ctx);
    const res = await this.fetchFn(`${EDO_LITE_URLS[ctx.env]}${path}`, {
      ...init,
      headers: {
        Accept: 'application/json',
        ...(init.body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
        ...(init.headers ?? {}),
        Authorization: `Bearer ${bearer}`,
      },
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new DomainError(res.status === 401 ? 401 : 502, 'edo_lite_error', `EDO Lite ${path} (${res.status}): ${errText.slice(0, 250)}`);
    }
    return res;
  }

  async testConnection(ctx: EdoAuthContext): Promise<{ ok: boolean; boxes: EdoOrgBox[]; error?: string }> {
    try {
      const res = await this.request(ctx, '/api/v1/profile/info');
      const data = (await res.json()) as { edo_id?: string; inn?: string; kpp?: string; name?: string };
      const boxId = data.edo_id || ctx.boxId || '';
      const boxes: EdoOrgBox[] = boxId
        ? [{ boxId, fnsParticipantId: boxId, title: data.name || 'ЭДО Лайт', inn: data.inn || '', kpp: data.kpp || undefined }]
        : [];
      return { ok: true, boxes };
    } catch (err) {
      return { ok: false, boxes: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  async findCounterpartyBox(ctx: EdoAuthContext, inn: string, kpp?: string): Promise<EdoCounterpartyBoxResult> {
    const qs = new URLSearchParams({ inn: inn.trim() });
    if (kpp?.trim()) qs.set('kpp', kpp.trim());
    const res = await this.request(ctx, `/api/v1/roaming/counterparties?${qs.toString()}`);
    const data = (await res.json()) as { items?: Array<{ edo_id?: string; status?: string }> };
    const hit = data.items?.[0];
    if (!hit?.edo_id) {
      return { found: false, boxId: null, fnsParticipantId: null, roamingStatus: 'not_found' };
    }
    return {
      found: true,
      boxId: hit.edo_id,
      fnsParticipantId: hit.edo_id,
      roamingStatus: hit.status === 'INVITED' ? 'invited' : 'active',
    };
  }

  async sendFormalUpd(ctx: EdoAuthContext, req: SendFormalUpdRequest): Promise<EdoSendResult> {
    const createdRes = await this.request(ctx, '/api/v1/outgoing-documents', {
      method: 'POST',
      body: JSON.stringify({
        type: 'UPD',
        recipient_edo_id: req.toBoxId,
        file_name: req.fileName,
        content: toBase64(req.xmlCp1251),
      }),
    });
    const created = (await createdRes.json()) as { id?: string };
    if (!created.id) throw new DomainError(502, 'edo_lite_error', 'EDO Lite did not return outgoing document id');

    await this.request(ctx, `/api/v1/outgoing-documents/${encodeURIComponent(created.id)}/signature`, {
      method: 'POST',
      body: JSON.stringify({
        signature: req.signatureBase64,
        ...(req.mchdGuid ? { poa_id: req.mchdGuid } : {}),
      }),
    });
    return { externalMessageId: created.id, externalEntityId: created.id, status: 'sent' };
  }

  async sendNonformal(_ctx: EdoAuthContext, _req: SendNonformalRequest): Promise<EdoSendResult> {
    throw new DomainError(422, 'edo_lite_nonformal_unsupported', 'EDO Lite (CRPT) supports only formal UPD/UKD documents via API');
  }

  async pollEvents(ctx: EdoAuthContext, cursor: string | null): Promise<{ events: EdoRemoteEvent[]; nextCursor: string | null }> {
    const nowUnix = Math.floor(Date.now() / 1000);
    const qs = new URLSearchParams({ limit: '100' });
    if (cursor) qs.set('updated_from', cursor);

    const [inRes, outRes] = await Promise.all([
      this.request(ctx, `/api/v1/incoming-documents?${qs.toString()}`),
      this.request(ctx, `/api/v1/outgoing-documents?${qs.toString()}`),
    ]);
    const inData = (await inRes.json()) as { items?: Array<Record<string, unknown>> };
    const outData = (await outRes.json()) as { items?: Array<Record<string, unknown>> };

    const mapItems = (items: Array<Record<string, unknown>>, direction: 'in' | 'out'): EdoRemoteEvent[] =>
      items
        .filter(i => typeof i.id === 'string' && i.id)
        .map(i => ({
          externalEventId: `${String(i.id)}:${String(i.status ?? '')}:${String(i.updated_at ?? nowUnix)}`,
          externalMessageId: String(i.id),
          externalEntityId: String(i.id),
          direction,
          docType: 'upd' as const,
          status: mapEdoLiteStatus(typeof i.status === 'string' ? i.status : undefined, direction),
          fileName: typeof i.file_name === 'string' ? i.file_name : undefined,
          docNumber: typeof i.number === 'string' ? i.number : undefined,
          docDate: typeof i.date === 'string' ? i.date : undefined,
          totalAmount: typeof i.total_price === 'string' || typeof i.total_price === 'number' ? String(i.total_price) : undefined,
          counterpartyInn: typeof i.sender_inn === 'string' ? i.sender_inn : undefined,
          occurredAt: new Date(nowUnix * 1000).toISOString(),
          raw: i,
        }));

    const events = [...mapItems(inData.items ?? [], 'in'), ...mapItems(outData.items ?? [], 'out')];
    return { events, nextCursor: String(nowUnix) };
  }

  async downloadContent(ctx: EdoAuthContext, _messageId: string, entityId: string): Promise<{ bytes: Uint8Array; fileName: string }> {
    const res = await this.request(ctx, `/api/v1/incoming-documents/${encodeURIComponent(entityId)}/content`, {
      headers: { Accept: 'application/octet-stream' },
    });
    return { bytes: new Uint8Array(await res.arrayBuffer()), fileName: `${entityId}.xml` };
  }

  async sendBuyerTitle(ctx: EdoAuthContext, req: SendBuyerTitleRequest): Promise<void> {
    await this.request(ctx, `/api/v1/incoming-documents/${encodeURIComponent(req.entityId)}/title`, {
      method: 'POST',
      body: JSON.stringify({
        content: toBase64(req.title2XmlCp1251),
        signature: req.signatureBase64,
        ...(req.mchdGuid ? { poa_id: req.mchdGuid } : {}),
      }),
    });
  }

  async rejectDocument(ctx: EdoAuthContext, req: RejectEdoRequest): Promise<void> {
    await this.request(ctx, `/api/v1/incoming-documents/${encodeURIComponent(req.entityId)}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason: req.reason, ...(req.signatureBase64 ? { signature: req.signatureBase64 } : {}) }),
    });
  }

  async requestAmendment(ctx: EdoAuthContext, req: AmendmentEdoRequest): Promise<void> {
    await this.request(ctx, `/api/v1/incoming-documents/${encodeURIComponent(req.entityId)}/amendment`, {
      method: 'POST',
      body: JSON.stringify({ reason: req.reason, ...(req.signatureBase64 ? { signature: req.signatureBase64 } : {}) }),
    });
  }
}
