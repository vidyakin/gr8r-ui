/* Юнит-тесты извлечения текста и чанкинга для воркера индексации документов (kb-extract.ts). */
import { describe, expect, test } from 'bun:test';
import { chunkText, extractTextFromDocx, extractTextFromPdf, extractTextFromTipTap, extractTextFromXlsx, sanitizePgText } from '../src/kb-extract';
import { createZip } from '../src/pdf/zip';

describe('extractTextFromTipTap', () => {
  test('extracts structured text from headings, paragraphs, lists, tables, and code blocks', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Регламент' }] },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Первый ' },
            { type: 'text', text: 'абзац', marks: [{ type: 'bold' }] },
            { type: 'text', text: '.' },
          ],
        },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Пункт А' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Пункт Б' }] }] },
          ],
        },
        {
          type: 'orderedList',
          attrs: { start: 1 },
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Шаг 1' }] }] },
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Шаг 2' }] }] },
          ],
        },
        {
          type: 'taskList',
          content: [
            { type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Готово' }] }] },
            { type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'В работе' }] }] },
          ],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Поле' }] }] },
                { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Значение' }] }] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'SLA' }] }] },
                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '4 часа' }] }] },
              ],
            },
          ],
        },
        { type: 'codeBlock', content: [{ type: 'text', text: 'SELECT 1;' }] },
      ],
    };

    const text = extractTextFromTipTap(doc);
    expect(text).toContain('Регламент');
    expect(text).toContain('Первый абзац.');
    expect(text).toContain('- Пункт А\n- Пункт Б');
    expect(text).toContain('1. Шаг 1\n2. Шаг 2');
    expect(text).toContain('[x] Готово\n[ ] В работе');
    expect(text).toContain('Поле | Значение\nSLA | 4 часа');
    expect(text).toContain('SELECT 1;');
  });

  test('returns empty string for null or empty input', () => {
    expect(extractTextFromTipTap(null)).toBe('');
    expect(extractTextFromTipTap({})).toBe('');
  });
});

describe('chunkText', () => {
  test('returns empty array for blank text and single chunk when within limit', () => {
    expect(chunkText('   \n\n  ')).toEqual([]);
    expect(chunkText('Короткий текст', 100, 20)).toEqual(['Короткий текст']);
  });

  test('splits along paragraph/sentence boundaries with overlap', () => {
    const p1 = 'Первое предложение абзаца один. Второе предложение абзаца один.';
    const p2 = 'Третье предложение абзаца два. Четвертое предложение абзаца два.';
    const p3 = 'Пятое предложение абзаца три. Шестое предложение абзаца три.';
    const full = `${p1}\n\n${p2}\n\n${p3}`;

    const chunks = chunkText(full, 80, 20);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.every(c => c.length > 0 && c.length <= 80)).toBe(true);
    expect(chunks[0]).toContain('Первое предложение');
    expect(chunks.at(-1)).toContain('Шестое предложение');
  });

  test('handles long text without spaces without infinite loop', () => {
    const long = 'a'.repeat(250);
    const chunks = chunkText(long, 100, 20);
    expect(chunks.length).toBe(3);
    expect(chunks[0]!.length).toBe(100);
  });
});

describe('extractTextFromDocx', () => {
  test('extracts paragraphs, tables, and XML entities from word/document.xml', () => {
    const xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
      '  <w:body>',
      '    <w:p><w:r><w:t>Заголовок &amp; введение</w:t></w:r></w:p>',
      '    <w:tbl>',
      '      <w:tr>',
      '        <w:tc><w:p><w:r><w:t>Имя</w:t></w:r></w:p></w:tc>',
      '        <w:tc><w:p><w:r><w:t>Роль</w:t></w:r></w:p></w:tc>',
      '      </w:tr>',
      '      <w:tr>',
      '        <w:tc><w:p><w:r><w:t>Анна</w:t></w:r></w:p></w:tc>',
      '        <w:tc><w:p><w:r><w:t>Инженер</w:t></w:r></w:p></w:tc>',
      '      </w:tr>',
      '    </w:tbl>',
      '    <w:p><w:r><w:t>Итоговая строка</w:t></w:r></w:p>',
      '  </w:body>',
      '</w:document>',
    ].join('\n');

    const docx = createZip([{ name: 'word/document.xml', data: new TextEncoder().encode(xml) }]);
    const text = extractTextFromDocx(docx);
    expect(text).toBe('Заголовок & введение\n\nИмя | Роль\nАнна | Инженер\n\nИтоговая строка');
  });

  test('throws when word/document.xml is missing', () => {
    const emptyZip = createZip([{ name: 'other.xml', data: new TextEncoder().encode('<x/>') }]);
    expect(() => extractTextFromDocx(emptyZip)).toThrow('missing word/document.xml');
  });
});

describe('sanitizePgText & PDF', () => {
  test('strips NUL bytes, control chars, and lone UTF-16 surrogates while preserving newlines and tabs', () => {
    const dirty = 'Hello\u0000World\u0007!\nLine2\tTab\uD800End';
    expect(sanitizePgText(dirty)).toBe('HelloWorld!\nLine2\tTabEnd');
    expect(chunkText('abc\u0000def', 100, 10)).toEqual(['abcdef']);
  });

  test('extractTextFromPdf strips NUL bytes from text streams', async () => {
    const pdf = '%PDF-1.4\n1 0 obj\n<< /Length 25 >>\nstream\nBT (Hello\\000World) Tj ET\nendstream\nendobj\n';
    const text = await extractTextFromPdf(new TextEncoder().encode(pdf));
    expect(text).not.toContain('\u0000');
  });
});

describe('extractTextFromXlsx', () => {
  test('extracts sharedStrings, numeric cells, and inlineStr across sheets', () => {
    const ssXml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '  <si><t>Товар &amp; Услуга</t></si>',
      '  <si><r><t>Цена</t></r></si>',
      '  <si><t>Кабель ВВГ</t></si>',
      '</sst>',
    ].join('');
    const sheet1Xml = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '  <sheetData>',
      '    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>',
      '    <row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>1250</v></c><c r="C2" t="inlineStr"><is><t>руб</t></is></c></row>',
      '  </sheetData>',
      '</worksheet>',
    ].join('');

    const xlsx = createZip([
      { name: 'xl/sharedStrings.xml', data: new TextEncoder().encode(ssXml) },
      { name: 'xl/worksheets/sheet1.xml', data: new TextEncoder().encode(sheet1Xml) },
    ]);
    expect(extractTextFromXlsx(xlsx)).toBe('Товар & Услуга\tЦена\nКабель ВВГ\t1250\tруб');
  });
});
