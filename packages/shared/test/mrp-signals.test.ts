import { describe, expect, test } from 'bun:test';
import { computeMrpSignals, type MrpSignalRowInput } from '../src/mrp-signals';

function baseRow(patch: Partial<MrpSignalRowInput> = {}): MrpSignalRowInput {
  return {
    productId: 'p-1',
    productName: 'Корпус',
    warehouseId: 'wh-1',
    replenishment: 'purchase',
    balance: '0.000',
    reserved: '0.000',
    minQty: '0.000',
    recommendation: '0.000',
    dueDate: null,
    orderDate: null,
    bomLevel: 0,
    incoming: [],
    demand: [],
    pegging: [],
    ...patch,
  };
}

describe('computeMrpSignals', () => {
  test('expedite: открытый заказ приходит позже даты дефицита', () => {
    const res = computeMrpSignals({
      today: '2026-11-10',
      rows: [
        baseRow({
          balance: '2.000',
          incoming: [{ date: '2026-11-20', qty: '10.000', source: 'supplier_order', documentId: 'doc-po-1', label: 'ЗП-1' }],
          demand: [{ date: '2026-11-15', qty: '5.000', source: 'customer_order', documentId: 'doc-co-1', label: 'ЗК-1' }],
        }),
      ],
    });
    expect(res).toHaveLength(1);
    expect(res[0]!.kind).toBe('expedite');
    expect(res[0]!.severity).toBe('warn');
    expect(res[0]!.documentId).toBe('doc-po-1');
    expect(res[0]!.suggestedDate).toBe('2026-11-15');
    expect(res[0]!.payload.delayDays).toBe(5);
  });

  test('expedite: критичный, если дефицит уже сегодня или в прошлом', () => {
    const res = computeMrpSignals({
      today: '2026-11-10',
      rows: [
        baseRow({
          balance: '0.000',
          minQty: '5.000',
          incoming: [{ date: '2026-11-18', qty: '10.000', source: 'supplier_order', documentId: 'doc-po-2' }],
          demand: [{ date: '2026-11-12', qty: '3.000', source: 'customer_order' }],
        }),
      ],
    });
    expect(res[0]!.kind).toBe('expedite');
    expect(res[0]!.severity).toBe('critical');
    expect(res[0]!.suggestedDate).toBe('2026-11-10');
  });

  test('de_expedite: заказ приходит раньше спроса сверх порога дней', () => {
    const res = computeMrpSignals({
      today: '2026-11-10',
      deExpediteThresholdDays: 7,
      rows: [
        baseRow({
          balance: '5.000',
          incoming: [{ date: '2026-11-12', qty: '10.000', source: 'supplier_order', documentId: 'doc-po-3' }],
          demand: [{ date: '2026-11-25', qty: '10.000', source: 'customer_order' }],
        }),
      ],
    });
    expect(res).toHaveLength(1);
    expect(res[0]!.kind).toBe('de_expedite');
    expect(res[0]!.severity).toBe('info');
    expect(res[0]!.suggestedDate).toBe('2026-11-25');
    expect(res[0]!.payload.earlyDays).toBe(13);
  });

  test('cancel: открытый заказ не покрывает никакой спрос при достаточном остатке', () => {
    const res = computeMrpSignals({
      today: '2026-11-10',
      rows: [
        baseRow({
          balance: '10.000',
          minQty: '5.000',
          incoming: [{ date: '2026-11-20', qty: '15.000', source: 'supplier_order', documentId: 'doc-po-4' }],
          demand: [],
        }),
      ],
    });
    expect(res).toHaveLength(1);
    expect(res[0]!.kind).toBe('cancel');
    expect(res[0]!.severity).toBe('info');
    expect(res[0]!.documentId).toBe('doc-po-4');
    expect(res[0]!.suggestedDate).toBeNull();
  });

  test('shortage и late_order: дефицит и просроченный запуск с привязкой к заказу покупателя (ATP)', () => {
    const res = computeMrpSignals({
      today: '2026-11-10',
      rows: [
        baseRow({
          replenishment: 'production',
          recommendation: '12.000',
          dueDate: '2026-11-12',
          orderDate: '2026-11-07',
          bomLevel: 1,
          pegging: [
            {
              sourceType: 'parent_item',
              sourceId: 'p-top',
              sourceNumber: 'Изделие А',
              qty: '12.000',
              date: '2026-11-12',
              chain: [{ sourceType: 'customer_order', sourceId: 'doc-co-9', sourceNumber: 'ЗК-009' }],
            },
          ],
        }),
      ],
    });
    expect(res.map(s => s.kind)).toEqual(['late_order', 'shortage']);
    expect(res[0]!.severity).toBe('critical');
    expect(res[0]!.documentId).toBe('doc-co-9');
    expect(res[0]!.payload.daysLate).toBe(3);
    expect(res[1]!.severity).toBe('critical');
    expect(res[1]!.documentId).toBe('doc-co-9');
    expect(res[1]!.qty).toBe('12.000');
  });
});
