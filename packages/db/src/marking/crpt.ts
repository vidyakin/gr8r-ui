/* Адаптеры True API и СУЗ-Облако. В тестовом адаптере все ответы локальные. */
import { createHash } from 'node:crypto';
import { ContentInfo, EncapsulatedContent, id_data, id_signedData, SignedData } from '@peculiar/asn1-cms';
import { AsnParser, AsnSerializer, OctetString } from '@peculiar/asn1-schema';
import type { MarkingEnv, MarkingGroup } from '@erp/shared';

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
    if (!token?.startsWith('fake-crpt.')) throw new Error('Invalid fake token');
    return codes.map(cis => ({ cisInfo: { cis, productGroup: group } }));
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
