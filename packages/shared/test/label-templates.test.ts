import { describe, expect, test } from 'bun:test';
import {
  defaultLabelTemplateConfig, LABEL_ELEMENTS_BY_KIND, renderCustomLabels,
} from '../src';

describe('label templates & renderer', () => {
  test('roll 20x20 marking label renders exact @page size and DataMatrix', () => {
    const cfg = defaultLabelTemplateConfig('marking', 'roll-20x20');
    const html = renderCustomLabels(
      [{ name: 'Товар', shortCode: '0104607001234562215abc', datamatrixSvg: '<svg id="dm-real"/>' }],
      cfg,
    );
    expect(html).toContain('@page{size:20mm 20mm;margin:0}');
    expect(html).toContain('<svg id="dm-real"/>');
    expect(html).toContain('0104607001234562215abc');
  });

  test('A4 sheet respects startCell and paginates into multiple sheets', () => {
    const cfg = defaultLabelTemplateConfig('product', 'a4-20x20');
    // 2x2 grid for concise pagination check
    const smallGrid = { ...cfg, cols: 2, rows: 2 };
    const html = renderCustomLabels(
      [
        { name: 'A', barcode: '4607001234562', price: '100' },
        { name: 'B', barcode: '4607001234562', price: '200' },
        { name: 'C', barcode: '4607001234562', price: '300' },
      ],
      smallGrid,
      { startCell: 3 },
    );
    expect(html).toContain('@page{size:A4;margin:0}');
    expect((html.match(/<div class="lbl-empty"><\/div>/g) ?? []).length).toBe(2);
    expect((html.match(/<main class="sheet">/g) ?? []).length).toBe(2);
  });

  test('marking and product kinds expose distinct barcode element types', () => {
    expect(LABEL_ELEMENTS_BY_KIND.marking).toContain('datamatrix');
    expect(LABEL_ELEMENTS_BY_KIND.marking).not.toContain('ean13');
    expect(LABEL_ELEMENTS_BY_KIND.product).toContain('ean13');
    expect(LABEL_ELEMENTS_BY_KIND.product).not.toContain('datamatrix');
  });
});
