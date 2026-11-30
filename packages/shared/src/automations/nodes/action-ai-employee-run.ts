import { z } from 'zod';
import { defineNode } from '../types';

export const aiEmployeeRunParameters = z.object({
  employeeId: z.string().uuid().meta({ title: 'AI employee', ui: 'ai_employee' }),
  question: z.string().trim().min(1).max(4000).meta({ title: 'Question', ui: 'textarea' }),
});

export default defineNode({
  type: 'action.ai_employee_run',
  category: 'action',
  label: 'Run AI employee',
  description: 'Creates a draft for human approval. The graph owns all routing.',
  icon: 'bot',
  params: aiEmployeeRunParameters,
  execute: async (params, rt) => ({ output: { ...await rt.runAiEmployee(params) } }),
});
