/* Модуль «Девелопмент» (задача 1534, docs/plans/2026-12-03-development-mass-renovation.md):
   реестр квартир и помещений (object_units) внутри объектов строительства. Таблицы арендатора с RLS и составными FK. */
import { sql } from 'drizzle-orm';
import { check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { archivedAt, createdAt, money, pk, ts, updatedAt } from './columns';
import { products } from './catalog';
import { companies } from './crm';
import { brigades, objectActs, objects, objectSubActs } from './objects';
import { members, wsCol } from './people';

export const objectUnits = pgTable(
  'object_units',
  {
    id: pk(),
    workspaceId: wsCol(),
    objectId: uuid('object_id').notNull(),
    /** Подъезд / секция (например, "1", "Секция А") */
    entrance: text('entrance').notNull().default(''),
    /** Этаж (допускаются отрицательные для паркинга) */
    floor: integer('floor').notNull().default(1),
    /** Номер квартиры / помещения */
    number: text('number').notNull(),
    /** Порядок на этаже в шахматке */
    sortOrder: integer('sort_order').notNull().default(0),
    unitKind: text('unit_kind', { enum: ['apartment', 'commercial', 'mop', 'parking'] }).notNull().default('apartment'),
    /** Код типовой планировки (например, "2Е-56") */
    layoutCode: text('layout_code').notNull().default(''),
    /** Пакет отделки (FK на finish_packages добавит задача 1536) */
    finishPackageId: uuid('finish_package_id'),
    totalArea: numeric('total_area', { precision: 10, scale: 2 }).notNull().default('0'),
    floorArea: numeric('floor_area', { precision: 10, scale: 2 }).notNull().default('0'),
    wallArea: numeric('wall_area', { precision: 10, scale: 2 }).notNull().default('0'),
    ceilingArea: numeric('ceiling_area', { precision: 10, scale: 2 }).notNull().default('0'),
    wetZoneArea: numeric('wet_zone_area', { precision: 10, scale: 2 }).notNull().default('0'),
    roomsCount: integer('rooms_count').notNull().default(1),
    status: text('status', { enum: ['pending', 'in_progress', 'inspection', 'accepted', 'handed_over'] }).notNull().default('pending'),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('object_units_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('object_units_ws_obj_ent_num_uq').on(t.workspaceId, t.objectId, sql`lower(${t.entrance})`, sql`lower(${t.number})`),
    foreignKey({ columns: [t.workspaceId, t.objectId], foreignColumns: [objects.workspaceId, objects.id], name: 'object_units_object_fk' }).onDelete('cascade'),
    check('object_units_kind_chk', sql`${t.unitKind} in ('apartment','commercial','mop','parking')`),
    check('object_units_status_chk', sql`${t.status} in ('pending','in_progress','inspection','accepted','handed_over')`),
    check(
      'object_units_areas_chk',
      sql`${t.totalArea} >= 0 and ${t.floorArea} >= 0 and ${t.wallArea} >= 0 and ${t.ceilingArea} >= 0 and ${t.wetZoneArea} >= 0 and ${t.roomsCount} >= 0`,
    ),
    index('object_units_ws_object_floor_idx').on(t.workspaceId, t.objectId, t.entrance, t.floor, t.sortOrder),
  ],
);

/** Технологический этап отделки (задача 1536): порядок, цвет и чек-лист приёмки по умолчанию */
export const finishStages = pgTable(
  'finish_stages',
  {
    id: pk(),
    workspaceId: wsCol(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    color: text('color').notNull().default('slate'),
    defaultChecklist: jsonb('default_checklist').$type<{ id: string; title: string }[]>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('finish_stages_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('finish_stages_ws_code_uq').on(t.workspaceId, sql`lower(${t.code})`),
  ],
);

/** Пакет отделки (например, White Box, Комфорт, Бизнес) */
export const finishPackages = pgTable(
  'finish_packages',
  {
    id: pk(),
    workspaceId: wsCol(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('finish_packages_ws_id_uq').on(t.workspaceId, t.id),
    uniqueIndex('finish_packages_ws_code_uq').on(t.workspaceId, sql`lower(${t.code})`).where(sql`${t.archivedAt} is null`),
  ],
);

/** Нормативная строка пакета отделки (формула от площади/помещения, запас %, цена и себестоимость) */
export const finishPackageItems = pgTable(
  'finish_package_items',
  {
    id: pk(),
    workspaceId: wsCol(),
    packageId: uuid('package_id').notNull(),
    stageId: uuid('stage_id'),
    sortOrder: integer('sort_order').notNull().default(0),
    kind: text('kind', { enum: ['work', 'material', 'subcontract', 'other'] }).notNull().default('work'),
    name: text('name').notNull(),
    productId: uuid('product_id'),
    unitCode: text('unit_code').notNull().default('796'),
    calcBasis: text('calc_basis', {
      enum: ['per_total_m2', 'per_floor_m2', 'per_wall_m2', 'per_ceiling_m2', 'per_wet_m2', 'per_room', 'fixed_per_unit'],
    })
      .notNull()
      .default('per_total_m2'),
    normQty: numeric('norm_qty', { precision: 18, scale: 4 }).notNull().default('1'),
    wastePct: numeric('waste_pct', { precision: 5, scale: 2 }).notNull().default('0'),
    price: money('price').notNull().default('0'),
    costPrice: money('cost_price').notNull().default('0'),
    laborHours: numeric('labor_hours', { precision: 18, scale: 3 }).notNull().default('0'),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
  },
  t => [
    unique('finish_package_items_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.packageId], foreignColumns: [finishPackages.workspaceId, finishPackages.id], name: 'finish_package_items_package_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.stageId], foreignColumns: [finishStages.workspaceId, finishStages.id], name: 'finish_package_items_stage_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'finish_package_items_product_fk' }).onDelete('set null'),
    check('finish_package_items_kind_chk', sql`${t.kind} in ('work','material','subcontract','other')`),
    check(
      'finish_package_items_basis_chk',
      sql`${t.calcBasis} in ('per_total_m2','per_floor_m2','per_wall_m2','per_ceiling_m2','per_wet_m2','per_room','fixed_per_unit')`,
    ),
    index('finish_package_items_pkg_idx').on(t.workspaceId, t.packageId, t.sortOrder),
  ],
);

/** Выполнение этапа отделки по конкретной квартире на шахматке (задача 1537) */
export const unitStageProgress = pgTable(
  'unit_stage_progress',
  {
    id: pk(),
    workspaceId: wsCol(),
    unitId: uuid('unit_id').notNull(),
    stageId: uuid('stage_id').notNull(),
    status: text('status', { enum: ['not_started', 'in_progress', 'ready_for_inspection', 'rework', 'accepted'] }).notNull().default('not_started'),
    brigadeId: uuid('brigade_id'),
    subcontractorId: uuid('subcontractor_id'),
    foremanId: uuid('foreman_id'),
    plannedStart: date('planned_start', { mode: 'string' }),
    plannedEnd: date('planned_end', { mode: 'string' }),
    startedAt: ts('started_at'),
    completedAt: ts('completed_at'),
    acceptedAt: ts('accepted_at'),
    acceptedBy: uuid('accepted_by'),
    checklistState: jsonb('checklist_state').$type<{ itemId: string; passed: boolean; note?: string }[]>().notNull().default([]),
    actId: uuid('act_id'),
    subActId: uuid('sub_act_id'),
    note: text('note').notNull().default(''),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('unit_stage_progress_ws_id_uq').on(t.workspaceId, t.id),
    unique('unit_stage_progress_ws_unit_stage_uq').on(t.workspaceId, t.unitId, t.stageId),
    foreignKey({ columns: [t.workspaceId, t.unitId], foreignColumns: [objectUnits.workspaceId, objectUnits.id], name: 'unit_stage_progress_unit_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.stageId], foreignColumns: [finishStages.workspaceId, finishStages.id], name: 'unit_stage_progress_stage_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.brigadeId], foreignColumns: [brigades.workspaceId, brigades.id], name: 'unit_stage_progress_brigade_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.subcontractorId], foreignColumns: [companies.workspaceId, companies.id], name: 'unit_stage_progress_subcontractor_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.foremanId], foreignColumns: [members.workspaceId, members.id], name: 'unit_stage_progress_foreman_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.acceptedBy], foreignColumns: [members.workspaceId, members.id], name: 'unit_stage_progress_accepted_by_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.actId], foreignColumns: [objectActs.workspaceId, objectActs.id], name: 'unit_stage_progress_act_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.subActId], foreignColumns: [objectSubActs.workspaceId, objectSubActs.id], name: 'unit_stage_progress_sub_act_fk' }).onDelete('set null'),
    check('unit_stage_progress_status_chk', sql`${t.status} in ('not_started','in_progress','ready_for_inspection','rework','accepted')`),
    index('unit_stage_progress_ws_stage_status_idx').on(t.workspaceId, t.stageId, t.status),
  ],
);

/** Лимитно-заборные карты объекта (ЛЗК, задача 1538): норма из шаблона отделки, согласованный доп. лимит и фактически выдано */
export const objectMaterialLimits = pgTable(
  'object_material_limits',
  {
    id: pk(),
    workspaceId: wsCol(),
    objectId: uuid('object_id').notNull(),
    unitId: uuid('unit_id'),
    entrance: text('entrance').notNull().default(''),
    floor: integer('floor'),
    brigadeId: uuid('brigade_id'),
    productId: uuid('product_id').notNull(),
    unitCode: text('unit_code').notNull().default('796'),
    limitQty: numeric('limit_qty', { precision: 18, scale: 3 }).notNull().default('0'),
    extraApprovedQty: numeric('extra_approved_qty', { precision: 18, scale: 3 }).notNull().default('0'),
    extraApprovedBy: uuid('extra_approved_by'),
    extraReason: text('extra_reason').notNull().default(''),
    issuedQty: numeric('issued_qty', { precision: 18, scale: 3 }).notNull().default('0'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('object_material_limits_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.objectId], foreignColumns: [objects.workspaceId, objects.id], name: 'object_material_limits_object_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.unitId], foreignColumns: [objectUnits.workspaceId, objectUnits.id], name: 'object_material_limits_unit_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.brigadeId], foreignColumns: [brigades.workspaceId, brigades.id], name: 'object_material_limits_brigade_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.productId], foreignColumns: [products.workspaceId, products.id], name: 'object_material_limits_product_fk' }),
    foreignKey({ columns: [t.workspaceId, t.extraApprovedBy], foreignColumns: [members.workspaceId, members.id], name: 'object_material_limits_extra_by_fk' }).onDelete('set null'),
    check('object_material_limits_qty_chk', sql`${t.limitQty} >= 0 and ${t.extraApprovedQty} >= 0 and ${t.issuedQty} >= 0`),
    index('object_material_limits_ws_obj_idx').on(t.workspaceId, t.objectId, t.productId),
    index('object_material_limits_ws_unit_idx').on(t.workspaceId, t.unitId).where(sql`${t.unitId} is not null`),
  ],
);

/** Замечания технадзора / дефектовка по квартире (задача 1539); фото — через attachments (entity_type = 'unit_defect') */
export const unitDefects = pgTable(
  'unit_defects',
  {
    id: pk(),
    workspaceId: wsCol(),
    objectId: uuid('object_id').notNull(),
    unitId: uuid('unit_id').notNull(),
    stageId: uuid('stage_id'),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    roomLabel: text('room_label').notNull().default(''),
    severity: text('severity', { enum: ['minor', 'major', 'critical'] }).notNull().default('major'),
    status: text('status', { enum: ['open', 'in_work', 'fixed', 'verified', 'rejected'] }).notNull().default('open'),
    assignedBrigadeId: uuid('assigned_brigade_id'),
    assignedSubcontractorId: uuid('assigned_subcontractor_id'),
    createdBy: uuid('created_by'),
    verifiedBy: uuid('verified_by'),
    dueDate: date('due_date', { mode: 'string' }),
    fixedAt: ts('fixed_at'),
    verifiedAt: ts('verified_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  t => [
    unique('unit_defects_ws_id_uq').on(t.workspaceId, t.id),
    foreignKey({ columns: [t.workspaceId, t.objectId], foreignColumns: [objects.workspaceId, objects.id], name: 'unit_defects_object_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.unitId], foreignColumns: [objectUnits.workspaceId, objectUnits.id], name: 'unit_defects_unit_fk' }).onDelete('cascade'),
    foreignKey({ columns: [t.workspaceId, t.stageId], foreignColumns: [finishStages.workspaceId, finishStages.id], name: 'unit_defects_stage_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.assignedBrigadeId], foreignColumns: [brigades.workspaceId, brigades.id], name: 'unit_defects_brigade_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.assignedSubcontractorId], foreignColumns: [companies.workspaceId, companies.id], name: 'unit_defects_subcontractor_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.createdBy], foreignColumns: [members.workspaceId, members.id], name: 'unit_defects_created_by_fk' }).onDelete('set null'),
    foreignKey({ columns: [t.workspaceId, t.verifiedBy], foreignColumns: [members.workspaceId, members.id], name: 'unit_defects_verified_by_fk' }).onDelete('set null'),
    check('unit_defects_severity_chk', sql`${t.severity} in ('minor','major','critical')`),
    check('unit_defects_status_chk', sql`${t.status} in ('open','in_work','fixed','verified','rejected')`),
    index('unit_defects_ws_obj_status_idx').on(t.workspaceId, t.objectId, t.status),
    index('unit_defects_ws_unit_status_idx').on(t.workspaceId, t.unitId, t.status),
  ],
);
