/* Печатные формы этикеток с DataMatrix (п. 8 плана «Маркировка», задача 1378).

   Символ генерируем сами (bwip-js, без сети): печатная форма одинаково выглядит в предпросмотре браузера и в PDF воркера,
   которому сеть запрещена. Кодируется GS1-строка в виде AI в скобках — так библиотека сама ставит FNC1 в первой позиции
   и разделители переменных полей; иначе сканер прочитал бы серийный номер вместе с криптохвостом.

   Форматы: 58×40 и 43×25 — термоэтикетка, одна этикетка на страницу (принтер режет сам); a4 — лист стикеров 3×8.
   Данные печати — по-русски, как остальные печатные формы проекта, без i18n. */
import bwipjs from 'bwip-js/node';
import { parseMarkingCode, renderCustomLabels, type LabelTemplateConfig, type MarkingLabelFormat } from '@erp/shared';

/** Что попадает на этикетку: код и подписи из реестра (партия и срок — если код к партии привязан) */
export interface MarkingLabelItem {
  fullCode: string;
  shortCode: string;
  productName: string;
  sku: string;
  batchNumber?: string | null;
  expiresAt?: string | null;
}

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Дата ISO → ДД.ММ.ГГГГ для печати (пусто — пусто; форматтеры интерфейса здесь не подходят: это печатная форма) */
const printDate = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '');

/** GS1-строка для кодера: (01)GTIN(21)СЕРИЯ(91)…(92)…
    Скобки в значениях недопустимы: BWIPP разобрал бы их как начало следующего AI и закодировал бы мусор. */
export function gs1Text(fullCode: string): string {
  const parts = parseMarkingCode(fullCode);
  if (!parts) throw new Error('Unsupported marking code');
  const crypto = Object.entries(parts.crypto);
  if ([parts.serial, ...crypto.map(([, value]) => value)].some(value => /[()]/.test(value))) throw new Error('Unsupported marking code');
  return [`(01)${parts.gtin}(21)${parts.serial}`, ...crypto.map(([ai, value]) => `(${ai})${value}`)].join('');
}

/** DataMatrix печатаемого кода как inline-SVG: без внешних ссылок и шрифтов, масштабируется по контейнеру */
export function datamatrixSvg(fullCode: string, scale = 2): string {
  return bwipjs.toSVG({ bcid: 'gs1datamatrix', text: gs1Text(fullCode), scale, paddingwidth: 1, paddingheight: 1 });
}

const FORMATS: Record<MarkingLabelFormat, { width: number; height: number; page: string; grid: boolean }> = {
  '58x40': { width: 58, height: 40, page: '58mm 40mm', grid: false },
  '43x25': { width: 43, height: 25, page: '43mm 25mm', grid: false },
  a4: { width: 62, height: 34, page: 'A4', grid: true },
};

/** Этикетки одной страницей HTML: по одной на страницу (термоэтикетка) или сеткой стикеров на A4 */
export function renderMarkingLabels(items: readonly MarkingLabelItem[], format: MarkingLabelFormat, title = 'Этикетки маркировки'): string {
  const f = FORMATS[format];
  const compact = format === '43x25';
  const labels = items.map(item => {
    const batch = [item.batchNumber ? `Партия ${item.batchNumber}` : '', item.expiresAt ? `годен до ${printDate(item.expiresAt)}` : '']
      .filter(Boolean).join(', ');
    return `<article>
<div class="dm"><span class="code">${datamatrixSvg(item.fullCode, compact ? 2 : 3)}</span></div>
<div class="txt">
<strong>${escapeHtml(item.productName)}</strong>
${batch ? `<span class="batch">${escapeHtml(batch)}</span>` : ''}
<span class="mono">${escapeHtml(item.shortCode)}</span>
</div>
</article>`;
  }).join('');
  const body = f.grid ? `<main class="sheet">${labels}</main>` : labels;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>
@page{size:${f.page};margin:0}
*{box-sizing:border-box}
html,body{margin:0;padding:0;font-family:"Arial",sans-serif;color:#000;background:#fff}
article{width:${f.width}mm;height:${f.height}mm;padding:1.5mm;display:flex;gap:1.5mm;align-items:center;overflow:hidden}
.dm{flex:0 0 auto;height:100%;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center}
.dm svg{width:100%;height:100%}
.txt{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:0.5mm}
strong{font-size:${compact ? 6 : 8}pt;line-height:1.1;overflow:hidden;display:-webkit-box;-webkit-line-clamp:${compact ? 2 : 3};-webkit-box-orient:vertical}
.batch{font-size:${compact ? 5 : 6.5}pt}
.mono{font-family:"Courier New",monospace;font-size:${compact ? 4.5 : 6}pt;word-break:break-all;overflow:hidden;max-height:2.6em}
${f.grid
    ? `main.sheet{display:grid;grid-template-columns:repeat(3,${f.width}mm);grid-auto-rows:${f.height}mm;gap:2mm;padding:5mm}article{outline:0.2mm dashed #bbb;break-inside:avoid}`
    : 'article{page-break-after:always}article:last-child{page-break-after:auto}'}
</style></head><body>${body}</body></html>`;
}

export function renderMarkingLabelsWithTemplate(
  items: readonly MarkingLabelItem[],
  config: LabelTemplateConfig,
  options: { title?: string; startCell?: number } = {},
): string {
  const scale = Math.min(config.widthMm, config.heightMm) <= 25 ? 2 : 3;
  return renderCustomLabels(
    items.map(item => ({
      name: item.productName,
      sku: item.sku,
      shortCode: item.shortCode,
      batchNumber: item.batchNumber,
      expiresAt: item.expiresAt,
      datamatrixSvg: datamatrixSvg(item.fullCode, scale),
    })),
    config,
    { title: options.title ?? 'Этикетки маркировки', startCell: options.startCell },
  );
}
