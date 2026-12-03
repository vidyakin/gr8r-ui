/* Роуты подмодуля «Девелопмент» (задача 1534, docs/plans/2026-12-03-development-mass-renovation.md):
   реестр квартир/помещений (object_units) и импорт из XLSX/CSV. Защищён requireModule('development'). */
import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  approveExtraLzk,
  archiveFinishPackage,
  bulkUpdateObjectUnits,
  bulkUpsertObjectUnits,
  createActFromAcceptedUnits,
  createFinishPackage,
  createFinishStage,
  createObjectUnit,
  createUnitDefect,
  deleteFinishStage,
  deleteObjectUnit,
  deleteUnitDefect,
  generateEstimateFromUnits,
  getFinishPackage,
  getObjectUnit,
  getObjectUnitGrid,
  listFinishPackages,
  listFinishStages,
  listObjectLzk,
  listObjectUnits,
  listUnitDefects,
  previewEstimateFromUnits,
  recalculateObjectLzk,
  replaceFinishPackageItems,
  updateFinishPackage,
  updateFinishStage,
  updateObjectUnit,
  updateUnitDefect,
  upsertUnitStageProgress,
  type ObjectUnitInput,
  type ObjectUnitRow,
} from '@erp/db';
import {
  actsFromUnitsBody,
  finishPackageCreate,
  finishPackageItemsReplace,
  finishPackageUpdate,
  finishStageCreate,
  finishStageUpdate,
  generateEstimateBody,
  idParam,
  lzkApproveExtraBody,
  lzkRecalculateBody,
  objectLzkQuery,
  objectUnitCreate,
  objectUnitQuery,
  objectUnitUpdate,
  unitDefectCreate,
  unitDefectQuery,
  unitDefectUpdate,
  unitImportBody,
  unitImportPreviewBody,
  unitStageProgressUpdate,
  unitsBulkActionBody,
  uuid,
} from '@erp/shared';
import { ctxOf, validationHook } from '../crud';
import { AppError } from '../errors';
import { requireRole } from '../middleware';
import type { AppEnv } from '../types';
import { readTable, XlsxError } from '../xlsx';

const unitParam = z.object({ id: uuid, unitId: uuid });
const unitStageParam = z.object({ unitId: uuid, stageId: uuid });
const writeCtx = (ctx: ReturnType<typeof ctxOf>) => ({ workspaceId: ctx.workspaceId, memberId: ctx.memberId });

/** Разбор числа из ячейки Excel (запятая → точка, пробелы-разделители тысяч убираются) */
function parseDecimalCell(raw: string | undefined, fallback = '0'): string {
  if (!raw) return fallback;
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n.toFixed(2) : fallback;
}

function parseIntCell(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.');
  const n = Math.trunc(Number(cleaned));
  return Number.isFinite(n) ? n : fallback;
}

function parseUnitKindCell(raw: string | undefined): ObjectUnitRow['unitKind'] {
  const s = (raw ?? '').trim().toLowerCase();
  if (!s) return 'apartment';
  if (s.includes('коммер') || s.includes('офис') || s === 'commercial') return 'commercial';
  if (s.includes('моп') || s.includes('холл') || s.includes('корид') || s === 'mop') return 'mop';
  if (s.includes('парк') || s.includes('маш') || s === 'parking') return 'parking';
  return 'apartment';
}

function decodeTable(fileName: string, dataBase64: string): string[][] {
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(dataBase64, 'base64');
  } catch {
    throw new AppError(400, 'invalid_file', 'Invalid base64 file payload');
  }
  try {
    return readTable(fileName, bytes, { maxRows: 5000 });
  } catch (e) {
    if (e instanceof XlsxError && e.reason === 'xls') throw new AppError(422, 'invalid_file', 'Legacy .xls format is not supported, save as .xlsx');
    if (e instanceof XlsxError && e.reason === 'too_large') throw new AppError(422, 'invalid_file', 'The spreadsheet is too large');
    throw new AppError(422, 'invalid_file', 'Failed to parse spreadsheet');
  }
}

/** Автоопределение индексов колонок по заголовкам таблицы */
function guessUnitColumns(header: string[]): Record<string, number | null> {
  const find = (re: RegExp) => {
    const idx = header.findIndex(h => re.test((h ?? '').trim().toLowerCase()));
    return idx >= 0 ? idx : null;
  };
  return {
    number: find(/(№|номер|кв\.?|квартир|помещен|unit|apt|number)/),
    entrance: find(/(подъезд|секц|корпус|entrance|section)/),
    floor: find(/(этаж|floor|level)/),
    unitKind: find(/(тип|вид|назначен|kind|type)/),
    layoutCode: find(/(планиров|код|layout)/),
    totalArea: find(/(общ.*площ|площадь$|s\s*общ|total.*area|area)/),
    floorArea: find(/(площ.*пол|пол.*м2|floor.*area)/),
    wallArea: find(/(площ.*стен|стен.*м2|wall.*area)/),
    ceilingArea: find(/(площ.*потол|потол.*м2|ceiling.*area)/),
    wetZoneArea: find(/(мокр|сануз|с\/у|ванн|wet.*area)/),
    roomsCount: find(/(комн|rooms)/),
    note: find(/(примеч|коммент|note)/),
  };
}

