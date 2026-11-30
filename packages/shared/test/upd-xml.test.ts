/* УПД XML формата ФНС 5.03 (задача 1382, п. 12 плана): структура файла обмена, сведения о маркировке по видам учёта,
   экранирование и кодировка windows-1251. Генератор чистый, поэтому проверяется без базы. */
import { describe, expect, test } from 'bun:test';
import {
  UpdXmlError, buildUpdXml, cp1251Code, encodeCp1251, escapeXml, updDate, updFileId, updFileName, updVatLabel,
  type UpdLine, type UpdParty, type UpdXmlInput,
} from '../src/upd-xml';

const gtin = '00012345600012';
const milkCode = (serial: string) => `01${gtin}21${serial}`;

const seller: UpdParty = {
  kind: 'legal', name: 'ООО «Молочный дом»', inn: '7707083893', kpp: '773101001',
  address: 'г Москва, ул. Складская, д. 1', country: 'RU', email: 'sales@milk.test',
};
const buyer: UpdParty = {
  kind: 'legal', name: 'ООО «Розница»', inn: '7736207543', kpp: '773601001', address: 'г Москва, пр-т Мира, д. 10',
};
const fio = { last: 'Иванов', first: 'Пётр', middle: 'Сергеевич' };

function goods(over: Partial<UpdLine> = {}): UpdLine {
  return {
    n: 1, name: 'Молоко 3,2% 1 л', unitCode: '796', unitSymbol: 'шт', qty: '2.000', price: '50.00',
    net: '100.00', vatAmount: '10.00', vatRate: '10', total: '110.00', code: 'MILK-01', ...over,
  };
}

function input(over: Partial<UpdXmlInput> = {}): UpdXmlInput {
  return {
    number: 'РТ-000123',
    date: '2026-11-30',
    kind: 'СЧФДОП',
    seller,
    buyer,
    lines: [goods({ marking: { mode: 'instance', gtin, codes: [milkCode('AAA111'), milkCode('BBB222')] } })],
    totals: { net: '100.00', vat: '10.00', total: '110.00' },
    signer: { position: 'Генеральный директор', fio },
    generatedAt: new Date('2026-11-30T09:15:02'),
    ...over,
  };
}

const tags = (xml: string) => [...xml.matchAll(/<([А-Яа-яA-Za-z_][А-Яа-яA-Za-z0-9_.]*)/g)].map(m => m[1]!);
const attr = (xml: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(xml)?.[1];

describe('escapeXml и служебные значения', () => {
  test('экранирует спецсимволы XML и выкидывает запрещённые управляющие символы', () => {
    expect(escapeXml(`ООО "Ромашка" & <Ко> 'тест'`)).toBe('ООО &quot;Ромашка&quot; &amp; &lt;Ко&gt; &apos;тест&apos;');
    expect(escapeXml('молоко\u0001\u0008\u001f 1 л')).toBe('молоко 1 л');
    // перевод строки и табуляция — допустимые символы XML 1.0
    expect(escapeXml('a\nb\tc')).toBe('a\nb\tc');
  });

  test('дата, ставка НДС и имя файла обмена', () => {
    expect(updDate('2026-11-30')).toBe('30.11.2026');
    expect(() => updDate('30.11.2026')).toThrow(UpdXmlError);
    expect(updVatLabel('20')).toBe('20%');
    expect(updVatLabel('none')).toBe('без НДС');
    expect(updVatLabel('')).toBe('без НДС');
    const id = updFileId({ number: 'РТ-1', date: '2026-11-30', lines: [goods({ marking: { mode: 'instance', gtin, codes: ['x'] } })] });
    // префикс, нулевые идентификаторы участников, дата, GUID, признаки: N3=1 — контроль маркировки
    expect(id).toMatch(/^ON_NSCHFDOPPR_000_000_20261130_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}_0_1_0_0_0_00$/);
    expect(id.length).toBe('ON_NSCHFDOPPR_000_000_20261130_'.length + 36 + '_0_1_0_0_0_00'.length);
    expect(updFileName(id)).toBe(`${id}.xml`);
    // без маркируемых строк N3 = 0
    expect(updFileId({ number: 'РТ-1', date: '2026-11-30', lines: [goods()] })).toContain('_0_0_0_0_0_00');
    // тот же документ — тот же идентификатор файла
    expect(updFileId({ number: 'РТ-1', date: '2026-11-30', lines: [] })).toBe(updFileId({ number: 'РТ-1', date: '2026-11-30', lines: [] }));
  });
});

