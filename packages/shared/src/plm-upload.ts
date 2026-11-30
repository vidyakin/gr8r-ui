/* Транспортные форматы PLM Exchange. Отдельный экспорт оставляет XLSX вне основного пакета фронтенда. */
import { DOMParser, onErrorStopParsing, type Element } from '@xmldom/xmldom';
import { read, utils, write } from 'xlsx';
import { plmExchangePackage, plmRefKey, type PlmExchangePackage } from './schemas/plm';

export const PLM_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;
const MAX_SHEET_ROWS = 5001;
const MAX_EXPANDED_BYTES = 32 * 1024 * 1024;

export class PlmParseError extends Error {}

function parseInput<T>(readInput: () => T, format: string): T {
  try {
    return readInput();
  } catch {
    throw new PlmParseError(`Invalid PLM ${format} file`);
  }
}

function decode(bytes: Uint8Array) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function parsePlmJson(input: unknown): PlmExchangePackage {
  const value: unknown = typeof input === 'string' || input instanceof Uint8Array
    ? parseInput(() => JSON.parse(typeof input === 'string' ? input : decode(input)), 'JSON')
    : input;
  return plmExchangePackage.parse(value);
}

const itemFields = ['externalId', 'revision', 'name', 'code', 'sku', 'unitCode', 'kind', 'description'];
const lineFields = ['kind', 'qty', 'unitCode', 'unitFactor', 'scrapPct', 'semiMode', 'stageExternalId', 'note'];
const stageFields = ['externalId', 'name'];
const operationFields = ['name', 'hours', 'setupHours', 'stageExternalId', 'workCenterId', 'note'];
const substituteFields = ['ratio', 'priority', 'note'];
const attachmentFields = ['filename', 'externalId', 'url'];

function elements(element: Element | undefined) {
  return Array.from(element?.childNodes ?? []).filter((node): node is Element => node.nodeType === 1);
}

function child(element: Element | undefined, tag: string) {
  const matches = elements(element).filter(node => node.localName === tag);
  if (matches.length > 1) throw new PlmParseError(`Duplicate PLM XML element: ${tag}`);
  return matches[0];
}

function xmlFields(element: Element | undefined, names: string[]) {
  return Object.fromEntries(names.flatMap(name => {
    const value = element?.getAttribute(name) ?? child(element, name)?.textContent;
    return value == null ? [] : [[name, value]];
  }));
}

function xmlRef(element: Element, tag: string) {
  return xmlFields(child(element, tag), ['externalId', 'revision']);
}

export function parsePlmXml(input: string | Uint8Array): PlmExchangePackage {
  const root = parseInput(() => {
    const xml = typeof input === 'string' ? input : decode(input);
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) throw new PlmParseError('PLM XML declarations are forbidden');
    return new DOMParser({ onError: onErrorStopParsing }).parseFromString(xml, 'application/xml').documentElement;
  }, 'XML');
  if (!root || (root.localName !== 'plmExchange' && root.localName !== 'plmExchangePackage')) throw new PlmParseError('Expected the PLM XML root plmExchange');
  const ecn = child(root, 'ecn');
  const ecnFields = xmlFields(ecn, ['number', 'title']);
  const list = (container: string, tag: string, from = root, required = false) => {
    const node = child(from, container);
    if (!node && required) throw new PlmParseError(`Missing PLM XML element: ${container}`);
    const rows = elements(node);
    if (rows.some(row => row.localName !== tag)) throw new PlmParseError(`Unexpected row in PLM XML element: ${container}`);
    return rows;
  };
  return plmExchangePackage.parse({
    ...xmlFields(root, ['source', 'externalBatchId']),
    ecn: ecn && ('number' in ecnFields || 'title' in ecnFields ? ecnFields : ecn.textContent),
    items: list('items', 'item').map(v => xmlFields(v, itemFields)),
    boms: list('boms', 'bom').map(v => ({
      ...xmlFields(v, ['batchQty']), item: xmlRef(v, 'item'),
      lines: list('lines', 'line', v, true).map(line => ({ ...xmlFields(line, lineFields), component: xmlRef(line, 'component') })),
    })),
    routings: list('routings', 'routing').map(v => ({
      item: xmlRef(v, 'item'),
      stages: list('stages', 'stage', v).map(stage => xmlFields(stage, stageFields)),
      operations: list('operations', 'operation', v).map(op => xmlFields(op, operationFields)),
    })),
    substitutes: list('substitutes', 'substitute').map(v => {
      const fields = xmlFields(v, substituteFields);
      return { ...fields, product: xmlRef(v, 'product'), substitute: xmlRef(v, 'substitute'), priority: integerCell(fields.priority) };
    }),
    attachments: list('attachments', 'attachment').map(v => ({ ...xmlFields(v, attachmentFields), item: xmlRef(v, 'item') })),
  });
}

