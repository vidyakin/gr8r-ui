/* Парсер входящего УПД XML (ФНС 5.03 / Приказ № 970@) и генератор 2-го титула покупателя (КНД 1115132; задача #1530). */
import { encodeCp1251, UPD_VERSION, type UpdFio } from './upd-xml';

export interface ParsedUpdParty {
  name: string;
  inn: string;
  kpp: string;
}

export interface ParsedUpdLine {
  n: number;
  name: string;
  code: string;
  unitCode: string;
  unitSymbol: string;
  qty: string;
  price: string;
  net: string;
  vatRate: string;
  vatAmount: string;
  total: string;
  gtin: string;
  markingCodes: string[];
}

export interface ParsedUpdXml {
  fileId: string;
  version: string;
  function: string;
  number: string;
  date: string;
  seller: ParsedUpdParty;
  buyer: ParsedUpdParty;
  totals: { net: string; vat: string; total: string };
  lines: ParsedUpdLine[];
}

export interface UpdBuyerTitleInput {
  sellerFileId: string;
  buyerInn: string;
  buyerKpp?: string;
  operation?: string;
  acceptedDate: string; // YYYY-MM-DD
  signer: { position?: string; fio: UpdFio };
  generatedAt?: Date;
}

/** Декодирует байты XML УПД (windows-1251 или utf-8 по заголовку XML) в строку */
export function decodeUpdXmlBytes(bytes: Uint8Array): string {
  const head = new TextDecoder('ascii', { fatal: false }).decode(bytes.subarray(0, 128));
  const isUtf8 = /encoding=["']utf-8["']/i.test(head);
  return new TextDecoder(isUtf8 ? 'utf-8' : 'windows-1251').decode(bytes);
}

const unescapeXml = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const escXml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function attr(tag: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, 'i');
  const m = tag.match(re);
  return m?.[1] ? unescapeXml(m[1]).trim() : '';
}

function firstTag(xml: string, name: string): string {
  const re = new RegExp(`<${name}(?=[\\s/>])[^>]*>`, 'i');
  return xml.match(re)?.[0] ?? '';
}

function firstBlock(xml: string, name: string): string {
  const re = new RegExp(`<${name}(?=[\\s/>])[^>]*>[\\s\\S]*?<\\/${name}>`, 'i');
  return xml.match(re)?.[0] ?? '';
}

function dotToIsoDate(raw: string): string {
  const m = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : raw;
}

function isoToDotDate(raw: string): string {
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : raw;
}

function parseParty(block: string): ParsedUpdParty {
  const ul = firstTag(block, 'СвЮЛУч');
  if (ul) {
    return { name: attr(ul, 'НаимОрг'), inn: attr(ul, 'ИННЮЛ'), kpp: attr(ul, 'КПП') };
  }
  const ip = firstTag(block, 'СвИП');
  if (ip) {
    const fioTag = firstTag(block, 'ФИО');
    const fio = [attr(fioTag, 'Фамилия'), attr(fioTag, 'Имя'), attr(fioTag, 'Отчество')].filter(Boolean).join(' ');
    return { name: fio || attr(ip, 'ИННФЛ'), inn: attr(ip, 'ИННФЛ'), kpp: '' };
  }
  return { name: '', inn: '', kpp: '' };
}

function normalizeVatRate(raw: string): string {
  const s = raw.replace('%', '').trim().toLowerCase();
  if (!s || s.includes('без')) return 'none';
  if (s === '20/120') return '20';
  if (s === '10/110') return '10';
  return s;
}

