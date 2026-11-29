/* План производства и расчёт потребностей в запасах: чистые функции, общие для сервера и интерфейса.
   Периоды плана (неделя/месяц), дата запуска по рабочему календарю, прогноз остатка по периодам с рекомендацией
   по правилу мин./макс., методики «по продажам: min-max» и «по статистике продаж со страховым запасом».
   Количества считаются на десятичных из decimal.ts, наружу идут строками с тремя знаками. */
import { BomCycleError } from './bom';
import { dec, div, fmt, mul, pctOf, roundDiv, type Dec } from './decimal';
import { addDays, capacityOf, dateRange, isWorkingDayWith, type CalendarDef, type CalendarException, type Holidays } from './planning';

/* ---------------- периоды плана ---------------- */

/** Начала периодов плана: шаг — неделя или месяц. Дата выпуска строки = начало периода */
export function planPeriods(from: string, to: string, step: 'week' | 'month'): string[] {
  const out: string[] = [];
  let cur = from;
  for (let i = 0; i < 400 && cur <= to; i++) {
    out.push(cur);
    cur = step === 'week' ? addDays(cur, 7) : addMonth(cur);
  }
  return out;
}

function addMonth(date: string): string {
  const d = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  const day = d.getUTCDate();
  // последний день месяца и дальше идёт последним днём (31.01 → 28.02 → 31.03)
  const eom = day === new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(eom ? last : Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** Период плана, в который попадает дата: последний период, чьё начало не позже даты (вне диапазона — null) */
export function planPeriodOf(periods: string[], date: string): string | null {
  let found: string | null = null;
  for (const p of periods) {
    if (p <= date) found = p;
    else break;
  }
  return found;
}

/** Дата запуска: дата выпуска минус lead_days рабочих дней по календарю (сдвиг через выходной и праздник) */
export function startBeforeLead(cal: CalendarDef | null, holidays: Holidays, exceptions: CalendarException[], dueDate: string, leadDays: number): string {
  let d = dueDate;
  let left = Math.max(0, Math.trunc(leadDays));
  for (let i = 0; left > 0 && i < 1000; i++) {
    d = addDays(d, -1);
    if (isWorkingDayWith(cal, d, holidays, exceptions)) left--;
  }
  return d;
}

/* ---------------- прогноз остатка и рекомендация ---------------- */

/** Событие движения с датой: ожидаемое поступление или потребление (заказ покупателя, материалы производства) */
export interface StockFlow {
  date: string;
  qty: string;
  /** Откуда движение: тип документа или «План» */
  source: string;
  documentId?: string | null;
  label?: string | null;
  objectId?: string | null;
  objectNumber?: string | null;
}

/** Период прогноза остатка */
export interface ForecastPeriod {
  period: string;
  /** Остаток на начало периода */
  opening: string;
  /** Ожидаемые поступления за период */
  incoming: string;
  /** Потребление за период */
  consumption: string;
  /** Остаток на конец периода (без нового заказа) */
  closing: string;
  /** Сколько заказать в этом периоде (по правилу мин./макс.) */
  order: string;
}

export interface ForecastInput {
  /** Текущий остаток */
  balance: string;
  /** Начала периодов горизонта */
  periods: string[];
  incoming: StockFlow[];
  demand: StockFlow[];
  /** Минимальный запас: ниже него заказываем */
  minQty: string;
  /** Максимальный запас: до него доводим */
  maxQty: string;
  /** Сегодняшняя дата — для колонки «Просрочено» */
  today?: string;
}

export interface ForecastResult {
  periods: ForecastPeriod[];
  /** Рекомендуемое количество к заказу по всему горизонту */
  recommendation: string;
  /** Просрочено: движения с прошедшей датой и добор до максимума при остатке ниже минимума */
  overdue: string;
  /** Остаток на конец горизонта (без нового заказа) */
  closing: string;
}

const nonNeg = (v: Dec): Dec => (v > 0n ? v : 0n);

/**
 * Рекомендация по правилу мин./макс. за период: если по итогу периода (поступления минус потребление) остаток
 * не выше минимума — заказываем столько, чтобы после отгрузок остался максимум, то есть максимум плюс потребление
 * минус излишек остатка над минимумом. Если потребления в периоде нет — обычный добор до максимума.
 * Пример справки: мин 10, макс 20, потребление 5, остаток 2 → 20 + 5 = 25.
 */
export function minMaxRecommendation(opening: Dec, incoming: Dec, demand: Dec, minQty: Dec, maxQty: Dec): Dec {
  if (opening + incoming - demand > minQty) return 0n;
  if (demand <= 0n) return nonNeg(maxQty - opening);
  return nonNeg(maxQty + demand - nonNeg(opening - minQty));
}

/** Прогноз остатка по периодам и рекомендация к заказу. Ожидаемые поступления и потребление раскладываются
    по периодам по своей дате; заказанное в периоде попадает в остаток следующих периодов. */
export function stockForecast(input: ForecastInput): ForecastResult {
  const balance = dec(input.balance);
  const minQty = dec(input.minQty);
  const maxQty = dec(input.maxQty);
  const sum = (events: StockFlow[], period: string, next: string | null) => {
    let v = 0n;
    for (const e of events) if (e.date >= period && (next === null || e.date < next)) v += dec(e.qty);
    return v;
  };
  let running = balance;
  const periods: ForecastPeriod[] = [];
  let orderTotal = 0n;
  for (const [i, period] of input.periods.entries()) {
    const next = input.periods[i + 1] ?? null;
    const incoming = sum(input.incoming, period, next);
    const consumption = sum(input.demand, period, next);
    const closing = running + incoming - consumption;
    const order = minMaxRecommendation(running, incoming, consumption, minQty, maxQty);
    orderTotal += order;
    periods.push({
      period,
      opening: fmt(running, 3),
      incoming: fmt(incoming, 3),
      consumption: fmt(consumption, 3),
      closing: fmt(closing, 3),
      order: fmt(order, 3),
    });
    // заказ покрывает текущий период — дальше он уже пришёл
    running = closing + order;
  }
  const today = input.today ?? input.periods[0] ?? '';
  let overdue = 0n;
  for (const e of [...input.incoming, ...input.demand]) if (e.date < today) overdue += dec(e.qty);
  if (balance < minQty) overdue += maxQty - balance;
  return { periods, recommendation: fmt(orderTotal, 3), overdue: fmt(overdue, 3), closing: fmt(running - orderTotal, 3) };
}

/** Методика «по продажам: min-max» — сравниваем только текущий остаток с минимумом и максимумом */
export function salesMinMax(balance: string, minQty: string, maxQty: string): string {
  const b = dec(balance);
  return fmt(nonNeg(b > dec(minQty) ? 0n : dec(maxQty) - b), 3);
}

export interface SalesStatisticsInput {
  /** Средние продажи в день (за выбранное число прошлых периодов) */
  avgPerDay: string;
  /** Срок поставки, дней: сколько покрываем закупкой */
  leadDays: string;
  /** Текущий остаток */
  balance: string;
  /** Страховой запас по дням поставки (альтернатива процентам) */
  safetyDays?: string;
  /** Страховой запас в процентах от плановой потребности; может быть отрицательным */
  safetyPct?: string | null;
}

/** Методика «по статистике продаж»: средние продажи × (срок поставки + страховые дни) + страховой запас,
    минус остаток. Страховой запас в процентах берётся от плановой потребности и может быть отрицательным. */
export function salesStatistics(input: SalesStatisticsInput): string {
  const avg = dec(input.avgPerDay);
  const planned = mul(avg, dec(input.leadDays));
  const safety = input.safetyPct !== undefined && input.safetyPct !== null ? pctOf(planned, dec(input.safetyPct)) : mul(avg, dec(input.safetyDays ?? '0'));
  return fmt(nonNeg(planned + safety - dec(input.balance)), 3);
}

/** Среднее по значениям с округлением до тысячных (заполнение плана по статистике); пустая история — ноль */
export function averageQty(values: string[]): string {
  if (!values.length) return '0.000';
  let sum = 0n;
  for (const v of values) sum += dec(v);
  return fmt(roundDiv(sum, BigInt(values.length)), 3);
}

/* ---------------- потребности плана ---------------- */

/** Часы потребности против мощности периода: нехватка = потребность минус мощность */
export function loadVsCapacity(hours: string, capacity: string): { capacity: string; shortage: string } {
  const c = dec(capacity);
  return { capacity: fmt(c, 3), shortage: fmt(nonNeg(dec(hours) - c), 3) };
}

/** Мощность участка за период: сумма мощности по рабочим дням периода (выходные и праздники не входят) */
export function periodCapacity(
  cal: CalendarDef | null,
  capacityHoursPerDay: string | null,
  holidays: Holidays,
  exceptions: CalendarException[],
  from: string,
  to: string,
): string {
  let total = 0n;
  for (const day of dateRange(from, to)) total += capacityOf(cal, day, capacityHoursPerDay, holidays, exceptions);
  return fmt(total, 3);
}

/** Строки полуфабрикатов к плану: пропорционально продукции, одинаковые суммируются, период сдвигается
    на срок изготовления (сдвиг считает вызывающий — по рабочему календарю) */
export function semiPlan(
  lines: { periodStart: string; qty: string }[],
  semis: { itemId: string; qty: string }[],
  shift: (periodStart: string, leadDays: number) => string,
  leadDays: (itemId: string) => number,
): { itemId: string; periodStart: string; qty: string }[] {
  const acc = new Map<string, { periodStart: string; qty: Dec }>();
  for (const l of lines) {
    const units = dec(l.qty);
    for (const s of semis) {
      const periodStart = shift(l.periodStart, leadDays(s.itemId));
      const key = `${s.itemId}|${periodStart}`;
      const cur = acc.get(key) ?? { periodStart, qty: 0n };
      cur.qty += mul(dec(s.qty), units);
      acc.set(key, cur);
    }
  }
  return [...acc.entries()]
    .map(([key, v]) => ({ itemId: key.split('|')[0], periodStart: v.periodStart, qty: fmt(v.qty, 3) }))
    .sort((a, b) => (a.itemId === b.itemId ? a.periodStart.localeCompare(b.periodStart) : a.itemId.localeCompare(b.itemId)));
}

/** Отношение количества к норме: сколько партий нормы покрывает количество (округление вниз) */
export function batchFactor(qty: string, batchQty: string): string {
  const b = dec(batchQty);
  if (b <= 0n) return '0.000';
  return fmt(div(dec(qty), b), 3);
}

/** Политика партионности заказа: минимум (MOQ) и кратность партии (округление вверх) без float */
export function applyLotSizing(qty: string, opts: { minOrderQty?: string | null; orderMultiple?: string | null }): string {
  let q = dec(qty);
  if (q <= 0n) return '0.000';
  const moq = opts.minOrderQty ? dec(opts.minOrderQty) : 0n;
  if (moq > 0n && q < moq) q = moq;
  const mult = opts.orderMultiple ? dec(opts.orderMultiple) : 0n;
  if (mult > 0n) {
    // наименьшее целое кратное mult, не меньшее q
    const batches = (q + mult - 1n) / mult;
    q = batches * mult;
  }
  return fmt(q, 3);
}

/** Дата размещения заказа с учётом срока поставки/изготовления и буфера на приёмку/ОТК */
export function orderDateWithBuffer(dueDate: string, leadDays: number, safetyLeadDays = 0): string {
  const total = Math.max(0, Math.trunc(leadDays)) + Math.max(0, Math.trunc(safetyLeadDays));
  return addDays(dueDate, -total);
}


/* ---------------- многоуровневый MRP (Low-Level Code Netting + pegging) ---------------- */

export interface BomEdge {
  parentId: string;
  childId: string;
}

/** Вычисление Low-Level Code (LLC) для графа BOM: 0 = корневые изделия (ГП), 1 = ПФ, 2 = сырьё и т.д.
    Если компонент входит на нескольких глубинах — берётся максимальная глубина, чтобы весь зависимый
    спрос накопился до расчёта этого уровня. При цикле бросает BomCycleError. */
export function computeLowLevelCodes(bomEdges: BomEdge[]): Map<string, number> {
  const nodes = new Set<string>();
  const children = new Map<string, Set<string>>();
  for (const e of bomEdges) {
    nodes.add(e.parentId);
    nodes.add(e.childId);
    let set = children.get(e.parentId);
    if (!set) {
      set = new Set<string>();
      children.set(e.parentId, set);
    }
    set.add(e.childId);
  }

  // защита от циклов через 3-цветный DFS
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (u: string) => {
    state.set(u, 1);
    stack.push(u);
    for (const v of children.get(u) ?? []) {
      const s = state.get(v) ?? 0;
      if (s === 1) {
        const idx = stack.indexOf(v);
        throw new BomCycleError([...stack.slice(idx), v]);
      }
      if (s === 0) visit(v);
    }
    stack.pop();
    state.set(u, 2);
  };
  for (const n of nodes) {
    if ((state.get(n) ?? 0) === 0) visit(n);
  }

  // топологический порядок (алгоритм Кана) → максимальная глубина от корней
  const inDegree = new Map<string, number>();
  for (const n of nodes) inDegree.set(n, 0);
  for (const [, set] of children) {
    for (const v of set) inDegree.set(v, (inDegree.get(v) ?? 0) + 1);
  }

  const levels = new Map<string, number>();
  const queue: string[] = [];
  for (const n of nodes) {
    levels.set(n, 0);
    if ((inDegree.get(n) ?? 0) === 0) queue.push(n);
  }

  for (let head = 0; head < queue.length; head++) {
    const u = queue[head]!;
    const uLevel = levels.get(u) ?? 0;
    for (const v of children.get(u) ?? []) {
      const nextLevel = uLevel + 1;
      if (nextLevel > (levels.get(v) ?? 0)) levels.set(v, nextLevel);
      const deg = (inDegree.get(v) ?? 0) - 1;
      inDegree.set(v, deg);
      if (deg === 0) queue.push(v);
    }
  }
  return levels;
}

export type MrpPeggingSourceType = 'customer_order' | 'plan' | 'production_order' | 'parent_item' | 'stock_level';

export interface MrpPeggingEntry {
  sourceType: MrpPeggingSourceType;
  sourceId: string | null;
  sourceNumber: string | null;
  qty: string;
  date?: string;
  /** Корневые источники спроса, прошедшие через родительское изделие */
  chain?: { sourceType: MrpPeggingSourceType; sourceId: string | null; sourceNumber: string | null }[];
}

export interface MrpDemandFlow extends StockFlow {
  sourceType?: MrpPeggingSourceType;
  sourceId?: string | null;
  sourceNumber?: string | null;
}

export interface MrpItemInput {
  productId: string;
  productName?: string;
  balance: string;
  reserved?: string;
  minQty?: string;
  maxQty?: string;
  minOrderQty?: string | null;
  orderMultiple?: string | null;
  leadDays?: number;
  safetyLeadDays?: number;
  incoming?: StockFlow[];
  demand?: MrpDemandFlow[];
  /** Прямые дочерние компоненты BOM на 1 единицу этого изделия */
  bomChildren?: { productId: string; qtyPerUnit: string }[];
}

export interface MrpRunInput {
  items: MrpItemInput[];
  periods: string[];
  today?: string;
  calendar?: CalendarDef | null;
  holidays?: Holidays;
  exceptions?: CalendarException[];
}

export interface MrpItemResult {
  productId: string;
  bomLevel: number;
  balance: string;
  reserved: string;
  forecast: ForecastPeriod[];
  rawRecommendation: string;
  recommendation: string;
  overdue: string;
  dueDate: string | null;
  orderDate: string | null;
  demand: StockFlow[];
  pegging: MrpPeggingEntry[];
}

export interface MrpRunResult {
  items: MrpItemResult[];
  levels: Map<string, number>;
}

const inferPeggingSource = (source: string): MrpPeggingSourceType => {
  if (source === 'customer_order' || source === 'plan' || source === 'production_order' || source === 'parent_item') return source;
  return 'stock_level';
};

function mergePegging(entries: MrpPeggingEntry[]): MrpPeggingEntry[] {
  const map = new Map<string, { entry: MrpPeggingEntry; qty: Dec }>();
  for (const e of entries) {
    const q = dec(e.qty);
    if (q <= 0n) continue;
    const key = `${e.sourceType}|${e.sourceId ?? ''}|${e.sourceNumber ?? ''}`;
    const existing = map.get(key);
    if (existing) {
      existing.qty += q;
      if (e.date && (!existing.entry.date || e.date < existing.entry.date)) existing.entry.date = e.date;
    } else {
      map.set(key, { entry: { ...e }, qty: q });
    }
  }
  return [...map.values()].map(({ entry, qty }) => ({ ...entry, qty: fmt(qty, 3) }));
}

/** Сквозной многоуровневый MRP-прогон (Low-Level Code Netting + pegging) на decimal.ts без float */
export function runMultiLevelMrp(input: MrpRunInput): MrpRunResult {
  const edges: BomEdge[] = [];
  for (const item of input.items) {
    for (const child of item.bomChildren ?? []) {
      edges.push({ parentId: item.productId, childId: child.productId });
    }
  }
  const levels = computeLowLevelCodes(edges);
  const levelOf = (id: string) => levels.get(id) ?? 0;

  const sorted = [...input.items].sort((a, b) => levelOf(a.productId) - levelOf(b.productId));
  const depDemand = new Map<string, (StockFlow & { pegging: MrpPeggingEntry })[]>();
  const periods = input.periods;
  const today = input.today ?? periods[0] ?? '';
  const cal = input.calendar ?? null;
  const holidays = input.holidays ?? [];
  const exceptions = input.exceptions ?? [];

  const results: MrpItemResult[] = [];

  for (const item of sorted) {
    const bomLevel = levelOf(item.productId);
    const balance = dec(item.balance);
    const reserved = dec(item.reserved ?? '0');
    const netBalance = balance - reserved;
    const minQty = dec(item.minQty ?? '0');
    const maxQty = dec(item.maxQty ?? '0');
    const incoming = item.incoming ?? [];
    const indepDemand = item.demand ?? [];
    const childDep = depDemand.get(item.productId) ?? [];
    const allDemand: StockFlow[] = [...indepDemand, ...childDep];

    const rawPegging: MrpPeggingEntry[] = [
      ...indepDemand.map(d => ({
        sourceType: d.sourceType ?? inferPeggingSource(d.source),
        sourceId: d.sourceId ?? d.documentId ?? null,
        sourceNumber: d.sourceNumber ?? d.label ?? null,
        qty: fmt(dec(d.qty), 3),
        date: d.date,
      })),
      ...childDep.map(d => d.pegging),
    ];
    const pegging = mergePegging(rawPegging);

    let running = netBalance;
    let rawTotal = 0n;
    let sizedTotal = 0n;
    const forecast: ForecastPeriod[] = [];
    let firstDueDate: string | null = null;
    let firstOrderDate: string | null = null;
    const shiftDaysCount = Math.max(0, Math.trunc(item.leadDays ?? 0)) + Math.max(0, Math.trunc(item.safetyLeadDays ?? 0));

    for (const [i, period] of periods.entries()) {
      const next = periods[i + 1] ?? null;
      let incSum = 0n;
      for (const f of incoming) if (f.date >= period && (next === null || f.date < next)) incSum += dec(f.qty);

      // в первом периоде учитываем также спрос с датой раньше начала горизонта (сдвинутый зависимый спрос)
      const demFlows = allDemand.filter(f => (i === 0 ? next === null || f.date < next : f.date >= period && (next === null || f.date < next)));
      let demSum = 0n;
      for (const f of demFlows) demSum += dec(f.qty);

      const closing = running + incSum - demSum;
      const rawOrder = minMaxRecommendation(running + incSum, 0n, demSum, minQty, maxQty);
      const sizedOrder = rawOrder > 0n ? dec(applyLotSizing(fmt(rawOrder, 3), { minOrderQty: item.minOrderQty, orderMultiple: item.orderMultiple })) : 0n;
      rawTotal += rawOrder;
      sizedTotal += sizedOrder;

      forecast.push({
        period,
        opening: fmt(running, 3),
        incoming: fmt(incSum, 3),
        consumption: fmt(demSum, 3),
        closing: fmt(closing, 3),
        order: fmt(sizedOrder, 3),
      });
      running = closing + sizedOrder;

      if (sizedOrder > 0n) {
        const periodDue = demFlows.length ? [...demFlows].sort((a, b) => a.date.localeCompare(b.date))[0]!.date : period;
        const periodOrderDate = startBeforeLead(cal, holidays, exceptions, periodDue, shiftDaysCount);
        if (firstDueDate === null || periodDue < firstDueDate) {
          firstDueDate = periodDue;
          firstOrderDate = periodOrderDate;
        }
        const chain = pegging.flatMap(p => (p.chain?.length ? p.chain : [{ sourceType: p.sourceType, sourceId: p.sourceId, sourceNumber: p.sourceNumber }]));
        for (const child of item.bomChildren ?? []) {
          const childQty = mul(sizedOrder, dec(child.qtyPerUnit));
          if (childQty <= 0n) continue;
          const list = depDemand.get(child.productId) ?? [];
          list.push({
            date: periodOrderDate,
            qty: fmt(childQty, 3),
            source: 'parent_item',
            documentId: item.productId,
            label: item.productName ?? item.productId,
            pegging: {
              sourceType: 'parent_item',
              sourceId: item.productId,
              sourceNumber: item.productName ?? item.productId,
              qty: fmt(childQty, 3),
              date: periodOrderDate,
              chain: chain.length ? chain : undefined,
            },
          });
          depDemand.set(child.productId, list);
        }
      }
    }

    let overdue = 0n;
    for (const e of [...incoming, ...allDemand]) if (e.date < today) overdue += dec(e.qty);
    if (netBalance < minQty) overdue += maxQty - netBalance;

    if (firstDueDate === null && incoming.length > 0) {
      firstDueDate = [...incoming].sort((a, b) => a.date.localeCompare(b.date))[0]!.date;
      firstOrderDate = startBeforeLead(cal, holidays, exceptions, firstDueDate, shiftDaysCount);
    }

    results.push({
      productId: item.productId,
      bomLevel,
      balance: fmt(balance, 3),
      reserved: fmt(reserved, 3),
      forecast,
      rawRecommendation: fmt(rawTotal, 3),
      recommendation: fmt(sizedTotal, 3),
      overdue: fmt(overdue, 3),
      dueDate: firstDueDate,
      orderDate: firstOrderDate,
      demand: allDemand,
      pegging,
    });
  }

  return { items: results, levels };
}
