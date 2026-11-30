/* Адаптеры True API и СУЗ-Облако. В тестовом адаптере все ответы локальные. */
import { createHash } from 'node:crypto';
import { ContentInfo, EncapsulatedContent, id_data, id_signedData, SignedData } from '@peculiar/asn1-cms';
import { AsnParser, AsnSerializer, OctetString } from '@peculiar/asn1-schema';
import { isValidGtin, type MarkingEnv, type MarkingGroup, type MarkingSerialMethod } from '@erp/shared';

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

/** Заказ кодов в СУЗ: товар, количество и способ серийного номера. Названия полей — как в СУЗ-Облаке. */
export interface CrptEmissionOrder {
  gtin: string;
  quantity: number;
  serialMethod: MarkingSerialMethod;
  /** ИНН участника: СУЗ сверяет заказ с подключением */
  inn: string;
}

/** Состояние заказа в СУЗ. Коды забираются только после `done`; `failed` — СУЗ отказал (текст в error). */
export interface CrptOrderState {
  status: 'processing' | 'done' | 'failed';
  /** Состояние буфера выдачи, как его называет СУЗ (для журнала и подсказок) */
  bufferStatus?: string;
  /** Сколько кодов готово (если СУЗ сообщает) */
  codesCount?: number;
  error?: string;
}

export interface CrptClient {
  readonly simulated?: boolean;
  createAuthChallenge(connection: CrptConnection, nonce: string): Promise<CrptChallenge>;
  verifyAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken>;
  ping(connection: CrptConnection): Promise<void>;
  cisesInfo(connection: CrptConnection, group: MarkingGroup, codes: string[], token?: string): Promise<unknown[]>;
  /** Создать заказ кодов (списывается с лицевого счёта участника) */
  createEmissionOrder(connection: CrptConnection, order: CrptEmissionOrder, nonce: string): Promise<{ orderId: string; bufferStatus?: string }>;
  getOrderStatus(connection: CrptConnection, orderId: string): Promise<CrptOrderState>;
  /** Забрать блок кодов заказа: from — смещение, count — размер блока */
  fetchOrderCodes(connection: CrptConnection, orderId: string, block: { from: number; count: number }): Promise<string[]>;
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

  /** Заголовки СУЗ: заказ создаётся и читается с клиентским токеном подключения */
  private oms(connection: CrptConnection, path: string): { url: string; headers: Record<string, string> } {
    if (!connection.omsId || !connection.omsToken) throw new Error('Missing OMS credentials');
    return { url: `${URLS[connection.env].oms}/api/v3${path}`, headers: { clientToken: connection.omsToken } };
  }