/** Разбирает XML входящего УПД (формат 5.03 / 5.01) в структурированный объект */
export function parseUpdXml(xmlOrBytes: string | Uint8Array): ParsedUpdXml {
  const xml = typeof xmlOrBytes === 'string' ? xmlOrBytes : decodeUpdXmlBytes(xmlOrBytes);
  const fileTag = firstTag(xml, 'Файл');
  const docTag = firstTag(xml, 'Документ');
  const sfTag = firstTag(xml, 'СвСчФакт');

  const sellerBlock = firstBlock(xml, 'СвПрод');
  const buyerBlock = firstBlock(xml, 'СвПокуп');
  const totalBlock = firstBlock(xml, 'ВсегоОпл');
  const totalTag = firstTag(totalBlock || xml, 'ВсегоОпл');
  const totalVatMatch = totalBlock.match(/<СумНал>([^<]+)<\/СумНал>/i);

  const rawLines = xml.match(/<СведТов(?=[\s/>])[\s\S]*?<\/СведТов>/gi) ?? [];
  const lines: ParsedUpdLine[] = rawLines.map((block, idx) => {
    const open = firstTag(block, 'СведТов');
    const dop = firstTag(block, 'ДопСведТов');
    const ident = firstTag(block, 'НомСредИдентТов');
    const vatMatch = block.match(/<СумНал>[\s\S]*?<СумНал>([^<]+)<\/СумНал>/i) ?? block.match(/<СумНал>([^<]+)<\/СумНал>/i);
    const kizMatches = [...block.matchAll(/<КИЗ>([^<]+)<\/КИЗ>/gi)].map(m => unescapeXml(m[1]!).trim());
    const nRaw = Number(attr(open, 'НомСтр'));
    return {
      n: Number.isFinite(nRaw) && nRaw > 0 ? nRaw : idx + 1,
      name: attr(open, 'НаимТов'),
      code: attr(dop, 'КодТов'),
      unitCode: attr(open, 'ОКЕИ_Тов') || '796',
      unitSymbol: attr(dop, 'НаимЕдИзм') || 'шт',
      qty: attr(open, 'КолТов') || '1',
      price: attr(open, 'ЦенаТов') || '0.00',
      net: attr(open, 'СтТовБезНДС') || '0.00',
      vatRate: normalizeVatRate(attr(open, 'НалСт')),
      vatAmount: vatMatch?.[1]?.trim() && !/без/i.test(vatMatch[1]) ? vatMatch[1].trim() : '0.00',
      total: attr(open, 'СтТовУчНал') || attr(open, 'СтТовБезНДС') || '0.00',
      gtin: attr(ident, 'ГТИН'),
      markingCodes: kizMatches,
    };
  });

  return {
    fileId: attr(fileTag, 'ИдФайл'),
    version: attr(fileTag, 'ВерсФорм') || UPD_VERSION,
    function: attr(docTag, 'Функция') || 'СЧФДОП',
    number: attr(sfTag, 'НомерДок') || attr(sfTag, 'НомерСчФ'),
    date: dotToIsoDate(attr(sfTag, 'ДатаДок') || attr(sfTag, 'ДатаСчФ')),
    seller: parseParty(sellerBlock),
    buyer: parseParty(buyerBlock),
    totals: {
      net: attr(totalTag, 'СтТовБезНДСВсего') || '0.00',
      vat: totalVatMatch?.[1]?.trim() && !/без/i.test(totalVatMatch[1]) ? totalVatMatch[1].trim() : '0.00',
      total: attr(totalTag, 'СтТовУчНалВсего') || attr(totalTag, 'СтТовБезНДСВсего') || '0.00',
    },
    lines,
  };
}

/** Собирает XML 2-го титула покупателя УПД (КНД 1115132, формат ФНС 5.03) в кодировке windows-1251 */
export function buildUpdBuyerTitleXml(input: UpdBuyerTitleInput): {
  fileId: string;
  fileName: string;
  xml: string;
  bytes: Uint8Array;
} {
  const at = input.generatedAt ?? new Date();
  const pad = (v: number) => String(v).padStart(2, '0');
  const ymd = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}`;
  const dotNow = `${pad(at.getDate())}.${pad(at.getMonth() + 1)}.${at.getFullYear()}`;
  const timeNow = `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`;
  const suffix = Math.random().toString(16).slice(2, 10).toUpperCase();
  const fileId = `ON_NSCHFDOPPOK_${input.buyerInn}_${ymd}_${suffix}`;
  const op = escXml(input.operation || 'Товары (работы, услуги) приняты без расхождений');
  const posAttr = input.signer.position ? ` Должн="${escXml(input.signer.position)}"` : '';
  const midAttr = input.signer.fio.middle ? ` Отчество="${escXml(input.signer.fio.middle)}"` : '';

  const xml = [
    '<?xml version="1.0" encoding="windows-1251"?>',
    `<Файл ИдФайл="${escXml(fileId)}" ВерсФорм="${UPD_VERSION}" ВерсПрог="FutureERP">`,
    `  <Документ КНД="1115132" ДатаИнфПок="${dotNow}" ВремИнфПок="${timeNow}">`,
    `    <СвПокПер>`,
    `      <ИдФайлИнфПр>${escXml(input.sellerFileId)}</ИдФайлИнфПр>`,
    `      <СодОпер СодОпер="${op}" ДатаПрин="${escXml(isoToDotDate(input.acceptedDate))}"/>`,
    `    </СвПокПер>`,
    `    <Подписант СпосПодтПолном="1"${posAttr}>`,
    `      <ФИО Фамилия="${escXml(input.signer.fio.last)}" Имя="${escXml(input.signer.fio.first)}"${midAttr}/>`,
    `    </Подписант>`,
    `  </Документ>`,
    `</Файл>`,
  ].join('\n');

  return { fileId, fileName: `${fileId}.xml`, xml, bytes: encodeCp1251(xml) };
}
