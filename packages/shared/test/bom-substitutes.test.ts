import { describe, expect, test } from 'bun:test';
import { productSubstituteCreate, productSubstituteUpdate, resolveSubstitutes, selectBomForDate } from '../src';

describe('selectBomForDate', () => {
  const boms = [
    { id: 'base', validFrom: null, validTo: null, isInvalid: false, archivedAt: null, createdAt: '2026-01-01T00:00:00Z' },
    { id: 'summer', validFrom: '2026-06-01', validTo: '2026-08-31', isInvalid: false, archivedAt: null, createdAt: '2026-05-01T00:00:00Z' },
    { id: 'autumn', validFrom: '2026-09-01', validTo: null, isInvalid: false, archivedAt: null, createdAt: '2026-08-01T00:00:00Z' },
    { id: 'invalid', validFrom: '2026-06-01', validTo: '2026-06-30', isInvalid: true, archivedAt: null, createdAt: '2026-05-15T00:00:00Z' },
    { id: 'archived', validFrom: '2026-06-01', validTo: '2026-06-30', isInvalid: false, archivedAt: '2026-05-20T00:00:00Z', createdAt: '2026-05-16T00:00:00Z' },
  ];

  test('picks open-ended base version when no dated version matches', () => {
    expect(selectBomForDate(boms, '2026-05-15')?.id).toBe('base');
  });

  test('picks dated version on boundary dates inclusive and skips invalid/archived', () => {
    expect(selectBomForDate(boms, '2026-06-01')?.id).toBe('summer');
    expect(selectBomForDate(boms, '2026-08-31')?.id).toBe('summer');
  });

  test('picks open-ended future version from validFrom', () => {
    expect(selectBomForDate(boms, '2026-09-01')?.id).toBe('autumn');
    expect(selectBomForDate(boms, '2027-01-10')?.id).toBe('autumn');
  });

  test('returns null when only bounded versions exist outside date', () => {
    const onlyBounded = boms.filter(b => b.id === 'summer');
    expect(selectBomForDate(onlyBounded, '2026-05-31')).toBeNull();
    expect(selectBomForDate(onlyBounded, '2026-09-01')).toBeNull();
  });
});

describe('resolveSubstitutes', () => {
  const subs = [
    { substituteProductId: 'sub-2', ratio: '2', priority: 2 },
    { substituteProductId: 'sub-1', ratio: '1', priority: 1 },
    { substituteProductId: 'sub-3', ratio: '0.5', priority: 3 },
  ];

  test('returns zero when deficit <= 0', () => {
    const res = resolveSubstitutes('0', subs, { 'sub-1': '10' });
    expect(res).toEqual({ covered: '0.000', remainingDeficit: '0.000', allocations: [] });
  });

  test('allocates substitutes in priority order using ratio and decimal math', () => {
    const res = resolveSubstitutes('10', subs, new Map([
      ['sub-1', '4'],    // covers 4 (uses 4)
      ['sub-2', '7'],    // ratio 2 -> can cover 3.5 (uses 7)
      ['sub-3', '10'],   // ratio 0.5 -> remaining 2.5 needs 1.25 of sub-3
    ]));
    expect(res.covered).toBe('10.000');
    expect(res.remainingDeficit).toBe('0.000');
    expect(res.allocations).toEqual([
      { substituteProductId: 'sub-1', ratio: '1', priority: 1, originalCoveredQty: '4.000', substituteQty: '4.000' },
      { substituteProductId: 'sub-2', ratio: '2', priority: 2, originalCoveredQty: '3.500', substituteQty: '7.000' },
      { substituteProductId: 'sub-3', ratio: '0.5', priority: 3, originalCoveredQty: '2.500', substituteQty: '1.250' },
    ]);
  });

  test('leaves remainingDeficit when substitute stock is insufficient', () => {
    const res = resolveSubstitutes('10', subs, { 'sub-1': '2.5', 'sub-2': '0', 'sub-3': '1' });
    // sub-1 covers 2.5 (uses 2.5); sub-3 ratio 0.5 with stock 1 covers 2.0 (uses 1) -> total 4.5, remaining 5.5
    expect(res.covered).toBe('4.500');
    expect(res.remainingDeficit).toBe('5.500');
    expect(res.allocations).toHaveLength(2);
  });

  test('validates zod schemas for productSubstitute', () => {
    const valid = productSubstituteCreate.parse({
      substituteProductId: '018f0000-0000-7000-8000-000000000001',
      ratio: 1.5,
      priority: 2,
      note: 'Аналог по ГОСТ',
    });
    expect(valid.ratio).toBe('1.5');
    expect(valid.priority).toBe(2);

    expect(() => productSubstituteCreate.parse({
      substituteProductId: '018f0000-0000-7000-8000-000000000001',
      ratio: '0',
    })).toThrow();

    const patch = productSubstituteUpdate.parse({ priority: 3 });
    expect(patch.priority).toBe(3);
  });
});
