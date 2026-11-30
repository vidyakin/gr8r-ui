/* Кнопки маркировки в документе реализации рендерятся с данными (задача 1382): счётчик подобранных кодов строки,
   подпись объёмно-сортового товара и переводы (в разметку не должны попадать ключи словаря). */
import { beforeAll, describe, expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { TooltipProvider } from '@/components/ui/tooltip';
import { loadLocale, setLocale } from '@/i18n';
import { MarkingCodesButton, shipmentLinesById, type ShipmentMarking, type ShipmentMarkingLine } from './marking-shipment';
import type { DocDetail } from './data';

const line = (over: Partial<ShipmentMarkingLine> = {}): ShipmentMarkingLine => ({
  lineId: 'line-1',
  n: 1,
  productId: 'product-1',
  name: 'Молоко 3,2% 1 л',
  sku: 'MILK-01',
  qty: '2.000',
  unitQty: '2.000',
  markingEnabled: true,
  markingGroup: 'milk',
  mode: 'instance',
  gtin: '00012345600012',
  needed: 2,
  attached: 0,
  available: 3,
  codes: [],
  ...over,
});

const doc = { id: 'doc-1', type: 'realization', status: 'draft' } as DocDetail;

/** Кнопка строки: подсказка IconButton — это aria-label, по нему и проверяем разметку */
const render = (data: ShipmentMarkingLine, editable = true) =>
  renderToStaticMarkup(
    <TooltipProvider>
      <MarkingCodesButton doc={doc} line={data} lineId={data.lineId} name={data.name} editable={editable} />
    </TooltipProvider>,
  );

beforeAll(async () => {
  await loadLocale('ru');
  setLocale('ru');
});

describe('маркировка в строке реализации', () => {
  test('поэкземплярная строка показывает счётчик подобранных кодов и иконку сканера', () => {
    const markup = render(line({ attached: 1 }));
    expect(markup).toContain('aria-label="Коды маркировки: 1 из 2"');
    // недобор — янтарный цвет, добор — зелёный
    expect(markup).toContain('var(--amber)');
    expect(render(line({ attached: 2 }))).toContain('var(--green)');
    expect(markup).toContain('<svg');
    expect(markup).not.toContain('marking.shipment.');
  });

  test('объёмно-сортовая строка не открывает подбор: в УПД уходят GTIN и количество', () => {
    const markup = render(line({ mode: 'volume', markingGroup: 'cosmetics', needed: null, attached: 0 }));
    expect(markup).toContain('GTIN');
    expect(markup).toContain('Объёмно-сортовой учёт');
    expect(markup).not.toContain('marking.shipment.');
  });

  test('карта строк подбора отдаёт состояние по lineId документа', () => {
    const view: ShipmentMarking = {
      docId: 'doc-1', number: null, date: '2026-12-02', status: 'draft', editable: true, marked: true, ready: false,
      lines: [line(), line({ lineId: 'line-2', n: 2, mode: null, markingGroup: null, needed: null })],
    };
    const map = shipmentLinesById(view);
    expect(map.get('line-1')?.needed).toBe(2);
    expect(map.get('line-2')?.mode).toBeNull();
    expect(shipmentLinesById(undefined).size).toBe(0);
  });
});