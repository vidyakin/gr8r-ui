/* УПД XML — файл обмена формата ФНС 5.03 (приказ ЕД-7-26/970@, задача 1382, п. 12 плана).
   Чистая сборка `сведения → текст XML`: ни базы, ни сети. Сведения о маркировке — по видам учёта:
   поэкземплярный (`milk`) передаёт коды идентификации `<КИЗ>` (01+GTIN+21+серийный номер), объёмно-сортовой
   (`cosmetics`) — GTIN и количество: `<ГТИН>` + `<НомСредИдентТов КолВедМарк>` (порядок из письма ФНС
   ЕА-4-26/6254@) либо, по согласованию с контрагентом, `<НомУпак>02{GTIN}37{количество}</НомУпак>`.
   Файл по формату — в кодировке windows-1251, поэтому рядом с текстом идёт `encodeCp1251`: объявленная
   кодировка обязана совпадать с байтами, иначе оператор ЭДО не прочитает кириллицу. */

/** Версия формата и код документа по КНД (информация продавца) */
export const UPD_VERSION = '5.03';
export const UPD_KND = '1115131';
/** «Наименование документа по факту хозяйственной жизни» для УПД */
export const UPD_FACT_NAME = 'Документ об отгрузке товаров (выполнении работ), передаче имущественных прав (документ об оказании услуг)';
export const UPD_CURRENCY = { code: '643', name: 'Российский рубль' } as const;

/** Коды стран ОКСМ для адреса участника (АдрИнф) */
const OKSM: Record<string, { code: string; name: string }> = {
  RU: { code: '643', name: 'РОССИЯ' },
  KZ: { code: '398', name: 'КАЗАХСТАН' },
  AE: { code: '784', name: 'ОБЪЕДИНЕННЫЕ АРАБСКИЕ ЭМИРАТЫ' },
};

export type UpdFunction = 'СЧФДОП' | 'ДОП';
export type UpdVolumeForm = 'count' | 'package';

/** ФИО подписанта и индивидуального предпринимателя: в формате это три отдельных атрибута */
export interface UpdFio {
  last: string;
  first: string;
  middle?: string;
}

/** Сторона сделки: организация (СвЮЛУч), ИП (СвИП) или физлицо (СвФЛУч) */
export interface UpdParty {
  kind: 'legal' | 'sole_proprietor' | 'individual';
  /** Полное наименование организации или ФИО предпринимателя */
  name: string;
  inn: string;
  kpp?: string;
  address?: string;
  /** Код страны из COUNTRY_CODES; по умолчанию RU */
  country?: string;
  /** ФИО для СвИП/СвФЛУч (у организации не нужно) */
  fio?: UpdFio;
  phone?: string;
  email?: string;
}

/** Сведения о маркировке строки: вид учёта задаёт, что уходит в УПД — коды или GTIN с количеством */
export interface UpdLineMarking {
  mode: 'instance' | 'volume';
  gtin: string;
  /** Коды идентификации (01+21) для поэкземплярного учёта — по одному на единицу товара */
  codes?: readonly string[];
  /** Количество маркированных единиц для объёмно-сортового учёта; по умолчанию — количество строки */
  markedQty?: number;
}

export interface UpdLine {
  /** Номер строки (графа 1) */
  n: number;
  name: string;
  /** Код и обозначение единицы измерения по ОКЕИ (графа 2 и 2а) */
  unitCode: string;
  unitSymbol: string;
  qty: string;
  price: string;
  /** Стоимость без НДС (графа 5) */
  net: string;
  vatAmount: string;
  /** Ставка НДС кодом документа: '20', '10', '0', '5', '7' или 'none' */
  vatRate: string;
  /** Стоимость с НДС (графа 9) */
  total: string;
  /** Артикул (КодТов в ДопСведТов) */
  code?: string;
  /** Строка — услуга/работа (ПрТовРаб=3), иначе имущество (1) */
  isService?: boolean;
  marking?: UpdLineMarking;
}

