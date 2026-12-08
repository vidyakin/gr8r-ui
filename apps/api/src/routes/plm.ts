/* PLM Exchange: приём пакетов и ручное подтверждение изменений. Доступ к модулю проверяет buildTenantApi. */
import { zValidator } from '@hono/zod-validator';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { ZodError } from 'zod';
import { applyPlmBatch, compareItemRevisions, createItemRevision, deletePlmLink, getPlmBatch, listPlmBatches, listPlmLinks, readPlmMaterials, rejectPlmBatch, stagePlmBatch, updatePlmMappings } from '@erp/db';
import { idParam, plmBatchesQuery, plmCompareQuery, plmLinksQuery, plmMappingsPatch, plmMaterialsQuery, plmNewRevisionBody, plmTemplateQuery } from '@erp/shared';
import { buildPlmJsonTemplate, buildPlmXlsxTemplate, parsePlmJson, parsePlmUpload, PLM_UPLOAD_MAX_BYTES, PlmParseError } from '@erp/shared/plm-upload';
import { ctxOf, validationHook } from '../crud';
import { AppError } from '../errors';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';

const write = requireRole('member');
const xlsxType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const tooLarge = () => new AppError(413, 'payload_too_large', 'PLM upload is too large', { maxBytes: PLM_UPLOAD_MAX_BYTES });

function actorOf(c: Context<AppEnv>) {
  const { workspaceId, memberId, role } = ctxOf(c);
  return { workspaceId, memberId, role, userId: c.var.user.id };
}

async function readUpload(c: Context<AppEnv>) {
  const contentType = c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType === 'multipart/form-data') {
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new AppError(400, 'bad_request', 'Expected multipart/form-data');
    }
    const [file, ...duplicates] = form.getAll('file');
    if (!(file instanceof File) || duplicates.length) throw new AppError(400, 'bad_request', 'Expected one file in the field "file"');
    if (file.size > PLM_UPLOAD_MAX_BYTES) throw tooLarge();
    return { pkg: parsePlmUpload(new Uint8Array(await file.arrayBuffer()), file.name), filename: file.name.slice(0, 255) };
  }
  if (contentType !== 'application/json') throw new AppError(400, 'bad_request', 'Expected multipart/form-data or application/json');
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length > PLM_UPLOAD_MAX_BYTES) throw tooLarge();
  return { pkg: parsePlmJson(bytes), filename: null };
}

export const plmRoutes = new Hono<AppEnv>()
  .get('/', c => c.json({ enabled: true as const }))
  .post('/batches/upload', write, bodyLimit({ maxSize: PLM_UPLOAD_MAX_BYTES + 64 * 1024, onError: () => { throw tooLarge(); } }), async c => {
    const upload = await readUpload(c).catch(error => {
      if (error instanceof ZodError) {
        throw new AppError(400, 'validation_error', 'Invalid PLM package', { issues: error.issues.map(issue => ({ path: issue.path.join('.'), message: issue.message })) });
      }
      if (error instanceof PlmParseError) throw new AppError(400, 'bad_request', error.message);
      throw error;
    });
    return c.json(await stagePlmBatch(c.var.db, actorOf(c), upload.pkg, upload.filename), 201);
  })
  .get('/batches', zValidator('query', plmBatchesQuery, validationHook), async c =>
    c.json(await listPlmBatches(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  .get('/batches/:id', zValidator('param', idParam, validationHook), async c =>
    c.json(await getPlmBatch(c.var.db, c.var.workspaceId, c.req.valid('param').id)))
  .get('/template', zValidator('query', plmTemplateQuery, validationHook), c => {
    const { format } = c.req.valid('query');
    return new Response(format === 'json' ? buildPlmJsonTemplate() : new Uint8Array(buildPlmXlsxTemplate()), {
      headers: {
        'content-type': format === 'json' ? 'application/json; charset=utf-8' : xlsxType,
        'content-disposition': `attachment; filename="plm-exchange.${format}"`,
        'x-content-type-options': 'nosniff',
      },
    });
  })
  .patch('/batches/:id/mappings', write, zValidator('param', idParam, validationHook), zValidator('json', plmMappingsPatch, validationHook), async c =>
    c.json(await updatePlmMappings(c.var.db, actorOf(c), c.req.valid('param').id, c.req.valid('json').mappings)))
  .post('/batches/:id/apply', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await applyPlmBatch(c.var.db, actorOf(c), c.req.valid('param').id)))
  .post('/batches/:id/reject', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await rejectPlmBatch(c.var.db, actorOf(c), c.req.valid('param').id)))
  .get('/links', zValidator('query', plmLinksQuery, validationHook), async c =>
    c.json(await listPlmLinks(c.var.db, c.var.workspaceId, c.req.valid('query'))))
  .delete('/links/:id', write, zValidator('param', idParam, validationHook), async c =>
    c.json(await deletePlmLink(c.var.db, actorOf(c), c.req.valid('param').id)))
  .post('/items/:id/new-revision', write, zValidator('param', idParam, validationHook), zValidator('json', plmNewRevisionBody, validationHook), async c =>
    c.json(await createItemRevision(c.var.db, actorOf(c), c.req.valid('param').id, c.req.valid('json')), 201))
  .get('/items/:id/compare', zValidator('param', idParam, validationHook), zValidator('query', plmCompareQuery, validationHook), async c =>
    c.json(await compareItemRevisions(c.var.db, c.var.workspaceId, c.req.valid('param').id, c.req.valid('query').otherId)))
  .get('/materials', zValidator('query', plmMaterialsQuery, validationHook), async c =>
    c.json(await readPlmMaterials(c.var.db, c.var.workspaceId, c.req.valid('query'))));
