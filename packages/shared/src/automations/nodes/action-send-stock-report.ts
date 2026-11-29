import { z } from 'zod';
import { isEmailAddress, splitAddresses } from '../../email';
import { defineNode } from '../types';

const params = z.object({
  warehouseIds: z.array(z.uuid()).default([]).meta({ title: 'Warehouses', ui: 'warehouses' }),
  categoryIds: z.array(z.uuid()).default([]).meta({ title: 'Product categories', ui: 'product_categories' }),
  availableOnly: z.boolean().default(false).meta({ title: 'Available stock only' }),
  format: z.enum(['csv', 'xlsx']).default('xlsx').meta({ title: 'Attachment format' }),
  to: z.string().max(12_750).default('').meta({ title: 'Email addresses' }),
  companyIds: z.array(z.uuid()).default([]).meta({ title: 'Companies', ui: 'companies' }),
  segment: z.enum(['none', 'customers', 'suppliers', 'customers_and_suppliers']).default('none').meta({ title: 'Recipient segment' }),
  subject: z.string().trim().min(1).max(500).meta({ title: 'Subject' }),
  text: z.string().trim().min(1).max(100_000).meta({ title: 'Message', ui: 'textarea' }),
}).superRefine((p, ctx) => {
  const addresses = splitAddresses(p.to);
  if (!addresses.length && !p.companyIds.length && p.segment === 'none') {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'Enter an email address, choose a company, or select a recipient segment' });
  }
  if (!p.to.includes('{{') && addresses.some(a => !isEmailAddress(a))) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'Invalid email address' });
  }
});

export type StockReportParams = z.output<typeof params>;

export default defineNode({
  type: 'action.send_stock_report',
  category: 'action',
  label: 'Send stock report',
  description: 'Emails current warehouse stock from the shared mailbox as a CSV or XLSX attachment.',
  icon: 'package',
  params,
  execute: async ({ to, ...p }, rt) => {
    const addresses = splitAddresses(to);
    if (addresses.some(a => !isEmailAddress(a))) throw new Error('Invalid email address');
    const result = await rt.sendStockReport({ ...p, addresses });
    return { output: { ...result, format: p.format } };
  },
});
