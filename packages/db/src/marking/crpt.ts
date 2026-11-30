/* Адаптеры True API и СУЗ-Облако. В тестовом адаптере все ответы локальные. */
import { createHash } from 'node:crypto';
import { ContentInfo, EncapsulatedContent, id_data, id_signedData, SignedData } from '@peculiar/asn1-cms';
import { AsnParser, AsnSerializer, OctetString } from '@peculiar/asn1-schema';
import { parseMarkingCode, type MarkingEnv, type MarkingGroup } from '@erp/shared';

export interface CrptConnection {
  env: MarkingEnv;
  inn: string;
  omsId?: string | null;
  omsConnection?: string | null;
  omsToken?: string | null;
  apiKey?: string | null;
}

export interface CrptChallenge {
  id: string;
  dataBase64: string;
}

export interface CrptToken {
  token: string;
  expiresIn: number;
}

export interface CrptClient {
  readonly simulated?: boolean;
  createAuthChallenge(connection: CrptConnection, nonce: string): Promise<CrptChallenge>;
  verifyAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken>;
  ping(connection: CrptConnection): Promise<void>;
  cisesInfo(connection: CrptConnection, group: MarkingGroup, codes: string[], token?: string): Promise<unknown[]>;
}

const URLS = {
  sandbox: { true: 'https://markirovka.sandbox.crptech.ru', oms: 'https://suz.sandbox.crptech.ru' },
  prod: { true: 'https://markirovka.crpt.ru', oms: 'https://suzgrid.crpt.ru' },
};
const TOKEN_TTL = 10 * 60 * 60;

// True API требует присоединённый CMS. Подпись браузера сохраняется, в CMS добавляется исходная строка.
function attachCmsContent(signature: string, dataBase64: string): string {
  const info = AsnParser.parse(Buffer.from(signature, 'base64'), ContentInfo);
  if (info.contentType !== id_signedData) throw new Error('Expected signed CMS data');
  const signed = AsnParser.parse(info.content, SignedData);
  if (signed.encapContentInfo.eContentType !== id_data || signed.encapContentInfo.eContent || !signed.signerInfos.length) {
    throw new Error('Expected a detached CMS signature');
  }
  signed.encapContentInfo.eContent = new EncapsulatedContent({ single: new OctetString(Buffer.from(dataBase64, 'base64')) });
  info.content = AsnSerializer.serialize(signed);
  return Buffer.from(AsnSerializer.serialize(info)).toString('base64');
}

