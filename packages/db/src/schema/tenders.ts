/* Тендеры (коммерческие, 44-ФЗ, 223-ФЗ): воронка, опциональные обеспечения и переторжки,
   связь с существующей сметой (object_estimates через черновой object с is_tender_draft = true). */
import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { archivedAt, createdAt, money, pk, ts, updatedAt } from './columns';
import { companies } from './crm';
import { objects } from './objects';
import { members, wsCol } from './people';

export const tenderPlatforms = pgTable(
  'tender_platforms',
  {
    id: pk(),
    workspaceId: wsCol(),
    name: text('name').notNull(),
    url: text('url').notNull().default(''),
    note: text('note').notNull().default(''),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('tender_platforms_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('tender_platforms_ws_name_uq').on(t.workspaceId, sql`lower(${t.name})`),
  ],
);

export const tenders = pgTable(
  'tenders',
  {
    id: pk(),
    workspaceId: wsCol(),
    number: text('number').notNull(),
    title: text('title').notNull(),
    tenderType: text('tender_type', { enum: ['commercial', 'fz44', 'fz223'] }).notNull().default('commercial'),
    stage: text('stage', { enum: ['new', 'prep', 'calculating', 'approval', 'submitted', 'rebidding', 'won', 'lost', 'cancelled'] })
      .notNull()
      .default('new'),
    customerId: uuid('customer_id'),
    managerId: uuid('manager_id'),
    platformId: uuid('platform_id'),
    platform: text('platform').notNull().default(''),
    externalNumber: text('external_number').notNull().default(''),
    externalUrl: text('external_url').notNull().default(''),
    address: text('address').notNull().default(''),
    nmck: money('nmck'),
    submittedPrice: money('submitted_price'),
    submissionDeadline: date('submission_deadline', { mode: 'string' }),
    biddingDate: date('bidding_date', { mode: 'string' }),
    /** Опция: нужен ли учёт обеспечений (заявки / контракта) */
    hasSecurity: boolean('has_security').notNull().default(false),
    bidSecurityKind: text('bid_security_kind', { enum: ['none', 'cash', 'bank_guarantee'] }).notNull().default('none'),
    bidSecurityAmount: money('bid_security_amount'),
    bidSecurityReturnDate: date('bid_security_return_date', { mode: 'string' }),
    contractSecurityKind: text('contract_security_kind', { enum: ['none', 'cash', 'bank_guarantee'] }).notNull().default('none'),
    contractSecurityAmount: money('contract_security_amount'),
    contractSecurityReturnDate: date('contract_security_return_date', { mode: 'string' }),
    /** Опция: предусмотрены ли переторжки (раунды снижения цены) */
    allowRebidding: boolean('allow_rebidding').notNull().default(false),
    /** Объект (черновик сметы до победы, либо боевой объект после конверсии) */
    objectId: uuid('object_id'),
    convertedAt: ts('converted_at'),
    lostReason: text('lost_reason').notNull().default(''),
    note: text('note').notNull().default(''),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('tenders_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('tenders_ws_number_uq')
      .on(t.workspaceId, sql`lower(${t.number})`)
      .where(sql`${t.archivedAt} is null`),
    foreignKey({ columns: [t.workspaceId, t.customerId], foreignColumns: [companies.workspaceId, companies.id], name: 'tenders_customer_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.managerId], foreignColumns: [members.workspaceId, members.id], name: 'tenders_manager_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.platformId], foreignColumns: [tenderPlatforms.workspaceId, tenderPlatforms.id], name: 'tenders_platform_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.objectId], foreignColumns: [objects.workspaceId, objects.id], name: 'tenders_object_fk' }).onDelete('set null'),
    check('tenders_type_chk', sql`${t.tenderType} in ('commercial','fz44','fz223')`),
    check('tenders_stage_chk', sql`${t.stage} in ('new','prep','calculating','approval','submitted','rebidding','won','lost','cancelled')`),
    check('tenders_bid_sec_kind_chk', sql`${t.bidSecurityKind} in ('none','cash','bank_guarantee')`),
    check('tenders_contract_sec_kind_chk', sql`${t.contractSecurityKind} in ('none','cash','bank_guarantee')`),
    index('tenders_ws_stage_idx').on(t.workspaceId, t.stage),
    index('tenders_ws_deadline_idx').on(t.workspaceId, t.submissionDeadline),
  ],
);

export const tenderRounds = pgTable(
  'tender_rounds',
  {
    id: pk(),
    workspaceId: wsCol(),
    tenderId: uuid('tender_id').notNull(),
    roundNumber: integer('round_number').notNull(),
    kind: text('kind', { enum: ['initial', 'rebid', 'final'] }).notNull().default('rebid'),
    roundDate: date('round_date', { mode: 'string' }).notNull(),
    proposedPrice: money('proposed_price').notNull(),
    costEstimate: money('cost_estimate'),
    status: text('status', { enum: ['draft', 'submitted', 'accepted', 'rejected'] }).notNull().default('draft'),
    note: text('note').notNull().default(''),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('tender_rounds_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.tenderId], foreignColumns: [tenders.workspaceId, tenders.id], name: 'tender_rounds_tender_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.createdBy], foreignColumns: [members.workspaceId, members.id], name: 'tender_rounds_created_by_fk' }).onDelete('set null'),
    check('tender_rounds_kind_chk', sql`${t.kind} in ('initial','rebid','final')`),
    check('tender_rounds_status_chk', sql`${t.status} in ('draft','submitted','accepted','rejected')`),
    check('tender_rounds_num_chk', sql`${t.roundNumber} >= 1`),
    index('tender_rounds_tender_idx').on(t.workspaceId, t.tenderId, t.roundNumber),
  ],
);
