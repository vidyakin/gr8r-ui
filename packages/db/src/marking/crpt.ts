/* Адаптеры True API и СУЗ-Облако. В тестовом адаптере все ответы локальные. */
import { createHash } from 'node:crypto';
import { ContentInfo, EncapsulatedContent, id_data, id_signedData, SignedData } from '@peculiar/asn1-cms';
import { AsnParser, AsnSerializer, OctetString } from '@peculiar/asn1-schema';
import { isValidGtin, MARKING_GROUPS, parseMarkingCode, type MarkingDocumentType, type MarkingEnv, type MarkingGroup, type MarkingKind, type MarkingRetireReason, type MarkingSerialMethod } from '@erp/shared';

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

/** Заказ кодов в СУЗ 3.0: товар, группа, количество, способ серийного номера и подписанное тело заказа. */
export interface CrptEmissionOrder {
  gtin: string;
  quantity: number;
  serialMethod: MarkingSerialMethod;
  /** ИНН участника: СУЗ сверяет заказ с подключением */
  inn: string;
  markingGroup?: MarkingGroup;
  markingKind?: MarkingKind;
  contactPerson?: string | null;
  /** Точная JSON-строка тела заказа, подписанная в браузере (чтобы X-Signature совпала побайтно) */
  body?: string;
  /** Откреплённая подпись CAdES-BES в base64 для заголовка X-Signature */
  signature?: string;
}

