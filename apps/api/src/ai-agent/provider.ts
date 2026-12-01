import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import type { AiAgentSettings } from '@erp/shared';
import { isPrivateIp } from '../crm/website-scraper';

export type AiAgentProvider = AiAgentSettings & { apiKey: string };
export interface CompletionRequest {
  model: string;
  messages: Array<
    | { role: 'system' | 'user'; content: string }
    | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
    | { role: 'tool'; tool_call_id: string; content: string }
  >;
  tools?: { type: 'function'; function: { name: string; description: string; parameters: unknown } }[];
}
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
export type AiAgentComplete = (provider: AiAgentProvider, body: CompletionRequest, signal: AbortSignal) => Promise<unknown>;

function isPublicAddress(address: string) {
  if (isPrivateIp(address)) return false;
  if (isIP(address) === 6) {
    const [first, second] = address.split(':').map(part => parseInt(part, 16));
    return (first! & 0xe000) === 0x2000 && first !== 0x2002 && !(first === 0x2001 && (second! < 0x200 || second === 0xdb8));
  }
  const [a, b, c] = address.split('.').map(Number);
  return a! < 224 && !(a === 192 && b === 0 && c === 0) && !(a === 198 && (b === 18 || b === 19));
}

const MAX_RESPONSE_BYTES = 512 * 1024;

export const completeAiAgent: AiAgentComplete = async (provider, body, signal) => {
  const url = new URL(provider.baseUrl + '/chat/completions');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw new Error('Provider host is not public');
  signal.throwIfAborted();

  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    // Закрепляем проверенный IP и используем имя провайдера для TLS и заголовка Host.
    const req = request({
      hostname: addresses.find(record => isIP(record.address) === 4)?.address ?? addresses[0]!.address,
      port: url.port || 443,
      servername: host,
      path: url.pathname,
      method: 'POST',
      agent: false,
      signal,
      headers: {
        Host: url.host,
        Authorization: `Bearer ${provider.apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(new Error('Provider rejected completion request'));
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) {
          res.destroy(new Error('Provider response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (error) {
          reject(error);
        }
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
};
