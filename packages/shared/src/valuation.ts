/* Метод оценки запасов (задача 1389): как считается себестоимость списания.

   Метод задаётся у организации (`organizations.valuation_method`), по умолчанию — в настройках воркспейса
   (`workspaces.settings.valuationMethod`), а если не задан и там — скользящая средняя (так считалось до настройки):
   - moving_average — скользящая средняя: расход списывается по текущей средней, приход её пересчитывает;
   - fifo — по партиям прихода: расход списывает самые ранние приходы с остатком, цена строки — средневзвешенная по партиям;
   - monthly_average — средневзвешенная за календарный месяц: (остаток на начало + приходы) / (кол-во на начало + приход).
     При проведении расход идёт по текущей средней, а при закрытии месяца (recomputeStockCosts) все расходы месяца
     получают единую цену.

   Чистые функции этого модуля не знают про БД: ими пользуются проведение (packages/db/src/stock.ts) и тесты. */
import { z } from 'zod';
import { dec, div, fmt, mul, roundDiv, type Dec } from './decimal';

export const VALUATION_METHODS = ['moving_average', 'fifo', 'monthly_average'] as const;
export type ValuationMethod = (typeof VALUATION_METHODS)[number];
export const valuationMethodSchema = z.enum(VALUATION_METHODS);
/** Метод по умолчанию: поведение до появления настройки */
export const DEFAULT_VALUATION_METHOD: ValuationMethod = 'moving_average';

/** Подписи методов для бэкенда и печатных форм; в интерфейсе — словари i18n (settings.enums.valuationMethod.*) */
export const VALUATION_METHOD_LABELS: Record<ValuationMethod, string> = {
  moving_average: 'Скользящая средняя',
  fifo: 'FIFO',
  monthly_average: 'Средняя за месяц',
};

export function isValuationMethod(value: unknown): value is ValuationMethod {
  return typeof value === 'string' && (VALUATION_METHODS as readonly string[]).includes(value);
}

/** Значение из настроек (jsonb, nullable-колонка) → метод; пустое или неизвестное — метод по умолчанию */
export function parseValuationMethod(value: unknown): ValuationMethod {
  return isValuationMethod(value) ? value : DEFAULT_VALUATION_METHOD;
}

const r4 = (a: Dec): Dec => dec(fmt(a, 4));

/** Партия прихода для FIFO. Количество неположительным не бывает: партию целиком списали — её нет в списке */
export interface FifoLayer {
  qty: Dec;
  /** Цена единицы партии (приход плюс корректировки закрытия) */
  unitCost: Dec;
}

/** Новый приход добавляет партию в конец очереди FIFO */
export function fifoReceipt(layers: readonly FifoLayer[], qty: Dec, unitCost: Dec): FifoLayer[] {
  if (qty <= 0n) return [...layers];
  return [...layers, { qty, unitCost }];
}

/** Остаток и стоимость партий: средняя — стоимость остатка / количество (по ней обновляется stock_balances.avg_cost) */
export function fifoBalance(layers: readonly FifoLayer[]): { qty: Dec; value: Dec; unitCost: Dec } {
  let qty = 0n;
  let value = 0n;
  let last = 0n;
  for (const l of layers) {
    qty += l.qty;
    value += mul(l.qty, l.unitCost);
    if (l.unitCost > 0n) last = l.unitCost;
  }
  return { qty, value, unitCost: qty > 0n ? r4(div(value, qty)) : last };
}

/** Списание qty по партиям от ранней к поздней. `cost` — средневзвешенная цена единицы по списанным партиям
    (в stock_moves цена у строки одна). Если остатка не хватило (разрешённый минус), нехватка оценивается по последней
    известной цене партии — стоимость не «изобретается»; `shortage` показывает, сколько списано сверх остатка. */
export function fifoIssue(layers: readonly FifoLayer[], qty: Dec): { layers: FifoLayer[]; cost: Dec; shortage: Dec } {
  if (qty <= 0n) return { layers: [...layers], cost: 0n, shortage: 0n };
  let left = qty;
  let value = 0n;
  let lastCost = 0n;
  const rest: FifoLayer[] = [];
  for (const l of layers) {
    if (l.qty <= 0n) continue;
    if (left <= 0n) {
      rest.push(l);
      continue;
    }
    lastCost = l.unitCost;
    const take = l.qty < left ? l.qty : left;
    value += mul(take, l.unitCost);
    left -= take;
    if (l.qty > take) rest.push({ qty: l.qty - take, unitCost: l.unitCost });
  }
  const shortage = left > 0n ? left : 0n;
  if (shortage > 0n) value += mul(shortage, lastCost);
  return { layers: rest, cost: r4(div(value, qty)), shortage };
}

