import { describe, expect, test } from 'bun:test';
import {
  autoSchedule,
  scheduleBackward,
  scheduleBatchFiniteCapacity,
  type CalendarDef,
  type LoadRow,
} from '../src/planning';

const cal5x8: CalendarDef = { id: 'c1', kind: 'weekly', pattern: { weekdays: [1, 2, 3, 4, 5] }, cycleStart: null, hoursPerDay: '8' };

const empRow = (id: string, name = id): LoadRow => ({
  id,
  rowType: 'member',
  name,
  capacityHoursPerDay: null,
  calendar: cal5x8,
});

const wcRow = (id: string, cap = '8'): LoadRow => ({
  id,
  rowType: 'work_center',
  name: id,
  capacityHoursPerDay: cap,
  calendar: cal5x8,
});

describe('APS: setup_hours and overlap_pct', () => {
  test('setupHours adds to operation duration in forward scheduling', () => {
    // 2026-04-06 is Monday; 6h work + 4h setup = 10h -> takes Mon (8h) + Tue (2h)
    const res = autoSchedule(
      [{ id: 'op1', stageOrder: 1, demands: [{ rowId: 'm1', hours: '6' }], setupHours: '4' }],
      [empRow('m1')],
      '2026-04-06',
    );
    expect(res.units[0]).toMatchObject({ start: '2026-04-06', end: '2026-04-07', hours: '10.000', scheduled: true });
    expect(res.forecastEnd).toBe('2026-04-07');
  });

  test('overlapPct allows next stage to start before previous stage finishes', () => {
    // op1: 16h on m1 -> Mon-Tue (2 days). op2 has overlapPct = 50 -> 1 day overlap -> starts on Tue (2026-04-07) on m2!
    const res = autoSchedule(
      [
        { id: 'op1', stageOrder: 1, demands: [{ rowId: 'm1', hours: '16' }] },
        { id: 'op2', stageOrder: 2, demands: [{ rowId: 'm2', hours: '8' }], overlapPct: '50' },
      ],
      [empRow('m1'), empRow('m2')],
      '2026-04-06',
    );
    expect(res.units[0]).toMatchObject({ start: '2026-04-06', end: '2026-04-07', scheduled: true });
    expect(res.units[1]).toMatchObject({ start: '2026-04-07', end: '2026-04-07', scheduled: true });
  });
});

describe('APS: scheduleBackward', () => {
  test('schedules operations backward from dueDate respecting weekends and holidays', () => {
    // dueDate = 2026-04-13 (Monday).
    // op2 (stage 2): 8h -> Mon 2026-04-13
    // op1 (stage 1): 8h -> skips Sun 12 & Sat 11 -> Fri 2026-04-10
    const res = scheduleBackward(
      [
        { id: 'op1', stageOrder: 1, demands: [{ rowId: 'm1', hours: '8' }] },
        { id: 'op2', stageOrder: 2, demands: [{ rowId: 'm2', hours: '8' }] },
      ],
      [empRow('m1'), empRow('m2')],
      '2026-04-13',
      { holidays: { off: ['2026-04-10'], short: {} } },
    );
    // Because 2026-04-10 is holiday, op1 lands on Thu 2026-04-09!
    expect(res.units[0]).toMatchObject({ id: 'op1', start: '2026-04-09', end: '2026-04-09', scheduled: true });
    expect(res.units[1]).toMatchObject({ id: 'op2', start: '2026-04-13', end: '2026-04-13', scheduled: true });
    expect(res.forecastStart).toBe('2026-04-09');
    expect(res.forecastEnd).toBe('2026-04-13');
  });

  test('scheduleBackward respects setupHours and overlapPct', () => {
    // dueDate = 2026-04-10 (Friday).
    // op2 (stage 2): 12h + 4h setup = 16h -> Thu-Fri (2026-04-09..2026-04-10), overlapPct = 50 (1 day overlap)
    // op1 (stage 1): 8h -> can end on Thu 2026-04-09!
    const res = scheduleBackward(
      [
        { id: 'op1', stageOrder: 1, demands: [{ rowId: 'm1', hours: '8' }] },
        { id: 'op2', stageOrder: 2, demands: [{ rowId: 'm2', hours: '12' }], setupHours: '4', overlapPct: '50' },
      ],
      [empRow('m1'), empRow('m2')],
      '2026-04-10',
    );
    expect(res.units[1]).toMatchObject({ start: '2026-04-09', end: '2026-04-10', hours: '16.000', scheduled: true });
    expect(res.units[0]).toMatchObject({ start: '2026-04-09', end: '2026-04-09', hours: '8.000', scheduled: true });
  });

  test('scheduleBackward keeps manual dates fixed and schedules earlier stages before manual start', () => {
    const res = scheduleBackward(
      [
        { id: 'op1', stageOrder: 1, demands: [{ rowId: 'm1', hours: '8' }] },
        { id: 'op2', stageOrder: 2, demands: [{ rowId: 'm2', hours: '8' }], manualStart: '2026-04-08', manualEnd: '2026-04-09' },
      ],
      [empRow('m1'), empRow('m2')],
      '2026-04-10',
    );
    expect(res.units[1]).toMatchObject({ start: '2026-04-08', end: '2026-04-09', scheduled: true });
    expect(res.units[0]).toMatchObject({ start: '2026-04-07', end: '2026-04-07', scheduled: true });
  });
});

