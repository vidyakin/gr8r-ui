import type { ModuleId, PositionSection } from '@erp/shared';

export const promptGroups = [
  { label: 'projects', section: 'projects', module: 'core', prompts: ['overdue', 'projectProgress', 'newTask'] },
  { label: 'crm', section: 'crm', module: 'crm', prompts: ['funnel', 'recentDeals', 'newLead'] },
  { label: 'stock', section: 'stock', module: 'trade', prompts: ['depletion', 'balances', 'warehouses'] },
  { label: 'trade', section: 'trade', module: 'trade', prompts: ['customerOrders', 'supplierOrders'] },
  { label: 'production', section: 'production', module: 'production', prompts: ['productionRelease'] },
  { label: 'finance', section: 'finance', module: 'money', prompts: ['receivables', 'payments'] },
] as const satisfies readonly { label: string; section: PositionSection; module: ModuleId; prompts: readonly string[] }[];