export const developmentRoutes = new Hono<AppEnv>()
  .get('/objects/:id/units', zValidator('param', idParam, validationHook), zValidator('query', objectUnitQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const q = c.req.valid('query');
    const page = await listObjectUnits(ctx.db, ctx.workspaceId, id, {
      entrance: q.entrance,
      floor: q.floor,
      unitKind: q.unitKind,
      status: q.status,
      layoutCode: q.layoutCode,
      q: q.q,
      limit: q.limit,
      offset: q.offset,
    });
    return c.json({ ...page, limit: q.limit, offset: q.offset });
  })
  .post('/objects/:id/units', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', objectUnitCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const row = await createObjectUnit(ctx.db, writeCtx(ctx), id, c.req.valid('json'));
    return c.json(row, 201);
  })
  .get('/objects/:id/units/:unitId', zValidator('param', unitParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, unitId } = c.req.valid('param');
    return c.json(await getObjectUnit(ctx.db, id, unitId));
  })
  .patch(
    '/objects/:id/units/:unitId',
    requireRole('member'),
    zValidator('param', unitParam, validationHook),
    zValidator('json', objectUnitUpdate, validationHook),
    async c => {
      const ctx = ctxOf(c);
      const { id, unitId } = c.req.valid('param');
      const row = await updateObjectUnit(ctx.db, writeCtx(ctx), id, unitId, c.req.valid('json'));
      return c.json(row);
    },
  )
  .delete('/objects/:id/units/:unitId', requireRole('member'), zValidator('param', unitParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id, unitId } = c.req.valid('param');
    await deleteObjectUnit(ctx.db, writeCtx(ctx), id, unitId);
    return c.json({ id: unitId, deleted: true as const });
  })
  .post('/objects/:id/units/import/preview', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', unitImportPreviewBody, validationHook), async c => {
    const { fileName, dataBase64 } = c.req.valid('json');
    const rows = decodeTable(fileName, dataBase64).filter(r => r.some(cell => (cell ?? '').trim() !== ''));
    const header = rows[0] ?? [];
    return c.json({
      totalRows: rows.length,
      preview: rows.slice(0, 20),
      suggestedColumns: guessUnitColumns(header),
    });
  })
  .post('/objects/:id/units/import', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', unitImportBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const table = decodeTable(body.fileName, body.dataBase64);
    const dataRows = table.slice(body.headerRow + 1);
    const cols = body.columns;
    const cell = (row: string[], idx: number | null | undefined) => (idx != null && idx >= 0 ? row[idx]?.trim() : undefined);

    const parsed: ObjectUnitInput[] = [];
    for (let i = 0; i < dataRows.length; i++) {
      const r = dataRows[i]!;
      const num = cell(r, cols.number);
      if (!num) continue;
      parsed.push({
        number: num,
        entrance: cell(r, cols.entrance) ?? '',
        floor: parseIntCell(cell(r, cols.floor), 1),
        sortOrder: i,
        unitKind: parseUnitKindCell(cell(r, cols.unitKind)),
        layoutCode: cell(r, cols.layoutCode) ?? '',
        totalArea: parseDecimalCell(cell(r, cols.totalArea), '0'),
        floorArea: parseDecimalCell(cell(r, cols.floorArea), '0'),
        wallArea: parseDecimalCell(cell(r, cols.wallArea), '0'),
        ceilingArea: parseDecimalCell(cell(r, cols.ceilingArea), '0'),
        wetZoneArea: parseDecimalCell(cell(r, cols.wetZoneArea), '0'),
        roomsCount: Math.max(0, parseIntCell(cell(r, cols.roomsCount), 1)),
        note: cell(r, cols.note) ?? '',
      });
    }
    const result = await bulkUpsertObjectUnits(ctx.db, writeCtx(ctx), id, parsed, body.updateExisting);
    return c.json(result);
  })
  /* ---------- этапы отделки (задача 1536) ---------- */
  .get('/stages', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listFinishStages(ctx.db, ctx.workspaceId) });
  })
  .post('/stages', requireRole('member'), zValidator('json', finishStageCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await createFinishStage(ctx.db, writeCtx(ctx), c.req.valid('json')), 201);
  })
  .patch('/stages/:id', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', finishStageUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await updateFinishStage(ctx.db, writeCtx(ctx), c.req.valid('param').id, c.req.valid('json')));
  })
  .delete('/stages/:id', requireRole('member'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await deleteFinishStage(ctx.db, id);
    return c.json({ id, deleted: true as const });
  })
  /* ---------- пакеты отделки (задача 1536) ---------- */
  .get('/packages', async c => {
    const ctx = ctxOf(c);
    return c.json({ items: await listFinishPackages(ctx.db, ctx.workspaceId) });
  })
  .get('/packages/:id', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await getFinishPackage(ctx.db, c.req.valid('param').id, ctx.role));
  })
  .post('/packages', requireRole('member'), zValidator('json', finishPackageCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await createFinishPackage(ctx.db, writeCtx(ctx), c.req.valid('json')), 201);
  })
  .patch('/packages/:id', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', finishPackageUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await updateFinishPackage(ctx.db, c.req.valid('param').id, c.req.valid('json')));
  })
  .delete('/packages/:id', requireRole('member'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await archiveFinishPackage(ctx.db, id);
    return c.json({ id, deleted: false as const, archived: true as const });
  })
  .put('/packages/:id/items', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', finishPackageItemsReplace, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await replaceFinishPackageItems(ctx.db, ctx.workspaceId, id, c.req.valid('json').items);
    return c.json(await getFinishPackage(ctx.db, id, ctx.role));
  })
  /* ---------- автогенерация сметы корпуса из квартир ---------- */
  .post('/objects/:id/generate-estimate/preview', zValidator('param', idParam, validationHook), zValidator('json', generateEstimateBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    return c.json(await previewEstimateFromUnits(ctx.db, ctx.workspaceId, id, ctx.role, body.defaultPackageId));
  })
  .post('/objects/:id/generate-estimate', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', generateEstimateBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    return c.json(await generateEstimateFromUnits(ctx.db, writeCtx(ctx), id, body));
  })
  /* ---------- шахматка, массовые операции и акты по принятым квартирам (задача 1537) ---------- */
  .get('/objects/:id/grid', zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await getObjectUnitGrid(ctx.db, ctx.workspaceId, c.req.valid('param').id));
  })
  .patch('/units/:unitId/stages/:stageId', requireRole('member'), zValidator('param', unitStageParam, validationHook), zValidator('json', unitStageProgressUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    const { unitId, stageId } = c.req.valid('param');
    return c.json(await upsertUnitStageProgress(ctx.db, writeCtx(ctx), unitId, stageId, c.req.valid('json')));
  })
  .post('/objects/:id/units/bulk', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', unitsBulkActionBody, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await bulkUpdateObjectUnits(ctx.db, writeCtx(ctx), c.req.valid('param').id, c.req.valid('json')));
  })
  .post('/objects/:id/acts/from-units', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', actsFromUnitsBody, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await createActFromAcceptedUnits(ctx.db, writeCtx(ctx), c.req.valid('param').id, c.req.valid('json')), 201);
  })
  /* ---------- лимитно-заборные карты (ЛЗК, задача 1538) ---------- */
  .get('/objects/:id/lzk', zValidator('param', idParam, validationHook), zValidator('query', objectLzkQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const q = c.req.valid('query');
    return c.json(await listObjectLzk(ctx.db, ctx.workspaceId, id, q));
  })
  .post('/objects/:id/lzk/recalculate', requireRole('member'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const raw = await c.req.json().catch(() => ({}));
    const parsed = lzkRecalculateBody.safeParse(raw ?? {});
    if (!parsed.success) throw new AppError(422, 'validation_error', 'Invalid LZK recalculate payload');
    return c.json(await recalculateObjectLzk(ctx.db, ctx.workspaceId, id, { defaultPackageId: parsed.data.defaultPackageId }));
  })
  .post('/lzk/:id/approve-extra', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', lzkApproveExtraBody, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    return c.json(await approveExtraLzk(ctx.db, { ...writeCtx(ctx), role: ctx.role }, id, body.extraQty, body.reason));
  })
  /* ---------- технадзор и дефектовка (задача 1539) ---------- */
  .get('/defects', zValidator('query', unitDefectQuery, validationHook), async c => {
    const ctx = ctxOf(c);
    const q = c.req.valid('query');
    const page = await listUnitDefects(ctx.db, ctx.workspaceId, {
      objectId: q.objectId,
      unitId: q.unitId,
      stageId: q.stageId,
      status: q.status,
      severity: q.severity,
      brigadeId: q.brigadeId,
      subcontractorId: q.subcontractorId,
      overdue: q.overdue,
      q: q.q,
      limit: q.limit,
      offset: q.offset,
    });
    return c.json({ ...page, limit: q.limit, offset: q.offset });
  })
  .post('/defects', requireRole('member'), zValidator('json', unitDefectCreate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await createUnitDefect(ctx.db, writeCtx(ctx), c.req.valid('json')), 201);
  })
  .patch('/defects/:id', requireRole('member'), zValidator('param', idParam, validationHook), zValidator('json', unitDefectUpdate, validationHook), async c => {
    const ctx = ctxOf(c);
    return c.json(await updateUnitDefect(ctx.db, writeCtx(ctx), c.req.valid('param').id, c.req.valid('json')));
  })
  .delete('/defects/:id', requireRole('member'), zValidator('param', idParam, validationHook), async c => {
    const ctx = ctxOf(c);
    const { id } = c.req.valid('param');
    await deleteUnitDefect(ctx.db, writeCtx(ctx), id);
    return c.json({ id, deleted: true as const });
  });
