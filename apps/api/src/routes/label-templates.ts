import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { createLabelTemplate, deleteLabelTemplate, listLabelTemplates, updateLabelTemplate } from '@erp/db';
import { idParam, labelTemplateCreate, labelTemplatesQuery, labelTemplateUpdate } from '@erp/shared';
import { validationHook } from '../crud';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');

export const labelTemplateRoutes = new Hono<AppEnv>()
  .get('/', zValidator('query', labelTemplatesQuery, validationHook), async c =>
    c.json(await listLabelTemplates(c.var.db, c.var.workspaceId, c.req.valid('query').kind)))
  .post('/', write, zValidator('json', labelTemplateCreate, validationHook), async c =>
    c.json(await createLabelTemplate(c.var.db, c.var.workspaceId, c.req.valid('json')), 201))
  .patch('/:id', write, zValidator('param', idParam, validationHook), zValidator('json', labelTemplateUpdate, validationHook), async c =>
    c.json(await updateLabelTemplate(c.var.db, c.var.workspaceId, c.req.valid('param').id, c.req.valid('json'))))
  .delete('/:id', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await deleteLabelTemplate(c.var.db, c.var.workspaceId, c.req.valid('param').id)));
