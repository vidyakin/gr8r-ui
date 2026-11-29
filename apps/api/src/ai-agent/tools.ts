import { AI_AGENT_ACTIONS, aiAgentForecastQuery, aiAgentPlan, type AiAgentPlan } from '@erp/shared';
import { z } from 'zod';
import type { ApiCaller, ApiSender, RegisterTool } from '../mcp/tools';
import { sha256 } from '../middleware';
import { registerTools } from '../mcp/tools';

const storedPlanSchema = z.object({
  changes: aiAgentPlan,
  arguments: z.array(z.record(z.string(), z.unknown())).max(8),
  documentFingerprints: z.record(z.string().uuid(), z.string().length(64)),
}).refine(plan => plan.changes.length === plan.arguments.length);

export type StoredPlan = z.infer<typeof storedPlanSchema>;
export const readPlan = (raw: unknown): StoredPlan | null => raw === null ? null : storedPlanSchema.parse(raw);

export function aiAgentTools(call: ApiCaller, send: ApiSender, readOnly: boolean) {
  const tools = new Map<string, {
    definition: { type: 'function'; function: { name: string; description: string; parameters: unknown } };
    invoke: (raw: unknown) => Promise<{ ok: boolean; result?: string; error?: string; details?: unknown }>;
  }>();

  const register: RegisterTool = (name, { inputSchema, description }, run) => {
    // /auth/me возвращает другие воркспейсы, а /kb/ask сам обращается к ИИ-провайдеру.
    if (name === 'whoami' || name === 'kb_ask') return;
    const schema = z.object(inputSchema ?? {} as NonNullable<typeof inputSchema>);
    tools.set(name, {
      definition: { type: 'function', function: { name, description, parameters: z.toJSONSchema(schema, { io: 'input' }) } },
      async invoke(raw) {
        const args = schema.safeParse(raw);
        if (!args.success) return { ok: false, error: 'invalid_tool_arguments', details: args.error.issues.map(i => i.path) };
        const result = await run(args.data);
        const content = result.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n');
        return { ok: !result.isError, result: content.length > 16_000 ? `${content.slice(0, 16_000)}\n[truncated: narrow the query or request another page]` : content };
      },
    });
  };
  registerTools(register, { call, send, readOnly, canPost: !readOnly });
  register('stock_depletion_forecast', {
    description: 'Forecast which products run out in the next N days by warehouse, using current on-hand stock and actual consumption in the past completed days. Report assumptions, dates and quantities. Use nextOffset for the next page.',
    inputSchema: {
      days: z.number().int().min(1).max(360),
      historyDays: z.number().int().min(1).max(360).optional(),
      productId: z.string().uuid().optional(),
      warehouseId: z.string().uuid().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      offset: z.number().int().min(0).max(100_000).optional(),
    },
    annotations: { readOnlyHint: true },
  }, async args => {
    const result = await call('/stock/depletion-forecast', aiAgentForecastQuery.parse(args));
    return result.ok
      ? { content: [{ type: 'text', text: JSON.stringify(result.data) }] }
      : { isError: true, content: [{ type: 'text', text: `${result.code}: ${result.message}` }] };
  });
  return tools;
}

export function proposedChange(action: string, args: Record<string, unknown>, body: unknown): AiAgentPlan[number] {
  const recordId = args.id ?? (action === 'add_comment' ? args.taskId : null);
  const fields = action === 'post_document' ? { status: 'posted' }
    : { ...JSON.parse(JSON.stringify(body)), ...(action === 'create_document' ? { status: 'draft' } : {}) };
  return aiAgentPlan.parse([{ action, recordId, fields }])[0]!;
}

export const isWriteTool = (name: string) => AI_AGENT_ACTIONS.some(action => action === name);

export const documentFingerprint = (data: unknown) => sha256(JSON.stringify(data));

export function postingPreview(row: Record<string, unknown>) {
  const { type, date, counterpartyId, warehouseId, targetWarehouseId, total, currency, lines } = row;
  const preview = {
    type, date, counterpartyId, warehouseId, targetWarehouseId, total, currency,
    ...(Array.isArray(lines) && lines.length ? { lines: lines.map(({ name, qty }) => ({ name, qty })) } : {}),
  };
  return z.record(z.string(), z.json()).parse(JSON.parse(JSON.stringify(preview)));
}
