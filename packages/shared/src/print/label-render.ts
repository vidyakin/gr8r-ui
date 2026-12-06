import { isEan13 } from '../barcode';
import { ean13Svg } from './labels';
import type { LabelElement, LabelTemplateConfig } from './label-templates';

export interface LabelRenderItem {
  name: string;
  sku?: string;
  price?: string;
  barcode?: string;
  datamatrixSvg?: string;
  shortCode?: string;
  batchNumber?: string | null;
  expiresAt?: string | null;
}

export interface LabelRenderOptions {
  title?: string;
  /** 1-based cell index on A4 sheet to start printing from */
  startCell?: number;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const fmtDate = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '');

/** Deterministic placeholder DataMatrix SVG for live editor preview */
export function sampleDatamatrixSvg(): string {
  const n = 14;
  const cells: string[] = [];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const border = x === 0 || y === n - 1 || (y === 0 && x % 2 === 0) || (x === n - 1 && y % 2 === 1);
      const data = !border && ((x * 7 + y * 13 + x * y) % 3 === 0 || (x + y * 3) % 5 === 0);
      if (border || data) cells.push(`<rect x="${x + 1}" y="${y + 1}" width="1" height="1"/>`);
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n + 2} ${n + 2}" shape-rendering="crispEdges"><rect width="${n + 2}" height="${n + 2}" fill="#fff"/><g fill="#000">${cells.join('')}</g></svg>`;
}

function elementText(el: LabelElement, item: LabelRenderItem): string {
  switch (el.type) {
    case 'product_name': return item.name;
    case 'sku': return item.sku ?? '';
    case 'short_code': return item.shortCode ?? '';
    case 'batch': return item.batchNumber ? `Партия ${item.batchNumber}` : '';
    case 'expires_at': return item.expiresAt ? `Годен до ${fmtDate(item.expiresAt)}` : '';
    case 'price': return item.price ?? '';
    case 'text': return el.text ?? '';
    default: return '';
  }
}

function renderElement(el: LabelElement, item: LabelRenderItem): string {
  const rot = el.rotation ? `transform:rotate(${el.rotation}deg);transform-origin:center center;` : '';
  const base = `position:absolute;left:${el.x}mm;top:${el.y}mm;width:${el.w}mm;height:${el.h}mm;overflow:hidden;${rot}`;

  if (el.type === 'datamatrix') {
    const svg = item.datamatrixSvg || sampleDatamatrixSvg();
    return `<div class="el el-svg" style="${base}">${svg}</div>`;
  }
  if (el.type === 'ean13') {
    const code = item.barcode && isEan13(item.barcode) ? item.barcode : '4607001234562';
    return `<div class="el el-svg" style="${base}">${ean13Svg(code)}</div>`;
  }
  if (el.type === 'line') {
    const sw = el.strokeWidth ?? 0.3;
    return `<div class="el" style="${base}display:flex;align-items:center;"><div style="width:100%;height:${sw}mm;background:#000;"></div></div>`;
  }
  if (el.type === 'rect') {
    const sw = el.strokeWidth ?? 0.3;
    return `<div class="el" style="${base}border:${sw}mm solid #000;"></div>`;
  }
  const content = elementText(el, item);
  if (!content) return '';
  const fs = el.fontSize ?? 8;
  const fw = el.bold ? '700' : '400';
  const align = el.align ?? 'left';
  const mono = el.type === 'short_code' ? 'font-family:"Courier New",monospace;word-break:break-all;' : '';
  return `<div class="el el-txt" style="${base}font-size:${fs}pt;font-weight:${fw};text-align:${align};${mono}">${esc(content)}</div>`;
}

export function renderCustomLabels(
  items: readonly LabelRenderItem[],
  config: LabelTemplateConfig,
  options: LabelRenderOptions = {},
): string {
  const title = options.title ?? 'Этикетки';
  const renderCard = (item: LabelRenderItem) =>
    `<article class="lbl">${config.elements.map(el => renderElement(el, item)).join('')}</article>`;

  let body = '';
  let pageCss = '';
  if (config.paper === 'a4') {
    const cols = Math.max(1, config.cols ?? 3);
    const rows = Math.max(1, config.rows ?? 8);
    const perPage = cols * rows;
    const skip = Math.max(0, Math.min(perPage - 1, Math.floor((options.startCell ?? 1) - 1)));
    const cells: string[] = [
      ...Array.from({ length: skip }, () => '<div class="lbl-empty"></div>'),
      ...items.map(renderCard),
    ];
    const sheets: string[] = [];
    for (let i = 0; i < cells.length; i += perPage) {
      sheets.push(`<main class="sheet">${cells.slice(i, i + perPage).join('')}</main>`);
    }
    body = sheets.join('');
    const mt = config.marginTopMm ?? 5;
    const ml = config.marginLeftMm ?? 8;
    const gx = config.gapXMm ?? 2;
    const gy = config.gapYMm ?? 2;
    const cut = config.showCutLines !== false ? 'outline:0.2mm dashed #bbb;' : '';
    pageCss = `@page{size:A4;margin:0}
main.sheet{width:210mm;height:297mm;padding-top:${mt}mm;padding-left:${ml}mm;display:grid;grid-template-columns:repeat(${cols},${config.widthMm}mm);grid-auto-rows:${config.heightMm}mm;column-gap:${gx}mm;row-gap:${gy}mm;align-content:start;page-break-after:always;overflow:hidden}
main.sheet:last-child{page-break-after:auto}
.lbl{${cut}}`;
  } else {
    body = items.map(renderCard).join('');
    pageCss = `@page{size:${config.widthMm}mm ${config.heightMm}mm;margin:0}
.lbl{page-break-after:always}
.lbl:last-child{page-break-after:auto}`;
  }

  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
*{box-sizing:border-box}
html,body{margin:0;padding:0;font-family:"Arial",sans-serif;color:#000;background:#fff;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.lbl{position:relative;width:${config.widthMm}mm;height:${config.heightMm}mm;overflow:hidden;break-inside:avoid}
.lbl-empty{width:${config.widthMm}mm;height:${config.heightMm}mm}
.el-svg{display:flex;align-items:center;justify-content:center}
.el-svg svg{width:100%;height:100%;display:block}
.el-txt{line-height:1.15;word-wrap:break-word;white-space:pre-wrap}
${pageCss}
</style></head><body>${body}</body></html>`;
}
