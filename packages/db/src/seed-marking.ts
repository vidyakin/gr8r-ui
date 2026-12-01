/* Демо маркировки «Честный ЗНАК» для демо-воркспейса (задача 1383, шаг 6 плана docs/plans/2026-11-07-marking.md).
   Готовит сквозной сценарий на тестовом контуре без сети: заказ кодов молочки и косметики, печать части этикеток,
   выпуск молочки с партией и ВСД, отчёт о нанесении и ввод в оборот, списание брака с выводом из оборота, реализацию
   с подобранными кодами и ночной проход синхронизации с перешедшим и выбывшим кодом.

   Почему так:
   — коды и ответы ЧЗ даёт `FakeCrptClient` — тот же предсказуемый адаптер, что и в тестах: сеть не нужна, коды
     валидны по GS1 (14-значный GTIN с контрольной цифрой, серийник и криптохвост), а результат повторяем;
   — заказ кодов, печать, привязка к выпуску, списание и подбор в реализацию идут настоящими сервисами, поэтому остатки,
     партии, себестоимость и журналы кодов выглядят как у живых данных;
   — отправку документов в ЧЗ и ночную синхронизацию демо записывает напрямую: они требуют токен True API или подпись
     браузера, а демо должно подниматься без ключа `SECRETS_KEY` и без сертификата. Форма строк и событий — та же,
     что у сервисов (`marking_documents`, `marking_events`, `marking_sync_runs`);
   — повторный запуск ничего не дублирует: признак готовности — демо-товары маркировки в воркспейсе.

   Сценарий по шагам:
   1) организация и склады, маркируемые товары (молочка с партионным учётом, крем) с валидными GTIN;
   2) заказы кодов в FakeCrpt с подбором такого набора серийников, где ровно один код перейдёт покупателю и один
      выбудет из оборота — так итог синхронизации в демо всегда 1 передано / 1 выбыло;
   3) печать части кодов (`received` → `printed`), остальные остаются полученными;
   4) два выпуска с настоящим списанием сырья и упаковки: молочка (партия, ВСД, отчёт о нанесении, ввод в оборот)
      и крем (объёмно-сортовой учёт, без ВСД и партии);
   5) списание одной единицы брака с выводом кода из оборота (`defect` → `retired`);
   6) реализация: три кода молочки в УПД (XML) и строка крема без кодов (GTIN и количество);
   7) ночной проход синхронизации: статусы, владелец, дата выбытия и журнал. */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { isValidGtin, makeInn, parseMarkingCode, type MarkingGroup } from '@erp/shared';
import type { Db } from './client';
import { createDocument, ensureCostItems, postDocument, updateDocument, type DocCtx } from './documents';
import { recordEvent, recordEvents } from './events';
import { printMarkingCodes, createMarkingOrder } from './marking-orders';
import { attachProductionMarkingCodes, prepareProductionMarking } from './marking-production';
import { attachShipmentCodes } from './marking-shipment';
import { attachWriteoffCodes, prepareWriteoffRetire } from './marking-writeoff';
import {
  FAKE_CRPT_BUYER_INN, FakeCrptClient, fakeCisInfo, parseCisState, setCrptClient, type CrptConnection,
} from './marking/crpt';
import { createProductionFromOrder, createProductionOrder, fillOrderFromBom } from './production';
import {
  bomLines, companies, costItems, documentLines, manufacturedItems, markingCodes, markingDocuments, markingEvents, markingOrders,
  markingSettings, markingSyncRuns, organizations, productionItems, products, warehouses, workspaces,
} from './schema';

export interface MarkingSeedOptions {
  /** Покупатель реализации (демо: компания CRM); без него берём первую или создаём демо-контрагента */
  customerId?: string;
  /** Поставщик сырья для поступления; без него берём другого контрагента или того же */
  supplierId?: string;
  log?: (msg: string) => void;
}

export interface MarkingSeedStats {
  /** Данные уже были — повторный запуск ничего не сделал */
  skipped: boolean;
  orders: number;
  codes: number;
  printed: number;
  introduced: number;
  retired: number;
  syncChecked: number;
}

/** GTIN-14 с корректной контрольной цифрой. У молочки реальный префикс 0460, дальше — номера демо-ассортимента. */
const GTINS = {
  milk: '04630160171485',
  cream: '04630160171508',
} as const;

/** Сколько кодов заказываем и печатаем: часть остаётся свободной для будущих действий в демо */
const PLAN = {
  milk: { quantity: 12, printed: 10, released: 8, shipped: 3, writtenOff: 1 },
  cream: { quantity: 6, printed: 3, released: 3 },
} as const;

const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 864e5);
const iso = (daysAgo: number) => day(daysAgo).toISOString().slice(0, 10);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);

