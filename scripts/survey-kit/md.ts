// Компактный парсер секций и GFM -> HTML рендерер для pre-sale-survey.md

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function inlineMd(text: string): string {
  let out = esc(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
  return out;
}

export interface RenderOptions {
  /** Добавлять пустую 5-ю колонку «Факт / Ответ клиента» в опросных таблицах (№ | Вопрос | Зачем | Что фиксируем) */
  addAnswerColumn?: boolean;
}

export function renderMarkdown(md: string, opts: RenderOptions = {}): string {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Пустая строка
    if (!line.trim()) {
      i++;
      continue;
    }

    // Разделитель
    if (/^---+$/.test(line.trim())) {
      html.push('<hr />');
      i++;
      continue;
    }

    // Блок кода
    if (line.trim().startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      html.push(`<pre>${esc(codeLines.join('\n'))}</pre>`);
      continue;
    }

    // Заголовки
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      const level = Math.min(4, Math.max(2, hMatch[1].length));
      html.push(`<h${level}>${inlineMd(hMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Цитата
    if (line.trim().startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      html.push(`<blockquote>${inlineMd(qLines.join(' '))}</blockquote>`);
      continue;
    }

    // Таблица GFM
    if (line.trim().startsWith('|') && i + 1 < lines.length && /^\|\s*[-:]+/.test(lines[i + 1].trim())) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim());

      const headers = splitRow(line);
      i += 2; // пропускаем заголовок и разделитель
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }

      const isQuestionTable =
        opts.addAnswerColumn &&
        headers.length === 4 &&
        headers[0] === '№' &&
        headers[1].toLowerCase().includes('вопрос');

      const ths = headers.map((h) => `<th>${inlineMd(h)}</th>`);
      if (isQuestionTable) ths.push('<th>Факт / Ответ клиента</th>');

      const trs = rows.map((row) => {
        const tds = row.map((cell) => `<td>${inlineMd(cell)}</td>`);
        if (isQuestionTable) tds.push('<td class="notes-col"></td>');
        return `<tr>${tds.join('')}</tr>`;
      });

      const cls = isQuestionTable ? ' class="survey-table"' : '';
      html.push(`<table${cls}><thead><tr>${ths.join('')}</tr></thead><tbody>${trs.join('')}</tbody></table>`);
      continue;
    }

    // Чек-лист (- [ ] ...)
    if (/^\s*-\s+\[[ xX]\]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*-\s+\[[ xX]\]\s+/.test(lines[i])) {
        const text = lines[i].replace(/^\s*-\s+\[[ xX]\]\s+/, '');
        items.push(`<li><span class="chk"></span><span>${inlineMd(text)}</span></li>`);
        i++;
      }
      html.push(`<ul class="checklist">${items.join('')}</ul>`);
      continue;
    }

    // Маркированный список
    if (/^\s*-\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*-\s+/.test(lines[i])) {
        items.push(`<li>${inlineMd(lines[i].replace(/^\s*-\s+/, ''))}</li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Нумерованный список
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        let itemText = lines[i].replace(/^\s*\d+\.\s+/, '');
        i++;
        while (i < lines.length && /^\s{2,}\S/.test(lines[i])) {
          itemText += ' ' + lines[i].trim();
          i++;
        }
        items.push(`<li>${inlineMd(itemText)}</li>`);
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Обычный параграф
    const pLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('|') &&
      !lines[i].trim().startsWith('>') &&
      !lines[i].trim().startsWith('```') &&
      !/^---+$/.test(lines[i].trim()) &&
      !/^\s*(-\s+|\d+\.\s+)/.test(lines[i])
    ) {
      pLines.push(lines[i].trim());
      i++;
    }
    html.push(`<p>${inlineMd(pLines.join(' '))}</p>`);
  }

  return html.join('\n');
}

/** Извлекает секцию по точному заголовку (## или ###) до следующего заголовка того же или более высокого уровня */
export function extractSection(md: string, heading: string): string {
  const levelMatch = heading.match(/^(#{2,3})\s+/);
  const level = levelMatch ? levelMatch[1].length : 2;
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((l) => l.trim() === heading.trim());
  if (start === -1) throw new Error(`Section not found: ${heading}`);

  const stopRe = level === 2 ? /^##\s+/ : /^#{2,3}\s+/;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (stopRe.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n').trim();
}