const metaFields = ['source', 'externalBatchId', 'ecnNumber', 'ecnTitle'];
const itemRefFields = ['itemExternalId', 'itemRevision'];
const sheetFields = {
  package: metaFields,
  items: itemFields,
  boms: [...itemRefFields, 'batchQty'],
  bomLines: [...itemRefFields, 'componentExternalId', 'componentRevision', ...lineFields],
  routings: itemRefFields,
  stages: [...itemRefFields, ...stageFields],
  operations: [...itemRefFields, ...operationFields],
  substitutes: ['productExternalId', 'productRevision', 'substituteExternalId', 'substituteRevision', ...substituteFields],
  attachments: [...itemRefFields, ...attachmentFields],
} satisfies Record<string, string[]>;

type Cell = string | number | undefined;
type SheetRow = Record<string, Cell>;

function integerCell(value: Cell) {
  return typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value;
}

/** Лимиты архива до распаковки библиотекой. PLM XLSX поддерживает обычный ZIP с одним центральным каталогом. */
function assertWorkbookZip(data: Uint8Array) {
  if (data.length > PLM_UPLOAD_MAX_BYTES || data.length < 22) throw new PlmParseError('Invalid PLM XLSX size');
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(0, true) !== 0x04034b50) throw new PlmParseError('Expected an XLSX archive');
  let end = data.length - 22;
  while (end >= Math.max(0, data.length - 65557)) {
    if (view.getUint32(end, true) === 0x06054b50) break;
    end--;
  }
  if (end < Math.max(0, data.length - 65557) || end + 22 + view.getUint16(end + 20, true) !== data.length) {
    throw new PlmParseError('Invalid XLSX archive directory');
  }
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  const directory = offset;
  if (count > 256 || offset + view.getUint32(end + 12, true) !== end) throw new PlmParseError('Invalid XLSX archive directory');
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new PlmParseError('Invalid XLSX archive member');
    const size = view.getUint32(offset + 24, true);
    const compressed = view.getUint32(offset + 20, true);
    const local = view.getUint32(offset + 42, true);
    if (local + 30 > directory || view.getUint32(local, true) !== 0x04034b50) throw new PlmParseError('Invalid XLSX archive member');
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (start + compressed > directory || view.getUint32(local + 18, true) > compressed || view.getUint32(local + 22, true) > size) {
      throw new PlmParseError('Invalid XLSX archive member size');
    }
    expanded += size;
    if (expanded > MAX_EXPANDED_BYTES) throw new PlmParseError('Expanded XLSX is too large');
    offset += 46 + view.getUint16(offset + 28, true) + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
  if (offset !== end) throw new PlmParseError('Invalid XLSX archive directory');
}

