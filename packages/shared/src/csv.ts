/** CSV с кавычками и разделителем из первой непустой строки. Строгий режим сохраняет пустые строки для нумерации отчёта. */
export function parseCsv(text: string, maxRows = 20000, strict = false): string[][] {
  const src = text.replace(/^\ufeff/, '');
  const first = (src.match(/^(?:[\t ]*[\r\n]+)*([^\r\n]*)/)?.[1] ?? '').replace(/"(?:[^"]|"")*"/g, '');
  const delim = (first.match(/;/g)?.length ?? 0) >= (first.match(/,/g)?.length ?? 0) && first.includes(';') ? ';' : first.includes('\t') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') (cur += '"', i++);
        else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) (row.push(cur), (cur = ''));
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cur);
      cur = '';
      rows.push(row);
      row = [];
      if (rows.length >= maxRows) break;
    } else cur += ch;
  }
  if (cur !== '' || row.length) (row.push(cur), rows.push(row));
  if (strict && quoted) throw new Error('Unclosed quoted CSV field');
  if (strict) return rows;
  return rows.filter(r => r.some(c => c.trim() !== ''));
}
