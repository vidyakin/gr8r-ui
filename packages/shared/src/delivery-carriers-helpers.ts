/* Вспомогательные функции парсинга ответов и грузовых параметров для адаптеров ТК (задачи 1215, 1225). */
import { CarrierApiError, type CarrierFreightParams } from './delivery-carriers';

export const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

export const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Number(v)
      : null;

export const weightGrams = (kg: string): number => Math.max(100, Math.round((Number(kg) || 1) * 1000));

export const weightKgNum = (kg: string): number => {
  const n = Number(kg);
  return Number.isFinite(n) && n > 0 ? n : 1;
};

export const cmToM = (cm: number | undefined, fallbackCm: number): number =>
  Math.round(((cm && cm > 0 ? cm : fallbackCm) / 100) * 1000) / 1000;

/** Объём груза в м³: явно заданный volumeM3 или расчёт из габаритов (длина×ширина×высота) × число мест */
export function resolveVolumeM3(req: CarrierFreightParams & { lengthCm?: number; widthCm?: number; heightCm?: number }): number {
  const explicit = num(req.volumeM3);
  if (explicit !== null && explicit > 0) return Math.round(explicit * 1000) / 1000;
  const l = req.lengthCm && req.lengthCm > 0 ? req.lengthCm : 40;
  const w = req.widthCm && req.widthCm > 0 ? req.widthCm : 30;
  const h = req.heightCm && req.heightCm > 0 ? req.heightCm : 30;
  const places = req.places && req.places > 0 ? req.places : 1;
  return Math.max(0.01, Math.round(((l * w * h) / 1_000_000) * places * 1000) / 1000);
}

export const resolvePlaces = (places?: number): number =>
  places && Number.isFinite(places) && places >= 1 ? Math.floor(places) : 1;

export const needCred = (creds: Record<string, string>, key: string, provider: string): string => {
  const v = creds[key]?.trim();
  if (!v) throw new CarrierApiError('auth', `${provider}: credential "${key}" is not set`);
  return v;
};

export function classifyCarrierErrorMessage(msg: string): 'auth' | 'validation' | 'provider' {
  const low = msg.toLowerCase();
  if (/(auth|token|session|appkey|unauthoriz|forbidden|авториз|токен|доступ|ключ|парол)/i.test(low)) return 'auth';
  if (/(valid|invalid|required|missing|empty|weight|volume|city|address|обязат|некоррект|неверн|параметр|вес|объ[её]м|город|адрес)/i.test(low)) return 'validation';
  return 'provider';
}

export function extractPostalCode(text: string | undefined): string {
  const m = text?.match(/\b\d{6}\b/);
  return m ? m[0] : '';
}

export function parseGpsPair(gps: unknown): { lat: number | null; lon: number | null } {
  if (typeof gps !== 'string') return { lat: null, lon: null };
  const parts = gps.split(/[,\s;]+/).map(s => Number(s.trim())).filter(Number.isFinite);
  return parts.length >= 2 ? { lat: parts[0]!, lon: parts[1]! } : { lat: null, lon: null };
}

export function normalizeByMap<T extends string>(map: Record<string, T>, code: string, fallback: T): T {
  return map[code.trim().toUpperCase()] ?? fallback;
}