/** Каноническое JSON-тело заказа кодов маркировки для POST /api/v3/order в СУЗ 3.0. */
export function buildEmissionOrderBody(
  order: Pick<CrptEmissionOrder, 'gtin' | 'quantity' | 'serialMethod' | 'markingGroup' | 'markingKind' | 'contactPerson'>,
): string {
  const group = MARKING_GROUPS[order.markingGroup ?? 'cosmetics'];
  const payload = {
    productGroup: group.crptPg,
    attributes: {
      ...(order.contactPerson?.trim() ? { contactPerson: order.contactPerson.trim() } : {}),
      releaseMethodType: 'PRODUCTION',
      createMethodType: 'SELF_MADE',
    },
    products: [{
      gtin: order.gtin,
      quantity: order.quantity,
      serialNumberType: order.serialMethod.toUpperCase(),
      cisType: order.markingKind === 'set' ? 'SET' : 'UNIT',
      templateId: group.omsTemplateId,
    }],
  };
  return JSON.stringify(payload);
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

/** Позиция документа маркировки: GTIN, количество и коды. Для молочки — ВСД «Меркурия» и даты партии;
    ЧЗ сверяет ВСД с «Меркурием» при вводе в оборот (план, п. 9). */
export interface CrptDocumentItem {
  gtin: string;
  quantity: number;
  codes: string[];
  producedAt?: string | null;
  expiresAt?: string | null;
  vsdUuid?: string | null;
}

/** Документ маркировки: отчёт о нанесении (`utilisation`) или ввод в оборот (`introduce`). */
export interface CrptMarkingDocument {
  docType: Extract<MarkingDocumentType, 'utilisation' | 'introduce'>;
  markingGroup: MarkingGroup;
  inn: string;
  items: CrptDocumentItem[];
}

/** Ошибка ЧЗ по конкретному коду: код, который не принят, и причина */
export interface CrptCodeError {
  code: string;
  message: string;
}

/** Состояние обработки документа ЧЗ. `processing` — ещё в работе (повторить опрос), `rejected` — документ отклонён. */
export interface CrptDocumentState {
  status: 'processing' | 'accepted' | 'rejected';
  error?: string;
  codeErrors?: CrptCodeError[];
}

export interface CrptDocumentResult {
  documentId: string;
  state: CrptDocumentState;
}

/**
 * Документ вывода из оборота (п. 10 плана): одно списание, одна товарная группа, причина и коды.
 * `body` — уже подписанное тело: подпись покрывает ровно эти байты, поэтому сервер не пересобирает и не
 * переформатирует JSON между подготовкой и отправкой (порядок ключей сохраняется строкой, а не объектом).
 */
export interface CrptRetireDocument {
  group: MarkingGroup;
  reason: MarkingRetireReason;
  /** Тело документа — JSON-строка, которую подписал браузер */
  body: string;
  /** Откреплённая подпись CAdES-BES в base64 */
  signature: string;
  /** Короткие коды (01+21), которые выводятся из оборота */
  codes: string[];
  /** ИНН участника: ЧЗ сверяет документ с владельцем кодов */
  inn: string;
}

export interface CrptClient {
  readonly simulated?: boolean;
  createAuthChallenge(connection: CrptConnection, nonce: string): Promise<CrptChallenge>;
  verifyAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken>;
  verifyOmsAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken>;
  ping(connection: CrptConnection): Promise<void>;
  cisesInfo(connection: CrptConnection, group: MarkingGroup, codes: string[], token?: string): Promise<unknown[]>;
  /** Создать заказ кодов (списывается с лицевого счёта участника) */
  createEmissionOrder(connection: CrptConnection, order: CrptEmissionOrder, nonce: string): Promise<{ orderId: string; bufferStatus?: string }>;
  getOrderStatus(connection: CrptConnection, orderId: string, gtin?: string): Promise<CrptOrderState>;
  /** Забрать блок кодов заказа: from — смещение, count — размер блока */
  fetchOrderCodes(connection: CrptConnection, orderId: string, block: { from: number; count: number; gtin?: string }): Promise<string[]>;
  /** Отчёт о нанесении в СУЗ-Облако: подпись CAdES-BES строит браузер пользователя (УКЭП), ключи у нас не хранятся */
  submitUtilisation(connection: CrptConnection, document: CrptMarkingDocument, signature: string): Promise<CrptDocumentResult>;
  /** Ввод в оборот в True API: авторизация токеном (постоянный из ЛК либо полученный подписью днём), подпись не нужна */
  submitIntroduce(connection: CrptConnection, document: CrptMarkingDocument, token?: string | null): Promise<CrptDocumentResult>;
  /** Статус обработки документа ЧЗ: опрос воркера и кнопка «Опросить» в выпуске.
      Для ввода в оборот нужен тот же токен True API, которым он отправлялся (или постоянный токен ЛК). */
  getDocumentStatus(connection: CrptConnection, documentId: string, docType: CrptMarkingDocument['docType'], token?: string | null): Promise<CrptDocumentState>;
  /** Отправить подписанный документ вывода из оборота (списание, брак ОТК): возвращает идентификатор документа в ЧЗ */
  submitRetireDocument(connection: CrptConnection, doc: CrptRetireDocument): Promise<{ docId: string }>;
}

const URLS = {
  sandbox: { true: 'https://markirovka.sandbox.crptech.ru', oms: 'https://suz.sandbox.crptech.ru' },
  prod: { true: 'https://markirovka.crpt.ru', oms: 'https://suzgrid.crpt.ru' },
};
const TOKEN_TTL = 10 * 60 * 60;

export type CrptReasonCode = 'http_error' | 'network_error' | 'timeout' | 'invalid_cms' | 'invalid_response' | 'missing_oms_credentials';

export class CrptError extends Error {
  constructor(
    message: string,
    public readonly reasonCode: CrptReasonCode,
    public readonly httpStatus?: number,
    public readonly detail?: string,
  ) {
    super(message);
    this.name = 'CrptError';
  }
}

// True API требует присоединённый CMS. Подпись браузера сохраняется, в CMS добавляется исходная строка.
function attachCmsContent(signature: string, dataBase64: string): string {
  try {
    const info = AsnParser.parse(Buffer.from(signature, 'base64'), ContentInfo);
    if (info.contentType !== id_signedData) throw new Error('Expected signed CMS data');
    const signed = AsnParser.parse(info.content, SignedData);
    if (signed.encapContentInfo.eContentType !== id_data || signed.encapContentInfo.eContent || !signed.signerInfos.length) {
      throw new Error('Expected a detached CMS signature');
    }
    signed.encapContentInfo.eContent = new EncapsulatedContent({ single: new OctetString(Buffer.from(dataBase64, 'base64')) });
    info.content = AsnSerializer.serialize(signed);
    return Buffer.from(AsnSerializer.serialize(info)).toString('base64');
  } catch (error) {
    throw new CrptError(error instanceof Error ? error.message : 'Invalid CMS signature', 'invalid_cms');
  }
}

export class HttpCrptClient implements CrptClient {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request(url: string, init?: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    } catch (error) {
      const isTimeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
      throw new CrptError(
        error instanceof Error ? error.message : 'CRPT network error',
        isTimeout ? 'timeout' : 'network_error',
      );
    }
    if (!res.ok) {
      let detail = '';
      try {
        const text = (await res.text()).trim();
        if (text) {
          try {
            const parsed = JSON.parse(text) as Record<string, unknown>;
            const msg = parsed.error_message ?? parsed.errorMessage ?? parsed.message ?? parsed.description ?? parsed.error;
            detail = typeof msg === 'string' && msg.trim() ? msg.trim() : text;
          } catch {
            detail = text;
          }
        }
      } catch {
        /* тело ответа недоступно */
      }
      const cleanDetail = detail && !/^<!doctype|^<html/i.test(detail)
        ? detail.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').slice(0, 240)
        : undefined;
      throw new CrptError(
        `CRPT HTTP ${res.status}${cleanDetail ? `: ${cleanDetail}` : ''}`,
        'http_error',
        res.status,
        cleanDetail,
      );
    }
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

  /** Динамический клиентский токен СУЗ 3.0 (действует 10 часов): выдаётся по УКЭП через /auth/simpleSignIn/{omsConnection}. */
  async verifyOmsAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken> {
    if (!connection.omsConnection) throw new CrptError('Missing OMS connection ID', 'missing_oms_credentials');
    const res = await this.request(
      `${URLS[connection.env].true}/api/v3/true-api/auth/simpleSignIn/${encodeURIComponent(connection.omsConnection)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uuid: challenge.id, data: attachCmsContent(signature, challenge.dataBase64) }),
      },
    );
    const { token, uuidToken, expireDate } = await res.json() as { token?: string; uuidToken?: string; expireDate?: string };
    const value = token || uuidToken;
    const expiresIn = expireDate ? Math.min(TOKEN_TTL, Math.floor((Date.parse(expireDate) - Date.now()) / 1000)) : TOKEN_TTL;
    if (typeof value !== 'string' || !value || !Number.isFinite(expiresIn) || expiresIn <= 0) throw new Error('Invalid CRPT OMS token response');
    return { token: value, expiresIn };
  }

  async ping(connection: CrptConnection): Promise<void> {
    if (!connection.omsId || !connection.omsToken) throw new CrptError('Missing OMS credentials', 'missing_oms_credentials');
    const query = new URLSearchParams({ omsId: connection.omsId });
    await this.request(`${URLS[connection.env].oms}/api/v3/ping?${query}`, {
      headers: { clientToken: connection.omsToken },
    });
  }

  async cisesInfo(connection: CrptConnection, group: MarkingGroup, codes: string[], token?: string): Promise<unknown[]> {
    const query = new URLSearchParams({ pg: MARKING_GROUPS[group].crptPg });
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

  /** Заголовки и URL СУЗ 3.0: во всех запросах обязательны query-параметр omsId и заголовок clientToken. */
  private oms(connection: CrptConnection, path: string, params?: Record<string, string>): { url: string; headers: Record<string, string> } {
    if (!connection.omsId || !connection.omsToken) throw new CrptError('Missing OMS credentials', 'missing_oms_credentials');
    const query = new URLSearchParams({ omsId: connection.omsId, ...params });
    return {
      url: `${URLS[connection.env].oms}/api/v3${path}?${query}`,
      headers: { clientToken: connection.omsToken, Accept: 'application/json' },
    };
  }

  /** Заказ кодов в СУЗ 3.0: POST /api/v3/order?omsId=... с откреплённой подписью УКЭП в X-Signature. */
  async createEmissionOrder(connection: CrptConnection, order: CrptEmissionOrder): Promise<{ orderId: string; bufferStatus?: string }> {
    const { url, headers } = this.oms(connection, '/order');
    const body = order.body ?? buildEmissionOrderBody(order);
    const res = await this.request(url, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        ...(order.signature ? { 'X-Signature': order.signature } : {}),
      },
      body,
    });
    const data = await res.json() as { orderId?: unknown; bufferStatus?: unknown };
    if (typeof data.orderId !== 'string' || !data.orderId) throw new Error('Invalid CRPT order response');
    return { orderId: data.orderId, bufferStatus: typeof data.bufferStatus === 'string' ? data.bufferStatus : undefined };
  }

  /** Состояние буфера заказа в СУЗ 3.0: GET /api/v3/order/status?omsId=...&orderId=...&gtin=... */
  async getOrderStatus(connection: CrptConnection, orderId: string, gtin?: string): Promise<CrptOrderState> {
    const { url, headers } = this.oms(connection, '/order/status', { orderId, ...(gtin ? { gtin } : {}) });
    const raw = await this.request(url, { headers }).then(res => res.json()) as unknown;
    const item = (Array.isArray(raw) ? raw[0] : raw) as {
      bufferStatus?: unknown;
      availableCodes?: unknown;
      totalCodes?: unknown;
      codesCount?: unknown;
      rejectionReason?: unknown;
      errorMessage?: unknown;
    } | undefined;
    const bufferStatus = typeof item?.bufferStatus === 'string' ? item.bufferStatus : undefined;
    const available = typeof item?.availableCodes === 'number' && Number.isFinite(item.availableCodes) ? item.availableCodes
      : typeof item?.codesCount === 'number' && Number.isFinite(item.codesCount) ? item.codesCount : undefined;
    const failed = !!bufferStatus && /REJECT|DECLINED|ERROR|CANCELLED|EXPIRED/.test(bufferStatus);
    const done = !failed && !!bufferStatus && (/CLOSED|DONE|PROCESSED|EXHAUSTED/.test(bufferStatus) || (bufferStatus === 'ACTIVE' && (available === undefined || available > 0)));
    const errText = asString(item?.rejectionReason) ?? asString(item?.errorMessage);
    return {
      status: failed ? 'failed' : done ? 'done' : 'processing',
      bufferStatus,
      codesCount: available,
      error: errText ? errText.slice(0, 500) : undefined,
    };
  }

  /** Блок кодов заказа в СУЗ 3.0: GET /api/v3/codes?omsId=...&orderId=...&gtin=...&quantity=... */
  async fetchOrderCodes(connection: CrptConnection, orderId: string, block: { from: number; count: number; gtin?: string }): Promise<string[]> {
    const { url, headers } = this.oms(connection, '/codes', {
      orderId,
      ...(block.gtin ? { gtin: block.gtin } : {}),
      quantity: String(block.count),
    });
    const data = await this.request(url, { headers }).then(res => res.json()) as { codes?: unknown };
    if (!Array.isArray(data.codes)) throw new Error('Invalid CRPT codes response');
    return data.codes.flatMap(item => {
      const code = typeof item === 'string' ? item : (item as { cis?: unknown } | null)?.cis;
      return typeof code === 'string' && code ? [code] : [];
    });
  }

  /** Отчёт о нанесении в СУЗ-Облако. Точный путь и поля сверяются в песочнице (шаг 0 плана):
      по открытым SDK отчёт принимает клиентский токен подключения, а тело — позиции GTIN и коды; подпись — CAdES-BES. */
  async submitUtilisation(connection: CrptConnection, document: CrptMarkingDocument, signature: string): Promise<CrptDocumentResult> {
    const { url, headers } = this.oms(connection, '/utilisation');
    const res = await this.request(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...document, signature }),
    });
    return parseSubmittedDocument(await res.json());
  }

  /** Ввод в оборот True API: постоянный токен ЛК или токен, полученный подписью; даты партии и ВСД — в позициях. */
  async submitIntroduce(connection: CrptConnection, document: CrptMarkingDocument, token?: string | null): Promise<CrptDocumentResult> {
    const res = await this.request(`${URLS[connection.env].true}/api/v3/true-api/cises/introduce`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : connection.apiKey ? { 'X-Api-Key': connection.apiKey } : {}),
      },
      body: JSON.stringify(document),
    });
    return parseSubmittedDocument(await res.json());
  }

  /** Статус документа: отчёт о нанесении живёт в СУЗ, ввод в оборот — в True API */
  async getDocumentStatus(connection: CrptConnection, documentId: string, docType: CrptMarkingDocument['docType'], token?: string | null): Promise<CrptDocumentState> {
    if (docType === 'utilisation') {
      const { url, headers } = this.oms(connection, `/documents/${encodeURIComponent(documentId)}`);
      return parseDocumentState(await this.request(url, { headers }).then(res => res.json()));
    }
    const res = await this.request(`${URLS[connection.env].true}/api/v3/true-api/documents/${encodeURIComponent(documentId)}`, {
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(!token && connection.apiKey ? { 'X-Api-Key': connection.apiKey } : {}),
      },
    });
    return parseDocumentState(await res.json());
  }

  /**
   * Документ вывода из оборота в True API. Тело отправляется ровно тем текстом, который подписал браузер
   * (иначе подпись не сойдётся), а подпись — присоединённой CMS в заголовке: True API принимает документы
   * только с подписью владельца кодов.
   * Путь и имена полей взяты по открытым SDK; сверить в песочнице (шаг 0 плана, задача 1376).
   */
  async submitRetireDocument(connection: CrptConnection, doc: CrptRetireDocument): Promise<{ docId: string }> {
    const bodyBase64 = Buffer.from(doc.body, 'utf8').toString('base64');
    const res = await this.request(`${URLS[connection.env].true}/api/v3/true-api/utilisation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Signature': attachCmsContent(doc.signature, bodyBase64) },
      body: doc.body,
    });
    const data = await res.json() as { docId?: unknown; docName?: unknown; id?: unknown };
    const docId = [data.docId, data.docName, data.id].find((value): value is string => typeof value === 'string' && !!value);
    if (!docId) throw new Error('Invalid CRPT document response');
    return { docId };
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

  async verifyOmsAuthSignature(connection: CrptConnection, challenge: CrptChallenge, signature: string): Promise<CrptToken> {
    if (connection.env !== 'sandbox' || !connection.omsConnection || signature !== challenge.dataBase64) {
      throw new Error('Invalid fake OMS signature');
    }
    const hash = createHash('sha256').update(`oms:${connection.omsConnection}:${challenge.id}`).digest('hex');
    return { token: `fake-oms.${hash}`, expiresIn: TOKEN_TTL };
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

  /** Документы маркировки тестового контура. Состояние запоминаем: опрос после отправки отдаёт тот же результат.
      Правила явные и повторяемые (как у кодов): серийник кода на `REJECT` — документ отклонён с ошибкой по коду,
      на `HOLD` — ещё в работе; остальные принимаются сразу, чтобы демо и тесты проходили весь путь без ожидания. */
  private readonly documents = new Map<string, CrptDocumentState>();

  async submitUtilisation(connection: CrptConnection, document: CrptMarkingDocument, signature: string): Promise<CrptDocumentResult> {
    if (connection.env !== 'sandbox') throw new Error('Fake CRPT requires sandbox');
    if (!signature) throw new Error('Invalid fake signature');
    return this.submit(connection, document);
  }

  async submitIntroduce(connection: CrptConnection, document: CrptMarkingDocument, token?: string | null): Promise<CrptDocumentResult> {
    await this.ping(connection);
    if (!token?.startsWith('fake-crpt.') && !connection.apiKey) throw new Error('Invalid fake token');
    return this.submit(connection, document);
  }

  async getDocumentStatus(_connection: CrptConnection, documentId: string): Promise<CrptDocumentState> {
    return this.documents.get(documentId) ?? { status: 'accepted' };
  }

  private submit(connection: CrptConnection, document: CrptMarkingDocument): CrptDocumentResult {
    const codes = document.items.flatMap(item => item.codes);
    const rejected = codes.filter(code => /^REJECT/i.test(parseMarkingCode(code)?.serial ?? code));
    const warned = codes.filter(code => /^WARN/i.test(parseMarkingCode(code)?.serial ?? code));
    const state: CrptDocumentState = rejected.length
      ? {
          status: 'rejected',
          error: 'The CRPT rejected the marking document',
          codeErrors: rejected.map(code => ({ code, message: 'Rejected by CRPT (fake)' })),
        }
      : codes.some(code => /^HOLD/i.test(parseMarkingCode(code)?.serial ?? code))
        ? { status: 'processing' }
        : warned.length
          // документ принят, но ЧЗ забраковал отдельные коды: ввод в оборот пойдёт только по принятым
          ? { status: 'accepted', codeErrors: warned.map(code => ({ code, message: 'Rejected code in an accepted document (fake)' })) }
          : { status: 'accepted' };
    // Идентификатор детерминирован по виду, организации, группе и кодам: повторная отправка не плодит документы
    const hash = createHash('sha256').update(`${document.docType}:${connection.inn}:${document.markingGroup}:${codes.join('|')}`).digest('hex').slice(0, 24);
    const documentId = `fake-${document.docType}-${hash}`;
    this.documents.set(documentId, state);
    return { documentId, state };
  }

  private parseOrderId(orderId: string): { gtin: string; quantity: number } {
    const match = /^fake-(\d{14})-([0-9a-z]{1,6})-([0-9a-f]{24})$/.exec(orderId);
    if (!match) throw new Error('Invalid fake order id');
    const quantity = Number.parseInt(match[2]!, 36);
    if (!Number.isInteger(quantity) || quantity < 1) throw new Error('Invalid fake order id');
    return { gtin: match[1]!, quantity };
  }

  /**
   * Вывод из оборота в песочнице. Проверки повторяют то, что сделает ЧЗ: подпись покрывает именно это тело,
   * коды распознаваемы и принадлежат одной группе, причина из справочника. Документ детерминирован телом —
   * повторная отправка после сбоя даёт тот же идентификатор и не плодит документы в журнале.
   */
  async submitRetireDocument(connection: CrptConnection, doc: CrptRetireDocument): Promise<{ docId: string }> {
    // Песочница без доступов не работает — те же проверки, что у заказа кодов
    await this.oms(connection);
    if (doc.signature !== Buffer.from(doc.body, 'utf8').toString('base64')) throw new Error('Invalid fake signature');
    if (!doc.codes.length) throw new Error('Empty retire document');
    for (const code of doc.codes) {
      const parts = parseMarkingCode(code);
      if (!parts) throw new Error('Invalid marking code');
    }
    const hash = createHash('sha256').update(`${connection.inn}:${doc.group}:${doc.reason}:${doc.body}`).digest('hex').slice(0, 24);
    return { docId: `fake-retire-${doc.group}-${hash}` };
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

/* ---------------- разбор ответа документов маркировки ---------------- */

/** Разбор ответа ЧЗ на отправку документа: идентификатор и состояние. Формат ответа — по открытым SDK, сверить в песочнице */
function parseSubmittedDocument(data: unknown): CrptDocumentResult {
  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const documentId = asString(row.documentId) ?? asString(row.id) ?? asString(row.docId);
  if (!documentId) throw new Error('Invalid CRPT document response');
  return { documentId, state: parseDocumentState(row) };
}

/** Состояние документа ЧЗ: статус (в разных методах ЦРПТ называется по-разному), текст ошибки и ошибки по кодам */
function parseDocumentState(data: unknown): CrptDocumentState {
  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const raw = (asString(row.status) ?? asString(row.state) ?? '').toUpperCase();
  const message = asString(row.errorMessage) ?? asString(row.error);
  const rejected = /REJECT|DECLINED|ERROR|CANCELLED/.test(raw);
  const accepted = /ACCEPT|PROCESSED|DONE|CLOSED/.test(raw);
  const state: CrptDocumentState = { status: rejected ? 'rejected' : accepted ? 'accepted' : 'processing' };
  if (message) state.error = message.slice(0, 500);
  const codes = Array.isArray(row.codeErrors) ? row.codeErrors : Array.isArray(row.errors) ? row.errors : [];
  const codeErrors = codes.flatMap(item => {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const code = asString(entry.cis) ?? asString(entry.code);
    const text = asString(entry.errorMessage) ?? asString(entry.message) ?? asString(entry.error);
    return code ? [{ code, message: (text ?? 'Rejected by CRPT').slice(0, 500) }] : [];
  });
  if (codeErrors.length) state.codeErrors = codeErrors;
  return state;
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
    productGroupId: MARKING_GROUPS[group].crptGroupId,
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
