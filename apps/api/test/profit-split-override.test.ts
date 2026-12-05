/* Ручное переопределение распределения прибыли на документе (приоритет 1 над правилами по видам номенклатуры):
   задание и снятие процентов владельцем, победа над правилом, отказ участнику и проверка суммы процентов. */
import { beforeAll, describe, expect, test } from 'bun:test';
import { Client } from './helpers';

let owner: Client;
let member: Client;
let ws: string;
let company: string;
let service: string;

const mk = async (c: Client, path: string, body: Record<string, unknown>) => {
  const r = await c.post(path, body);
  if (r.status >= 300) throw new Error(`${path} ${JSON.stringify(body)}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body as any;
};

beforeAll(async () => {
  owner = new Client();
  await owner.signup({ workspaceName: 'Прибыль вручную WS' });
  ws = owner.workspaceId!;
  member = new Client();
  await member.signup();
  const inv = await owner.post(`/workspaces/${ws}/invites`, { email: member.user!.email, role: 'member' });
  await member.post('/invites/accept', { token: inv.body.token });
  member.workspaceId = ws;
  company = (await mk(owner, '/companies', { name: 'ООО «Заказчик»' })).id;
  service = (await mk(owner, '/products', { name: 'Баннер 3×6', kind: 'service', unitCode: '876', price: 10000, vatRate: 'none' })).id;
});

describe('переопределение распределения прибыли на документе', () => {
  test('владелец задаёт и снимает проценты, переопределение важнее правила', async () => {
    // правило по умолчанию: 50% менеджеру, компания — остаток
    await mk(owner, '/payroll/profit-rules', { name: 'По умолчанию', managerPct: '50', executorsPct: '0', poolSplitMode: 'equal', validFrom: '2020-01-01' });
    const order = await mk(owner, '/documents', { type: 'customer_order', counterpartyId: company, lines: [{ productId: service, qty: 1, price: 10000 }] });

    const byRule = await owner.get(`/documents/${order.id}/profit-split`);
    expect(byRule.status).toBe(200);
    expect(byRule.body.override).toBeNull();
    expect(Number(byRule.body.manager.amount)).toBe(5000);

    // ручное переопределение (приоритет 1): 10% менеджеру, 5% пулу — но исполнителей у заказа нет
    const set = await owner.patch(`/documents/${order.id}/profit-split-override`, {
      profitSplitOverride: { managerPct: 10, executorsPct: 5, poolSplitMode: 'proportional' },
    });
    expect(set.status).toBe(200);
    expect(set.body.override).toEqual({ managerPct: 10, executorsPct: 5, poolSplitMode: 'proportional' });
    expect(Number(set.body.manager.amount)).toBe(1000);
    expect(Number(set.body.companyShare)).toBe(9000);

    // «Сбросить к правилам» — снова действует правило
    const reset = await owner.patch(`/documents/${order.id}/profit-split-override`, { profitSplitOverride: null });
    expect(reset.status).toBe(200);
    expect(reset.body.override).toBeNull();
    expect(Number(reset.body.manager.amount)).toBe(5000);
  });

  test('отчёт «Валовая прибыль» считает доли по переопределению документа', async () => {
    const sale = await mk(owner, '/documents', { type: 'realization', counterpartyId: company, lines: [{ productId: service, qty: 1, price: 10000 }] });
    expect((await owner.post(`/documents/${sale.id}/post`)).status).toBe(200);
    await owner.patch(`/documents/${sale.id}/profit-split-override`, { profitSplitOverride: { managerPct: 10, executorsPct: 0, poolSplitMode: 'equal' } });
    const report = await owner.get('/documents/reports/sales-profit?groupBy=product');
    expect(report.status).toBe(200);
    expect(report.body.hasProfitSplit).toBe(true);
    const row = (report.body.items as any[]).find(i => i.groupId === service);
    // переопределение (10%) важнее правила по умолчанию (50%)
    expect(Number(row.managerShare)).toBe(1000);
    expect(Number(row.companyShare)).toBe(9000);
  });

  test('проверки: сумма процентов, роль и вид документа', async () => {
    const order = await mk(owner, '/documents', { type: 'customer_order', counterpartyId: company, lines: [{ productId: service, qty: 1, price: 10000 }] });
    const over = await owner.patch(`/documents/${order.id}/profit-split-override`, {
      profitSplitOverride: { managerPct: 80, executorsPct: 30, poolSplitMode: 'equal' },
    });
    expect(over.status).toBe(400);
    expect(over.body.error.code).toBe('validation_error');

    const byMember = await member.patch(`/documents/${order.id}/profit-split-override`, {
      profitSplitOverride: { managerPct: 10, executorsPct: 0, poolSplitMode: 'equal' },
    });
    expect(byMember.status).toBe(403);
    expect((await member.get(`/documents/${order.id}/profit-split`)).status).toBe(403);

    // у реализации, счёта и поступления переопределения нет
    const invoice = await mk(owner, '/documents', { type: 'invoice', counterpartyId: company, lines: [{ productId: service, qty: 1, price: 10000 }] });
    const wrongType = await owner.patch(`/documents/${invoice.id}/profit-split-override`, {
      profitSplitOverride: { managerPct: 10, executorsPct: 0, poolSplitMode: 'equal' },
    });
    expect(wrongType.status).toBe(422);
    expect(wrongType.body.error.code).toBe('invalid_document_type');
  });
});
