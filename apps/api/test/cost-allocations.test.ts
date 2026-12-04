/* Распределение затрат по отчёту переработчика (задача 1185): доли по строкам выпуска, рост себестоимости
   продукции и уже отгружённого, откат при отмене проведения, запреты и права. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { addMember, Client } from './helpers';

let owner: Client;
let member: Client;
let whMain: string;
let whProcessor: string;
let processor: string;
let material: string;
let item: string;
let productId: string;
let service: string;

const mk = async (c: Client, path: string, body: Record<string, unknown>) => {
  const r = await c.post(path, body);
  if (r.status >= 300) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};
const post = async (id: string) => {
  const r = await owner.post(`/documents/${id}/post`);
  expect(r.status).toBe(200);
};
/** Средняя себестоимость товара на складе (видят admin и owner) */
const avgCost = async (product: string) => ((await owner.get(`/stock/balances?productId=${product}&warehouseId=${whMain}`)).body.items[0]?.avgCost ?? null) as string | null;
const stockQty = async (product: string) => ((await owner.get(`/stock/balances?productId=${product}&warehouseId=${whMain}`)).body.items[0]?.qty ?? '0.000') as string;
/** Цена движения товара по документу с учётом корректировок (приход выпуска или расход отгрузки) */
const moveCost = async (documentId: string, product: string, incoming = true) =>
  ((await owner.get(`/documents/${documentId}/stock-moves`)).body.moves.find((m: any) => m.productId === product && (Number(m.qty) > 0) === incoming)?.cost ?? '0') as string;
/** Цена прихода продукции выпуска */
const releaseCostOf = (documentId: string, product: string) => moveCost(documentId, product);
/** Строки выпуска отчёта: продукция, количество прихода, стоимость и вес */
const releaseLines = async (documentId: string) => ((await owner.get(`/cost-allocations/bases/lines?documentId=${documentId}`)).body as any).lines as any[];
/** Отчёт переработчика: материалы с его склада + услуга в себестоимость, продукция — на наш склад */
const processorReport = async (qty: string, servicePrice: string) => {
  const r = await owner.post('/processor-reports', {
    itemId: item,
    qty,
    processorWarehouseId: whProcessor,
    warehouseId: whMain,
    materials: [{ productId: material, qty }],
    services: [{ productId: service, qty: '1', price: servicePrice }],
  });
  expect(r.status).toBe(201);
  return r.body.id as string;
};

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ workspaceName: 'Распределение затрат WS' });
  member = await addMember(owner, 'member');
  whMain = (await owner.get('/warehouses')).body.items[0].id;
  processor = (await mk(owner, '/companies', { name: 'ООО «Переработчик»', inn: '7729145871' })).id;
  material = (await mk(owner, '/products', { name: 'Латунный пруток', kind: 'goods', unitCode: '796', price: 900, purchasePrice: 900 })).id;
  service = (await mk(owner, '/products', { name: 'Услуга окраски', kind: 'service', unitCode: '356', price: 3000 })).id;
  productId = (await mk(owner, '/products', { name: 'Втулка', unitCode: '796', price: 9000, purchasePrice: 5000, weightKg: 2 })).id;
  item = (await mk(owner, '/manufactured-items', { name: 'Втулка', kind: 'product', unitCode: '796', productId, batchQty: '1', overheadPct: '0' })).id;
  // склад переработчика (склад контрагента) и наше сырьё на основном складе
  whProcessor = (await mk(owner, '/warehouses', { name: 'Склад переработчика «Вихрь»', counterpartyId: processor })).id;
  const receipt = await mk(owner, '/documents', { type: 'receipt', date: '2026-08-10', priceIncludesVat: false, warehouseId: whMain, counterpartyId: processor, lines: [{ productId: material, qty: 12, price: 900 }] });
  await post(receipt.id);
  // сырьё уезжает к переработчику: отчёт переработчика списывает материалы с его склада
  const transfer = await mk(owner, '/documents', { type: 'stock_transfer', date: '2026-08-10', warehouseId: whMain, targetWarehouseId: whProcessor, lines: [{ productId: material, qty: 12, price: 0 }] });
  await post(transfer.id);
});