export interface UpdXmlInput {
  /** Номер документа (НомерДок) */
  number: string;
  /** Дата документа YYYY-MM-DD (ДатаДок) */
  date: string;
  kind: UpdFunction;
  seller: UpdParty;
  buyer: UpdParty;
  lines: readonly UpdLine[];
  totals: { net: string; vat: string; total: string };
  /** Наименование первичного документа (НаимДокОпр); по умолчанию «УПД» */
  documentName?: string;
  /** Содержание операции (СодОпер) */
  operation?: string;
  /** Основание отгрузки (ОснПер); без него пишется «БезДокОснПер» */
  basis?: { name: string; number: string; date: string } | null;
  signer: { position?: string; fio: UpdFio };
  /** Как передавать объёмно-сортовой учёт: количество (ГТИН) или упаковка (НомУпак) */
  volumeForm?: UpdVolumeForm;
  /** Идентификатор файла (ИдФайл); по умолчанию — ON_NSCHFDOPPR_… по номеру и дате документа */
  fileId?: string;
  /** Момент формирования файла (ДатаИнфПр/ВремИнфПр); по умолчанию — сейчас */
  generatedAt?: Date;
}

/** Ошибка сборки: код уходит в ответ API как 422, текст — разработчику и в лог */
export class UpdXmlError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'UpdXmlError';
  }
}

const pad = (value: number, width = 2) => String(value).padStart(width, '0');
/** Date → ДД.ММ.ГГГГ (ДатаИнфПр) */
const dotDate = (at: Date) => `${pad(at.getDate())}.${pad(at.getMonth() + 1)}.${at.getFullYear()}`;
/** Date → ЧЧ.ММ.СС (ВремИнфПр) */
const dotTime = (at: Date) => `${pad(at.getHours())}.${pad(at.getMinutes())}.${pad(at.getSeconds())}`;
/** YYYY-MM-DD → ДД.ММ.ГГГГ */
export function updDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) throw new UpdXmlError('upd_date_invalid', `Expected a date in YYYY-MM-DD, got "${iso}"`);
  return `${m[3]}.${m[2]}.${m[1]}`;
}

/** ГГГГММДД из даты документа — часть имени файла обмена */
const compactDate = (iso: string) => iso.replace(/-/g, '');

