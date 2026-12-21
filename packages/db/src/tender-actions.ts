/* Действия с тендером: раунды переторжки, создание чернового объекта для сметы и конверсия в рабочий объект. */
import { and, count, eq } from 'drizzle-orm';
import type { TenderConvertInput, TenderRoundCreate, TenderRoundUpdate } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { createObject } from './objects';
import { objects, projects, tenderRounds, tenders, workspaces } from './schema';
import type { TenderCtx, TenderRoundRow } from './tenders';

/** Создать (или вернуть существующий) черновой объект для привязки сметы и ИИ-оцифровки к тендеру. */
export async function ensureTenderEstimateObject(db: Db, ctx: TenderCtx, tenderId: string): Promise<{ objectId: string }> {
  const [tender] = await db.select().from(tenders).where(eq(tenders.id, tenderId)).limit(1);
  if (!tender) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  if (tender.objectId) return { objectId: tender.objectId };
  const [ws] = await db.select({ pct: workspaces.objectOverheadPct }).from(workspaces).where(eq(workspaces.id, ctx.workspaceId)).limit(1);
  const [obj] = await db
    .insert(objects)
    .values({
      workspaceId: ctx.workspaceId,
      number: `TMP-${tender.number}`,
      name: tender.title,
      customerId: tender.customerId,
      address: tender.address,
      managerId: tender.managerId,
      status: 'planning',
      overheadPct: ws?.pct ?? '0',
      isTenderDraft: true,
    })
    .returning({ id: objects.id });
  await db.update(tenders).set({ objectId: obj!.id, updatedAt: new Date() }).where(eq(tenders.id, tenderId));
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'tender', recordId: tenderId, type: 'tender.estimate_object_created', payload: { objectId: obj!.id } });
  return { objectId: obj!.id };
}

/** Конвертировать выигранный тендер в рабочий объект (с сохранением оцифрованной сметы). */
export async function convertTenderToObject(db: Db, ctx: TenderCtx, tenderId: string, input: TenderConvertInput): Promise<{ objectId: string }> {
  const [tender] = await db.select().from(tenders).where(eq(tenders.id, tenderId)).limit(1);
  if (!tender) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  const objectNumber = input.objectNumber?.trim() || tender.number.replace(/^TND-/, 'OBJ-');
  const objectName = input.objectName?.trim() || tender.title;
  const startDate = input.startDate ?? new Date().toISOString().slice(0, 10);
  const dueDate = input.dueDate ?? null;

  let objectId = tender.objectId;
  if (objectId) {
    const [existing] = await db.select().from(objects).where(eq(objects.id, objectId)).limit(1);
    if (existing) {
      let projectId = existing.projectId;
      if (!projectId) {
        const keyBase = objectNumber.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 8) || 'OBJ';
        const [{ n }] = await db.select({ n: count() }).from(projects).where(eq(projects.workspaceId, ctx.workspaceId));
        const [proj] = await db
          .insert(projects)
          .values({
            workspaceId: ctx.workspaceId,
            key: `${keyBase}${n + 1}`,
            name: objectName,
            module: 'general',
            status: 'active',
            startDate,
            dueDate,
            createdBy: ctx.memberId,
          })
          .returning({ id: projects.id });
        projectId = proj!.id;
      }
      await db
        .update(objects)
        .set({
          number: objectNumber,
          name: objectName,
          customerId: tender.customerId,
          address: tender.address,
          managerId: tender.managerId,
          startDate,
          dueDate,
          status: 'active',
          projectId,
          isTenderDraft: false,
          updatedAt: new Date(),
        })
        .where(eq(objects.id, objectId));
    } else {
      objectId = null;
    }
  }
  if (!objectId) {
    const obj = await createObject(db, { workspaceId: ctx.workspaceId, memberId: ctx.memberId }, {
      number: objectNumber,
      name: objectName,
      customerId: tender.customerId,
      address: tender.address,
      managerId: tender.managerId,
      startDate,
      dueDate,
      status: 'active',
      revenueMode: 'acts',
      budgetPolicy: 'warn',
      progressMode: 'tasks_closed',
      objectKind: 'standard',
      lzkPolicy: 'warn',
      defectActPolicy: 'warn',
      note: tender.note,
      foremen: [],
      contracts: [],
    });
    objectId = obj.id;
  }
  await db
    .update(tenders)
    .set({ objectId, stage: 'won', convertedAt: new Date(), updatedAt: new Date() })
    .where(eq(tenders.id, tenderId));
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'tender', recordId: tenderId, type: 'tender.converted', payload: { objectId } });
  return { objectId };
}

export async function createTenderRound(db: Db, ctx: TenderCtx, tenderId: string, input: TenderRoundCreate): Promise<TenderRoundRow> {
  const [tender] = await db.select({ id: tenders.id }).from(tenders).where(eq(tenders.id, tenderId)).limit(1);
  if (!tender) throw new DomainError(404, 'tender_not_found', 'Tender not found');
  const [{ n }] = await db.select({ n: count() }).from(tenderRounds).where(eq(tenderRounds.tenderId, tenderId));
  const [row] = await db
    .insert(tenderRounds)
    .values({
      workspaceId: ctx.workspaceId,
      tenderId,
      roundNumber: n + 1,
      kind: input.kind,
      roundDate: input.roundDate,
      proposedPrice: input.proposedPrice,
      costEstimate: input.costEstimate ?? null,
      status: input.status,
      note: input.note,
      createdBy: ctx.memberId,
    })
    .returning();
  if (input.status === 'submitted' || input.status === 'accepted') {
    await db.update(tenders).set({ submittedPrice: input.proposedPrice, updatedAt: new Date() }).where(eq(tenders.id, tenderId));
  }
  await recordEvent(db, { workspaceId: ctx.workspaceId, actorId: ctx.memberId, entity: 'tender_round', recordId: row!.id, type: 'tender_round.created', payload: { tenderId } });
  return row!;
}

export async function updateTenderRound(db: Db, _ctx: TenderCtx, tenderId: string, roundId: string, input: TenderRoundUpdate): Promise<TenderRoundRow> {
  const [row] = await db
    .update(tenderRounds)
    .set({ ...input, updatedAt: new Date() })
    .where(and(eq(tenderRounds.id, roundId), eq(tenderRounds.tenderId, tenderId)))
    .returning();
  if (!row) throw new DomainError(404, 'tender_round_not_found', 'Tender round not found');
  if (row.status === 'submitted' || row.status === 'accepted') {
    await db.update(tenders).set({ submittedPrice: row.proposedPrice, updatedAt: new Date() }).where(eq(tenders.id, tenderId));
  }
  return row;
}

export async function deleteTenderRound(db: Db, tenderId: string, roundId: string): Promise<void> {
  const [deleted] = await db
    .delete(tenderRounds)
    .where(and(eq(tenderRounds.id, roundId), eq(tenderRounds.tenderId, tenderId)))
    .returning({ id: tenderRounds.id });
  if (!deleted) throw new DomainError(404, 'tender_round_not_found', 'Tender round not found');
}
