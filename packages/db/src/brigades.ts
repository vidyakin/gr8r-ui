/* Справочник бригад (docs/architecture/construction.md): свои и внешние подрядные бригады.
   У бригады есть признак внешнего подрядчика (isExternal), контрагент, старший бригады (участник или текстовое имя),
   наш проверяющий по умолчанию и состав рабочих (включая рабочих без входа). Всё в транзакции вызывающего. */
import { and, asc, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
import type { BrigadeCreate, BrigadeUpdate } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { brigadeMembers, brigades, companies, members } from './schema';
import { uuidv7 } from './uuid';

export interface BrigadeCtx {
  workspaceId: string;
  memberId: string;
}

export interface BrigadeView {
  id: string;
  name: string;
  isExternal: boolean;
  counterpartyId: string | null;
  counterpartyName: string | null;
  leadMemberId: string | null;
  leadMemberName: string | null;
  leadName: string;
  inspectorMemberId: string | null;
  inspectorMemberName: string | null;
  memberIds: string[];
  memberNames: string[];
  note: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

async function assertReferences(
  db: Db,
  refs: { counterpartyId?: string | null; memberIds?: (string | null | undefined)[] },
): Promise<void> {
  if (refs.counterpartyId) {
    const [c] = await db.select({ id: companies.id }).from(companies).where(eq(companies.id, refs.counterpartyId)).limit(1);
    if (!c) throw new DomainError(422, 'invalid_reference', 'The counterparty does not exist');
  }
  const mIds = [...new Set((refs.memberIds ?? []).filter((x): x is string => !!x))];
  if (mIds.length) {
    const found = await db.select({ id: members.id }).from(members).where(inArray(members.id, mIds));
    if (found.length !== mIds.length) throw new DomainError(422, 'invalid_reference', 'One or more members do not belong to the workspace');
  }
}

async function hydrateBrigades(db: Db, rows: (typeof brigades.$inferSelect)[]): Promise<BrigadeView[]> {
  if (!rows.length) return [];
  const ids = rows.map(r => r.id);
  const links = await db.select().from(brigadeMembers).where(inArray(brigadeMembers.brigadeId, ids));
  const companyIds = [...new Set(rows.map(r => r.counterpartyId).filter((x): x is string => !!x))];
  const memberIds = [
    ...new Set([
      ...rows.map(r => r.leadMemberId),
      ...rows.map(r => r.inspectorMemberId),
      ...links.map(l => l.memberId),
    ].filter((x): x is string => !!x)),
  ];
  const [companyRows, memberRows] = await Promise.all([
    companyIds.length ? db.select({ id: companies.id, name: companies.name }).from(companies).where(inArray(companies.id, companyIds)) : [],
    memberIds.length ? db.select({ id: members.id, name: members.name }).from(members).where(inArray(members.id, memberIds)) : [],
  ]);
  const companyById = new Map(companyRows.map(c => [c.id, c.name]));
  const memberById = new Map(memberRows.map(m => [m.id, m.name]));
  const membersByBrigade = new Map<string, string[]>();
  for (const l of links) {
    const arr = membersByBrigade.get(l.brigadeId) ?? [];
    arr.push(l.memberId);
    membersByBrigade.set(l.brigadeId, arr);
  }
  return rows.map(r => {
    const mIds = membersByBrigade.get(r.id) ?? [];
    return {
      id: r.id,
      name: r.name,
      isExternal: r.isExternal,
      counterpartyId: r.counterpartyId,
      counterpartyName: r.counterpartyId ? (companyById.get(r.counterpartyId) ?? null) : null,
      leadMemberId: r.leadMemberId,
      leadMemberName: r.leadMemberId ? (memberById.get(r.leadMemberId) ?? null) : null,
      leadName: r.leadName,
      inspectorMemberId: r.inspectorMemberId,
      inspectorMemberName: r.inspectorMemberId ? (memberById.get(r.inspectorMemberId) ?? null) : null,
      memberIds: mIds,
      memberNames: mIds.map(id => memberById.get(id) ?? '').filter(Boolean),
      note: r.note,
      archivedAt: r.archivedAt ? r.archivedAt.toISOString() : null,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  });
}

export async function listBrigades(
  db: Db,
  q: { archived?: '0' | '1' | undefined; external?: 'true' | 'false' | undefined; q?: string | undefined; limit?: number | undefined } = {},
): Promise<BrigadeView[]> {
  const conds = [];
  if (q.archived !== '1') conds.push(isNull(brigades.archivedAt));
  if (q.external === 'true') conds.push(eq(brigades.isExternal, true));
  if (q.external === 'false') conds.push(eq(brigades.isExternal, false));
  if (q.q?.trim()) {
    const p = `%${q.q.trim()}%`;
    conds.push(or(ilike(brigades.name, p), ilike(brigades.leadName, p), ilike(brigades.note, p)));
  }
  const rows = await db
    .select()
    .from(brigades)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(asc(brigades.name))
    .limit(q.limit ?? 200);
  return hydrateBrigades(db, rows);
}

export async function getBrigade(db: Db, id: string): Promise<BrigadeView> {
  const [row] = await db.select().from(brigades).where(eq(brigades.id, id)).limit(1);
  if (!row) throw new DomainError(404, 'not_found', 'Brigade not found');
  return (await hydrateBrigades(db, [row]))[0]!;
}

export async function createBrigade(db: Db, ctx: BrigadeCtx, input: BrigadeCreate): Promise<BrigadeView> {
  const memberIds = [...new Set(input.memberIds ?? [])];
  await assertReferences(db, {
    counterpartyId: input.counterpartyId ?? null,
    memberIds: [input.leadMemberId, input.inspectorMemberId, ...memberIds],
  });
  const id = input.id ?? uuidv7();
  await db.insert(brigades).values({
    id,
    workspaceId: ctx.workspaceId,
    name: input.name,
    isExternal: input.isExternal ?? false,
    counterpartyId: input.counterpartyId ?? null,
    leadMemberId: input.leadMemberId ?? null,
    leadName: input.leadName ?? '',
    inspectorMemberId: input.inspectorMemberId ?? null,
    note: input.note ?? '',
  });
  if (memberIds.length) {
    await db.insert(brigadeMembers).values(memberIds.map(memberId => ({ workspaceId: ctx.workspaceId, brigadeId: id, memberId })));
  }
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'brigade.created', entity: 'brigade', recordId: id, actorId: ctx.memberId, payload: { name: input.name, isExternal: input.isExternal ?? false } });
  return getBrigade(db, id);
}

export async function updateBrigade(db: Db, ctx: BrigadeCtx, id: string, input: BrigadeUpdate): Promise<BrigadeView> {
  const [cur] = await db.select().from(brigades).where(eq(brigades.id, id)).limit(1);
  if (!cur) throw new DomainError(404, 'not_found', 'Brigade not found');
  await assertReferences(db, {
    counterpartyId: 'counterpartyId' in input ? input.counterpartyId ?? null : undefined,
    memberIds: [
      'leadMemberId' in input ? input.leadMemberId : undefined,
      'inspectorMemberId' in input ? input.inspectorMemberId : undefined,
      ...(input.memberIds ?? []),
    ],
  });
  const set: Partial<typeof brigades.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) set.name = input.name;
  if (input.isExternal !== undefined) set.isExternal = input.isExternal;
  if ('counterpartyId' in input && input.counterpartyId !== undefined) set.counterpartyId = input.counterpartyId;
  if ('leadMemberId' in input && input.leadMemberId !== undefined) set.leadMemberId = input.leadMemberId;
  if (input.leadName !== undefined) set.leadName = input.leadName;
  if ('inspectorMemberId' in input && input.inspectorMemberId !== undefined) set.inspectorMemberId = input.inspectorMemberId;
  if (input.note !== undefined) set.note = input.note;
  await db.update(brigades).set(set).where(eq(brigades.id, id));
  if (input.memberIds !== undefined) {
    const uniqueIds = [...new Set(input.memberIds)];
    await db.delete(brigadeMembers).where(eq(brigadeMembers.brigadeId, id));
    if (uniqueIds.length) {
      await db.insert(brigadeMembers).values(uniqueIds.map(memberId => ({ workspaceId: ctx.workspaceId, brigadeId: id, memberId })));
    }
  }
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'brigade.updated', entity: 'brigade', recordId: id, actorId: ctx.memberId, payload: { name: set.name ?? cur.name } });
  return getBrigade(db, id);
}

export async function archiveBrigade(db: Db, ctx: BrigadeCtx, id: string): Promise<void> {
  const [cur] = await db.select({ id: brigades.id }).from(brigades).where(eq(brigades.id, id)).limit(1);
  if (!cur) throw new DomainError(404, 'not_found', 'Brigade not found');
  await db.update(brigades).set({ archivedAt: new Date(), updatedAt: new Date() }).where(eq(brigades.id, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'brigade.archived', entity: 'brigade', recordId: id, actorId: ctx.memberId, payload: {} });
}

export async function restoreBrigade(db: Db, ctx: BrigadeCtx, id: string): Promise<BrigadeView> {
  const [cur] = await db.select({ id: brigades.id }).from(brigades).where(eq(brigades.id, id)).limit(1);
  if (!cur) throw new DomainError(404, 'not_found', 'Brigade not found');
  await db.update(brigades).set({ archivedAt: null, updatedAt: new Date() }).where(eq(brigades.id, id));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'brigade.restored', entity: 'brigade', recordId: id, actorId: ctx.memberId, payload: {} });
  return getBrigade(db, id);
}