export class HttpCrptClient implements CrptClient {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request(url: string, init?: RequestInit): Promise<Response> {
    const res = await this.fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`CRPT HTTP ${res.status}`);
    return res;
  }

  async createAuthChallenge(connection: CrptConnection): Promise<CrptChallenge> {
    const res = await this.request(`${URLS[connection.env].true}/api/v3/true-api/auth/key`);
    const { uuid, data } = await res.json() as { uuid?: string; data?: string };
    if (typeof uuid !== 'string' || !uuid || typeof data !== 'string' || !data) throw new Error('Invalid CRPT challenge');
    return { id: uuid, dataBase64: Buffer.from(data, 'utf8').toString('base64') };
  }

  async verifyAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken> {
    const res = await this.request(`${URLS[connection.env].true}/api/v3/true-api/auth/simpleSignIn`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uuid: challenge.id, data: attachCmsContent(signature, challenge.dataBase64), inn: connection.inn, unitedToken: true }),
    });
    const { uuidToken, token, expireDate } = await res.json() as { uuidToken?: string; token?: string; expireDate?: string };
    const value = uuidToken || token;
    const expiresIn = expireDate ? Math.min(TOKEN_TTL, Math.floor((Date.parse(expireDate) - Date.now()) / 1000)) : TOKEN_TTL;
    if (typeof value !== 'string' || !value || !Number.isFinite(expiresIn) || expiresIn <= 0) throw new Error('Invalid CRPT token response');
    return { token: value, expiresIn };
  }

  async ping(connection: CrptConnection): Promise<void> {
    if (!connection.omsId || !connection.omsToken) throw new Error('Missing OMS credentials');
    const query = new URLSearchParams({ omsId: connection.omsId });
    await this.request(`${URLS[connection.env].oms}/api/v3/ping?${query}`, {
      headers: { clientToken: connection.omsToken },
    });
  }

  async cisesInfo(connection: CrptConnection, group: MarkingGroup, codes: string[], token?: string): Promise<unknown[]> {
    const query = new URLSearchParams({ pg: group === 'cosmetics' ? 'chemistry' : group });
    const res = await this.request(`${URLS[connection.env].true}/api/v3/true-api/cises/info?${query}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : connection.apiKey ? { 'X-Api-Key': connection.apiKey } : {}),
      },
      body: JSON.stringify(codes),
    });
    const data = await res.json() as unknown;
    if (!Array.isArray(data)) throw new Error('Invalid CRPT code response');
    return data;
  }
}

export class FakeCrptClient implements CrptClient {
  readonly simulated = true;

  async createAuthChallenge({ env, inn }: CrptConnection, nonce: string): Promise<CrptChallenge> {
    if (env !== 'sandbox') throw new Error('Fake CRPT requires sandbox');
    const id = createHash('sha256').update(`${inn}:${nonce}`).digest('hex');
    return { id, dataBase64: Buffer.from(`fake-crpt:${id}`).toString('base64') };
  }

  async verifyAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken> {
    if (connection.env !== 'sandbox' || signature !== challenge.dataBase64) throw new Error('Invalid fake signature');
    const hash = createHash('sha256').update(challenge.id).digest('hex');
    return { token: `fake-crpt.${hash}`, expiresIn: TOKEN_TTL };
  }

  async ping({ env }: CrptConnection): Promise<void> {
    if (env !== 'sandbox') throw new Error('Fake CRPT requires sandbox');
  }

  async cisesInfo(connection: CrptConnection, group: MarkingGroup, codes: string[], token?: string): Promise<unknown[]> {
    await this.ping(connection);
    // Ночью подписи нет: постоянный токен из ЛК (X-Api-Key) заменяет токен True API, полученный подписью
    if (!token?.startsWith('fake-crpt.') && !connection.apiKey) throw new Error('Invalid fake token');
    return codes.map(cis => ({ cisInfo: fakeCisInfo(cis, group, connection.inn) }));
  }
}

const httpClient = new HttpCrptClient();
const fakeClient = new FakeCrptClient();
let override: CrptClient | undefined;

export function setCrptClient(client?: CrptClient) {
  override = client;
}

export function getCrptClient(env: MarkingEnv): CrptClient {
  if (env === 'prod') return httpClient;
  return override ?? (process.env.CRPT_SANDBOX_FAKE === '1' ? fakeClient : httpClient);
}

/* ---------------- разбор ответа `cises/info` ---------------- */

/** Состояние кода по данным ГИС МТ, приведённое к нашим статусам реестра */
export interface CrptCisState {
  state: 'in_circulation' | 'transferred' | 'retired';
  ownerInn: string | null;
  /** Когда сменился владелец; null — ЧЗ не отдал дату, тогда фиксируем время наблюдения */
  ownerChangedAt: Date | null;
  retiredAt: Date | null;
  retireReason: string | null;
}

/** Статусы ЧЗ, означающие выбытие кода из оборота (продажа в рознице, списание, экспорт, утилизация) */
const RETIRED_CRPT_STATUSES = new Set(['RETIRED', 'WRITTEN_OFF', 'DISPOSED', 'UTILISED', 'UTILIZED', 'WITHDRAWN', 'EXPORTED']);

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function asDate(value: unknown): Date | null {
  const raw = asString(value);
  if (!raw) return null;
  const time = Date.parse(raw);
  return Number.isFinite(time) ? new Date(time) : null;
}

/** Поля `cisInfo`, из которых берём состояние: реальный ответ True API и тестовый адаптер дают одни и те же имена. */
function cisInfoOf(row: unknown): Record<string, unknown> | null {
  const info = (row as { cisInfo?: unknown } | null)?.cisInfo;
  return info && typeof info === 'object' ? (info as Record<string, unknown>) : null;
}

/**
 * Состояние кода из ответа `cises/info`. Перенос определяем по ИНН владельца: ЧЗ не отдаёт событие передачи,
 * он просто меняет владельца (docs/plans/2026-11-07-marking.md, п. 11). Выбытие — по статусу ЧЗ или дате выбытия.
 * null — в ответе нет сведений о коде (ошибка по коду): вызывающий оставляет статус и фиксирует ошибку сверки.
 */
export function parseCisState(row: unknown, ownInn: string): CrptCisState | null {
  const info = cisInfoOf(row);
  if (!info) return null;
  if (asString(info.errorCode)) return null;
  const ownerInn = asString(info.ownerInn);
  const retiredAt = asDate(info.retirementDate) ?? asDate(info.retireDate) ?? asDate(info.utilisationDate);
  const rawStatus = asString(info.status)?.toUpperCase() ?? '';
  const retired = RETIRED_CRPT_STATUSES.has(rawStatus) || retiredAt !== null;
  if (retired) {
    return {
      state: 'retired',
      ownerInn,
      ownerChangedAt: null,
      retiredAt: retiredAt ?? new Date(),
      retireReason: asString(info.retireReason) ?? asString(info.retirementReason) ?? asString(info.statusName) ?? (rawStatus || null),
    };
  }
  if (ownerInn && ownInn && ownerInn !== ownInn) {
    return {
      state: 'transferred',
      ownerInn,
      ownerChangedAt: asDate(info.ownerChangedDate) ?? asDate(info.ownerChangedAt),
      retiredAt: null,
      retireReason: null,
    };
  }
  return { state: 'in_circulation', ownerInn, ownerChangedAt: null, retiredAt: null, retireReason: null };
}

/* ---------------- предсказуемый тестовый адаптер ---------------- */

/** ИНН «покупателя», которому FakeCrpt передаёт коды: смена владельца видна ночной синхронизацией */
export const FAKE_CRPT_BUYER_INN = '7701234567';

/**
 * Ответ FakeCrpt по одному коду. Правила явные и повторяемые, чтобы тесты и демо видели одинаковый результат:
 * 1) серийный номер начинается с KEEP — код остаётся в обороте (нужно тестам для «неизменных» кодов);
 * 2) серийный номер начинается с TRANSFER — код передан покупателю;
 * 3) серийный номер начинается с RETIRE — код выбыл (продан в рознице);
 * 4) иначе — по первому байту SHA-256 кода: 10% передано, 10% выбыло, остальные в обороте.
 * Детерминированность важна: повторный проход по тем же кодам даёт тот же статус и не плодит события.
 */
export function fakeCisInfo(cis: string, group: MarkingGroup, ownInn: string): Record<string, unknown> {
  const serial = parseMarkingCode(cis)?.serial ?? cis;
  const bucket = createHash('sha256').update(cis).digest()[0]! % 10;
  const keep = /^KEEP/i.test(serial);
  const transfer = !keep && (/^TRANSFER/i.test(serial) || bucket === 0);
  const retire = !keep && !transfer && (/^RETIRE/i.test(serial) || bucket === 1);
  const base = {
    cis,
    gtin: parseMarkingCode(cis)?.gtin ?? '',
    productGroup: group,
    productGroupId: group === 'milk' ? 11 : 12,
    productName: 'Fake marked product',
    brand: 'Fake brand',
    ownerInn: transfer ? FAKE_CRPT_BUYER_INN : ownInn,
    ownerName: transfer ? 'Fake buyer' : 'Fake owner',
    emissionDate: '2026-11-01T00:00:00.000Z',
  };
  if (retire) {
    return { ...base, status: 'RETIRED', statusName: 'Выбыл', retirementDate: '2026-11-20T12:00:00.000Z', retireReason: 'PRODUCT_SOLD' };
  }
  if (transfer) return { ...base, status: 'APPLIED', statusName: 'Введён в оборот', ownerChangedDate: '2026-11-15T10:00:00.000Z' };
  return { ...base, status: 'APPLIED', statusName: 'Введён в оборот' };
}