function sheetRows(workbook: ReturnType<typeof read>, sheet: keyof typeof sheetFields): SheetRow[] {
  const ws = workbook.Sheets[sheet];
  if (!ws) return [];
  const range = utils.decode_range(ws['!fullref'] ?? ws['!ref'] ?? 'A1');
  if (range.e.r >= MAX_SHEET_ROWS || range.e.c >= 32) throw new PlmParseError(`PLM sheet is too large: ${sheet}`);
  const [columns = [], ...values] = utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, blankrows: false });
  const seen = new Set<string>();
  const headers = columns.map(column => {
    const field = typeof column === 'string' ? column.trim() : '';
    if (!sheetFields[sheet].includes(field) || seen.has(field)) throw new PlmParseError(`Invalid column in PLM sheet: ${sheet}`);
    seen.add(field);
    return field;
  });
  return values.map(cells => {
    const row: SheetRow = {};
    cells.forEach((cell, i) => {
      if (cell == null || cell === '') return;
      const field = headers[i];
      if (!field || (typeof cell !== 'string' && typeof cell !== 'number')) throw new PlmParseError(`Invalid value in PLM sheet: ${sheet}`);
      const stringCode = typeof cell === 'number' && (/(?:Code|Id|Revision)$/.test(field) || ['code', 'sku', 'revision'].includes(field));
      row[field] = stringCode ? (field === 'unitCode' ? String(cell).padStart(3, '0') : String(cell)) : cell;
    });
    return row;
  });
}

function takeRef(row: SheetRow, prefix: string) {
  const externalId = String(row[`${prefix}ExternalId`] ?? '').trim();
  const revision = row[`${prefix}Revision`];
  delete row[`${prefix}ExternalId`];
  delete row[`${prefix}Revision`];
  return { externalId, revision: revision === undefined ? undefined : String(revision).trim() };
}

function nestedRows(rows: SheetRow[], parents: { item: ReturnType<typeof takeRef> }[], label: string) {
  const keys = new Set(parents.map(row => plmRefKey(row.item)));
  const grouped = new Map<string, SheetRow[]>();
  for (const row of rows) {
    const key = plmRefKey(takeRef(row, 'item'));
    if (!keys.has(key)) throw new PlmParseError(`No parent entry for a row in PLM sheet: ${label}`);
    const group = grouped.get(key);
    if (group) group.push(row);
    else grouped.set(key, [row]);
  }
  return grouped;
}

export function parsePlmXlsx(data: Uint8Array): PlmExchangePackage {
  assertWorkbookZip(data);
  const book = parseInput(() => read(data, { type: 'array', dense: true, sheetRows: MAX_SHEET_ROWS }), 'XLSX');
  const metadata = sheetRows(book, 'package');
  if (metadata.length !== 1) throw new PlmParseError('Expected one metadata row in PLM sheet: package');
  const { ecnNumber, ecnTitle, ...meta } = metadata[0]!;
  const parentRows = (sheet: 'boms' | 'routings') => sheetRows(book, sheet).map(row => {
    const item = takeRef(row, 'item');
    return { ...row, item };
  });
  const boms = parentRows('boms');
  const routings = parentRows('routings');
  const lines = nestedRows(sheetRows(book, 'bomLines'), boms, 'bomLines');
  const stages = nestedRows(sheetRows(book, 'stages'), routings, 'stages');
  const operations = nestedRows(sheetRows(book, 'operations'), routings, 'operations');
  return plmExchangePackage.parse({
    ...meta,
    ecn: ecnNumber !== undefined || ecnTitle !== undefined ? { number: ecnNumber, title: ecnTitle } : undefined,
    items: sheetRows(book, 'items'),
    boms: boms.map(bom => ({
      ...bom,
      lines: (lines.get(plmRefKey(bom.item)) ?? []).map(row => {
        const component = takeRef(row, 'component');
        return { ...row, component };
      }),
    })),
    routings: routings.map(route => ({
      ...route, stages: stages.get(plmRefKey(route.item)) ?? [], operations: operations.get(plmRefKey(route.item)) ?? [],
    })),
    substitutes: sheetRows(book, 'substitutes').map(row => {
      const product = takeRef(row, 'product');
      const substitute = takeRef(row, 'substitute');
      return { ...row, product, substitute, priority: integerCell(row.priority) };
    }),
    attachments: sheetRows(book, 'attachments').map(row => {
      const item = takeRef(row, 'item');
      return { ...row, item };
    }),
  });
}

