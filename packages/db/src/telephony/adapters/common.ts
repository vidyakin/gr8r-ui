import { createHash, timingSafeEqual } from 'node:crypto';
import { DomainError } from '../../errors';
import { readTelephonyBody, telephonyFetch } from '../http';
import type { DownloadedRecording } from './types';

export const text = (value: unknown): string => typeof value === 'string' ? value.trim() : typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
export const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function equalToken(received: string | null, expected: string | null): boolean {
  if (!received || !expected) return false;
  const hash = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(received), hash(expected));
}

export const invalidWebhook = () => new DomainError(400, 'invalid_telephony_webhook', 'Invalid telephony webhook payload');
export const invalidToken = () => new DomainError(401, 'invalid_telephony_token', 'Invalid telephony webhook credentials');
export const providerError = () => new DomainError(502, 'telephony_provider_error', 'Telephony provider rejected the request');

export async function webhookBody(request: Request) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(await readTelephonyBody(request, 256 * 1024));
  } catch {
    throw invalidWebhook();
  }
}

export function jsonObject(value: string) {
  try {
    const parsed: unknown = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return object(parsed);
  } catch {
    // Invalid bodies use the same domain error as invalid fields.
  }
  throw invalidWebhook();
}

export function eventDate(value: unknown): Date | undefined {
  const raw = text(value);
  if (!raw || raw === '0') return undefined;
  const iso = raw.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z|[+-]\d{4})$/, '$1-$2-$3T$4:$5:$6$7');
  const num = Number(iso);
  const date = new Date(Number.isFinite(num) ? (num < 1e12 ? num * 1000 : num) : iso);
  return Number.isFinite(date.getTime()) && Math.abs(date.getUTCFullYear()) <= 9999 ? date : undefined;
}

export function duration(value: unknown): number | undefined {
  const raw = text(value);
  const seconds = Number(raw);
  return raw && Number.isInteger(seconds) && seconds >= 0 && seconds <= 2147483647 ? seconds : undefined;
}

export function secondsBetween(from: Date | undefined, to: Date | undefined) {
  return from && to ? duration(Math.floor(Math.max(0, to.getTime() - from.getTime()) / 1000)) : undefined;
}

export async function command(url: string, init: RequestInit) {
  try {
    const response = await telephonyFetch(url, init);
    if (!response.ok) {
      await response.body?.cancel();
      throw providerError();
    }
    const raw = new TextDecoder().decode(await readTelephonyBody(response, 64 * 1024));
    return raw.trim().startsWith('{') ? jsonObject(raw) : {};
  } catch {
    throw providerError();
  }
}

const AUDIO_MIME = new Map([
  ['audio/mpeg', 'audio/mpeg'], ['audio/mp3', 'audio/mpeg'],
  ['audio/wav', 'audio/wav'], ['audio/wave', 'audio/wav'], ['audio/x-wav', 'audio/wav'],
  ['audio/ogg', 'audio/ogg'], ['application/ogg', 'audio/ogg'], ['audio/opus', 'audio/ogg'],
  ['audio/mp4', 'audio/mp4'], ['audio/x-m4a', 'audio/mp4'], ['audio/aac', 'audio/aac'],
  ['audio/flac', 'audio/flac'], ['audio/x-flac', 'audio/flac'], ['audio/webm', 'audio/webm'],
]);

export function audioFileExtension(mime: string | null) {
  switch (mime) {
    case 'audio/wav': return 'wav';
    case 'audio/ogg': return 'ogg';
    case 'audio/mp4': return 'm4a';
    case 'audio/aac': return 'aac';
    case 'audio/flac': return 'flac';
    case 'audio/webm': return 'webm';
    default: return 'mp3';
  }
}

export async function downloadAudio(url: string, init?: RequestInit): Promise<DownloadedRecording> {
  try {
    const response = await telephonyFetch(url, init, { timeoutMs: 60_000, recordingRedirects: true });
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (!response.ok || (type && type !== 'application/octet-stream' && !AUDIO_MIME.has(type))) {
      await response.body?.cancel();
      throw providerError();
    }
    const data = await readTelephonyBody(response, 64 * 1024 * 1024);
    if (!data.length) throw providerError();
    return { data, mime: AUDIO_MIME.get(type ?? '') ?? 'audio/mpeg' };
  } catch {
    throw providerError();
  }
}
