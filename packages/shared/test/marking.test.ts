import { describe, expect, test } from 'bun:test';
import { isValidGtin, MARKING_GROUPS, parseMarkingCode } from '../src/marking';

const gtin = '00012345600012';
const shortCode = `01${gtin}21ab+91-23`;
const GS = '\x1d';

describe('GTIN и GS1 DataMatrix', () => {
  test('проверяет все 14 цифр и контрольную сумму, сохраняя нули слева', () => {
    expect(isValidGtin(gtin)).toBe(true);
    for (const bad of [gtin.slice(1), gtin + '0', gtin.slice(0, -1) + '3', gtin + '\n', 'X0012345600012']) {
      expect(isValidGtin(bad)).toBe(false);
    }
  });

  test('извлекает короткий код, серийный номер и криптохвост 91/92 или 93', () => {
    const expected = { gtin, serial: 'ab+91-23', shortCode };
    expect(parseMarkingCode(`]d2${shortCode}${GS}91aB12${GS}92Zn9+/z=`)).toEqual({
      ...expected, crypto: { '91': 'aB12', '92': 'Zn9+/z=' },
    });
    expect(parseMarkingCode(`${shortCode}${GS}93I1+/`)).toEqual({ ...expected, crypto: { '93': 'I1+/' } });
    expect(parseMarkingCode(shortCode)).toEqual({ ...expected, crypto: {} });
  });

  test('отклоняет некорректные AI, GTIN, серийный номер и разделители', () => {
    for (const bad of [
      '01' + gtin + '21', '01' + gtin + '22ABC', shortCode.replace(gtin, '00012345600013'),
      `01${gtin}21${'A'.repeat(21)}`, shortCode + '\n', `${shortCode}${GS}91abc`,
      `${shortCode}${GS}92abc`, `${shortCode}${GS}93`, `${shortCode}${GS}94abc`,
      `${shortCode}${GS}91aB12${GS}92`, `${shortCode}${GS}93abc${GS}93xyz`,
    ]) expect(parseMarkingCode(bad), JSON.stringify(bad)).toBeNull();
  });

  test('правила групп заданы корректно', () => {
    expect(MARKING_GROUPS.milk).toEqual({ name: 'Молочная продукция', crptPg: 'milk', crptGroupId: 11, omsTemplateId: 20, mode: 'instance', requiresVsd: true, requiresBatch: true, permissiveMode: true });
    expect(MARKING_GROUPS.cosmetics).toEqual({ name: 'Косметика и бытовая химия', crptPg: 'chemistry', crptGroupId: 12, omsTemplateId: 46, mode: 'volume', requiresVsd: false, requiresBatch: false, permissiveMode: false });
    expect(MARKING_GROUPS.lp).toEqual({ name: 'Одежда и лёгкая промышленность', crptPg: 'lp', crptGroupId: 1, omsTemplateId: 10, mode: 'instance', requiresVsd: false, requiresBatch: false, permissiveMode: true });
    expect(Object.keys(MARKING_GROUPS)).toEqual([
      'milk', 'cosmetics', 'lp', 'shoes', 'perfumery', 'tires', 'photo', 'bicycle', 'water', 'bio', 'antiseptic', 'softdrinks',
    ]);
  });
});
