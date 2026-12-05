// Стили для печатного комплекта предпродажного обследования FutureERP (экран + A4 PDF)

export const PRINT_CSS = `
:root {
  --ink: #0f172a;
  --muted: #475569;
  --line: #cbd5e1;
  --line-soft: #e2e8f0;
  --bg: #f8fafc;
  --surface: #ffffff;
  --accent: #1d4ed8;
  --accent-soft: #eff6ff;
  --warn-bg: #fffbeb;
  --warn-line: #f59e0b;
}

@page {
  size: A4 portrait;
  margin: 13mm 13mm 15mm 13mm;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif;
  font-size: 10.5pt;
  line-height: 1.45;
  color: var(--ink);
  background: var(--bg);
}

.toolbar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 20px;
  background: #0f172a;
  color: #fff;
  font-size: 13px;
}
.toolbar a { color: #93c5fd; text-decoration: none; font-weight: 500; }
.toolbar a:hover { text-decoration: underline; }
.toolbar-actions { display: flex; gap: 10px; align-items: center; }
.btn-print {
  background: #2563eb;
  color: #fff;
  border: 0;
  border-radius: 6px;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.btn-print:hover { background: #1d4ed8; }

.sheet {
  max-width: 210mm;
  margin: 18px auto 36px;
  padding: 16mm 15mm;
  background: var(--surface);
  box-shadow: 0 2px 14px rgba(15, 23, 42, 0.08);
  border-radius: 6px;
}

.doc-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  padding-bottom: 10px;
  border-bottom: 2px solid var(--ink);
  margin-bottom: 14px;
}
.doc-brand {
  font-size: 9pt;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  margin-bottom: 4px;
}
.doc-title {
  margin: 0;
  font-size: 17pt;
  line-height: 1.2;
}
.doc-sub {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 9.5pt;
}
.doc-badge {
  white-space: nowrap;
  font-size: 8.5pt;
  font-weight: 600;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid #bfdbfe;
}

.meta-strip {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px 18px;
  padding: 10px 12px;
  margin-bottom: 16px;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 6px;
  font-size: 9.5pt;
}
.meta-field { display: flex; gap: 6px; align-items: baseline; }
.meta-field span { color: var(--muted); white-space: nowrap; }
.meta-line { flex: 1; border-bottom: 1px solid #94a3b8; min-height: 14px; }

h2 {
  margin: 18px 0 8px;
  padding-bottom: 4px;
  font-size: 13pt;
  border-bottom: 1.5px solid var(--line);
  break-after: avoid;
}
h3 {
  margin: 14px 0 6px;
  font-size: 11pt;
  color: #1e3a8a;
  break-after: avoid;
}
p { margin: 6px 0; }
ul, ol { margin: 6px 0 10px; padding-left: 20px; }
li { margin: 3px 0; }

ul.checklist { list-style: none; padding-left: 2px; }
ul.checklist li { display: flex; align-items: flex-start; gap: 8px; margin: 5px 0; }
.chk {
  display: inline-block;
  width: 13px;
  height: 13px;
  min-width: 13px;
  margin-top: 2px;
  border: 1.4px solid #334155;
  border-radius: 2px;
  background: #fff;
}

table {
  width: 100%;
  border-collapse: collapse;
  margin: 8px 0 14px;
  font-size: 9pt;
}
th, td {
  border: 1px solid var(--line);
  padding: 5px 7px;
  text-align: left;
  vertical-align: top;
}
th {
  background: #f1f5f9;
  font-weight: 600;
  color: var(--ink);
}
tr { break-inside: avoid; }
table.survey-table td.notes-col {
  min-width: 34%;
  height: 30px;
  background: #ffffff;
}
table.blank-form td { height: 28px; }

blockquote {
  margin: 10px 0;
  padding: 8px 12px;
  background: var(--warn-bg);
  border-left: 3px solid var(--warn-line);
  font-size: 9.5pt;
  break-inside: avoid;
}
pre {
  margin: 8px 0 12px;
  padding: 10px 12px;
  background: #f8fafc;
  border: 1px solid var(--line);
  border-radius: 5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 8.8pt;
  white-space: pre-wrap;
  break-inside: avoid;
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 8.8pt;
  background: #f1f5f9;
  padding: 1px 4px;
  border-radius: 3px;
}
hr { border: 0; border-top: 1px solid var(--line-soft); margin: 14px 0; }

.notes-box {
  margin-top: 14px;
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 10px 12px;
  break-inside: avoid;
}
.notes-box-title { font-weight: 600; font-size: 9.5pt; color: var(--muted); margin-bottom: 6px; }
.notes-lines { display: flex; flex-direction: column; gap: 18px; margin-top: 10px; }
.notes-lines div { border-bottom: 1px dotted #94a3b8; height: 1px; }

.page-break { break-before: page; }

/* Карточки оглавления */
.kit-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 12px;
  margin-top: 14px;
}
.kit-card {
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 14px;
  background: #fff;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
}
.kit-card h3 { margin: 4px 0; font-size: 11.5pt; color: var(--ink); }
.kit-card p { margin: 0; font-size: 9.3pt; color: var(--muted); }
.kit-tag {
  display: inline-block;
  font-size: 8pt;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--accent);
}
.kit-link {
  display: inline-block;
  align-self: flex-start;
  padding: 6px 12px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid #bfdbfe;
  border-radius: 6px;
  text-decoration: none;
  font-size: 9.5pt;
  font-weight: 600;
}
.kit-link:hover { background: #dbeafe; }

@media print {
  body { background: #fff; font-size: 9.5pt; }
  .no-print { display: none !important; }
  .sheet {
    max-width: none;
    margin: 0;
    padding: 0;
    box-shadow: none;
    border-radius: 0;
  }
  a { color: inherit; text-decoration: none; }
}
`;