/** EAN-13 с контрольной цифрой из 12 цифр (штрихкод товара, отдельно от GTIN маркировки) */
function ean13(body12: string): string {
  const sum = [...body12].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0);
  return body12 + String((10 - (sum % 10)) % 10);
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Роль кода по ответу FakeCrpt: передан покупателю, выбыл или остался у нас. Так же его увидит ночная синхронизация. */
function codeRole(shortCode: string, group: MarkingGroup, inn: string): 'transfer' | 'retire' | 'stable' {
  // FakeCrpt отвечает по короткому коду (01+GTIN+21+серийник) — классифицируем именно его, а не полный GS1 с криптохвостом
  const info = fakeCisInfo(shortCode, group, inn);
  if (info.status === 'RETIRED') return 'retire';
  return info.ownerInn === FAKE_CRPT_BUYER_INN ? 'transfer' : 'stable';
}

/** Короткий код 01+GTIN+21+серийник из полного GS1 DataMatrix */
function shortOf(fullCode: string): string {
  const parsed = parseMarkingCode(fullCode);
  if (!parsed) throw new Error(`seed-marking: fake CRPT returned an unparsable code ${fullCode.slice(0, 40)}`);
  return parsed.shortCode;
}

interface IssuedCode {
  fullCode: string;
  shortCode: string;
  role: 'transfer' | 'retire' | 'stable';
}

/**
 * Заказ кодов в FakeCrpt и подбор набора, который даёт нужный итог ночной синхронизации.
 * `check` получает выпускаемые коды (первые `released`) и решает, годится ли набор:
 * для молочки — ровно один переход и одно выбытие, для крема — ни одного (итог синхронизации остаётся 1/1).
 * Нонс входит в идентификатор заказа, поэтому перебор детерминирован: тот же воркспейс даёт те же коды.
 */
async function issueDemoCodes(
  client: FakeCrptClient,
  connection: CrptConnection,
  group: MarkingGroup,
  gtin: string,
  quantity: number,
  check: (codes: IssuedCode[]) => boolean,
): Promise<{ externalOrderId: string; codes: IssuedCode[] }> {
  for (let attempt = 0; attempt < 2_000; attempt++) {
    const nonce = `demo-marking-${group}-${attempt}`;
    const { orderId } = await client.createEmissionOrder(connection, { gtin, quantity, serialMethod: 'operator', inn: connection.inn }, nonce);
    const fullCodes = await client.fetchOrderCodes(connection, orderId, { from: 0, count: quantity });
    if (fullCodes.length !== quantity) continue;
    const codes = fullCodes.map(fullCode => {
      const shortCode = shortOf(fullCode);
      return { fullCode, shortCode, role: codeRole(shortCode, group, connection.inn) };
    });
    if (check(codes)) return { externalOrderId: orderId, codes };
  }
  throw new Error(`seed-marking: FakeCrpt did not produce a suitable set of ${group} codes`);
}

/** Документ ЧЗ принят: фиксируем внешний идентификатор, подпись и итог, как это делает сервис после ответа ЧЗ */
async function acceptMarkingDocument(
  db: Db,
  ctx: DocCtx,
  input: { id: string; status: 'accepted' | 'sent'; externalDocId: string; signature?: string },
) {
  await db.update(markingDocuments).set({
    status: input.status,
    externalDocId: input.externalDocId,
    signatureHash: input.signature ? sha256(input.signature) : null,
    errorMessage: null,
    updatedAt: new Date(),
  }).where(and(eq(markingDocuments.workspaceId, ctx.workspaceId), eq(markingDocuments.id, input.id)));
}

/** Переход кодов строк выпуска: только из ожидаемого статуса, чтобы повтор не плодил события (как transitionCodes) */
async function transitionProductionCodes(
  db: Db,
  ctx: DocCtx,
  input: {
    productionDocId: string;
    markingDocumentId: string;
    shortCodes: string[];
    from: 'printed' | 'applied';
    to: 'applied' | 'introduced';
    eventType: 'apply' | 'introduce';
  },
) {
  if (!input.shortCodes.length) return 0;
  const rows = await db.select({ id: markingCodes.id, status: markingCodes.status }).from(markingCodes)
    .where(and(
      eq(markingCodes.workspaceId, ctx.workspaceId),
      eq(markingCodes.productionDocId, input.productionDocId),
      eq(markingCodes.status, input.from),
      inArray(markingCodes.shortCode, input.shortCodes),
    ));
  if (!rows.length) return 0;
  const now = new Date();
  await db.update(markingCodes).set({ status: input.to, lastError: null, updatedAt: now })
    .where(and(eq(markingCodes.workspaceId, ctx.workspaceId), inArray(markingCodes.id, rows.map(row => row.id))));
  await db.insert(markingEvents).values(rows.map(row => ({
    workspaceId: ctx.workspaceId,
    codeId: row.id,
    eventType: input.eventType,
    fromStatus: input.from,
    toStatus: input.to,
    documentId: input.productionDocId,
    actorId: ctx.memberId,
    payload: { markingDocumentId: input.markingDocumentId },
  })));
  await recordEvents(db, rows.map(row => ({
    workspaceId: ctx.workspaceId, actorId: ctx.memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: row.id,
  })));
  return rows.length;
}