/** GUID 36 символов: имя файла по формату содержит его отдельным сегментом */
function guidOf(seed: string): string {
  // Детерминированный «GUID» из номера и даты документа: тот же УПД — то же имя файла, без crypto в shared
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0;
  }
  const hex = [h1, h2, (h1 ^ h2) >>> 0, (h1 + h2 * 7) >>> 0].map(n => n.toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(12, 15)}-a${hex.slice(15, 18)}-${hex.slice(18, 30)}`;
}

/** Идентификатор файла обмена: ON_NSCHFDOPPR_<A>_<O>_<ГГГГММДД>_<GUID>_<N2>_<N3>_<N4>_<N5>_<N6>_<N7>.
    A и O — идентификаторы получателя и отправителя у оператора ЭДО; без них пишутся нули.
    N3 = 1 — файл идёт в целях контроля движения товаров, подлежащих маркировке. */
export function updFileId(input: Pick<UpdXmlInput, 'number' | 'date' | 'lines'>): string {
  const marked = input.lines.some(line => !!line.marking);
  updDate(input.date); // дата проверяется здесь же: битая дата не должна попасть в имя файла
  return `ON_NSCHFDOPPR_000_000_${compactDate(input.date)}_${guidOf(`${input.number}|${input.date}|${input.lines.length}`)}_0_${marked ? 1 : 0}_0_0_0_00`;
}

/** Имя файла обмена: по формату повторяет ИдФайл (оператор ЭДО отклоняет файл с другим именем) */
export const updFileName = (fileId: string) => `${fileId}.xml`;

/** Экранирование текста и атрибута; управляющие символы, запрещённые XML 1.0, отбрасываются */
export function escapeXml(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Ставка НДС в терминах формата: 20 → «20%», none → «без НДС» */
export function updVatLabel(rate: string): string {
  const value = (rate ?? '').trim();
  if (!value || value === 'none') return 'без НДС';
  return `${value}%`;
}

const isVatFree = (rate: string) => updVatLabel(rate) === 'без НДС';

/** Проверка реквизитов стороны: без ИНН и наименования файл обмена не собрать */
function assertParty(party: UpdParty, role: 'seller' | 'buyer') {
  if (!party.name.trim()) throw new UpdXmlError(`upd_${role}_name_required`, `The ${role} name is required for the UPD`);
  const inn = party.inn.replace(/\s/g, '');
  if (!/^\d{10}(\d{2})?$/.test(inn)) throw new UpdXmlError(`upd_${role}_inn_invalid`, `The ${role} tax ID must contain 10 or 12 digits`);
  if (party.kind === 'legal' && inn.length !== 10) throw new UpdXmlError(`upd_${role}_inn_invalid`, `A legal entity must have a 10-digit tax ID`);
  if (party.kind !== 'legal' && inn.length !== 12) throw new UpdXmlError(`upd_${role}_inn_invalid`, `An entrepreneur must have a 12-digit tax ID`);
}

/** ФИО в СвИП/СвФЛУч: формат требует фамилию и имя отдельно; без разбора строка не годится */
function fioXml(fio: UpdFio | undefined, role: string): string {
  const last = fio?.last?.trim();
  const first = fio?.first?.trim();
  if (!last || !first) throw new UpdXmlError(`upd_${role}_fio_required`, `Enter the first and last name of the ${role}`);
  const middle = fio?.middle?.trim();
  return `<ФИО Фамилия="${escapeXml(last)}" Имя="${escapeXml(first)}"${middle ? ` Отчество="${escapeXml(middle)}"` : ''}/>`;
}

/** Блок ИдСв: организация — СвЮЛУч, предприниматель/физлицо — СвИП/СвФЛУч */
function idsXml(party: UpdParty, role: 'seller' | 'buyer'): string {
  const inn = party.inn.replace(/\s/g, '');
  if (party.kind === 'legal') {
    const kpp = party.kpp ? ` КПП="${escapeXml(party.kpp)}"` : '';
    return `<ИдСв><СвЮЛУч НаимОрг="${escapeXml(party.name)}" ИННЮЛ="${inn}"${kpp}/></ИдСв>`;
  }
  const tag = party.kind === 'individual' ? 'СвФЛУч' : 'СвИП';
  return `<ИдСв><${tag} ИННФЛ="${inn}">${fioXml(party.fio, role)}</${tag}></ИдСв>`;
}

/** Адрес: АдрИнф — текст адреса с кодом страны (не требует кодов региона, которых у нас нет) */
function addressXml(party: UpdParty): string {
  const country = OKSM[party.country ?? 'RU'] ?? OKSM.RU!;
  const text = party.address?.trim();
  const attrs = [`КодСтр="${country.code}"`, `НаимСтран="${country.name}"`, ...(text ? [`АдрТекст="${escapeXml(text)}"`] : [])];
  return `<Адрес><АдрИнф ${attrs.join(' ')}/></Адрес>`;
}

/** Участник сделки: ИдСв, Адрес (обязателен для СЧФ/СЧФДОП), Контакт */
function partyXml(tag: 'СвПрод' | 'СвПокуп', party: UpdParty, role: 'seller' | 'buyer', withAddress: boolean): string {
  assertParty(party, role);
  const contact = [party.phone ? `<Тлф>${escapeXml(party.phone)}</Тлф>` : '', party.email ? `<ЭлПочта>${escapeXml(party.email)}</ЭлПочта>` : ''].join('');
  return [
    `<${tag}>`,
    idsXml(party, role),
    ...(withAddress ? [addressXml(party)] : []),
    ...(contact ? [`<Контакт>${contact}</Контакт>`] : []),
    `</${tag}>`,
  ].join('');
}

/** Сведения о маркировке строки: КИЗ для поэкземплярного учёта, ГТИН/НомУпак — для объёмно-сортового */
function markingXml(line: UpdLine, volumeForm: UpdVolumeForm): string {
  const marking = line.marking!;
  const article = line.code?.trim();
  const attrs = ['ПрТовРаб="1"', ...(article ? [`КодТов="${escapeXml(article)}"`] : [])];
  if (marking.mode === 'volume') {
    const quantity = Math.trunc(marking.markedQty ?? Number(line.qty));
    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new UpdXmlError('upd_marking_qty_invalid', `Line ${line.n}: the marked quantity must be a positive whole number`);
    }
    if (volumeForm === 'package') {
      // Альтернатива по согласованию сторон: [02]GTIN[37]количество; атрибуты ГТИН и КолВедМарк тогда не заполняются
      return `<ДопСведТов ${attrs.join(' ')}><НомСредИдентТов><НомУпак>02${escapeXml(marking.gtin)}37${quantity}</НомУпак></НомСредИдентТов></ДопСведТов>`;
    }
    return `<ДопСведТов ${attrs.join(' ')} ГТИН="${escapeXml(marking.gtin)}"><НомСредИдентТов КолВедМарк="${quantity}"/></ДопСведТов>`;
  }
  const codes = (marking.codes ?? []).map(code => code.trim()).filter(Boolean);
  if (!codes.length) throw new UpdXmlError('upd_marking_codes_required', `Line ${line.n}: attach marking codes for an instance-tracked product`);
  return `<ДопСведТов ${attrs.join(' ')}><НомСредИдентТов>${codes.map(code => `<КИЗ>${escapeXml(code)}</КИЗ>`).join('')}</НомСредИдентТов></ДопСведТов>`;
}

/** Строка таблицы (СведТов): атрибуты, затем ДопСведТов, Акциз и СумНал — порядок из XSD формата */
function lineXml(line: UpdLine, volumeForm: UpdVolumeForm): string {
  if (!line.name.trim()) throw new UpdXmlError('upd_line_name_required', `Line ${line.n}: enter the product name`);
  const attrs = [
    `НомСтр="${line.n}"`,
    `НаимТов="${escapeXml(line.name)}"`,
    `ОКЕИ_Тов="${escapeXml(line.unitCode)}"`,
    `НаимЕдИзм="${escapeXml(line.unitSymbol)}"`,
    `КолТов="${escapeXml(line.qty)}"`,
    `ЦенаТов="${escapeXml(line.price)}"`,
    `СтТовБезНДС="${escapeXml(line.net)}"`,
    `НалСт="${escapeXml(updVatLabel(line.vatRate))}"`,
    `СтТовУчНал="${escapeXml(line.total)}"`,
  ];
  // ДопСведТов нужен при маркировке; для услуг — чтобы приёмная сторона видела вид операции
  const extra = line.marking
    ? markingXml(line, volumeForm)
    : line.isService || line.code
      ? `<ДопСведТов ПрТовРаб="${line.isService ? 3 : 1}"${line.code ? ` КодТов="${escapeXml(line.code)}"` : ''}/>`
      : '';
  const vat = isVatFree(line.vatRate)
    ? '<СумНал><БезНДС>без НДС</БезНДС></СумНал>'
    : `<СумНал><СумНал>${escapeXml(line.vatAmount)}</СумНал></СумНал>`;
  return `<СведТов ${attrs.join(' ')}>${extra}<Акциз><БезАкциз>без акциза</БезАкциз></Акциз>${vat}</СведТов>`;
}

/** Сборка файла обмена УПД (СЧФДОП или ДОП). Возвращает текст в «логической» кодировке: байты — encodeCp1251 */
export function buildUpdXml(input: UpdXmlInput): string {
  if (!input.number.trim()) throw new UpdXmlError('upd_number_required', 'Post the document first: the UPD requires a number');
  if (!input.lines.length) throw new UpdXmlError('upd_lines_required', 'The document has no lines to ship');
  const at = input.generatedAt ?? new Date();
  const date = updDate(input.date);
  const volumeForm = input.volumeForm ?? 'count';
  // СЧФДОП — счёт-фактура и передаточный документ: адреса сторон и валюта обязательны
  const withAddress = input.kind === 'СЧФДОП';
  const allVatFree = input.lines.every(line => isVatFree(line.vatRate));
  const totalVat = allVatFree ? '<БезНДС>без НДС</БезНДС>' : `<СумНал>${escapeXml(input.totals.vat)}</СумНал>`;
  const basis = input.basis
    ? `<ОснПер РеквНаимДок="${escapeXml(input.basis.name)}" РеквНомерДок="${escapeXml(input.basis.number)}" РеквДатаДок="${escapeXml(updDate(input.basis.date))}"/>`
    : '<БезДокОснПер>1</БезДокОснПер>';
  const signerPosition = input.signer.position?.trim();
  const docAttrs = [
    `КНД="${UPD_KND}"`,
    `Функция="${input.kind}"`,
    `ПоФактХЖ="${escapeXml(UPD_FACT_NAME)}"`,
    `НаимДокОпр="${escapeXml(input.documentName ?? 'УПД')}"`,
    `ДатаИнфПр="${dotDate(at)}"`,
    `ВремИнфПр="${dotTime(at)}"`,
    `НаимЭконСубСост="${escapeXml(input.seller.name)}"`,
  ];
  const fileId = input.fileId ?? updFileId(input);
  const body = [
    `<?xml version="1.0" encoding="windows-1251"?>`,
    `<Файл ИдФайл="${escapeXml(fileId)}" ВерсФорм="${UPD_VERSION}" ВерсПрог="gr8r-ui">`,
    `<Документ ${docAttrs.join(' ')}>`,
    `<СвСчФакт НомерДок="${escapeXml(input.number)}" ДатаДок="${date}">`,
    partyXml('СвПрод', input.seller, 'seller', withAddress),
    partyXml('СвПокуп', input.buyer, 'buyer', withAddress),
    // Валюта расчётов: всех наших документов — рубль (КодОКВ 643)
    `<ДенИзм КодОКВ="${UPD_CURRENCY.code}" НаимОКВ="${UPD_CURRENCY.name}"/>`,
    `</СвСчФакт>`,
    `<ТаблСчФакт>`,
    ...input.lines.map(line => lineXml(line, volumeForm)),
    `<ВсегоОпл СтТовБезНДСВсего="${escapeXml(input.totals.net)}" СтТовУчНалВсего="${escapeXml(input.totals.total)}"><СумНалВсего>${totalVat}</СумНалВсего></ВсегоОпл>`,
    `</ТаблСчФакт>`,
    `<СвПродПер><СвПер СодОпер="${escapeXml(input.operation ?? 'Товары переданы')}" ДатаПер="${date}">${basis}</СвПер></СвПродПер>`,
    `<Подписант СпосПодтПолном="1">${signerPosition ? `<Должн>${escapeXml(signerPosition)}</Должн>` : ''}${fioXml(input.signer.fio, 'signer')}</Подписант>`,
    `</Документ>`,
    `</Файл>`,
  ];
  return `${body.join('\n')}\n`;
}

/* ---------------- windows-1251: объявленная кодировка обязана совпасть с байтами ---------------- */

/** Символы вне Latin-1 и кириллицы, которые есть в CP1251 (типографика и №); остальные — ошибка сборки */
const CP1251_EXTRA: Record<number, number> = {
  0x0401: 0xa8, 0x0451: 0xb8, // Ё, ё
  0x2116: 0xb9, // №
  0x2013: 0x96, 0x2014: 0x97, // –, —
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, // кавычки
  0x2026: 0x85, 0x2022: 0x95, 0x20ac: 0x88, // …, •, €
  0x00a0: 0xa0, 0x00ab: 0xab, 0x00bb: 0xbb, 0x00b0: 0xb0, 0x00b7: 0xb7,
};

/** Код CP1251 для символа; null — символа в кодировке нет */
export function cp1251Code(char: string): number | null {
  const cp = char.codePointAt(0)!;
  if (cp < 0x80) return cp;
  if (cp >= 0x0410 && cp <= 0x044f) return cp - 0x350; // А-я → 0xC0-0xFF
  const extra = CP1251_EXTRA[cp];
  if (extra !== undefined) return extra;
  // Остальное из Latin-1 совпадает с Unicode (0xA0-0xFF)
  if (cp >= 0xa0 && cp <= 0xff) return cp;
  return null;
}

/** Текст → байты windows-1251. Непредставимый символ — ошибка: молча испортить наименование товара хуже */
export function encodeCp1251(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length);
  let out = 0;
  for (const char of text) {
    const code = cp1251Code(char);
    if (code === null) {
      throw new UpdXmlError('upd_encoding_failed', `Character "U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}" cannot be represented in windows-1251`);
    }
    bytes[out++] = code;
  }
  return bytes.subarray(0, out);
}