  /** Заказ кодов. Способ серийного номера OPERATOR — серийники генерирует ЦРПТ (план, п. 7).
      Точные имена полей и путь сверяются в песочнице (шаг 0 плана) — здесь они по открытым SDK. */
  async createEmissionOrder(connection: CrptConnection, order: CrptEmissionOrder): Promise<{ orderId: string; bufferStatus?: string }> {
    const { url, headers } = this.oms(connection, '/order');
    const res = await this.request(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ gtin: order.gtin, quantity: order.quantity, serialNumberType: order.serialMethod.toUpperCase(), inn: order.inn }),
    });
    const data = await res.json() as { orderId?: unknown; bufferStatus?: unknown };
    if (typeof data.orderId !== 'string' || !data.orderId) throw new Error('Invalid CRPT order response');
    return { orderId: data.orderId, bufferStatus: typeof data.bufferStatus === 'string' ? data.bufferStatus : undefined };
  }

  /** Состояние заказа по статусу буфера выдачи: закрыт — коды готовы, отказ и ошибка — заказ не выдан */
  async getOrderStatus(connection: CrptConnection, orderId: string): Promise<CrptOrderState> {
    const { url, headers } = this.oms(connection, `/order/${encodeURIComponent(orderId)}`);
    const data = await this.request(url, { headers }).then(res => res.json()) as { bufferStatus?: unknown; codesCount?: unknown; errorMessage?: unknown };
    const bufferStatus = typeof data.bufferStatus === 'string' ? data.bufferStatus : undefined;
    const status = !bufferStatus ? 'processing' : /CLOSED|DONE|PROCESSED/.test(bufferStatus) ? 'done'
      : /DECLINED|ERROR|CANCELLED/.test(bufferStatus) ? 'failed' : 'processing';
    return {
      status,
      bufferStatus,
      codesCount: typeof data.codesCount === 'number' && Number.isFinite(data.codesCount) ? data.codesCount : undefined,
      error: typeof data.errorMessage === 'string' && data.errorMessage ? data.errorMessage.slice(0, 500) : undefined,
    };
  }

  /** Блок кодов заказа. СУЗ отдаёт коды страницами: start — смещение, count — размер блока */
  async fetchOrderCodes(connection: CrptConnection, orderId: string, block: { from: number; count: number }): Promise<string[]> {
    const query = new URLSearchParams({ start: String(block.from), count: String(block.count) });
    const { url, headers } = this.oms(connection, `/order/${encodeURIComponent(orderId)}/codes?${query}`);
    const data = await this.request(url, { headers }).then(res => res.json()) as { codes?: unknown };
    if (!Array.isArray(data.codes)) throw new Error('Invalid CRPT codes response');
    return data.codes.flatMap(item => {
      const code = typeof item === 'string' ? item : (item as { cis?: unknown } | null)?.cis;
      return typeof code === 'string' && code ? [code] : [];
    });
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
    if (!token?.startsWith('fake-crpt.')) throw new Error('Invalid fake token');
    return codes.map(cis => ({ cisInfo: { cis, productGroup: group } }));
  }

  /** Подключение СУЗ проверяется так же, как в ping: песочница без доступов не работает */
  private async oms(connection: CrptConnection): Promise<void> {
    await this.ping(connection);
    if (!connection.omsId || !connection.omsToken) throw new Error('Missing OMS credentials');
  }

  /** Заказ кодов. Идентификатор несёт количество и GTIN: повторный опрос в другом процессе (API без воркера,
      перезапуск) не теряет заказ, а коды тогда детерминированы — тот же заказ даёт тот же набор. */
  async createEmissionOrder(connection: CrptConnection, order: CrptEmissionOrder, nonce: string): Promise<{ orderId: string; bufferStatus?: string }> {
    await this.oms(connection);
    if (!isValidGtin(order.gtin)) throw new Error('Invalid GTIN');
    if (!Number.isInteger(order.quantity) || order.quantity < 1) throw new Error('Invalid order quantity');
    if (order.serialMethod !== 'operator') throw new Error('Unsupported serial number method');
    const hash = createHash('sha256').update(`${connection.inn}:${order.gtin}:${order.quantity}:${nonce}`).digest('hex').slice(0, 24);
    return { orderId: `fake-${order.gtin}-${order.quantity.toString(36)}-${hash}`, bufferStatus: 'FAKE_ACCEPTED' };
  }

  async getOrderStatus(connection: CrptConnection, orderId: string): Promise<CrptOrderState> {
    await this.oms(connection);
    this.parseOrderId(orderId);
    return { status: 'done', bufferStatus: 'FAKE_CLOSED' };
  }

  async fetchOrderCodes(connection: CrptConnection, orderId: string, block: { from: number; count: number }): Promise<string[]> {
    await this.oms(connection);
    const { gtin, quantity } = this.parseOrderId(orderId);
    const from = Math.max(0, block.from);
    const count = Math.min(Math.max(0, block.count), 1_000);
    const end = Math.min(quantity, from + count);
    const codes: string[] = [];
    for (let index = from; index < end; index++) codes.push(fakeCode(orderId, gtin, index));
    return codes;
  }

  private parseOrderId(orderId: string): { gtin: string; quantity: number } {
    const match = /^fake-(\d{14})-([0-9a-z]{1,6})-([0-9a-f]{24})$/.exec(orderId);
    if (!match) throw new Error('Invalid fake order id');
    const quantity = Number.parseInt(match[2]!, 36);
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error('Invalid fake order id');
    return { gtin: match[1]!, quantity };
  }
}

/** Полный код GS1 DataMatrix тестового СУЗ: 01+GTIN, 21+серийный номер, 91 и 92 — криптохвост.
    Детерминирован по заказу и индексу: повторная выдача того же блока даёт те же коды (идемпотентность). */
function fakeCode(orderId: string, gtin: string, index: number): string {
  const hash = createHash('sha256').update(`${orderId}:${index}`).digest();
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let serial = '';
  for (let i = 0; i < 12; i++) serial += alphabet[hash[i]! % alphabet.length];
  const crypto1 = createHash('sha256').update(`91:${orderId}:${index}`).digest('base64url').slice(0, 44);
  const crypto2 = createHash('sha256').update(`92:${orderId}:${index}`).digest('base64url').slice(0, 44);
  return [`01${gtin}21${serial}`, `91${crypto1}`, `92${crypto2}`].join('\x1d');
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