describe('Структура УПД (СЧФДОП) с поэкземплярной маркировкой', () => {
  const xml = buildUpdXml(input());

  test('объявление, корень и обязательные реквизиты документа', () => {
    expect(xml.startsWith('<?xml version="1.0" encoding="windows-1251"?>\n')).toBe(true);
    expect(attr(xml, 'ВерсФорм')).toBe('5.03');
    expect(attr(xml, 'КНД')).toBe('1115131');
    expect(attr(xml, 'Функция')).toBe('СЧФДОП');
    expect(attr(xml, 'НомерДок')).toBe('РТ-000123');
    expect(attr(xml, 'ДатаДок')).toBe('30.11.2026');
    expect(attr(xml, 'ДатаИнфПр')).toBe('30.11.2026');
    expect(attr(xml, 'ВремИнфПр')).toBe('09.15.02');
    expect(attr(xml, 'НаимЭконСубСост')).toBe('ООО «Молочный дом»');
    expect(xml.trimEnd().endsWith('</Файл>')).toBe(true);
  });

  test('стороны сделки: СвЮЛУч с ИНН и КПП, адрес и контакт', () => {
    const sellerXml = /<СвПрод>([\s\S]*?)<\/СвПрод>/.exec(xml)![1]!;
    expect(attr(sellerXml, 'НаимОрг')).toBe('ООО «Молочный дом»');
    expect(attr(sellerXml, 'ИННЮЛ')).toBe('7707083893');
    expect(attr(sellerXml, 'КПП')).toBe('773101001');
    expect(attr(sellerXml, 'КодСтр')).toBe('643');
    expect(attr(sellerXml, 'НаимСтран')).toBe('РОССИЯ');
    expect(attr(sellerXml, 'АдрТекст')).toBe('г Москва, ул. Складская, д. 1');
    expect(sellerXml).toContain('<ЭлПочта>sales@milk.test</ЭлПочта>');
    const buyerXml = /<СвПокуп>([\s\S]*?)<\/СвПокуп>/.exec(xml)![1]!;
    expect(attr(buyerXml, 'ИННЮЛ')).toBe('7736207543');
    expect(attr(xml, 'КодОКВ')).toBe('643');
    expect(attr(xml, 'НаимОКВ')).toBe('Российский рубль');
  });

  test('порядок элементов строки совпадает со схемой: СведТов → ДопСведТов → Акциз → СумНал', () => {
    const lineXml = /<СведТов[\s\S]*?<\/СведТов>/.exec(xml)![0];
    // Порядок детей СведТов из XSD: ДопСведТов → Акциз → СумНал (вложенный СумНал/СумНал — значение налога)
    const order = [...new Set(tags(lineXml))].filter(tag => ['СведТов', 'ДопСведТов', 'НомСредИдентТов', 'Акциз', 'СумНал'].includes(tag));
    expect(order).toEqual(['СведТов', 'ДопСведТов', 'НомСредИдентТов', 'Акциз', 'СумНал']);
    expect(lineXml.indexOf('<ДопСведТов')).toBeLessThan(lineXml.indexOf('<Акциз'));
    expect(lineXml.indexOf('<Акциз')).toBeLessThan(lineXml.indexOf('<СумНал'));
    expect(attr(lineXml, 'НомСтр')).toBe('1');
    expect(attr(lineXml, 'ОКЕИ_Тов')).toBe('796');
    expect(attr(lineXml, 'НаимЕдИзм')).toBe('шт');
    expect(attr(lineXml, 'КолТов')).toBe('2.000');
    expect(attr(lineXml, 'НалСт')).toBe('10%');
    expect(attr(lineXml, 'СтТовУчНал')).toBe('110.00');
    expect(lineXml).toContain('<БезАкциз>без акциза</БезАкциз>');
    expect(lineXml).toContain('<СумНал><СумНал>10.00</СумНал></СумНал>');
  });

  test('коды экземпляров уходят элементами КИЗ (короткие коды 01+21)', () => {
    expect(xml).toContain('<ДопСведТов ПрТовРаб="1" КодТов="MILK-01"><НомСредИдентТов>');
    expect(xml).toContain(`<КИЗ>${milkCode('AAA111')}</КИЗ>`);
    expect(xml).toContain(`<КИЗ>${milkCode('BBB222')}</КИЗ>`);
    // у поэкземплярного учёта нет ни GTIN-атрибута, ни количества
    expect(xml).not.toContain('ГТИН=');
    expect(xml).not.toContain('КолВедМарк');
  });

  test('итоги и передача товаров: ВсегоОпл и СвПродПер', () => {
    const totalXml = /<ВсегоОпл[^>]*>[\s\S]*?<\/ВсегоОпл>/.exec(xml)![0];
    expect(attr(totalXml, 'СтТовБезНДСВсего')).toBe('100.00');
    expect(attr(totalXml, 'СтТовУчНалВсего')).toBe('110.00');
    expect(totalXml).toContain('<СумНал>10.00</СумНал>');
    expect(xml).toContain('<СвПер СодОпер="Товары переданы" ДатаПер="30.11.2026"><БезДокОснПер>1</БезДокОснПер></СвПер>');
  });

  test('подписант: должность и ФИО тремя атрибутами, способ подтверждения полномочий 1', () => {
    const signer = /<Подписант[^>]*>[\s\S]*?<\/Подписант>/.exec(xml)![0];
    expect(attr(signer, 'СпосПодтПолном')).toBe('1');
    expect(signer).toContain('<Должн>Генеральный директор</Должн>');
    expect(attr(signer, 'Фамилия')).toBe('Иванов');
    expect(attr(signer, 'Имя')).toBe('Пётр');
    expect(attr(signer, 'Отчество')).toBe('Сергеевич');
  });
});

