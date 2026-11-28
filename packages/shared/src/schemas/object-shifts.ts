/* Табель прораба (задача 1271, docs/architecture/construction.md): тела запросов API смены, бригады, бейджей
   и рабочих без входа. Часы работника за смену — итогом, с распределением по позициям сметы; объём смены
   вводится один раз на бригаду. Стоимость часа считает сервер: клиент её не присылает. */
import { z } from 'zod';
import { SHIFT_HOURS_MAX } from '../labor-cost';
import { clientId, decimal, isoDate, listQuery, shortText, toPatch, uuid } from './common';

/** Часы за смену: больше нуля и не больше предела (24 ч); сумма по работнику проверяется сервисом */
const hoursValue = decimal.refine(v => Number(v) > 0, 'Hours must be greater than zero').refine(v => Number(v) <= Number(SHIFT_HOURS_MAX), `Hours cannot exceed ${SHIFT_HOURS_MAX} per shift`);

/** Часы работы техники за смену: больше нуля, до 240 ч (с учётом расчёта по норме и нескольких единиц) */
const equipmentHoursValue = decimal.refine(v => Number(v) > 0, 'Hours must be greater than zero').refine(v => Number(v) <= 240, 'Equipment hours cannot exceed 240 per shift');

/** Открыть смену: объект, дата, прораб и опционально бригада + проверяющий */
export const objectShiftCreate = z.object({
  workDate: isoDate,
  /** Прораб смены: member может вести только свои объекты и только от своего имени, admin/owner — любого */
  foremanId: uuid.nullish(),
  /** Бригада (своя или внешний подрядчик) */
  brigadeId: uuid.nullish(),
  /** Наш проверяющий смену (по умолчанию — из карточки бригады) */
  inspectorId: uuid.nullish(),
  note: z.string().max(5000).default(''),
});

/** Строка часов: работник, часы и позиция сметы вида work (пусто — часы без позиции) */
const shiftHourLine = z.object({
  memberId: uuid,
  hours: hoursValue,
  estimateItemId: uuid.nullish(),
  note: z.string().max(500).default(''),
});

/** Объём смены по позиции сметы: один раз на бригаду, не на работника */
const shiftVolumeLine = z.object({
  estimateItemId: uuid,
  qty: decimal.refine(v => Number(v) > 0, 'Quantity must be greater than zero'),
});

/** Материал, израсходованный в смене: списывается со склада объекта при подтверждении */
const shiftMaterialLine = z.object({
  productId: uuid,
  qty: decimal.refine(v => Number(v) > 0, 'Quantity must be greater than zero'),
  note: z.string().max(500).default(''),
});

/** Работа техники в смене: из Автопарка или произвольным названием; часы — вручную или volumeQty × hoursNorm */
const shiftEquipmentLine = z.object({
  vehicleId: uuid.nullish(),
  equipmentName: z.string().trim().max(200).default(''),
  estimateItemId: uuid.nullish(),
  volumeQty: decimal.refine(v => Number(v) >= 0, 'Volume cannot be negative').nullish(),
  hoursNorm: decimal.refine(v => Number(v) >= 0, 'Norm cannot be negative').nullish(),
  /** Часы работы техники; если не указаны, но заданы volumeQty и hoursNorm > 0 — посчитает сервер */
  hours: equipmentHoursValue.optional(),
  /** Часовая ставка (только owner/admin; пусто — возьмётся из машины Автопарка) */
  hourlyRate: decimal.refine(v => Number(v) >= 0, 'Rate cannot be negative').nullish(),
  note: z.string().max(500).default(''),
});

/** Пакетное сохранение смены: часы бригады, объёмы, материалы, техника и заметка заменяются целиком.
    Поле undefined — не трогать, [] — очистить, null у brigadeId/inspectorId — очистить */
export const objectShiftSave = z.object({
  brigadeId: uuid.nullish(),
  inspectorId: uuid.nullish(),
  hours: z.array(shiftHourLine).max(500).optional(),
  volumes: z.array(shiftVolumeLine).max(500).optional(),
  materials: z.array(shiftMaterialLine).max(500).optional(),
  equipment: z.array(shiftEquipmentLine).max(200).optional(),
  note: z.string().max(5000).optional(),
  /** Причина правки подтверждённой смены: обязательна для admin/owner, пишется в журнал смены */
  reason: z.string().trim().max(500).optional(),
});

/* ---------------- справочник бригад ---------------- */

