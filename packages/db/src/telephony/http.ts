import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { isForbiddenHostname, isPrivateAddress } from '@erp/shared';

export function telephonyHttpUrl(raw: string): URL {
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('An HTTP(S) URL without credentials is required');
  }
  return url;
}

function isPublic(address: string) {
  if (isPrivateAddress(address)) return false;
  if (isIP(address) === 4) return true;
  const [first, second] = address.split(':').map(part => parseInt(part, 16));
  return (first! & 0xe000) === 0x2000 && first !== 0x2002 && !(first === 0x2001 && second! < 0x200);
}

/** Resolve once, then connect to the vetted IP with the original Host and TLS server name. */
export async function telephonyFetch(raw: string, init: RequestInit = {}, options: {
  timeoutMs?: number; recordingRedirects?: boolean; trustedEndpoint?: boolean;
} = {}): Promise<Response> {
  let url = telephonyHttpUrl(raw);
  const signal = AbortSignal.timeout(options.timeoutMs ?? 15_000);
  for (let hop = 0; ; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const target = new URL(url);
    const headers = new Headers(init.headers);
    let serverName: string | undefined;
    if (!options.trustedEndpoint) {
      if (isForbiddenHostname(host) || !host.includes('.') && !isIP(host)) throw new Error('Private telephony endpoint');
      const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map(row => row.address);
      if (!addresses.length || addresses.some(address => !isPublic(address))) throw new Error('Private telephony endpoint');
      if (!isIP(host)) {
        const ip = addresses.find(address => isIP(address) === 4) ?? addresses[0]!;
        target.hostname = isIP(ip) === 6 ? `[${ip}]` : ip;
        headers.set('host', url.host);
        if (url.protocol === 'https:') serverName = host;
      }
    }
    signal.throwIfAborted();
    const response = await fetch(target, {
      ...init, headers, signal, redirect: 'manual', proxy: false,
      ...(serverName ? { tls: { serverName } } : {}),
    } as RequestInit);
    const location = response.headers.get('location');
    if (!options.recordingRedirects || !location || ![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    if (hop === 3) throw new Error('Too many recording redirects');
    url = telephonyHttpUrl(new URL(location, url).href);
    init = { method: 'GET' }; // Redirected recording requests never forward provider credentials.
  }
}

export async function readTelephonyBody(message: Request | Response, maxBytes: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = message.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const declared = Number(message.headers.get('content-length'));
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (declared > maxBytes) throw new Error('Telephony body exceeds its byte limit');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error('Telephony body exceeds its byte limit');
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