/** Товар каталога: маркируемый (молочка/крем) или сырьё для его выпуска */
async function insertProduct(db: Db, wsId: string, p: {
  sku: string;
  name: string;
  barcode: string;
  unitCode?: string;
  vatRate?: string;
  price: string;
  purchasePrice: string;
  marking?: { group: MarkingGroup; gtin: string; trackBatches: boolean };
}) {
  const [row] = await db.insert(products).values({
    workspaceId: wsId,
    kind: 'goods',
    sku: p.sku,
    name: p.name,
    barcode: p.barcode,
    unitCode: p.unitCode ?? '796',
    vatRate: p.vatRate ?? '20',
    price: p.price,
    purchasePrice: p.purchasePrice,
    markingEnabled: !!p.marking,
    markingGroup: p.marking?.group ?? null,
    gtin: p.marking?.gtin ?? '',
    markingKind: 'unit',
    trackBatches: p.marking?.trackBatches ?? false,
  }).returning();
  return row!;
}

export async function seedMarking(db: Db, wsId: string, memberId: string, opts: MarkingSeedOptions = {}): Promise<MarkingSeedStats> {
  const log = opts.log ?? (() => {});
  const ctx: DocCtx = { workspaceId: wsId, memberId };
  const empty: MarkingSeedStats = { skipped: true, orders: 0, codes: 0, printed: 0, introduced: 0, retired: 0, syncChecked: 0 };

  // Признак готовности — сами демо-товары: настройки могли создать вручную, а коды и документы ещё нет.
  const [seeded] = await db.select({ id: products.id }).from(products)
    .where(and(eq(products.workspaceId, wsId), eq(products.sku, 'MLK-032-1L'))).limit(1);
  if (seeded) return empty;

  /* ---------- организация, склады, контрагенты ---------- */
  const [defaultOrg] = await db.select().from(organizations).where(and(eq(organizations.workspaceId, wsId), eq(organizations.isDefault, true))).limit(1);
  const org = defaultOrg ?? (await db.select().from(organizations).where(eq(organizations.workspaceId, wsId)).orderBy(asc(organizations.name)).limit(1))[0];
  if (!org) throw new Error('seed-marking: the workspace has no organization');
  // Демо-организации без ИНН (пустой воркспейс в тесте) ставим валидный ИНН: без него подключение к ЧЗ не проверить
  const inn = /^\d{10}(\d{2})?$/.test(org.inn) ? org.inn : makeInn('770812345');
  if (inn !== org.inn) {
    await db.update(organizations).set({ inn, updatedAt: new Date() })
      .where(and(eq(organizations.workspaceId, wsId), eq(organizations.id, org.id)));
  }

  const warehouseRows = await db.select().from(warehouses).where(eq(warehouses.workspaceId, wsId)).orderBy(asc(warehouses.code));
  let main = warehouseRows.find(row => row.code === 'MAIN') ?? warehouseRows.find(row => row.isDefault) ?? warehouseRows[0];
  if (!main) {
    [main] = await db.insert(warehouses).values({ workspaceId: wsId, name: 'Основной склад', code: 'MAIN', isDefault: true }).returning();
  }
  let fg = warehouseRows.find(row => row.code === 'FG');
  if (!fg) {
    [fg] = await db.insert(warehouses).values({ workspaceId: wsId, name: 'Склад готовой продукции', code: 'FG' }).returning();
  }

  const companyRows = await db.select({ id: companies.id, name: companies.name }).from(companies).where(eq(companies.workspaceId, wsId)).orderBy(asc(companies.name)).limit(5);
  const createCompany = async (name: string) => {
    const [row] = await db.insert(companies).values({ workspaceId: wsId, name, inn: makeInn('770123456'), kind: 'legal' }).returning({ id: companies.id, name: companies.name });
    return row!;
  };
  const customer = opts.customerId ?? companyRows[0]?.id ?? (await createCompany('ООО «Демо-Розница»')).id;
  const supplier = opts.supplierId ?? companyRows.find(row => row.id !== customer)?.id ?? customer;

  // Отраслевая опция «Пищевое производство»: без неё молочную группу не включить в настройках
  const [ws] = await db.select({ options: workspaces.industryOptions, settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, wsId));
  if (ws && (!ws.options.includes('food') || ws.settings?.markingEnabled !== true)) {
    const nextOptions = ws.options.includes('food') ? ws.options : [...ws.options, 'food'];
    await db.update(workspaces).set({
      industryOptions: nextOptions,
      settings: { ...(ws.settings ?? {}), markingEnabled: true },
    }).where(eq(workspaces.id, wsId));
  }

  await ensureCostItems(db, wsId);
  const [brak] = await db.select({ id: costItems.id }).from(costItems)
    .where(and(eq(costItems.workspaceId, wsId), eq(costItems.systemKey, 'brak'))).limit(1);
  if (!brak) throw new Error('seed-marking: the default write-off cost item is missing');

  /* ---------- маркируемые товары и сырьё ---------- */
  log('маркировка: товары, сырьё и заказы кодов');
  if (!isValidGtin(GTINS.milk) || !isValidGtin(GTINS.cream)) throw new Error('seed-marking: demo GTIN is invalid');
  const milk = await insertProduct(db, wsId, {
    sku: 'MLK-032-1L', name: 'Молоко пастеризованное 3,2% 1 л', barcode: ean13('460009000001'), vatRate: '10',
    price: '89.90', purchasePrice: '45.00', marking: { group: 'milk', gtin: GTINS.milk, trackBatches: true },
  });
  const cream = await insertProduct(db, wsId, {
    sku: 'CRM-50ML', name: 'Крем-уход увлажняющий 50 мл', barcode: ean13('460009000002'), vatRate: '20',
    price: '590.00', purchasePrice: '210.00', marking: { group: 'cosmetics', gtin: GTINS.cream, trackBatches: false },
  });
  // Сырьё и упаковка: выпуск списывает их со склада, и в демо видна настоящая себестоимость, а не нулевой приход
  const rawMilk = await insertProduct(db, wsId, {
    sku: 'RM-MILK-32', name: 'Молоко-сырьё 3,2%', barcode: ean13('460009000003'), unitCode: '112', vatRate: '10',
    price: '0', purchasePrice: '42.00',
  });
  const bottle = await insertProduct(db, wsId, {
    sku: 'PK-MILK-1L', name: 'Бутылка ПЭТ 1 л с крышкой и этикеткой', barcode: ean13('460009000004'), vatRate: '20',
    price: '0', purchasePrice: '3.50',
  });
  const creamBase = await insertProduct(db, wsId, {
    sku: 'RM-CREAM-BASE', name: 'Основа крема увлажняющая', barcode: ean13('460009000005'), unitCode: '166', vatRate: '20',
    price: '0', purchasePrice: '300.00',
  });
  const jar = await insertProduct(db, wsId, {
    sku: 'PK-CREAM-JAR-50', name: 'Банка 50 мл с крышкой и этикеткой', barcode: ean13('460009000006'), vatRate: '20',
    price: '0', purchasePrice: '18.00',
  });

  const item = async (code: string, name: string, productId: string) => {
    const [row] = await db.insert(manufacturedItems).values({
      workspaceId: wsId, code, name, kind: 'product', unitCode: '796', productId, batchQty: '1', overheadPct: '10',
    }).returning();
    return row!;
  };
  const milkItem = await item('FG-MILK-1L', 'Молоко 3,2% 1 л (маркировка)', milk.id);
  const creamItem = await item('FG-CREAM-50', 'Крем-уход 50 мл (маркировка)', cream.id);
  await db.insert(bomLines).values([
    // молочка: 1,02 л сырья (2 % на потери розлива) и бутылка
    { workspaceId: wsId, itemId: milkItem.id, kind: 'material', sortOrder: 0, productId: rawMilk.id, qty: '1.02', unitCode: '112', scrapPct: '2' },
    { workspaceId: wsId, itemId: milkItem.id, kind: 'material', sortOrder: 1, productId: bottle.id, qty: '1', unitCode: '796', scrapPct: '0' },
    // крем: 52 г основы и банка
    { workspaceId: wsId, itemId: creamItem.id, kind: 'material', sortOrder: 0, productId: creamBase.id, qty: '0.052', unitCode: '166', scrapPct: '0' },
    { workspaceId: wsId, itemId: creamItem.id, kind: 'material', sortOrder: 1, productId: jar.id, qty: '1', unitCode: '796', scrapPct: '0' },
  ]);

  const receiptId = await createDocument(db, ctx, {
    type: 'receipt',
    counterpartyId: supplier,
    warehouseId: main.id,
    date: iso(6),
    comment: 'Сырьё и упаковка для маркируемой продукции',
    lines: [
      { productId: rawMilk.id, qty: '40', price: '42.00' },
      { productId: bottle.id, qty: '40', price: '3.50' },
      { productId: creamBase.id, qty: '10', price: '300.00' },
      { productId: jar.id, qty: '20', price: '18.00' },
    ],
  });
  await postDocument(db, ctx, receiptId);

  /* ---------- настройки маркировки организации ---------- */
  const settingsPatch = {
    enabledGroups: ['milk', 'cosmetics'] as MarkingGroup[],
    env: 'sandbox' as const,
    orderReservePct: 5,
    syncHour: 3,
    updatedAt: new Date(),
  };
  const [settings] = await db.insert(markingSettings).values({ workspaceId: wsId, organizationId: org.id, ...settingsPatch })
    .onConflictDoUpdate({ target: [markingSettings.workspaceId, markingSettings.organizationId], set: settingsPatch })
    .returning();
  if (!settings) throw new Error('seed-marking: marking settings were not saved');

  /* ---------- заказы кодов и получение кодов ---------- */
  const fake = new FakeCrptClient();
  // Демо всегда работает на тестовом адаптере: сервисы подготовки документов возьмут его из override
  setCrptClient(fake);
  // Доступы СУЗ для тестового адаптера: FakeCrpt проверяет только их наличие, в секреты демо ничего не пишет
  const connection: CrptConnection = {
    env: 'sandbox',
    inn,
    omsId: 'demo-oms',
    omsConnection: 'demo-oms-connection',
    omsToken: 'demo-oms-token',
    apiKey: 'demo-api-key',
  };

  try {
    const milkIssue = await issueDemoCodes(fake, connection, 'milk', GTINS.milk, PLAN.milk.quantity, codes => {
      // Итог ночной синхронизации в демо: ровно один код передан покупателю и один выбыл из оборота
      const released = codes.slice(0, PLAN.milk.released);
      return released.filter(code => code.role === 'transfer').length === 1 && released.filter(code => code.role === 'retire').length === 1;
    });
    const creamIssue = await issueDemoCodes(fake, connection, 'cosmetics', GTINS.cream, PLAN.cream.quantity, codes => {
      // Косметика: в обороте остаются все коды выпуска — синхронизация покажет только «проверено»
      return codes.slice(0, PLAN.cream.released).every(code => code.role === 'stable');
    });

    const storeOrder = async (input: { productId: string; group: MarkingGroup; gtin: string; quantity: number; externalOrderId: string; codes: IssuedCode[]; createdAt: Date }) => {
      const order = await createMarkingOrder(db, ctx, { organizationId: org.id, productId: input.productId, quantity: input.quantity, serialMethod: 'operator' });
      // Заказ в демо уже получен от СУЗ: тем же итогом, каким его закрывает опрос (pollMarkingOrder)
      await db.update(markingOrders).set({
        externalOrderId: input.externalOrderId,
        bufferStatus: 'FAKE_CLOSED',
        status: 'received',
        receivedCount: input.quantity,
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
      }).where(and(eq(markingOrders.workspaceId, wsId), eq(markingOrders.id, order.id)));

      const rows = await db.insert(markingCodes).values(input.codes.map((code, index) => ({
        workspaceId: wsId,
        organizationId: org.id,
        productId: input.productId,
        gtin: input.gtin,
        fullCode: code.fullCode,
        shortCode: code.shortCode,
        markingGroup: input.group,
        markingKind: 'unit' as const,
        orderId: order.id,
        status: 'received' as const,
        createdAt: new Date(input.createdAt.getTime() + index * 1000),
        updatedAt: input.createdAt,
      }))).returning({ id: markingCodes.id, shortCode: markingCodes.shortCode, fullCode: markingCodes.fullCode });
      await db.insert(markingEvents).values(rows.map(row => ({
        workspaceId: wsId,
        codeId: row.id,
        eventType: 'received',
        fromStatus: null,
        toStatus: 'received' as const,
        actorId: memberId,
        payload: { orderId: order.id },
      })));
      await recordEvent(db, {
        workspaceId: wsId, actorId: memberId, type: 'marking_order.updated', entity: 'marking_order', recordId: order.id,
        payload: { status: 'received', receivedCount: input.quantity },
      });
      // `returning` не гарантирует порядок строк: восстанавливаем его по порядку выдачи СУЗ
      const orderIndex = new Map(input.codes.map((code, index) => [code.shortCode, index]));
      rows.sort((a, b) => (orderIndex.get(a.shortCode) ?? 0) - (orderIndex.get(b.shortCode) ?? 0));
      return { orderId: order.id, rows };
    };

    const milkOrder = await storeOrder({
      productId: milk.id, group: 'milk', gtin: GTINS.milk, quantity: PLAN.milk.quantity,
      externalOrderId: milkIssue.externalOrderId, codes: milkIssue.codes, createdAt: day(7),
    });
    const creamOrder = await storeOrder({
      productId: cream.id, group: 'cosmetics', gtin: GTINS.cream, quantity: PLAN.cream.quantity,
      externalOrderId: creamIssue.externalOrderId, codes: creamIssue.codes, createdAt: day(6),
    });

    // Печать части кодов: этикетки уже наклеены, остальные коды ещё «просто получены»
    const milkPrinted = milkOrder.rows.slice(0, PLAN.milk.printed);
    const creamPrinted = creamOrder.rows.slice(0, PLAN.cream.printed);
    // Печать выбранных кодов, а не всего заказа: часть кодов должна остаться в статусе «Получен»
    for (const ids of [milkPrinted, creamPrinted]) {
      const printed = await printMarkingCodes(db, ctx, { format: '58x40', codeIds: ids.map(row => row.id) });
      if (printed.printed !== ids.length) throw new Error(`seed-marking: printed ${printed.printed} of ${ids.length} labels`);
    }

    /* ---------- выпуск: молочка с партией и ВСД, крем без партии ---------- */
    log('маркировка: выпуск, нанесение и ввод в оборот');
    const releaseFor = async (input: { itemId: string; qty: number; comment: string; batch?: { number: string; producedAt: string; expiresAt: string } }) => {
      const orderId = await createProductionOrder(db, ctx, {
        warehouseId: main.id,
        targetWarehouseId: fg.id,
        date: iso(4),
        comment: input.comment,
        items: [{ itemId: input.itemId, qty: String(input.qty) }],
      });
      await fillOrderFromBom(db, ctx, orderId);
      await postDocument(db, ctx, orderId);
      const [orderItem] = await db.select({ id: productionItems.id }).from(productionItems).where(eq(productionItems.documentId, orderId)).limit(1);
      if (!orderItem) throw new Error('seed-marking: the production order has no items');
      const releaseId = await createProductionFromOrder(db, ctx, orderId, {
        date: iso(3),
        lines: [{ orderItemId: orderItem.id, qty: String(input.qty) }],
      });
      if (input.batch) {
        // Партия и срок годности — в строке продукции до проведения: без них молочку не ввести в оборот
        const lines = await db.select().from(documentLines).where(eq(documentLines.documentId, releaseId)).orderBy(asc(documentLines.sortOrder));
        await updateDocument(db, ctx, releaseId, {
          lines: lines.map(line => ({
            id: line.id,
            productId: line.productId,
            qty: line.qty,
            price: line.price,
            ...(line.stockRole === 'in'
              ? { batchNumber: input.batch!.number, batchProducedAt: input.batch!.producedAt, batchExpiresAt: input.batch!.expiresAt }
              : {}),
          })),
        });
      }
      await postDocument(db, ctx, releaseId);
      const releaseLines = await db.select().from(documentLines).where(eq(documentLines.documentId, releaseId)).orderBy(asc(documentLines.sortOrder));
      const output = releaseLines.find(line => line.stockRole === 'in');
      if (!output) throw new Error('seed-marking: the release has no output line');
      return { orderId, releaseId, outputLineId: output.id };
    };

    const milkRelease = await releaseFor({
      itemId: milkItem.id, qty: PLAN.milk.released, comment: 'Выпуск молока 3,2%, партия для маркировки',
      batch: { number: `MLK-${iso(3).replace(/-/g, '')}`, producedAt: iso(3), expiresAt: addDays(iso(3), 14) },
    });
    const creamRelease = await releaseFor({
      itemId: creamItem.id, qty: PLAN.cream.released, comment: 'Выпуск крема 50 мл для маркировки',
    });

    // ВСД «Меркурия» — номер из внешней системы; демо-значение правдоподобного формата UUID
    const vsdUuid = '6f0f9d0e-2a4b-4c8e-9a51-38f4b0d2c7a1';

    /** Привязка кодов выпуска, отчёт о нанесении, ввод в оборот — ответы FakeCrpt записываются как у сервиса */
    const markRelease = async (input: {
      releaseId: string;
      outputLineId: string;
      group: MarkingGroup;
      codes: IssuedCode[];
      vsdUuid?: string;
    }) => {
      await attachProductionMarkingCodes(db, ctx, input.releaseId, {
        lines: [{
          lineId: input.outputLineId,
          codes: input.codes.map(code => code.fullCode),
          ...(input.vsdUuid ? { vsdUuid: input.vsdUuid } : {}),
        }],
      });
      const prepared = await prepareProductionMarking(db, ctx, input.releaseId);
      const document = prepared.documents.find(row => row.markingGroup === input.group);
      if (!document) throw new Error(`seed-marking: no application report for ${input.group}`);
      const applied = await fake.submitUtilisation(connection, document.payload, document.dataBase64);
      if (applied.state.status !== 'accepted') throw new Error(`seed-marking: fake CRPT rejected the report of ${input.group}`);
      await acceptMarkingDocument(db, ctx, {
        id: document.documentId, status: 'accepted', externalDocId: applied.documentId, signature: document.dataBase64,
      });
      const shortCodes = document.payload.items.flatMap(item => item.codes).map(shortOf);
      await transitionProductionCodes(db, ctx, {
        productionDocId: input.releaseId, markingDocumentId: document.documentId, shortCodes, from: 'printed', to: 'applied', eventType: 'apply',
      });

      // Ввод в оборот: даты партии и ВСД уже в позициях отчёта о нанесении
      const introducePayload = { ...document.payload, docType: 'introduce' as const };
      const introduced = await fake.submitIntroduce(connection, introducePayload, null);
      if (introduced.state.status !== 'accepted') throw new Error(`seed-marking: fake CRPT rejected the introduction of ${input.group}`);
      const [introduceRow] = await db.insert(markingDocuments).values({
        workspaceId: wsId,
        organizationId: org.id,
        docType: 'introduce',
        markingGroup: input.group,
        sourceDocId: input.releaseId,
        status: 'accepted',
        payload: introducePayload as unknown as Record<string, unknown>,
        externalDocId: introduced.documentId,
        codesCount: shortCodes.length,
        createdBy: memberId,
      }).returning({ id: markingDocuments.id });
      await transitionProductionCodes(db, ctx, {
        productionDocId: input.releaseId, markingDocumentId: introduceRow!.id, shortCodes, from: 'applied', to: 'introduced', eventType: 'introduce',
      });
      return { shortCodes, introduceDocumentId: introduceRow!.id };
    };

    // Молочка: первые 8 кодов заказа, среди них ровно один «передан» и один «выбыл» — их и покажет синхронизация
    const milkReleaseCodes = milkOrder.rows.slice(0, PLAN.milk.released).map((row, index) => ({
      fullCode: row.fullCode,
      shortCode: row.shortCode,
      role: milkIssue.codes[index]!.role,
    }));
    await markRelease({
      releaseId: milkRelease.releaseId,
      outputLineId: milkRelease.outputLineId,
      group: 'milk',
      codes: milkReleaseCodes,
      vsdUuid,
    });

    const creamReleaseCodes = creamOrder.rows.slice(0, PLAN.cream.released).map((row, index) => ({
      fullCode: row.fullCode,
      shortCode: row.shortCode,
      role: creamIssue.codes[index]!.role,
    }));
    await markRelease({
      releaseId: creamRelease.releaseId,
      outputLineId: creamRelease.outputLineId,
      group: 'cosmetics',
      codes: creamReleaseCodes,
    });

    /* ---------- списание брака: код выводится из оборота ---------- */
    log('маркировка: списание брака и вывод из оборота');
    // Берём напечатанный, но не выпущенный код: брак обнаружен до отгрузки, код уже нанесён на упаковку
    const defective = milkOrder.rows[PLAN.milk.released]!;
    if (!milkPrinted.some(row => row.id === defective.id)) throw new Error('seed-marking: the defective code is not printed');
    const writeoffId = await createDocument(db, ctx, {
      type: 'write_off',
      warehouseId: fg.id,
      costItemId: brak.id,
      date: iso(1),
      comment: 'Брак упаковки: нарушена герметичность бутылки',
      lines: [{ productId: milk.id, qty: String(PLAN.milk.writtenOff), price: '0' }],
    });
    await attachWriteoffCodes(db, ctx, writeoffId, { reason: 'defect', codes: [defective.fullCode], autoPick: false });
    await postDocument(db, ctx, writeoffId);
    const retire = await prepareWriteoffRetire(db, ctx, writeoffId);
    const retireDocument = retire.documents.find(row => row.markingGroup === 'milk');
    if (!retireDocument) throw new Error('seed-marking: no withdrawal document for milk');
    const retireBody = Buffer.from(retireDocument.dataBase64, 'base64').toString('utf8');
    const retired = await fake.submitRetireDocument(connection, {
      group: 'milk',
      reason: 'defect',
      body: retireBody,
      signature: retireDocument.dataBase64,
      codes: [defective.shortCode],
      inn,
    });
    const retiredAt = new Date();
    await db.update(markingCodes).set({ status: 'retired', retiredAt, retireReason: 'defect', updatedAt: retiredAt })
      .where(and(eq(markingCodes.workspaceId, wsId), inArray(markingCodes.id, [defective.id])));
    await db.insert(markingEvents).values({
      workspaceId: wsId,
      codeId: defective.id,
      eventType: 'retire.sent',
      fromStatus: 'printed',
      toStatus: 'retired',
      documentId: writeoffId,
      actorId: memberId,
      payload: { markingDocumentId: retireDocument.markingDocumentId, externalDocId: retired.docId, reason: 'defect' },
    });
    await recordEvents(db, [{ workspaceId: wsId, actorId: memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: defective.id }]);
    await acceptMarkingDocument(db, ctx, {
      id: retireDocument.markingDocumentId, status: 'sent', externalDocId: retired.docId, signature: retireDocument.dataBase64,
    });

    /* ---------- реализация с кодами: готова к выгрузке УПД XML ---------- */
    log('маркировка: реализация с подобранными кодами');
    // Коды для УПД: переданный покупателю, выбывший в рознице и один остающийся в обороте — осмысленный набор для демо
    const shipmentRoles = ['transfer', 'retire', 'stable'] as const;
    const shipmentCodes = shipmentRoles.map(role => milkReleaseCodes.find(code => code.role === role))
      .filter((code): code is { fullCode: string; shortCode: string; role: 'transfer' | 'retire' | 'stable' } => !!code);
    while (shipmentCodes.length < PLAN.milk.shipped) {
      const next = milkReleaseCodes.find(code => !shipmentCodes.includes(code));
      if (!next) break;
      shipmentCodes.push(next);
    }
    const realizationId = await createDocument(db, ctx, {
      type: 'realization',
      counterpartyId: customer,
      warehouseId: fg.id,
      date: iso(0),
      comment: 'Отгрузка маркированной продукции покупателю',
      lines: [
        { productId: milk.id, qty: String(PLAN.milk.shipped), price: '89.90' },
        { productId: cream.id, qty: '1', price: '590.00' },
      ],
    });
    const realizationLines = await db.select().from(documentLines).where(eq(documentLines.documentId, realizationId)).orderBy(asc(documentLines.sortOrder));
    const milkLine = realizationLines.find(line => line.productId === milk.id);
    if (!milkLine) throw new Error('seed-marking: no milk line in the shipment');
    await attachShipmentCodes(db, ctx, realizationId, { lineId: milkLine.id, codes: shipmentCodes.map(code => code.fullCode) });
    await postDocument(db, ctx, realizationId);

    /* ---------- ночной проход синхронизации ---------- */
    log('маркировка: ночная синхронизация статусов');
    const syncable = await db.select({ id: markingCodes.id, shortCode: markingCodes.shortCode, markingGroup: markingCodes.markingGroup, status: markingCodes.status })
      .from(markingCodes)
      .where(and(
        eq(markingCodes.workspaceId, wsId),
        eq(markingCodes.organizationId, org.id),
        inArray(markingCodes.status, ['introduced', 'transferred']),
        inArray(markingCodes.markingGroup, ['milk', 'cosmetics']),
      ))
      .orderBy(asc(markingCodes.id));
    const startedAt = new Date(Date.now() - 8 * 3600e3);
    const [run] = await db.insert(markingSyncRuns).values({
      workspaceId: wsId,
      organizationId: org.id,
      trigger: 'nightly',
      status: 'running',
      startedAt,
    }).returning();
    if (!run) throw new Error('seed-marking: the synchronization run was not created');

    let checked = 0;
    let transferred = 0;
    let retiredCount = 0;
    let updated = 0;
    const byGroup = new Map<MarkingGroup, typeof syncable>();
    for (const code of syncable) byGroup.set(code.markingGroup as MarkingGroup, [...(byGroup.get(code.markingGroup as MarkingGroup) ?? []), code]);
    for (const [group, codes] of byGroup) {
      const rows = await fake.cisesInfo(connection, group, codes.map(code => code.shortCode), undefined);
      const byCis = new Map<string, unknown>();
      for (const row of rows) {
        const cis = (row as { cisInfo?: { cis?: unknown } } | null)?.cisInfo?.cis;
        if (typeof cis === 'string') byCis.set(cis, row);
      }
      const observedAt = new Date();
      for (const code of codes) {
        checked++;
        const row = byCis.get(code.shortCode);
        const state = row ? parseCisState(row, inn) : null;
        if (!state) {
          await db.update(markingCodes).set({
            lastCheckedAt: observedAt,
            lastError: 'CRPT returned no information for this code',
            updatedAt: observedAt,
          }).where(and(eq(markingCodes.workspaceId, wsId), eq(markingCodes.id, code.id)));
          continue;
        }
        const toStatus = state.state === 'retired' ? 'retired' : state.state === 'transferred' ? 'transferred' : 'introduced';
        await db.update(markingCodes).set({
          status: toStatus,
          ownerInn: state.ownerInn,
          ownerChangedAt: state.ownerChangedAt,
          retiredAt: state.retiredAt,
          retireReason: state.retireReason,
          lastCheckedAt: observedAt,
          lastError: null,
          updatedAt: observedAt,
        }).where(and(eq(markingCodes.workspaceId, wsId), eq(markingCodes.id, code.id)));
        if (toStatus === code.status) continue;
        updated++;
        if (toStatus === 'transferred') transferred++;
        if (toStatus === 'retired') retiredCount++;
        await db.insert(markingEvents).values({
          workspaceId: wsId,
          codeId: code.id,
          eventType: toStatus === 'retired' ? 'sync.retired' : 'sync.transferred',
          fromStatus: code.status,
          toStatus,
          actorId: memberId,
          payload: {
            runId: run.id,
            trigger: 'nightly',
            ...(state.ownerInn ? { ownerInn: state.ownerInn } : {}),
            ...(state.retiredAt ? { retiredAt: state.retiredAt.toISOString() } : {}),
            ...(state.retireReason ? { retireReason: state.retireReason } : {}),
          },
        });
        await recordEvents(db, [{ workspaceId: wsId, actorId: memberId, type: 'marking_code.updated', entity: 'marking_code', recordId: code.id }]);
      }
    }
    const finishedAt = new Date(startedAt.getTime() + 2_500);
    await db.update(markingSyncRuns).set({
      status: 'ok',
      checkedCount: checked,
      updatedCount: updated,
      transferredCount: transferred,
      retiredCount,
      finishedAt,
    }).where(and(eq(markingSyncRuns.workspaceId, wsId), eq(markingSyncRuns.id, run.id)));
    const summary = {
      runId: run.id,
      trigger: 'nightly',
      status: 'ok',
      checked,
      updated,
      transferred,
      retired: retiredCount,
      finishedAt: finishedAt.toISOString(),
    };
    await db.update(markingSettings).set({
      lastSyncAt: finishedAt,
      lastSyncSummary: summary,
      lastError: null,
      updatedAt: finishedAt,
    }).where(and(eq(markingSettings.workspaceId, wsId), eq(markingSettings.organizationId, org.id)));
    await recordEvent(db, {
      workspaceId: wsId, actorId: memberId, type: 'marking_sync.finished', entity: 'marking_sync', recordId: run.id,
      payload: { organizationId: org.id, ...summary },
    });
    await recordEvent(db, {
      workspaceId: wsId, actorId: memberId, type: 'marking_demo.seeded', entity: 'workspace', recordId: wsId,
      payload: { orders: 2, codes: PLAN.milk.quantity + PLAN.cream.quantity, checked, updated },
    });

    const finalRows = await db.select({ status: markingCodes.status, n: markingCodes.id }).from(markingCodes)
      .where(eq(markingCodes.workspaceId, wsId));
    const byStatus = new Map<string, number>();
    for (const row of finalRows) byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + 1);
    log(`маркировка: 2 заказа, ${PLAN.milk.quantity + PLAN.cream.quantity} кодов, синхронизация ${checked} проверено / ${updated} изменено`);

    return {
      skipped: false,
      orders: 2,
      codes: finalRows.length,
      printed: byStatus.get('printed') ?? 0,
      introduced: byStatus.get('introduced') ?? 0,
      retired: byStatus.get('retired') ?? 0,
      syncChecked: checked,
    };
  } finally {
    // Демо-адаптер не должен утекать в другие операции процесса (сид идёт до запуска API и воркера)
    setCrptClient();
  }
}