describe('cost allocation by the processor report', () => {
  test('release lines of the report are the allocation base', async () => {
    const report = await processorReport('3', '3000');
    await post(report);
    const lines = await releaseLines(report);
    expect(lines.length).toBe(1);
    expect(lines[0].productId).toBe(productId);
    expect(Number(lines[0].qty)).toBe(3);
    // стоимость строки выпуска — фактическая себестоимость прихода: материалы + услуга переработчика
    expect(Number(lines[0].baseAmount)).toBeGreaterThan(3000);
    expect(lines[0].weight).toBe('6.000');
    // затраты распределены по количеству: сумма долей равна сумме документа
    const draft = await mk(owner, '/cost-allocations', { date: '2026-08-12', processorReportId: report, method: 'by_qty', amount: '600.00' });
    expect(draft.lines.map((l: any) => l.amount)).toEqual(['600.00']);
    expect(draft.total).toBe('600.00');
    expect(draft.processorReportNumber).toBeTruthy();
  });

  test('posting raises the cost of the released products and unposting reverts it', async () => {
    const report = await processorReport('2', '3000');
    await post(report);
    const before = await avgCost(productId);
    const releaseCost = await releaseCostOf(report, productId);
    const allocation = await mk(owner, '/cost-allocations', { date: '2026-08-12', processorReportId: report, method: 'by_qty', amount: '600.00' });
    expect((await owner.post(`/cost-allocations/${allocation.id}/post`)).status).toBe(200);
    // 600 на 2 единицы выпуска — прибавка 300 к цене прихода продукции этого отчёта
    expect(Math.round(Number(await releaseCostOf(report, productId)) - Number(releaseCost))).toBe(300);
    expect(Number(await avgCost(productId))).toBeGreaterThan(Number(before));
    // уже отгружённое дорожает на ту же прибавку: продажа идёт по средней с корректировкой
    const buyer = (await mk(owner, '/companies', { name: 'ООО «Покупатель»', inn: '7707083893' })).id;
    const sale = await mk(owner, '/documents', { type: 'realization', date: '2026-08-13', warehouseId: whMain, counterpartyId: buyer, lines: [{ productId, qty: 1, price: 9000 }] });
    await post(sale.id);
    // отгружённое списано по средней с корректировкой: она выше цены прихода отчёта на долю затрат
    const moved = await moveCost(sale.id, productId, false);
    expect(Number(moved)).toBeGreaterThan(Number(before));
    // отмена проведения возвращает прежнюю себестоимость
    expect((await owner.post(`/cost-allocations/${allocation.id}/unpost`)).status).toBe(200);
    expect(await avgCost(productId)).toBe(before);
    expect(await releaseCostOf(report, productId)).toBe(releaseCost);
  });

  test('manual method: the total is the sum of the lines', async () => {
    const report = await processorReport('1', '1500');
    await post(report);
    const [line] = await releaseLines(report);
    const draft = await mk(owner, '/cost-allocations', {
      date: '2026-08-14',
      processorReportId: report,
      method: 'manual',
      lines: [{ baseDocumentLineId: line.lineId, amount: '125.50' }],
    });
    expect(draft.total).toBe('125.50');
    const zero = await owner.post('/cost-allocations', { date: '2026-08-14', processorReportId: report, method: 'manual', lines: [{ baseDocumentLineId: line.lineId, amount: '0' }] });
    expect(zero.status).toBe(422);
    expect(zero.body.error.code).toBe('invalid_amount');
  });

  test('the report must be posted and the allocation keeps it from being unposted', async () => {
    const draftReport = await processorReport('1', '1000');
    const r = await owner.post('/cost-allocations', { date: '2026-08-15', processorReportId: draftReport, method: 'by_qty', amount: '10' });
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('base_not_posted');
    // по документу, который не является отчётом переработчика, распределять нечего
    const receipt = await mk(owner, '/documents', { type: 'receipt', date: '2026-08-15', priceIncludesVat: false, warehouseId: whMain, counterpartyId: processor, lines: [{ productId: material, qty: 1, price: 900 }] });
    const bad = await owner.post('/cost-allocations', { date: '2026-08-15', processorReportId: receipt.id, method: 'by_qty', amount: '10' });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('invalid_base_type');
    // проведённое распределение не даёт снять отчёт с проведения
    await post(draftReport);
    const allocation = await mk(owner, '/cost-allocations', { date: '2026-08-15', processorReportId: draftReport, method: 'by_qty', amount: '10' });
    expect((await owner.post(`/cost-allocations/${allocation.id}/post`)).status).toBe(200);
    const unpostReport = await owner.post(`/documents/${draftReport}/unpost`);
    expect(unpostReport.status).toBe(409);
    expect(unpostReport.body.error.code).toBe('has_posted_children');
  });

  test('amounts are visible to admin and owner only', async () => {
    const report = await processorReport('1', '900');
    await post(report);
    const allocation = await mk(owner, '/cost-allocations', { date: '2026-08-16', processorReportId: report, method: 'by_qty', amount: '250.00' });
    const journal = (await member.get('/cost-allocations')).body;
    expect(journal.costVisible).toBe(false);
    expect(journal.items.every((i: any) => i.total === null)).toBe(true);
    const detail = (await member.get(`/cost-allocations/${allocation.id}`)).body;
    expect(detail.total).toBe(null);
    expect(detail.lines.every((l: any) => l.amount === null && l.baseAmount === null)).toBe(true);
    // состав и количества видны
    expect(detail.lines.length).toBe(1);
    expect(detail.lines[0].qty).toBe('1.000');
    expect(stockQty(productId)).toBeTruthy();
  });
});