describe('APS: scheduleBatchFiniteCapacity & CTP', () => {
  test('schedules orders by priority, respects manual dates, and reports late risks', () => {
    const rows = [wcRow('wc1', '8')];
    const res = scheduleBatchFiniteCapacity(
      [
        {
          orderId: 'o-low',
          orderNumber: 'ORD-2',
          priority: 5,
          startDate: '2026-04-06',
          dueDate: '2026-04-06',
          units: [{ id: 'u-low', stageOrder: 1, workCenterId: 'wc1', hours: '8' }],
        },
        {
          orderId: 'o-high',
          orderNumber: 'ORD-1',
          priority: 1,
          startDate: '2026-04-06',
          dueDate: '2026-04-06',
          units: [{ id: 'u-high', stageOrder: 1, workCenterId: 'wc1', hours: '8' }],
        },
        {
          orderId: 'o-manual',
          orderNumber: 'ORD-M',
          priority: 9,
          startDate: '2026-04-06',
          dueDate: '2026-04-07',
          units: [{ id: 'u-man', stageOrder: 1, workCenterId: 'wc1', hours: '8', manualStart: '2026-04-07', manualEnd: '2026-04-07' }],
        },
      ],
      rows,
    );

    const high = res.orders.find(o => o.orderId === 'o-high')!;
    const manual = res.orders.find(o => o.orderId === 'o-manual')!;
    const low = res.orders.find(o => o.orderId === 'o-low')!;

    // ORD-1 (priority 1) gets Mon 2026-04-06
    expect(high.ctpDate).toBe('2026-04-06');
    expect(high.isLate).toBe(false);

    // ORD-M (manual) keeps Tue 2026-04-07
    expect(manual.ctpDate).toBe('2026-04-07');
    expect(manual.units[0].manual).toBe(true);

    // ORD-2 (priority 5) is pushed to Wed 2026-04-08 because Mon is taken by ORD-1 and Tue is reserved by manual ORD-M!
    expect(low.ctpDate).toBe('2026-04-08');
    expect(low.isLate).toBe(true);
    expect(low.lateDays).toBe(2);
    expect(res.lateRisks).toHaveLength(1);
    expect(res.lateRisks[0]).toMatchObject({ orderId: 'o-low', lateDays: 2, reason: 'capacity' });
  });

  test('switches to alternative work center with efficiency when primary is overloaded past dueDate', () => {
    const rows = [wcRow('wc1', '8'), wcRow('wc2', '8')];
    const res = scheduleBatchFiniteCapacity(
      [
        {
          orderId: 'o1',
          priority: 1,
          startDate: '2026-04-06',
          dueDate: '2026-04-06',
          units: [{ id: 'u1', stageOrder: 1, workCenterId: 'wc1', hours: '8' }],
        },
        {
          orderId: 'o2',
          priority: 2,
          startDate: '2026-04-06',
          dueDate: '2026-04-06',
          units: [
            {
              id: 'u2',
              stageOrder: 1,
              workCenterId: 'wc1',
              hours: '4',
              altWorkCenters: [{ workCenterId: 'wc2', priority: 1, efficiency: '0.5' }], // 4h / 0.5 = 8h on wc2, still finishes 2026-04-06!
            },
          ],
        },
      ],
      rows,
    );

    const o2 = res.orders.find(o => o.orderId === 'o2')!;
    expect(o2.ctpDate).toBe('2026-04-06');
    expect(o2.isLate).toBe(false);
    expect(o2.units[0]).toMatchObject({
      workCenterId: 'wc2',
      switchedFromWorkCenterId: 'wc1',
      hours: '8.000',
      start: '2026-04-06',
      end: '2026-04-06',
    });
  });
});
