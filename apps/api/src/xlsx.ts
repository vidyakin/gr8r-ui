/* Минимальная работа с XLSX и CSV без внешних библиотек (задача 1178, прайс-лист): запись одного листа и чтение первого листа.
   XLSX — zip с XML внутри: пишем без сжатия (метод 0), читаем и сжатые (inflate из node:zlib). Формулы не вычисляются (читается кэшированное значение),
   защита от «бомб»: лимиты на число файлов в архиве и размер распакованных данных. */
import { inflateRawSync } from 'node:zlib';
import { readDocxTables } from './docx';

export { buildXlsx, toCsv, zipStore, type Cell } from '@erp/shared/spreadsheet-export';

const dec = new TextDecoder('utf-8');

/** Ошибка чтения таблицы с причиной: too_large — распакованная книга больше предела, xls — старый формат Excel */
export class XlsxError extends Error {
  constructor(
    public reason: 'too_large' | 'xls',
    message: string,
  ) {
    super(message);
  }
}

/** Части книги XLSX, нужные для чтения листов: без картинок, стилей и прочего */
const isWorkbookPart = (n: string) => n === '[Content_Types].xml' || n === 'xl/workbook.xml' || n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n);

/** Записей в каталоге архива: прайсы с картинками товаров содержат тысячи файлов (xl/media/*), сам каталог читается дёшево */
const MAX_FILES = 20000;
/** Распакованный объём по умолчанию — защита от zip-бомб; считаются только извлекаемые части */
const MAX_UNPACKED = 40 * 1024 * 1024;

/** Файлы архива по имени (только метод 0 и 8); keep — какие части извлекать (по умолчанию книга XLSX без картинок);
    maxUnpacked — предел распакованного объёма извлекаемых частей */
export function zipRead(bytes: Uint8Array, keep: (name: string) => boolean = isWorkbookPart, maxUnpacked = MAX_UNPACKED): Map<string, Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a zip file');
  const count = v.getUint16(eocd + 10, true);
  if (count > MAX_FILES) throw new Error('too many files in the archive');
  let p = v.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('broken zip directory');
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!keep(name)) continue;
    total += usize;
    if (total > maxUnpacked) throw new XlsxError('too_large', 'the archive is too large');
    const dataStart = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(dataStart, dataStart + csize);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(raw, { maxOutputLength: maxUnpacked })));
  }
  return out;
}

/* ---------------- XLSX ---------------- */

export const unXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');
const colIndex = (ref: string): number => {
  let n = 0;
  for (const ch of ref.replace(/[^A-Z]/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

/** Первый лист книги → таблица строк (пустые ячейки — пустая строка). Не более maxRows строк и 100 колонок;
    maxUnpacked — предел распакованного XML (большой прайс в 50 МБ разворачивается в сотни МБ) */
export function readXlsx(bytes: Uint8Array, opts: { maxRows?: number; maxUnpacked?: number } = {}): string[][] {
  const maxRows = opts.maxRows ?? 20000;
  const files = zipRead(bytes, isWorkbookPart, opts.maxUnpacked ?? MAX_UNPACKED);
  const text = (name: string) => (files.has(name) ? dec.decode(files.get(name)!) : '');
  const sst: string[] = [];
  const sharedXml = text('xl/sharedStrings.xml');
  for (const m of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) sst.push(unXml([...m[1]!.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join('')));
  const sheetName = [...files.keys()].filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => Number(a.replace(/\D/g, '')) - Number(b.replace(/\D/g, '')))[0];
  if (!sheetName) throw new Error('no worksheet');
  const xml = text(sheetName);
  const out: string[][] = [];
  for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNo = /\sr="(\d+)"/.exec(rm[1] ?? '')?.[1];
    const rowIdx = rowNo ? Number(rowNo) - 1 : out.length;
    if (rowIdx >= maxRows) break;
    const row: string[] = out[rowIdx] ?? [];
    for (const cm of (rm[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1] ?? '';
      const ref = /\sr="([A-Z]+\d+)"/.exec(attrs)?.[1];
      if (!ref) continue;
      const ci = colIndex(ref);
      if (ci >= 100) continue;
      const type = /\st="(\w+)"/.exec(attrs)?.[1];
      const body = cm[2] ?? '';
      let value = '';
      if (type === 's') value = sst[Number(/<v>(\d+)<\/v>/.exec(body)?.[1])] ?? '';
      else if (type === 'inlineStr') value = unXml([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => x[1]).join(''));
      else value = unXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '');
      while (row.length <= ci) row.push('');
      row[ci] = value;
    }
    while (out.length < rowIdx) out.push([]);
    out[rowIdx] = row;
  }
  return out;
}

/* ---------------- CSV ---------------- */

/** CSV с разделителем «;» или «,» (определяется по первой строке), кавычки по RFC 4180 */
export function parseCsv(text: string, maxRows = 20000): string[][] {
  const src = text.replace(/^﻿/, '');
  const first = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) && first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (cur += '"', i++);
        else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) (row.push(cur), (cur = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur);
      cur = '';
      rows.push(row);
      row = [];
      if (rows.length >= maxRows) break;
    } else cur += ch;
  }
  if (cur !== '' || row.length) (row.push(cur), rows.push(row));
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

/** Текст CSV: UTF-8, а если байты не UTF-8 — Windows-1251 (так выгружают 1С и Excel) */
function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1251').decode(bytes);
  }
}

/** Таблица из загруженного файла: XLSX, CSV или DOCX (таблицы документа, docx.ts). Старый XLS (OLE2) — XlsxError('xls') */
export function readTable(fileName: string, bytes: Uint8Array, opts: { maxRows?: number; maxUnpacked?: number } = {}): string[][] {
  if (/\.docx$/i.test(fileName)) return readDocxTables(bytes);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) throw new XlsxError('xls', 'legacy XLS is not supported');
  if (/\.xlsx$/i.test(fileName) || (bytes[0] === 0x50 && bytes[1] === 0x4b)) return readXlsx(bytes, opts);
  return parseCsv(decodeText(bytes), opts.maxRows);
}