/** Средневзвешенная цена месяца: (остаток на начало + приходы) / (количество на начало + количество приходов).
    Стоимость остатка и приходов — деньги (см. mul), количество — количество. Неположительный знаменатель
    (минус по настройке) — цена не определяется, берётся запасная (текущая средняя) */
export function monthlyAveragePrice(openQty: Dec, openValue: Dec, inQty: Dec, inValue: Dec, fallback: Dec = 0n): Dec {
  const qty = openQty + inQty;
  if (qty <= 0n) return fallback;
  return r4(div(openValue + inValue, qty));
}

/** Движение хронологической последовательности одного ключа (склад, товар) */
export interface ValuationMove {
  /** Со знаком: приход +, расход − */
  qty: Dec;
  /** Приход: цена единицы (вход); расход: цена проведения (для расчёта не используется) */
  cost: Dec;
  /** Календарный месяц движения «2026-10» — нужен средней за месяц; без него все движения считаются одним месяцем */
  month?: string;
}

export interface ValuationResult {
  /** Цена единицы по каждому движению: у приходов своя, у расходов рассчитанная */
  costs: Dec[];
  /** Остаток и средняя на конец последовательности */
  state: { qty: Dec; avg: Dec };
  /** Наименьший остаток по ходу: отрицательный — был уход в минус */
  minQty: Dec;
}

/** Пересчёт последовательности движений одним из методов. Приходы (в том числе возвраты) берут свою цену как есть —
    возврат оценивается по цене исходной реализации, её и передаёт проведение. */
export function valueStockMoves(moves: readonly ValuationMove[], method: ValuationMethod): ValuationResult {
  const costs = moves.map(m => m.cost);
  let state = { qty: 0n, avg: 0n };
  let minQty = 0n;
  const track = () => {
    if (state.qty < minQty) minQty = state.qty;
  };

  if (method === 'fifo') {
    let layers: FifoLayer[] = [];
    for (const [i, m] of moves.entries()) {
      if (m.qty >= 0n) {
        layers = fifoReceipt(layers, m.qty, m.cost);
      } else {
        const r = fifoIssue(layers, -m.qty);
        layers = r.layers;
        costs[i] = r.cost;
      }
      state = { qty: state.qty + m.qty, avg: fifoBalance(layers).unitCost };
      track();
    }
    return { costs, state, minQty };
  }

  if (method === 'monthly_average') {
    let month: string | undefined;
    let openQty = 0n;
    let openValue = 0n;
    let inQty = 0n;
    let inValue = 0n;
    /** Расходы месяца: цену узнаём только к концу месяца — она общая для всего месяца, включая поздние приходы */
    let outs: number[] = [];
    let lastPrice = 0n;
    const closeMonth = () => {
      const price = monthlyAveragePrice(openQty, openValue, inQty, inValue, lastPrice || state.avg);
      for (const i of outs) costs[i] = price;
      outs = [];
      if (price > 0n) lastPrice = price;
      state.avg = price;
    };
    for (const [i, m] of moves.entries()) {
      if (m.month !== month) {
        closeMonth();
        month = m.month;
        openQty = state.qty;
        openValue = mul(state.qty, state.avg);
        inQty = 0n;
        inValue = 0n;
      }
      if (m.qty >= 0n) {
        inQty += m.qty;
        inValue += mul(m.qty, m.cost);
        if (m.cost > 0n) lastPrice = m.cost;
      } else {
        outs.push(i);
      }
      state.qty += m.qty;
      track();
    }
    closeMonth();
    return { costs, state, minQty };
  }

  // скользящая средняя — как при проведении (см. stockIn/stockOut в documents.ts)
  for (const [i, m] of moves.entries()) {
    if (m.qty >= 0n) {
      const next = state.qty + m.qty;
      state = { qty: next, avg: state.qty <= 0n ? r4(m.cost) : r4(roundDiv(state.qty * state.avg + m.qty * m.cost, next)) };
    } else {
      costs[i] = state.avg;
      state = { qty: state.qty + m.qty, avg: state.avg };
    }
    track();
  }
  return { costs, state, minQty };
}