describe('Сведения о маркировке по видам учёта', () => {
  const cream = (over: Partial<UpdLine> = {}) => goods({
    n: 1, name: 'Крем для рук 75 мл', unitCode: '796', unitSymbol: 'шт', qty: '12.000', code: 'CREAM-01',
    net: '600.00', vatAmount: '120.00', vatRate: '20', total: '720.00',
    marking: { mode: 'volume', gtin }, ...over,
  });

  test('объёмно-сортовой учёт: GTIN и количество (ГТИН + КолВедМарк), коды экземпляров не нужны', () => {
    const xml = buildUpdXml(input({ lines: [cream()], totals: { net: '600.00', vat: '120.00', total: '720.00' } }));
    expect(xml).toContain(`<ДопСведТов ПрТовРаб="1" КодТов="CREAM-01" ГТИН="${gtin}"><НомСредИдентТов КолВедМарк="12"/></ДопСведТов>`);
    expect(xml).not.toContain('<КИЗ>');
    expect(attr(xml, 'КолТов')).toBe('12.000');
  });

  test('альтернатива по согласованию сторон: количество внутри НомУпак 02…37…', () => {
    const xml = buildUpdXml(input({ lines: [cream()], volumeForm: 'package', totals: { net: '600.00', vat: '120.00', total: '720.00' } }));
    expect(xml).toContain(`<НомСредИдентТов><НомУпак>02${gtin}3712</НомУпак></НомСредИдентТов>`);
    // вместе с НомУпак атрибуты ГТИН и КолВедМарк не заполняются
    expect(xml).not.toContain('ГТИН=');
    expect(xml).not.toContain('КолВедМарк');
  });

  test('немаркируемый товар и услуга обходятся без блока кодов', () => {
    const plain = buildUpdXml(input({ lines: [goods({ marking: undefined })] }));
    expect(plain).not.toContain('<НомСредИдентТов>');
    expect(plain).toContain('<ДопСведТов ПрТовРаб="1" КодТов="MILK-01"/>');
    const service = buildUpdXml(input({ lines: [goods({ marking: undefined, isService: true, unitCode: '876', unitSymbol: 'усл' })] }));
    expect(service).toContain('<ДопСведТов ПрТовРаб="3" КодТов="MILK-01"/>');
  });

  test('без кодов поэкземплярной строки и с дробным количеством файл не собирается', () => {
    expect(() => buildUpdXml(input({ lines: [goods({ marking: { mode: 'instance', gtin, codes: [] } })] })))
      .toThrow(/attach marking codes/);
    expect(() => buildUpdXml(input({ lines: [cream({ marking: { mode: 'volume', gtin, markedQty: 0 } })] })))
      .toThrow(UpdXmlError);
  });
});

