/* Извлечение чистого текста из документов раздела «Документы» (TipTap JSON, DOCX, PDF) и нарезка на чанки для FTS/RAG. */
import { inflateRawSync, inflateSync } from 'node:zlib';

const dec = new TextDecoder('utf-8');

/** Удаляет NUL-байты, непечатные управляющие символы (кроме \n, \r, \t) и одиночные суррогаты UTF-16 для безопасной записи в Postgres text */
export function sanitizePgText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
}

/* ---------------- TipTap JSON ---------------- */

interface TipTapNode {
  type?: string;
  text?: string;
  content?: TipTapNode[];
  attrs?: Record<string, unknown>;
}

function collectInlineText(node: TipTapNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (!Array.isArray(node.content)) return '';
  return node.content.map(collectInlineText).join('');
}

function renderTipTapNode(node: TipTapNode): string {
  const type = node.type ?? '';
  if (type === 'text') return node.text ?? '';
  if (type === 'hardBreak') return '\n';
  if (type === 'horizontalRule') return '---';

  const children = Array.isArray(node.content) ? node.content : [];

  if (type === 'paragraph' || type === 'heading') {
    return children.map(collectInlineText).join('').trim();
  }
  if (type === 'codeBlock') {
    return children.map(collectInlineText).join('').trimEnd();
  }
  if (type === 'bulletList') {
    return children
      .map(item => {
        const text = renderTipTapChildren(item, '\n').trim();
        return text ? `- ${text}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (type === 'orderedList') {
    const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
    return children
      .map((item, idx) => {
        const text = renderTipTapChildren(item, '\n').trim();
        return text ? `${start + idx}. ${text}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (type === 'taskList') {
    return children
      .map(item => {
        const checked = item.attrs?.checked === true ? 'x' : ' ';
        const text = renderTipTapChildren(item, '\n').trim();
        return text ? `[${checked}] ${text}` : '';
      })
      .filter(Boolean)
      .join('\n');
  }
  if (type === 'table') {
    return children
      .map(row => {
        const cells = Array.isArray(row.content) ? row.content : [];
        return cells
          .map(cell => renderTipTapChildren(cell, ' ').replace(/\s+/g, ' ').trim())
          .join(' | ')
          .trim();
      })
      .filter(Boolean)
      .join('\n');
  }
  if (type === 'blockquote') {
    return renderTipTapChildren(node, '\n');
  }
  return renderTipTapChildren(node, '\n\n');
}

function renderTipTapChildren(node: TipTapNode, sep: string): string {
  if (!Array.isArray(node.content)) return '';
  return node.content.map(renderTipTapNode).filter(Boolean).join(sep);
}

/** Рекурсивно извлекает чистый структурированный текст из TipTap JSON */
export function extractTextFromTipTap(json: unknown): string {
  if (!json || typeof json !== 'object') return '';
  const text = renderTipTapNode(json as TipTapNode);
  return sanitizePgText(text.replace(/\n{3,}/g, '\n\n').trim());
}

/* ---------------- DOCX (ZIP + XML) ---------------- */

const MAX_DOCX_UNPACKED = 40 * 1024 * 1024;
const MAX_ZIP_FILES = 20000;

function unXml(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

function readZipEntries(bytes: Uint8Array, keep: (name: string) => boolean): Map<string, Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Invalid archive: not a zip archive');
  const count = v.getUint16(eocd + 10, true);
  if (count > MAX_ZIP_FILES) throw new Error('Invalid archive: too many files in archive');
  let p = v.getUint32(eocd + 16, true);
  const out = new Map<string, Uint8Array>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('Invalid archive: broken zip directory');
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
    if (total > MAX_DOCX_UNPACKED) throw new Error('Invalid archive: unpacked size exceeds limit');
    const dataStart = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const raw = bytes.subarray(dataStart, dataStart + csize);
    if (method === 0) out.set(name, raw);
    else if (method === 8) out.set(name, new Uint8Array(inflateRawSync(raw, { maxOutputLength: MAX_DOCX_UNPACKED })));
    else throw new Error(`Invalid archive: unsupported compression method ${method}`);
  }
  return out;
}

function readZipEntry(bytes: Uint8Array, targetName: string): Uint8Array | null {
  return readZipEntries(bytes, name => name === targetName).get(targetName) ?? null;
}

function extractDocxParagraphs(xml: string, joinWith = '\n'): string {
  const paras: string[] = [];
  for (const pm of xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)) {
    const inner = (pm[1] ?? '').replace(/<w:tab\b[^>]*\/>/g, ' ').replace(/<w:br\b[^>]*\/>/g, '\n');
    const text = unXml([...inner.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map(m => m[1] ?? '').join('')).trim();
    if (text) paras.push(text);
  }
  return paras.join(joinWith);
}

function extractDocxTable(tblXml: string): string {
  const rows: string[] = [];
  for (const rm of tblXml.matchAll(/<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g)) {
    const cells: string[] = [];
    for (const cm of (rm[1] ?? '').matchAll(/<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g)) {
      const cell = extractDocxParagraphs(cm[1] ?? '', ' ').replace(/\s+/g, ' ').trim();
      cells.push(cell);
    }
    if (cells.some(Boolean)) rows.push(cells.join(' | ').trim());
  }
  return rows.join('\n');
}

/** Распаковывает word/document.xml из DOCX и извлекает параграфы и таблицы с сохранением переносов */
export function extractTextFromDocx(buf: Uint8Array): string {
  const docBytes = readZipEntry(buf, 'word/document.xml');
  if (!docBytes) throw new Error('Invalid DOCX: missing word/document.xml');
  const xml = dec.decode(docBytes);

  const blocks: string[] = [];
  const re = /<w:tbl\b[^>]*>|<\/w:tbl>/g;
  let depth = 0;
  let tblStart = 0;
  let cursor = 0;
  for (let m: RegExpExecArray | null; (m = re.exec(xml)); ) {
    if (m[0][1] === '/') {
      depth--;
      if (depth === 0) {
        const tblText = extractDocxTable(xml.slice(tblStart, m.index));
        if (tblText) blocks.push(tblText);
        cursor = m.index + m[0].length;
      }
    } else if (depth++ === 0) {
      const before = extractDocxParagraphs(xml.slice(cursor, m.index), '\n\n');
      if (before) blocks.push(before);
      tblStart = m.index + m[0].length;
    }
  }
  const tail = extractDocxParagraphs(xml.slice(cursor), '\n\n');
  if (tail) blocks.push(tail);
  return sanitizePgText(blocks.join('\n\n').replace(/\n{3,}/g, '\n\n').trim());
}

/* ---------------- XLSX (ZIP + XML) ---------------- */

const MAX_XLSX_CHARS = 1_000_000;

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const text = unXml([...(si[1] ?? '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => m[1] ?? '').join(''));
    strings.push(text);
  }
  return strings;
}

/** Распаковывает xl/sharedStrings.xml и xl/worksheets/sheet*.xml из XLSX и извлекает ячейки построчно */
export function extractTextFromXlsx(buf: Uint8Array): string {
  const files = readZipEntries(buf, name => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  const ssBytes = files.get('xl/sharedStrings.xml');
  const shared = ssBytes ? parseSharedStrings(dec.decode(ssBytes)) : [];

  const sheetNames = [...files.keys()]
    .filter(n => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

  const sheetsOut: string[] = [];
  let totalChars = 0;

  for (const name of sheetNames) {
    if (totalChars >= MAX_XLSX_CHARS) break;
    const xml = dec.decode(files.get(name)!);
    const rowsOut: string[] = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      if (totalChars >= MAX_XLSX_CHARS) break;
      const cells: string[] = [];
      for (const cm of (rm[1] ?? '').matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cm[1] ?? '';
        const inner = cm[2] ?? '';
        const typeMatch = /\bt="([^"]*)"/.exec(attrs);
        const type = typeMatch?.[1] ?? '';
        let val = '';
        if (type === 'inlineStr') {
          val = unXml([...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => m[1] ?? '').join(''));
        } else {
          const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          const rawVal = vMatch?.[1] ?? '';
          if (type === 's') {
            const idx = Number(rawVal);
            val = Number.isInteger(idx) && idx >= 0 && idx < shared.length ? (shared[idx] ?? '') : '';
          } else {
            val = unXml(rawVal);
          }
        }
        const trimmed = val.replace(/\s+/g, ' ').trim();
        if (trimmed) cells.push(trimmed);
      }
      if (cells.length) {
        const line = cells.join('\t');
        rowsOut.push(line);
        totalChars += line.length;
      }
    }
    if (rowsOut.length) sheetsOut.push(rowsOut.join('\n'));
  }

  return sanitizePgText(sheetsOut.join('\n\n').replace(/\n{3,}/g, '\n\n').trim());
}

/* ---------------- PDF ---------------- */

function decodePdfLiteral(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[++i];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b' || next === 'f') out += ' ';
    else if (next >= '0' && next <= '7') {
      const oct = raw.slice(i, i + 3).match(/^[0-7]{1,3}/)![0];
      out += String.fromCharCode(parseInt(oct, 8));
      i += oct.length - 1;
    } else if (next !== '\n' && next !== '\r') {
      out += next;
    }
  }
  return out;
}

const MAX_FALLBACK_PDF_STREAM_BYTES = 2 * 1024 * 1024;
const MAX_FALLBACK_PDF_CHARS = 500_000;

function extractPdfTextFallback(buf: Uint8Array): string {
  const raw = Buffer.from(buf).toString('latin1');
  const parts: string[] = [];
  let totalChars = 0;
  let pos = 0;

  while (pos < raw.length && totalChars < MAX_FALLBACK_PDF_CHARS) {
    const streamIdx = raw.indexOf('stream', pos);
    if (streamIdx < 0) break;
    let bodyStart = streamIdx + 6;
    if (raw[bodyStart] === '\r' && raw[bodyStart + 1] === '\n') bodyStart += 2;
    else if (raw[bodyStart] === '\n' || raw[bodyStart] === '\r') bodyStart += 1;
    else {
      pos = bodyStart;
      continue;
    }
    const endIdx = raw.indexOf('endstream', bodyStart);
    if (endIdx < 0) break;
    pos = endIdx + 9;

    const streamLen = endIdx - bodyStart;
    if (streamLen <= 0 || streamLen > MAX_FALLBACK_PDF_STREAM_BYTES) continue;

    let text = raw.slice(bodyStart, endIdx);
    try {
      const chunk = Buffer.from(text, 'latin1');
      text = inflateSync(chunk, { maxOutputLength: MAX_FALLBACK_PDF_STREAM_BYTES }).toString('latin1');
    } catch {
      // не сжато zlib или превышен лимит — читаем как есть (или пропускаем бинарный поток)
    }

    let btPos = 0;
    while (btPos < text.length && totalChars < MAX_FALLBACK_PDF_CHARS) {
      const bt = text.indexOf('BT', btPos);
      if (bt < 0) break;
      const et = text.indexOf('ET', bt + 2);
      if (et < 0) break;
      btPos = et + 2;
      const block = text.slice(bt + 2, et);
      const lineParts: string[] = [];
      for (const lit of block.matchAll(/\((?:\\.|[^\\()])*\)/g)) {
        const s = sanitizePgText(decodePdfLiteral(lit[0].slice(1, -1)));
        if (s.trim()) lineParts.push(s);
      }
      if (lineParts.length) {
        const line = lineParts.join(' ');
        parts.push(line);
        totalChars += line.length;
      }
    }
  }
  return sanitizePgText(parts.join('\n').replace(/\n{3,}/g, '\n\n').trim());
}

/** Извлекает текст со всех страниц PDF через @firecrawl/pdf-inspector (с fallback на текстовые потоки) */
export async function extractTextFromPdf(buf: Uint8Array): Promise<string> {
  try {
    const modName = '@firecrawl/pdf-inspector';
    const mod = (await import(modName)) as {
      classifyPdfAsync: (buf: Buffer) => Promise<{ pageCount: number; pdfType: string }>;
      extractPagesMarkdownAsync: (buf: Buffer) => Promise<{ pages: { page: number; markdown: string }[] }>;
    };
    const nodeBuf = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength);
    const cls = await mod.classifyPdfAsync(nodeBuf);
    if (cls.pageCount === 0 || /scanned|image/i.test(cls.pdfType)) return '';
    const { pages } = await mod.extractPagesMarkdownAsync(nodeBuf);
    return sanitizePgText(
      pages
        .map((p: { markdown: string }) => p.markdown.trim())
        .filter(Boolean)
        .join('\n\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    );
  } catch {
    return extractPdfTextFallback(buf);
  }
}

/* ---------------- Chunking ---------------- */

/** Нарезает текст на чанки по границам абзацев/предложений с перекрытием, отфильтровывая пустые */
export function chunkText(text: string, chunkSize = 1000, overlap = 150): string[] {
  const clean = sanitizePgText(text).trim();
  if (!clean) return [];
  const size = Math.max(1, chunkSize);
  const safeOverlap = Math.max(0, Math.min(overlap, size - 1));
  if (clean.length <= size) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + size);
    if (end < clean.length) {
      const window = clean.slice(start, end);
      const minCut = Math.floor(size * 0.4);
      const para = window.lastIndexOf('\n\n');
      const line = window.lastIndexOf('\n');
      const sent = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
      const space = window.lastIndexOf(' ');
      if (para >= minCut) end = start + para + 2;
      else if (line >= minCut) end = start + line + 1;
      else if (sent >= minCut) end = start + sent + 2;
      else if (space >= minCut) end = start + space + 1;
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    const nextStart = end - safeOverlap;
    start = nextStart > start ? nextStart : end;
  }
  return chunks;
}
