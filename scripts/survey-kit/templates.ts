// HTML-обёртки и вспомогательные печатные блоки для комплекта обследования FutureERP

import { PRINT_CSS } from './styles';

export interface PageSpec {
  file: string;
  stageTag: string;
  title: string;
  subtitle: string;
  badge: string;
  showMetaStrip?: boolean;
  showNotesBox?: boolean;
  bodyHtml: string;
}

export function wrapPage(spec: PageSpec, isIndex = false): string {
  const navLeft = isIndex
    ? `<span><strong>FutureERP</strong> · Печатный комплект предпродажного обследования</span>`
    : `<a href="index.html">← К оглавлению комплекта</a>`;

  const metaStrip = spec.showMetaStrip
    ? `<div class="meta-strip">
  <div class="meta-field"><span>Клиент / завод:</span><div class="meta-line"></div></div>
  <div class="meta-field"><span>Дата:</span><div class="meta-line"></div></div>
  <div class="meta-field"><span>Участники (ФИО, роль):</span><div class="meta-line"></div></div>
  <div class="meta-field"><span>Консультант FutureERP:</span><div class="meta-line"></div></div>
</div>`
    : '';

  const notesBox = spec.showNotesBox
    ? `<div class="notes-box">
  <div class="notes-box-title">Заметки консультанта, договорённости и открытые вопросы</div>
  <div class="notes-lines">${'<div></div>'.repeat(7)}</div>
</div>`
    : '';

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${spec.title} — FutureERP</title>
  <style>${PRINT_CSS}</style>
</head>
<body>
  <div class="toolbar no-print">
    <div>${navLeft}</div>
    <div class="toolbar-actions">
      <button class="btn-print" onclick="window.print()">Печать / Сохранить в PDF</button>
    </div>
  </div>
  <main class="sheet">
    <header class="doc-header">
      <div>
        <div class="doc-brand">FutureERP · Предпродажное обследование</div>
        <h1 class="doc-title">${spec.title}</h1>
        <p class="doc-sub">${spec.subtitle}</p>
      </div>
      <div class="doc-badge">${spec.badge}</div>
    </header>
    ${metaStrip}
    ${spec.bodyHtml}
    ${notesBox}
  </main>
</body>
</html>`;
}

export function blankTable(title: string, columns: string[], rowsCount = 8): string {
  const ths = columns.map((c) => `<th>${c}</th>`).join('');
  const row = `<tr>${columns.map(() => '<td></td>').join('')}</tr>`;
  return `<h3>${title}</h3>
<table class="blank-form">
  <thead><tr>${ths}</tr></thead>
  <tbody>${row.repeat(rowsCount)}</tbody>
</table>`;
}
