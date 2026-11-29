import { describe, expect, mock, test } from 'bun:test';
import { NODE_DEFS, nodeParamsJsonSchema, resolveTemplates, type NodeRuntime } from '../src';

const def = NODE_DEFS['action.send_stock_report']!;
const message = { subject: 'Current stock', text: 'See the attached report.' };
const id = '01940000-0000-7000-8000-000000000001';

describe('Send stock report', () => {
  test('exposes stock and company pickers and uses stable defaults', () => {
    expect(nodeParamsJsonSchema(def).properties).toMatchObject({
      warehouseIds: { ui: 'warehouses', type: 'array' },
      categoryIds: { ui: 'product_categories', type: 'array' },
      companyIds: { ui: 'companies', type: 'array' },
    });
    expect(def.params.parse({ ...message, to: 'buyer@example.com' })).toMatchObject({
      format: 'xlsx', warehouseIds: [], categoryIds: [], companyIds: [], availableOnly: false, segment: 'none',
    });
  });

  test('accepts companies or a segment and validates recipients, filters, format and message', () => {
    expect(def.params.safeParse({ ...message, companyIds: [id] }).success).toBe(true);
    expect(def.params.safeParse({ ...message, segment: 'suppliers' }).success).toBe(true);
    expect(def.params.safeParse(message).success).toBe(false);
    for (const invalid of [{ to: 'broken-address' }, { warehouseIds: ['bad-id'] }, { categoryIds: ['bad-id'] }, { companyIds: ['bad-id'] }, { format: 'pdf' }, { segment: 'all' }, { subject: ' ' }, { text: ' ' }]) {
      expect(def.params.safeParse({ ...message, to: 'valid@example.com', ...invalid }).success).toBe(false);
    }
  });

  test('passes filters and deduplicated addresses to the worker after template substitution', async () => {
    const input = { ...message, to: 'Buyer <Buyer@example.com>; buyer@EXAMPLE.com, {{trigger.record.email}}', warehouseIds: [id], availableOnly: true, format: 'csv' };
    expect(def.params.safeParse(input).success).toBe(true);
    const resolved = resolveTemplates(input, { trigger: { record: { email: 'supplier@example.com' } } });
    const sendStockReport = mock<NodeRuntime['sendStockReport']>(async () => ({ rowCount: 3, recipientCount: 2 }));
    const rt = { sendStockReport: (...args: Parameters<NodeRuntime['sendStockReport']>) => sendStockReport(...args) } as NodeRuntime;
    expect(await def.execute(def.params.parse(resolved), rt)).toEqual({ output: { rowCount: 3, recipientCount: 2, format: 'csv' } });
    expect(sendStockReport).toHaveBeenCalledWith({
      ...message, warehouseIds: [id], categoryIds: [], availableOnly: true, format: 'csv', companyIds: [], segment: 'none',
      addresses: ['Buyer@example.com', 'supplier@example.com'],
    });
  });
});