export function parsePlmUpload(bytes: Uint8Array, filename: string): PlmExchangePackage {
  if (bytes.length > PLM_UPLOAD_MAX_BYTES) throw new PlmParseError('PLM upload is too large');
  switch (filename.split('.').pop()?.toLowerCase()) {
    case 'json': return parsePlmJson(bytes);
    case 'xml': return parsePlmXml(bytes);
    case 'xlsx': return parsePlmXlsx(bytes);
    default: throw new PlmParseError('Expected a .json, .xml or .xlsx file');
  }
}

const assembly = { externalId: 'assembly-001', revision: 'A' };
const component = { externalId: 'material-001' };
const example: PlmExchangePackage = {
  source: 'example-plm',
  externalBatchId: 'example-001',
  ecn: { number: 'ECN-001' },
  items: [
    { ...assembly, code: 'PLM-001', sku: 'PLM-001', name: 'Сборочная единица', kind: 'product', unitCode: '796' },
    { ...component, sku: 'PLM-M001', name: 'Заготовка', kind: 'material', unitCode: '796' },
    { externalId: 'material-002', sku: 'PLM-M002', name: 'Заготовка-замена', kind: 'material', unitCode: '796' },
  ],
  boms: [{ item: assembly, batchQty: '1', lines: [{ component, qty: '2', scrapPct: '0', stageExternalId: 'assembly' }] }],
  routings: [{
    item: assembly, stages: [{ externalId: 'assembly', name: 'Сборка' }],
    operations: [{ name: 'Сборка изделия', hours: '0.5', setupHours: '0.25', stageExternalId: 'assembly' }],
  }],
  substitutes: [{ product: component, substitute: { externalId: 'material-002' }, ratio: '1', priority: 1 }],
  attachments: [{ item: assembly, filename: 'drawing.pdf' }],
};

export function buildPlmJsonTemplate(): string {
  return JSON.stringify(example, null, 2) + '\n';
}

export function buildPlmXlsxTemplate(): Uint8Array {
  const book = utils.book_new();
  const ref = (item: { externalId: string; revision?: string }, prefix = 'item') => ({
    [`${prefix}ExternalId`]: item.externalId, [`${prefix}Revision`]: item.revision,
  });
  const sheets = {
    package: [{ source: example.source, externalBatchId: example.externalBatchId, ecnNumber: example.ecn?.number }],
    items: example.items,
    boms: example.boms.map(({ item, batchQty }) => ({ ...ref(item), batchQty })),
    bomLines: example.boms.flatMap(({ item, lines }) => lines.map(({ component, ...line }) => ({ ...ref(item), ...ref(component, 'component'), ...line }))),
    routings: example.routings.map(({ item }) => ref(item)),
    stages: example.routings.flatMap(({ item, stages }) => stages.map(stage => ({ ...ref(item), ...stage }))),
    operations: example.routings.flatMap(({ item, operations }) => operations.map(operation => ({ ...ref(item), ...operation }))),
    substitutes: example.substitutes.map(({ product, substitute, ...entry }) => ({ ...ref(product, 'product'), ...ref(substitute, 'substitute'), ...entry })),
    attachments: example.attachments.map(({ item, ...file }) => ({ ...ref(item), ...file })),
  } satisfies Record<keyof typeof sheetFields, object[]>;
  for (const sheet of Object.keys(sheetFields) as (keyof typeof sheetFields)[]) {
    const headers = sheetFields[sheet];
    const ws = utils.json_to_sheet(sheets[sheet], { header: [...headers] });
    ws['!cols'] = headers.map(field => ({ wch: Math.max(field.length + 2, 16) }));
    utils.book_append_sheet(book, ws, sheet);
  }
  return new Uint8Array(write(book, { type: 'array', bookType: 'xlsx', compression: true }));
}
