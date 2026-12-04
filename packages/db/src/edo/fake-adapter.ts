/* Детерминированный адаптер ЭДО для демо-стенда и автотестов без сетевых вызовов (задача #1526). */
import { createHash } from 'node:crypto';
import type {
  AmendmentEdoRequest, EdoAdapter, EdoAuthContext, EdoCounterpartyBoxResult, EdoRemoteEvent, EdoSendResult,
  RejectEdoRequest, SendBuyerTitleRequest, SendFormalUpdRequest, SendNonformalRequest,
} from './adapter';

const shortHash = (input: string) => createHash('sha256').update(input).digest('hex').slice(0, 12);

export class FakeEdoAdapter implements EdoAdapter {
  readonly provider = 'fake' as const;

  async testConnection(ctx: EdoAuthContext) {
    const hash = shortHash(ctx.connectionId);
    const boxId = ctx.boxId || `fake-box-${hash}`;
    const fnsParticipantId = ctx.fnsParticipantId || `2BM-FAKE-${hash.slice(0, 8).toUpperCase()}`;
    return {
      ok: true,
      boxes: [{ boxId, fnsParticipantId, title: 'Тестовый ящик ЭДО (песочница)', inn: '7707083893', kpp: '773601001' }],
    };
  }

  async findCounterpartyBox(_ctx: EdoAuthContext, inn: string, kpp?: string): Promise<EdoCounterpartyBoxResult> {
    const cleanInn = inn.replace(/\D/g, '');
    if (!cleanInn || cleanInn.startsWith('000')) {
      return { found: false, boxId: null, fnsParticipantId: null, roamingStatus: 'not_found' };
    }
    const key = `${cleanInn}:${(kpp ?? '').replace(/\D/g, '')}`;
    const h = shortHash(key);
    return {
      found: true,
      boxId: `fake-cp-${h}`,
      fnsParticipantId: `2BM-${cleanInn.slice(0, 10)}-${h.slice(0, 6).toUpperCase()}`,
      roamingStatus: 'active',
    };
  }

  async sendFormalUpd(_ctx: EdoAuthContext, req: SendFormalUpdRequest): Promise<EdoSendResult> {
    const h = shortHash(`${req.toBoxId}:${req.fileName}:${req.xmlCp1251.byteLength}`);
    return {
      externalMessageId: `fake-msg-${h}`,
      externalEntityId: `fake-ent-${h}`,
      status: 'sent',
    };
  }

  async sendNonformal(_ctx: EdoAuthContext, req: SendNonformalRequest): Promise<EdoSendResult> {
    const h = shortHash(`${req.toBoxId}:${req.fileName}:${req.contentBytes.byteLength}`);
    return {
      externalMessageId: `fake-msg-${h}`,
      externalEntityId: `fake-ent-${h}`,
      status: 'sent',
    };
  }

  async pollEvents(_ctx: EdoAuthContext, cursor: string | null): Promise<{ events: EdoRemoteEvent[]; nextCursor: string | null }> {
    return { events: [], nextCursor: cursor ?? 'fake-cursor-0' };
  }

  async downloadContent(_ctx: EdoAuthContext, _messageId: string, entityId: string): Promise<{ bytes: Uint8Array; fileName: string }> {
    const body = `<Файл ВерсФорм="5.03" ИдФайл="FAKE_${entityId}"/>`;
    return { bytes: new TextEncoder().encode(body), fileName: `FAKE_${entityId}.xml` };
  }

  async sendBuyerTitle(_ctx: EdoAuthContext, _req: SendBuyerTitleRequest): Promise<void> {
    // В песочнице подписание 2-го титула всегда успешно
  }

  async rejectDocument(_ctx: EdoAuthContext, _req: RejectEdoRequest): Promise<void> {
    // В песочнице отказ всегда успешен
  }

  async requestAmendment(_ctx: EdoAuthContext, _req: AmendmentEdoRequest): Promise<void> {
    // В песочнице запрос уточнения всегда успешен
  }
}

const adapters = new Map<string, EdoAdapter>([['fake', new FakeEdoAdapter()]]);
let overrideAdapter: EdoAdapter | null = null;

/** Регистрация реального адаптера оператора (Диадок, СБИС, ЭДО Лайт) */
export function registerEdoAdapter(adapter: EdoAdapter): void {
  adapters.set(adapter.provider, adapter);
}

/** Подмена адаптера в юнит-тестах (null — вернуть стандартный реестр) */
export function setEdoAdapterOverride(adapter: EdoAdapter | null): void {
  overrideAdapter = adapter;
}

/** Возвращает адаптер провайдера; при EDO_SANDBOX_FAKE=1 в env sandbox-подключения идут через FakeEdoAdapter */
export function resolveEdoAdapter(provider: string, env: 'sandbox' | 'production', procEnv = process.env): EdoAdapter | null {
  if (overrideAdapter) return overrideAdapter;
  if (provider === 'fake' || (env === 'sandbox' && procEnv.EDO_SANDBOX_FAKE === '1')) {
    return adapters.get('fake') ?? null;
  }
  return adapters.get(provider) ?? null;
}
