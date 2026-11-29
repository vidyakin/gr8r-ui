import { z } from 'zod';
import { defineNode } from '../types';
import { triggerOutput } from './_util';

const params = z.object({
  kind: z
    .enum(['', 'expedite', 'de_expedite', 'cancel', 'shortage', 'late_order'])
    .default('')
    .meta({ title: 'Signal kind (optional)', description: 'Filter by MRP signal kind or leave empty for any.' }),
  severity: z
    .enum(['', 'info', 'warn', 'critical'])
    .default('')
    .meta({ title: 'Severity (optional)', description: 'Filter by severity or leave empty for any.' }),
});

export default defineNode({
  type: 'trigger.mrp_signal',
  category: 'trigger',
  label: 'MRP signal: shortage or delay',
  description: 'Starts when an MRP run creates an exception signal (shortage, late order, expedite, etc.).',
  icon: 'alert-triangle',
  params,
  match: (p, ev, h) => {
    if (h.entity !== 'mrp_signal' || h.action !== 'signal_created') return false;
    const payload = (ev.payload as { kind?: unknown; severity?: unknown } | null) ?? {};
    if (p.kind && payload.kind !== p.kind) return false;
    if (p.severity && payload.severity !== p.severity) return false;
    return true;
  },
  execute: async (_p, rt) => ({ output: triggerOutput(rt.ctx) }),
});
