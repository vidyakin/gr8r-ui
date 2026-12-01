import { describe, expect, test } from 'bun:test';
import { computeAbcXyzAnalysis, recommendZoneKind } from '../src';

describe('WMS ABC/XYZ analysis', () => {
  test('classifies ABC by 80/15/5 thresholds on amount and quantity', () => {
    const items = [
      { productId: 'p1', productName: 'Item 1', periodQtys: [10, 10, 10, 10], periodAmounts: [200, 200, 200, 200] }, // 800 (80%)
      { productId: 'p2', productName: 'Item 2', periodQtys: [5, 5, 5, 5], periodAmounts: [37.5, 37.5, 37.5, 37.5] }, // 150 (15%)
      { productId: 'p3', productName: 'Item 3', periodQtys: [2, 2, 2, 2], periodAmounts: [12.5, 12.5, 12.5, 12.5] }, // 50 (5%)
      { productId: 'p4', productName: 'Item 4', periodQtys: [0, 0, 0, 0], periodAmounts: [0, 0, 0, 0] }, // 0
    ];

    const byAmount = computeAbcXyzAnalysis(items, { basis: 'amount' });
    expect(byAmount.items.map(i => [i.productId, i.abcClass])).toEqual([
      ['p1', 'A'],
      ['p2', 'B'],
      ['p3', 'C'],
      ['p4', 'C'],
    ]);
    expect(byAmount.totals.demandAmount).toBe('1000.00');
    expect(byAmount.totals.demandQty).toBe('68.000');

    // По количеству: p1=40 (58.8%), p2=20 (29.4%, до него 58.8 < 80 → A), p3=8 (11.8%, до него 88.2 < 95 → B)
    const byQty = computeAbcXyzAnalysis(items, { basis: 'qty' });
    expect(byQty.items.map(i => [i.productId, i.abcClass])).toEqual([
      ['p1', 'A'],
      ['p2', 'A'],
      ['p3', 'B'],
      ['p4', 'C'],
    ]);
  });

  test('classifies XYZ by coefficient of variation (X <= 0.10, Y <= 0.25, Z > 0.25 or 1 event)', () => {
    const res = computeAbcXyzAnalysis([
      // CV = 0 <= 0.10 -> X
      { productId: 'x1', productName: 'Steady', periodQtys: [10, 10, 10, 10] },
      // mean=10, values=[9, 11, 10, 10] -> std=sqrt(2/4)=0.7071 -> CV=0.0707 <= 0.10 -> X
      { productId: 'x2', productName: 'Near steady', periodQtys: [9, 11, 10, 10] },
      // mean=10, values=[8, 12, 9, 11] -> std=sqrt(10/4)=1.5811 -> CV=0.1581 <= 0.25 -> Y
      { productId: 'y1', productName: 'Moderate', periodQtys: [8, 12, 9, 11] },
      // mean=10, values=[2, 18, 4, 16] -> std=sqrt(260/4)=8.062 -> CV=0.8062 > 0.25 -> Z
      { productId: 'z1', productName: 'Erratic', periodQtys: [2, 18, 4, 16] },
      // 1 событие -> Z даже при ровном значении в единственном бакете
      { productId: 'z2', productName: 'Single event', periodQtys: [5], eventCount: 1 },
      { productId: 'z3', productName: 'One move in 4 buckets', periodQtys: [0, 5, 0, 0], eventCount: 1 },
    ], { basis: 'qty' });

    const byId = Object.fromEntries(res.items.map(i => [i.productId, i]));
    expect(byId.x1!.xyzClass).toBe('X');
    expect(byId.x2!.xyzClass).toBe('X');
    expect(byId.y1!.xyzClass).toBe('Y');
    expect(byId.z1!.xyzClass).toBe('Z');
    expect(byId.z2!.xyzClass).toBe('Z');
    expect(byId.z3!.xyzClass).toBe('Z');
    expect(Number(byId.y1!.cv)).toBeGreaterThan(0.1);
    expect(Number(byId.y1!.cv)).toBeLessThanOrEqual(0.25);
  });

  test('computes 3x3 matrix and zone recommendations (picking, storage, bulk)', () => {
    expect(recommendZoneKind('A', 'X')).toBe('picking');
    expect(recommendZoneKind('A', 'Y')).toBe('picking');
    expect(recommendZoneKind('B', 'X')).toBe('picking');
    expect(recommendZoneKind('A', 'Z')).toBe('storage');
    expect(recommendZoneKind('B', 'Y')).toBe('storage');
    expect(recommendZoneKind('C', 'Y')).toBe('storage');
    expect(recommendZoneKind('C', 'Z', { weightKg: 5 })).toBe('storage');
    expect(recommendZoneKind('C', 'Z', { weightKg: 50 })).toBe('bulk');
    expect(recommendZoneKind('C', 'X', { isBulk: true })).toBe('bulk');

    const res = computeAbcXyzAnalysis([
      { productId: 'p1', productName: 'Fast', periodQtys: [100, 100, 100, 100], periodAmounts: [1000, 1000, 1000, 1000], weightKg: 1 },
      { productId: 'p2', productName: 'Heavy slow', periodQtys: [1, 0, 0, 0], periodAmounts: [10, 0, 0, 0], weightKg: 40, eventCount: 1 },
    ], { basis: 'amount' });

    expect(res.matrix.AX.count).toBe(1);
    expect(res.matrix.AX.recommendedZoneKind).toBe('picking');
    expect(res.matrix.CZ.count).toBe(1);
    expect(res.items.find(i => i.productId === 'p2')!.recommendedZoneKind).toBe('bulk');
  });
});