const brigadeHead = z.object({
  id: clientId,
  name: shortText,
  /** Признак внешней подрядной бригады */
  isExternal: z.boolean().default(false),
  /** Контрагент-подрядчик (companies, для внешних бригад) */
  counterpartyId: uuid.nullish(),
  /** Старший бригады из участников воркспейса */
  leadMemberId: uuid.nullish(),
  /** Имя старшего внешней бригады (если не участник воркспейса) */
  leadName: z.string().trim().max(200).default(''),
  /** Наш проверяющий по умолчанию */
  inspectorMemberId: uuid.nullish(),
  /** Состав бригады по умолчанию (участники и рабочие без входа) */
  memberIds: z.array(uuid).max(200).default([]),
  note: z.string().max(2000).default(''),
});

export const brigadeCreate = brigadeHead;
export const brigadeUpdate = toPatch(brigadeHead.omit({ id: true }));
export const brigadeQuery = listQuery.extend({
  archived: z.enum(['0', '1']).optional(),
  external: z.enum(['true', 'false']).optional(),
});

export type BrigadeCreate = z.infer<typeof brigadeCreate>;
export type BrigadeUpdate = z.infer<typeof brigadeUpdate>;

/* ---------------- дневной план работ, материалов и техники ---------------- */

export const DAILY_PLAN_KINDS = ['volume', 'material', 'equipment'] as const;

export const dailyPlanQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  brigadeId: uuid.optional(),
});

export const dailyPlanRowCreate = z.object({
  planDate: isoDate,
  planEndDate: isoDate.optional(),
  brigadeId: uuid.nullish(),
  kind: z.enum(DAILY_PLAN_KINDS),
  estimateItemId: uuid.nullish(),
  productId: uuid.nullish(),
  vehicleId: uuid.nullish(),
  equipmentName: z.string().trim().max(200).default(''),
  plannedQty: decimal.refine(v => Number(v) >= 0, 'Quantity cannot be negative').default('0'),
  plannedHours: decimal.refine(v => Number(v) >= 0, 'Hours cannot be negative').default('0'),
  hoursNorm: decimal.refine(v => Number(v) >= 0, 'Norm cannot be negative').nullish(),
  note: z.string().max(1000).default(''),
});

export const dailyPlanRowUpdate = toPatch(dailyPlanRowCreate);

export const dailyPlanGenerate = z.object({
  from: isoDate,
  to: isoDate,
  /** Периодичность: по неделям (по умолчанию) или по дням */
  granularity: z.enum(['week', 'day']).default('week'),
  brigadeId: uuid.nullish(),
  /** Позиции сметы для планирования; пусто — все подходящие позиции сметы объекта */
  estimateItemIds: z.array(uuid).max(500).optional(),
  /** Техника по умолчанию для позиций с нормой часов техники */
  defaultVehicleId: uuid.nullish(),
  /** Только рабочие дни (пн–пт, для режима day) */
  skipWeekends: z.boolean().default(true),
  /** Планировать только остаток (qty − done_qty) */
  onlyRemaining: z.boolean().default(true),
  /** Заменить существующий план в этом периоде (для выбранной бригады или всего объекта) */
  replaceExisting: z.boolean().default(true),
});

export type DailyPlanRowCreate = z.infer<typeof dailyPlanRowCreate>;
export type DailyPlanRowUpdate = z.infer<typeof dailyPlanRowUpdate>;
export type DailyPlanGenerate = z.infer<typeof dailyPlanGenerate>;

/** Отмена подтверждения: только admin/owner, причина обязательна */
export const objectShiftUnconfirm = z.object({ reason: z.string().trim().min(1).max(500) });

/** Смены объекта и табель за период */
export const objectShiftQuery = z.object({
  from: isoDate.optional(),
  to: isoDate.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** Рабочий без входа: участник воркспейса без user_id и без membership (status active) */
export const workerCreate = z.object({
  id: clientId,
  name: shortText,
  /** Табельный номер — печатается на бейдже */
  personnelNumber: z.string().trim().max(50).default(''),
  title: z.string().max(200).default(''),
});

/** Бейджи для печати: участники, которым уже выпущен код */
export const badgePrintQuery = z.object({
  ids: z.string().max(4000).optional(),
});

/** Поиск работника по коду бейджа (скан камеры или ручной ввод) */
export const badgeCodeParam = z.object({ code: z.string().trim().min(1).max(40) });
