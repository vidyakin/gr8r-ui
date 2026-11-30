import { z } from 'zod';
import { defineNode } from '../types';
import { triggerOutput } from './_util';

export default defineNode({
  type: 'trigger.kb_item_created',
  category: 'trigger',
  label: 'Knowledge document created',
  description: 'Starts when a document is created in the selected knowledge base folder.',
  icon: 'book-open',
  params: z.object({ folderId: z.string().uuid().optional().meta({ title: 'Folder (optional)', ui: 'kb_folder' }) }),
  match: (params, event) => event.type === 'kb_item.created' && (!params.folderId || event.payload.folderId === params.folderId),
  execute: async (_params, rt) => ({ output: triggerOutput(rt.ctx) }),
});