describe('НДС, ДОП и реквизиты сторон', () => {
  test('без НДС: БезНДС в строке и в итогах', () => {
    const xml = buildUpdXml(input({
      lines: [goods({ vatRate: 'none', vatAmount: '0.00', net: '100.00', total: '100.00' })],
      totals: { net: '100.00', vat: '0.00', total: '100.00' },
    }));
    expect(attr(xml, 'НалСт')).toBe('без НДС');
    expect(xml).toContain('<СумНал><БезНДС>без НДС</БезНДС></СумНал>');
    expect(xml).toContain('<СумНалВсего><БезНДС>без НДС</БезНДС></СумНалВсего>');
  });

  test('ДОП без адресов сторон и с основанием отгрузки', () => {
    const xml = buildUpdXml(input({
      kind: 'ДОП',
      seller: { ...seller, address: undefined, email: undefined },
      buyer: { ...buyer, address: undefined },
      basis: { name: 'Заказ покупателя', number: 'ЗК-7', date: '2026-11-20' },
    }));
    expect(attr(xml, 'Функция')).toBe('ДОП');
    expect(xml).not.toContain('<Адрес>');
    expect(xml).toContain('<ОснПер РеквНаимДок="Заказ покупателя" РеквНомерДок="ЗК-7" РеквДатаДок="20.11.2026"/>');
  });

  test('предприниматель передаётся СвИП с ФИО, ИНН из 12 цифр проверяется', () => {
    const xml = buildUpdXml(input({ buyer: { kind: 'sole_proprietor', name: 'ИП Петров', inn: '770912345678', fio: { last: 'Петров', first: 'Иван' } } }));
    expect(xml).toContain('<ИдСв><СвИП ИННФЛ="770912345678"><ФИО Фамилия="Петров" Имя="Иван"/></СвИП></ИдСв>');
    expect(() => buildUpdXml(input({ buyer: { kind: 'sole_proprietor', name: 'ИП', inn: '7707083893', fio } }))).toThrow(UpdXmlError);
    expect(() => buildUpdXml(input({ seller: { ...seller, inn: '' } }))).toThrow(/tax ID/);
    expect(() => buildUpdXml(input({ seller: { ...seller, name: '  ' } }))).toThrow(/name is required/);
  });

  test('пустой номер, отсутствие строк и подписант без ФИО — ошибки сборки, а не битый файл', () => {
    expect(() => buildUpdXml(input({ number: '' }))).toThrow(/requires a number/);
    expect(() => buildUpdXml(input({ lines: [] }))).toThrow(/no lines/);
    expect(() => buildUpdXml(input({ signer: { fio: { last: 'Иванов', first: '' } } }))).toThrow(/first and last name/);
  });
});

describe('Кодировка windows-1251', () => {
  test('кириллица, спецсимволы и Latin-1 кодируются ожидаемыми байтами', () => {
    expect([...encodeCp1251('АБВЯабвя')]).toEqual([0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe1, 0xe2, 0xff]);
    expect([...encodeCp1251('Ёё№«»—…')]).toEqual([0xa8, 0xb8, 0xb9, 0xab, 0xbb, 0x97, 0x85]);
    expect([...encodeCp1251('A1 +%')]).toEqual([0x41, 0x31, 0x20, 0x2b, 0x25]);
    expect(cp1251Code('Ж')).toBe(0xc6);
  });

  test('символ вне кодировки — ошибка сборки, а не тихая замена', () => {
    expect(() => encodeCp1251('молоко 牛奶')).toThrow(/U\+725B/);
    expect(() => encodeCp1251('emoji 🥛')).toThrow(UpdXmlError);
  });

  test('байты собранного УПД объявлены как windows-1251 и декодируются обратно', () => {
    const xml = buildUpdXml(input());
    const bytes = encodeCp1251(xml);
    // windows-1251: «О» = 0xCE, «ООО» в наименовании продавца
    const header = '<?xml version="1.0" encoding="windows-1251"?>';
    expect(bytes.length).toBe(xml.length);
    expect(bytes.slice(0, header.length)).toEqual(new Uint8Array([...header].map(c => c.charCodeAt(0))));
    // «О» в CP1251 — 0xCE: проверяем, что байты именно однобайтовые, а не UTF-8
    expect([...bytes].filter(b => b > 0x7f).length).toBeGreaterThan(0);
    expect(new TextDecoder('windows-1251').decode(bytes)).toBe(xml);
    expect(new TextDecoder('windows-1251').decode(bytes)).toContain('ООО «Молочный дом»');
  });
});
