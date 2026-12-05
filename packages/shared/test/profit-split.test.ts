import { describe, expect, test } from 'bun:test';
import { resolveProfitSplitPcts } from '../src/payroll';
import { profitSplitOverrideSet } from '../src/schemas/documents';

const rule = { managerPct: '25.00', executorsPct: '10.00', poolSplitMode: 'proportional' as const };
const both = { manager: true, executors: true };

describe('приоритет переопределения распределения прибыли', () => {
  test('переопределение документа важнее правила', () => {
    const p = resolveProfitSplitPcts({ managerPct: 40, executorsPct: 5, poolSplitMode: 'equal' }, rule, both);
    expect(p).toEqual({ managerPct: '40.00', executorsPct: '5.00', poolSplitMode: 'equal', source: 'override' });
  });

  test('без переопределения действует правило', () => {
    expect(resolveProfitSplitPcts(null, rule, both)).toEqual({ managerPct: '25.00', executorsPct: '10.00', poolSplitMode: 'proportional', source: 'rule' });
  });

  test('нет ни правила, ни переопределения — ноль', () => {
    expect(resolveProfitSplitPcts(undefined, null, both)).toEqual({ managerPct: '0.00', executorsPct: '0.00', poolSplitMode: 'equal', source: 'none' });
  });

  test('без менеджера или исполнителей доля не начисляется', () => {
    const p = resolveProfitSplitPcts({ managerPct: 40, executorsPct: 5, poolSplitMode: 'equal' }, rule, { manager: false, executors: true });
    expect(p.managerPct).toBe('0.00');
    expect(p.executorsPct).toBe('5.00');
    expect(resolveProfitSplitPcts({ managerPct: 40, executorsPct: 5, poolSplitMode: 'equal' }, rule, { manager: true, executors: false }).executorsPct).toBe('0.00');
  });

  test('дробные проценты переопределения сохраняются', () => {
    expect(resolveProfitSplitPcts({ managerPct: 12.5, executorsPct: 0, poolSplitMode: 'proportional' }, null, both).managerPct).toBe('12.50');
  });
});

describe('схема переопределения', () => {
  test('сумма процентов не больше 100', () => {
    expect(profitSplitOverrideSet.safeParse({ profitSplitOverride: { managerPct: 60, executorsPct: 40, poolSplitMode: 'equal' } }).success).toBe(true);
    expect(profitSplitOverrideSet.safeParse({ profitSplitOverride: { managerPct: 60, executorsPct: 41, poolSplitMode: 'equal' } }).success).toBe(false);
    expect(profitSplitOverrideSet.safeParse({ profitSplitOverride: { managerPct: -1, executorsPct: 0, poolSplitMode: 'equal' } }).success).toBe(false);
    expect(profitSplitOverrideSet.safeParse({ profitSplitOverride: { managerPct: 10, executorsPct: 10, poolSplitMode: 'other' } }).success).toBe(false);
  });

  test('null снимает переопределение', () => {
    expect(profitSplitOverrideSet.safeParse({ profitSplitOverride: null }).success).toBe(true);
  });
});
