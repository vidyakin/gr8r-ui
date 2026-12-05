/* Метод оценки запасов (задача 1389): скользящая средняя, FIFO и средняя за месяц — чистые функции и пересчёт
   последовательности движений. Проверяем главное: цена расхода по каждому методу, возвраты (приход по цене исходной
   реализации) и пересчёт за месяц, где цена одна на весь месяц, включая расходы до позднего прихода. */
import { describe, expect, test } from 'bun:test';
import { dec, fmt } from '../src/decimal';
import {
  DEFAULT_VALUATION_METHOD,
  VALUATION_METHODS,
  isValuationMethod,
  monthlyAveragePrice,
  parseValuationMethod,
  valuationMethodSchema,
  fifoBalance,
  fifoIssue,
  fifoReceipt,
  valueStockMoves,
  type ValuationMove,
} from '../src/valuation';

/** Движение: положительное количество — приход по цене, отрицательное — расход (цена считается) */
const move = (qty: number, cost: number, month?: string): ValuationMove => ({ qty: dec(qty), cost: dec(cost), month });
const prices = (r: { costs: bigint[] }) => r.costs.map(c => fmt(c, 4));
const qty = (n: number) => n.toString();

describe('константы и схемы', () => {
  test('три метода, по умолчанию скользящая средняя', () => {
    expect([...VALUATION_METHODS]).toEqual(['moving_average', 'fifo', 'monthly_average']);
    expect(DEFAULT_VALUATION_METHOD).toBe('moving_average');
    expect(valuationMethodSchema.parse('fifo')).toBe('fifo');
    expect(isValuationMethod('monthly_average')).toBe(true);
    expect(isValuationMethod('lifo')).toBe(false);
  });

  test('значение из настроек: пустое и неизвестное — метод по умолчанию', () => {
    expect(parseValuationMethod(null)).toBe('moving_average');
    expect(parseValuationMethod(undefined)).toBe('moving_average');
    expect(parseValuationMethod('lifo')).toBe('moving_average');
    expect(parseValuationMethod('fifo')).toBe('fifo');
  });
});

describe('FIFO-слои', () => {
  test('приходы добавляют партии, расход снимает самые ранние', () => {
    let layers = fifoReceipt([], dec(10), dec(100));
    layers = fifoReceipt(layers, dec(10), dec(200));
    const r = fifoIssue(layers, dec(15));
    // 10 по 100 и 5 по 200 → (1000 + 1000) / 15
    expect(fmt(r.cost, 4)).toBe('133.3333');
    expect(r.shortage).toBe(0n);
    expect(r.layers.map(l => [qty(Number(l.qty) / 1_000_000), fmt(l.unitCost, 2)])).toEqual([['5', '200.00']]);
    expect(fmt(fifoBalance(r.layers).unitCost, 2)).toBe('200.00');
  });

  test('расход сверх остатка (разрешённый минус) оценивается по последней цене партии', () => {
    const layers = fifoReceipt(fifoReceipt([], dec(2), dec(50)), dec(1), dec(80));
    const r = fifoIssue(layers, dec(5));
    expect(r.shortage).toBe(dec(2));
    // (2 × 50 + 1 × 80 + 2 × 80) / 5
    expect(fmt(r.cost, 4)).toBe('68.0000');
    expect(r.layers).toEqual([]);
  });

  test('пустая история: списание без партий не выдумывает стоимость', () => {
    const r = fifoIssue([], dec(3));
    expect(r.cost).toBe(0n);
    expect(r.shortage).toBe(dec(3));
  });
});

describe('средневзвешенная за месяц', () => {
  test('(остаток на начало + приходы) / (кол-во на начало + приход)', () => {
    // начало месяца: 10 шт по 100; приход 10 шт по 200 → 150
    expect(fmt(monthlyAveragePrice(dec(10), dec(1000), dec(10), dec(2000)), 4)).toBe('150.0000');
  });

  test('неположительный знаменатель — запасная цена', () => {
    expect(monthlyAveragePrice(dec(0), dec(0), dec(0), dec(0), dec(77))).toBe(dec(77));
    expect(monthlyAveragePrice(dec(-5), dec(-500), dec(0), dec(0), dec(77))).toBe(dec(77));
  });
});

describe('пересчёт последовательности движений', () => {
  test('скользящая средняя: расход по текущей средней', () => {
    const r = valueStockMoves([move(10, 100), move(10, 200), move(-5, 0)], 'moving_average');
    expect(prices(r)).toEqual(['100.0000', '200.0000', '150.0000']);
    expect(fmt(r.state.avg, 4)).toBe('150.0000');
    expect(r.state.qty).toBe(dec(15));
  });

  test('FIFO: расход снимает самые ранние партии, остаток — по оставшимся', () => {
    const r = valueStockMoves([move(10, 100), move(10, 200), move(-15, 0), move(-5, 0)], 'fifo');
    expect(prices(r)).toEqual(['100.0000', '200.0000', '133.3333', '200.0000']);
    expect(r.state.qty).toBe(0n);
    expect(r.state.avg).toBe(0n);
  });

  test('возврат приходит по цене исходной реализации и снова уходит по ней же', () => {
    const moves = [move(10, 100), move(-4, 0), move(4, 100), move(-2, 0)];
    for (const method of VALUATION_METHODS) {
      const r = valueStockMoves(moves, method);
      // 10 по 100, списали 4 по 100, вернули 4 по 100 — средняя не изменилась ни в одном методе
      expect(r.costs[3], method).toBe(dec(100));
      expect(r.costs[1], method).toBe(dec(100));
    }
  });

  test('средняя за месяц: одна цена на все расходы месяца, включая расход до позднего прихода', () => {
    const moves = [
      move(10, 100, '2026-09'), // остаток на конец сентября
      move(-4, 0, '2026-10'), // расход в начале октября — до прихода
      move(10, 200, '2026-10'), // приход в середине октября
      move(-4, 0, '2026-10'),
      move(-2, 0, '2026-11'), // ноябрь: остаток 12 шт по 150
    ];
    const r = valueStockMoves(moves, 'monthly_average');
    // октябрь: (10 × 100 + 10 × 200) / (10 + 10) = 150 — по этой цене оба расхода октября
    expect(prices(r)).toEqual(['100.0000', '150.0000', '200.0000', '150.0000', '150.0000']);
    expect(r.state.qty).toBe(dec(10));
    expect(fmt(r.state.avg, 4)).toBe('150.0000');
  });

  test('средняя за месяц: следующий месяц считается от остатка прошлого', () => {
    const moves = [move(10, 100, '2026-09'), move(-5, 0, '2026-09'), move(5, 200, '2026-10'), move(-5, 0, '2026-10')];
    const r = valueStockMoves(moves, 'monthly_average');
    // сентябрь: 100; октябрь: (5 × 100 + 5 × 200) / 10 = 150
    expect(prices(r)).toEqual(['100.0000', '100.0000', '200.0000', '150.0000']);
    expect(fmt(r.state.avg, 4)).toBe('150.0000');
  });

  test('разрешённый минус виден в minQty у всех методов', () => {
    for (const method of VALUATION_METHODS) {
      const r = valueStockMoves([move(1, 100), move(-3, 0), move(5, 100)], method);
      expect(r.minQty, method).toBe(dec(-2));
    }
  });
});
