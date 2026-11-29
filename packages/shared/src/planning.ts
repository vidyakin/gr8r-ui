/* Планирование загрузки ресурсов: сменные графики, расчёт загрузки и перегрузки, автопланирование.
   Чистые функции — одна и та же логика на сервере, в тестах и (при необходимости) в интерфейсе.

   Графики: недельный (рабочие дни недели) и циклический (2/2, сутки через трое) с датой начала цикла.
   Праздники воркспейса и исключения (отпуск, больничный, ремонт) убирают рабочий день у сотрудника,
   участка или ресурса. Перегрузка — предупреждение: план сохраняется в любом случае. */
import { add, dec, fmt, mul, roundDiv, type Dec } from './decimal';

/** Единица в масштабе Dec (10^-6) */
const ONE = 10n ** 6n;

/* ---------------- графики ---------------- */

export const CALENDAR_KINDS = ['weekly', 'cycle'] as const;
export type CalendarKind = (typeof CALENDAR_KINDS)[number];

/** Недельный: weekdays — дни недели (1 — понедельник … 7 — воскресенье), startHour/endHour — часы смены.
    Циклический: cycle — массив дней цикла (1 — рабочий, 0 — выходной), отсчёт от cycleStart. */
export interface CalendarPattern {
  weekdays?: number[];
  startHour?: number;
  endHour?: number;
  cycle?: number[];
}

/** Рабочий график в расчётах */
export interface CalendarDef {
  id: string | null;
  kind: CalendarKind;
  pattern: CalendarPattern;
  /** Дата начала цикла (циклический график) */
  cycleStart: string | null;
  /** Рабочих часов в день */
  hoursPerDay: string;
}

/** График по умолчанию: пятидневка, 8 часов (когда график не назначен) */
export const DEFAULT_CALENDAR: CalendarDef = { id: null, kind: 'weekly', pattern: { weekdays: [1, 2, 3, 4, 5] }, cycleStart: null, hoursPerDay: '8' };

/** Начало смены по умолчанию, если график его не задал */
export const DEFAULT_SHIFT_START = 9;

/** Исключение из графика: нерабочие дни (отпуск, больничный, ремонт) */
export interface CalendarException {
  scope: 'member' | 'work_center' | 'resource';
  scopeId: string;
  dateFrom: string;
  dateTo: string;
}

/* ---------------- даты (строки YYYY-MM-DD, без времени) ---------------- */

export const parseDay = (d: string): Date => new Date(`${d.slice(0, 10)}T00:00:00Z`);
export const dayKey = (d: Date): string => d.toISOString().slice(0, 10);

/** Сдвиг даты на n дней */
export function addDays(date: string, n: number): string {
  const d = parseDay(date);
  d.setUTCDate(d.getUTCDate() + n);
  return dayKey(d);
}

/** Разница в днях: b − a */
export function diffDays(a: string, b: string): number {
  return Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 86_400_000);
}

/** День недели: 1 — понедельник … 7 — воскресенье */
export function weekday(date: string): number {
  const w = parseDay(date).getUTCDay();
  return w === 0 ? 7 : w;
}

/** Список датов периода включительно */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  const n = diffDays(from, to);
  for (let i = 0; i <= n; i++) out.push(addDays(from, i));
  return out;
}

/* ---------------- рабочие дни ---------------- */

/** Рабочий ли день по графику (без праздников и исключений) */
export function isWorkingDay(cal: CalendarDef | null, date: string): boolean {
  const c = cal ?? DEFAULT_CALENDAR;
  if (c.kind === 'cycle') {
    const cycle = c.pattern.cycle ?? [];
    if (!cycle.length || !c.cycleStart) return false;
    const idx = ((diffDays(c.cycleStart, date) % cycle.length) + cycle.length) % cycle.length;
    return cycle[idx] === 1;
  }
  const days = c.pattern.weekdays?.length ? c.pattern.weekdays : DEFAULT_CALENDAR.pattern.weekdays!;
  return days.includes(weekday(date));
}

/** Праздники воркспейса: off — нерабочие дни, short — сокращённые дни (дата → на сколько часов короче, десятичная строка) */
export interface HolidayCalendar {
  off: string[];
  short: Record<string, string>;
}
/** Праздники в расчётах: простой список дат (все — выходные) или календарь с сокращёнными днями */
export type Holidays = string[] | HolidayCalendar;

/** Дата — выходной праздник */
export const isHolidayOff = (h: Holidays, date: string): boolean => (Array.isArray(h) ? h.includes(date) : h.off.includes(date));
/** На сколько часов сокращён день (0 — день полный) */
export const shortReduction = (h: Holidays, date: string): Dec => {
  if (Array.isArray(h)) return 0n;
  const v = h.short[date];
  return v ? dec(v) : 0n;
};
/** Сумма сокращений рабочих дней списка (не больше часов графика в день): на столько меньше норма часов месяца */
export function shortDaysTotal(cal: CalendarDef | null, days: string[], holidays: Holidays, exceptions: CalendarException[] = []): Dec {
  const perDay = dec((cal ?? DEFAULT_CALENDAR).hoursPerDay);
  let total = 0n;
  for (const d of days) {
    if (!isWorkingDayWith(cal, d, holidays, exceptions)) continue;
    const r = shortReduction(holidays, d);
    total += r > perDay ? perDay : r;
  }
  return total;
}

/** Рабочий ли день с учётом праздников и исключений */
export function isWorkingDayWith(
  cal: CalendarDef | null,
  date: string,
  holidays: Holidays = [],
  exceptions: CalendarException[] = [],
): boolean {
  if (isHolidayOff(holidays, date)) return false;
  if (exceptions.some(e => date >= e.dateFrom && date <= e.dateTo)) return false;
  return isWorkingDay(cal, date);
}

/** Мощность строки в день: часы по графику (в выходной — ноль) */
export function capacityOf(
  cal: CalendarDef | null,
  date: string,
  capacityHoursPerDay: string | null,
  holidays: Holidays = [],
  exceptions: CalendarException[] = [],
): Dec {
  if (!isWorkingDayWith(cal, date, holidays, exceptions)) return 0n;
  const base = capacityHoursPerDay !== null && capacityHoursPerDay !== '' ? dec(capacityHoursPerDay) : dec((cal ?? DEFAULT_CALENDAR).hoursPerDay);
  // сокращённый предпраздничный день: на N часов меньше, но не ниже нуля
  const left = base - shortReduction(holidays, date);
  return left > 0n ? left : 0n;
}

/* ---------------- загрузка ---------------- */

export const LOAD_ROW_TYPES = ['member', 'work_center', 'resource'] as const;
export type LoadRowType = (typeof LOAD_ROW_TYPES)[number];

/** Строка загрузки: сотрудник, участок или ресурс */
export interface LoadRow {
  id: string;
  rowType: LoadRowType;
  name: string;
  /** Мощность в день: пусто — берётся из графика */
  capacityHoursPerDay: string | null;
  calendar: CalendarDef | null;
}

/** Запись загрузки: операция, назначение или работа ресурса */
export interface LoadEntry {
  id: string;
  kind: 'operation' | 'assignment' | 'resource';
  title: string;
  rowType: LoadRowType;
  rowId: string;
  /** Даты (YYYY-MM-DD) */
  start: string;
  end: string;
  /** Часы */
  hours: string;
  documentId?: string | null;
  memberId?: string | null;
  workCenterId?: string | null;
  resourceId?: string | null;
  /** Назначение операции (производство) */
  assignmentId?: string | null;
  /** Задача исполнителя (назначение заказ-наряда) */
  taskId?: string | null;
}

/** День загрузки строки */
export interface LoadDay {
  date: string;
  /** Запланировано часов */
  hours: string;
  /** Мощность дня */
  capacity: string;
  /** Перегрузка (предупреждение) */
  overloaded: boolean;
}

/** Загрузка строки за период */
export interface LoadRowResult {
  rowId: string;
  rowType: LoadRowType;
  name: string;
  days: LoadDay[];
  /** Всего часов за период */
  totalHours: string;
  /** Есть перегруженные дни */
  overloaded: boolean;
}

/** Исключения по областям: сотрудник, участок, ресурс */
export type ExceptionsByScope = Record<string, CalendarException[]>;

export const exceptionsFor = (byScope: ExceptionsByScope, rowType: LoadRowType, rowId: string): CalendarException[] => byScope[`${rowType}:${rowId}`] ?? [];

/** Загрузка строк за период: часы по дням, мощность и перегрузка */
export function computeLoad(
  rows: LoadRow[],
  entries: LoadEntry[],
  from: string,
  to: string,
  holidays: Holidays = [],
  exceptionsByScope: ExceptionsByScope = {},
): LoadRowResult[] {
  const days = dateRange(from, to);
  return rows.map(row => {
    const exc = exceptionsFor(exceptionsByScope, row.rowType, row.id);
    const rowEntries = entries.filter(e => e.rowType === row.rowType && e.rowId === row.id);
    const load = new Map<string, Dec>();
    for (const e of rowEntries) {
      const s = e.start <= e.end ? e.start : e.end;
      const en = e.start <= e.end ? e.end : e.start;
      const all = dateRange(s, en);
      // часы ложатся на рабочие дни строки; если рабочих дней в интервале нет — на все его дни
      const working = all.filter(d => capacityOf(row.calendar, d, row.capacityHoursPerDay, holidays, exc) > 0n);
      const span = working.length ? working : all;
      if (!span.length) continue;
      const per = roundDiv(dec(e.hours), BigInt(span.length));
      for (const d of span) load.set(d, add(load.get(d) ?? 0n, per));
    }
    const rowDays: LoadDay[] = days.map(d => {
      const hours = load.get(d) ?? 0n;
      const capacity = capacityOf(row.calendar, d, row.capacityHoursPerDay, holidays, exc);
      return { date: d, hours: fmt(hours, 2), capacity: fmt(capacity, 2), overloaded: hours > capacity };
    });
    const total = rowDays.reduce((s, d) => add(s, dec(d.hours)), 0n);
    return {
      rowId: row.id,
      rowType: row.rowType,
      name: row.name,
      days: rowDays,
      totalHours: fmt(total, 2),
      overloaded: rowDays.some(d => d.overloaded),
    };
  });
}

/* ---------------- автопланирование ---------------- */

/** Единица планирования: операция заказа */
export interface ScheduleUnit {
  id: string;
  /** Порядок этапа: меньше — раньше */
  stageOrder: number;
  /** Потребности по строкам загрузки: исполнитель, участок, ресурсы (часы могут различаться) */
  demands: { rowId: string; hours: string }[];
  /** Время переналадки (на партию), ч — прибавляется к длительности операции */
  setupHours?: string | null;
  /** Процент перекрытия с предыдущей операцией (0..100) */
  overlapPct?: string | null;
  /** Ручные даты: автопланирование их не двигает */
  manualStart?: string | null;
  manualEnd?: string | null;
}

/** Результат автопланирования */
export interface ScheduleUnitResult {
  id: string;
  start: string | null;
  end: string | null;
  hours: string;
  /** Уложились в свободную мощность */
  scheduled: boolean;
}

export interface ScheduleResult {
  units: ScheduleUnitResult[];
  /** Прогнозный старт (полезно при обратном планировании) */
  forecastStart?: string | null;
  /** Прогнозный финиш */
  forecastEnd: string | null;
}

/** Занятая мощность другими планами: rowId → дата → часы */
export type BusyLoad = Record<string, Record<string, string>>;

export interface AutoScheduleOptions {
  holidays?: Holidays;
  exceptionsByScope?: ExceptionsByScope;
  /** Занятая мощность другими заказами */
  busy?: BusyLoad;
  /** На сколько дней вперёд искать место (по умолчанию — 180) */
  maxDays?: number;
}

interface CapacityTracker {
  remaining: (rowId: string, date: string) => Dec;
  spend: (rowId: string, date: string, hours: Dec) => void;
}

function createCapacityTracker(rows: LoadRow[], holidays: Holidays, exceptionsByScope: ExceptionsByScope, busy: BusyLoad): CapacityTracker {
  const byId = new Map(rows.map(r => [r.id, r]));
  const own = new Map<string, Map<string, Dec>>();
  const cap = (rowId: string, date: string): Dec => {
    const row = byId.get(rowId);
    if (!row) return 0n;
    return capacityOf(row.calendar, date, row.capacityHoursPerDay, holidays, exceptionsFor(exceptionsByScope, row.rowType, row.id));
  };
  const remaining = (rowId: string, date: string): Dec => {
    const row = byId.get(rowId);
    if (!row) return 0n;
    let left = cap(rowId, date);
    const used = busy[rowId]?.[date];
    if (used) left = left - dec(used);
    const spent = own.get(rowId)?.get(date);
    if (spent) left = left - spent;
    return left > 0n ? left : 0n;
  };
  const spend = (rowId: string, date: string, hours: Dec) => {
    let m = own.get(rowId);
    if (!m) {
      m = new Map();
      own.set(rowId, m);
    }
    m.set(date, add(m.get(date) ?? 0n, hours));
  };
  return { remaining, spend };
}

function unitDemandsWithSetup(demands: { rowId: string; hours: string }[], setupHours?: string | null): { rowId: string; hours: Dec }[] {
  const setup = setupHours ? dec(setupHours) : 0n;
  return demands
    .map(d => ({ rowId: d.rowId, hours: add(dec(d.hours), setup > 0n ? setup : 0n) }))
    .filter(d => d.hours > 0n);
}

function overlapDaysCount(start: string, end: string, overlapPct?: string | null): number {
  const pct = overlapPct ? Number(overlapPct) : 0;
  if (!Number.isFinite(pct) || pct <= 0) return 0;
  const clamped = Math.min(100, Math.max(0, pct));
  const spanDays = Math.max(1, diffDays(start, end) + 1);
  return Math.floor((spanDays * clamped) / 100);
}

interface AllocationOutcome {
  start: string | null;
  end: string | null;
  hours: string;
  scheduled: boolean;
  allocations: { rowId: string; date: string; hours: Dec }[];
}

function simulateUnitAllocation(
  tracker: CapacityTracker,
  demands: { rowId: string; hours: Dec }[],
  cursor: string,
  step: 1 | -1,
  maxDays: number,
): AllocationOutcome {
  const totalHours = demands.reduce((a, d) => add(a, d.hours), 0n);
  if (!demands.length) return { start: null, end: null, hours: '0.000', scheduled: false, allocations: [] };
  let done = 0n;
  let first: string | null = null;
  let last: string | null = null;
  const allocations: { rowId: string; date: string; hours: Dec }[] = [];
  const tempSpent = new Map<string, Map<string, Dec>>();
  const rem = (rowId: string, date: string): Dec => {
    const base = tracker.remaining(rowId, date);
    const t = tempSpent.get(rowId)?.get(date) ?? 0n;
    return base > t ? base - t : 0n;
  };
  for (let i = 0; i < maxDays && done < ONE; i++) {
    const date = addDays(cursor, i * step);
    let frac = ONE;
    for (const d of demands) {
      const need = mul(d.hours, ONE - done);
      if (need <= 0n) continue;
      const f = roundDiv(rem(d.rowId, date) * ONE, need);
      if (f < frac) frac = f;
    }
    if (frac <= 0n) continue;
    for (const d of demands) {
      const need = mul(d.hours, ONE - done);
      if (need <= 0n) continue;
      const spent = mul(need, frac);
      allocations.push({ rowId: d.rowId, date, hours: spent });
      let m = tempSpent.get(d.rowId);
      if (!m) {
        m = new Map();
        tempSpent.set(d.rowId, m);
      }
      m.set(date, add(m.get(date) ?? 0n, spent));
    }
    if (first === null) first = date;
    last = date;
    done += frac;
  }
  const start = step === 1 ? first : last;
  const end = step === 1 ? last : first;
  return {
    start,
    end,
    hours: fmt(totalHours, 3),
    scheduled: !!(start && end && done >= ONE),
    allocations,
  };
}

function scheduleDirected(
  units: ScheduleUnit[],
  rows: LoadRow[],
  anchorDate: string,
  direction: 'forward' | 'backward',
  opts: AutoScheduleOptions = {},
): ScheduleResult {
  const holidays = opts.holidays ?? [];
  const exceptionsByScope = opts.exceptionsByScope ?? {};
  const busy = opts.busy ?? {};
  const maxDays = opts.maxDays ?? 180;
  const tracker = createCapacityTracker(rows, holidays, exceptionsByScope, busy);

  const ordered = [...units].sort((a, b) => (direction === 'forward' ? a.stageOrder - b.stageOrder : b.stageOrder - a.stageOrder));
  const resultsById = new Map<string, ScheduleUnitResult>();
  let cursor = anchorDate;
  let forecastStart: string | null = null;
  let forecastEnd: string | null = null;

  for (let idx = 0; idx < ordered.length; idx++) {
    const u = ordered[idx];
    const demands = unitDemandsWithSetup(u.demands, u.setupHours);
    if (u.manualStart && u.manualEnd) {
      const s = u.manualStart <= u.manualEnd ? u.manualStart : u.manualEnd;
      const e = u.manualStart <= u.manualEnd ? u.manualEnd : u.manualStart;
      resultsById.set(u.id, { id: u.id, start: s, end: e, hours: fmt(demands.reduce((a, d) => add(a, d.hours), 0n), 3), scheduled: true });
      if (!forecastStart || s < forecastStart) forecastStart = s;
      if (!forecastEnd || e > forecastEnd) forecastEnd = e;
      if (direction === 'forward') {
        const nextOverlap = idx + 1 < ordered.length ? overlapDaysCount(s, e, ordered[idx + 1]?.overlapPct) : 0;
        const nextCursor = nextOverlap > 0 ? addDays(e, 1 - nextOverlap) : addDays(e, 1);
        const clamped = nextCursor < s ? s : nextCursor;
        if (clamped > cursor) cursor = clamped;
      } else {
        const curOverlap = overlapDaysCount(s, e, u.overlapPct);
        const prevCursor = curOverlap > 0 ? addDays(s, curOverlap - 1) : addDays(s, -1);
        const clamped = prevCursor > e ? e : prevCursor;
        if (clamped < cursor) cursor = clamped;
      }
      continue;
    }
    if (!demands.length) {
      resultsById.set(u.id, { id: u.id, start: null, end: null, hours: '0.000', scheduled: false });
      continue;
    }

    const step: 1 | -1 = direction === 'forward' ? 1 : -1;
    const outcome = simulateUnitAllocation(tracker, demands, cursor, step, maxDays);
    for (const al of outcome.allocations) tracker.spend(al.rowId, al.date, al.hours);

    if (outcome.start && outcome.end) {
      resultsById.set(u.id, { id: u.id, start: outcome.start, end: outcome.end, hours: outcome.hours, scheduled: outcome.scheduled });
      if (!forecastStart || outcome.start < forecastStart) forecastStart = outcome.start;
      if (!forecastEnd || outcome.end > forecastEnd) forecastEnd = outcome.end;
      if (direction === 'forward') {
        const nextOverlap = idx + 1 < ordered.length ? overlapDaysCount(outcome.start, outcome.end, ordered[idx + 1]?.overlapPct) : 0;
        const nextCursor = nextOverlap > 0 ? addDays(outcome.end, 1 - nextOverlap) : addDays(outcome.end, 1);
        cursor = nextCursor < outcome.start ? outcome.start : nextCursor;
      } else {
        const curOverlap = overlapDaysCount(outcome.start, outcome.end, u.overlapPct);
        const prevCursor = curOverlap > 0 ? addDays(outcome.start, curOverlap - 1) : addDays(outcome.start, -1);
        cursor = prevCursor > outcome.end ? outcome.end : prevCursor;
      }
    } else {
      resultsById.set(u.id, { id: u.id, start: null, end: null, hours: outcome.hours, scheduled: false });
    }
  }

  const unitsOut = [...units]
    .sort((a, b) => a.stageOrder - b.stageOrder)
    .map(u => resultsById.get(u.id)!);
  return { units: unitsOut, forecastStart, forecastEnd };
}

/**
 * Расстановка операций от даты старта по порядку этапов в пределах свободной мощности.
 * Ручные даты не двигаются: такая операция занимает своё место, а следующие идут после неё.
 */
export function autoSchedule(units: ScheduleUnit[], rows: LoadRow[], from: string, opts: AutoScheduleOptions = {}): ScheduleResult {
  return scheduleDirected(units, rows, from, 'forward', opts);
}

/**
 * Обратное планирование операций от срока сдачи (dueDate) назад к дате старта.
 * Учитывает время переналадки (setupHours), перекрытие операций (overlapPct), графики и исключения.
 */
export function scheduleBackward(units: ScheduleUnit[], rows: LoadRow[], dueDate: string, opts: AutoScheduleOptions = {}): ScheduleResult {
  return scheduleDirected(units, rows, dueDate, 'backward', opts);
}

/** Часы работы ресурса на единицу: норматив умножается на количество */
export const resourceHours = (hoursPerUnit: string, qty: string): Dec => mul(dec(hoursPerUnit), dec(qty));

/* ---------------- часовой масштаб (услуги) ---------------- */

/** Часы смены: начало и конец в часах от полуночи. Конец не больше начала — смена через полночь */
export interface ShiftWindow {
  startHour: number;
  endHour: number;
}

/** Часы смены графика: из шаблона (startHour/endHour), иначе 09:00 и hours_per_day */
export function shiftOf(cal: CalendarDef | null): ShiftWindow {
  const c = cal ?? DEFAULT_CALENDAR;
  const start = c.pattern.startHour ?? DEFAULT_SHIFT_START;
  const hours = Number(c.hoursPerDay ?? '8');
  const length = Number.isFinite(hours) && hours > 0 ? hours : 0;
  const end = c.pattern.endHour ?? Math.min(24, start + length);
  return { startHour: start, endHour: end };
}

/** Смена переходит через полночь (вечерняя или ночная) */
export const shiftCrossesMidnight = (sh: ShiftWindow): boolean => sh.endHour <= sh.startHour;

/** Локальные дата и час момента в поясе (IANA) */
export function zonedParts(instant: Date, timeZone: string): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(instant);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')), minute: Number(get('minute')) };
}

/** Момент времени по локальной дате и часу в поясе (обратная задача к zonedParts) */
export function zonedInstant(date: string, hour: number, minute: number, timeZone: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d, hour, minute);
  let guess = base;
  // смещение пояса уточняем дважды: вокруг перехода на летнее время одна итерация не хватает
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(Number(p.date.slice(0, 4)), Number(p.date.slice(5, 7)) - 1, Number(p.date.slice(8, 10)), p.hour, p.minute);
    guess += base - asUtc;
  }
  return new Date(guess);
}

/** Смена дня: начало и конец в моментах времени */
export interface ShiftSpan {
  start: Date;
  end: Date;
}

/** Смена, начавшаяся в этот день. Смена через полночь заканчивается в следующем дне */
export function shiftSpan(cal: CalendarDef | null, date: string, timeZone: string, reduceHours: Dec = 0n): ShiftSpan {
  const sh = shiftOf(cal);
  const start = zonedInstant(date, sh.startHour, 0, timeZone);
  const crosses = shiftCrossesMidnight(sh);
  const endDay = crosses || sh.endHour >= 24 ? addDays(date, 1) : date;
  const endHour = sh.endHour >= 24 ? 0 : sh.endHour;
  const end = zonedInstant(endDay, endHour, 0, timeZone);
  // сокращённый день: смена заканчивается раньше (не раньше своего начала)
  const cut = Number((reduceHours * 3_600_000n) / ONE);
  return { start, end: cut > 0 ? new Date(Math.max(start.getTime(), end.getTime() - cut)) : end };
}

/** Смены, покрывающие локальный день: своя смена и хвост смены предыдущего дня (ночная смена) */
export function spansForDay(
  cal: CalendarDef | null,
  date: string,
  timeZone: string,
  holidays: Holidays = [],
  exceptions: CalendarException[] = [],
): ShiftSpan[] {
  const spans: ShiftSpan[] = [];
  if (isWorkingDayWith(cal, date, holidays, exceptions)) spans.push(shiftSpan(cal, date, timeZone, shortReduction(holidays, date)));
  const prev = addDays(date, -1);
  if (isWorkingDayWith(cal, prev, holidays, exceptions)) {
    const s = shiftSpan(cal, prev, timeZone, shortReduction(holidays, prev));
    // хвост вчерашней смены живёт в сегодняшнем дне
    if (s.end > zonedInstant(date, 0, 0, timeZone)) spans.push(s);
  }
  return spans;
}

/** Строка часовой загрузки: сотрудник или ресурс */
export interface HourlyRow {
  id: string;
  rowType: 'member' | 'resource';
  name: string;
  /** Сколько единиц доступно одновременно: у сотрудника 1, у ресурса — его мощность */
  capacityUnits: number;
  /** График: рабочие дни и часы смены */
  calendar: CalendarDef | null;
}

/** Запись часовой загрузки: назначение заказ-наряда или работа ресурса */
export interface HourlyEntry {
  id: string;
  kind: 'assignment' | 'resource';
  title: string;
  rowType: 'member' | 'resource';
  rowId: string;
  /** Интервал работы (ISO 8601 с часовым поясом) */
  startAt: string;
  endAt: string;
  /** Плановые часы */
  hours: string;
  documentId?: string | null;
  taskId?: string | null;
  memberId?: string | null;
  resourceId?: string | null;
  /** Назначение запланировано по дням, без часов (даты задачи): показывается, но в часовую загрузку не входит */
  allDay?: boolean;
}

/** Слот часовой загрузки */
export interface HourlySlot {
  /** Начало слота (ISO 8601) */
  start: string;
  /** Конец слота (ISO 8601) */
  end: string;
  /** Занято часов в слоте */
  used: string;
  /** Доступно часов в слоте (ноль — нерабочее время) */
  capacity: string;
  /** Слот внутри смены */
  working: boolean;
  /** Перегрузка — предупреждение, не запрет */
  overloaded: boolean;
}

/** Предупреждение о перегрузке */
export interface HourlyWarning {
  code: 'member_overlap' | 'resource_overload' | 'outside_shift' | 'over_capacity';
  rowType: 'member' | 'resource';
  rowId: string;
  /** Записи, которых касается предупреждение */
  entryIds: string[];
  message: string;
}

export interface HourlyRowResult {
  rowId: string;
  rowType: 'member' | 'resource';
  name: string;
  capacityUnits: number;
  slots: HourlySlot[];
  /** Плановые часы записей за период */
  totalHours: string;
  /** Занятое время (пересечения интервалов), ч */
  bookedHours: string;
  overloaded: boolean;
}

export interface HourlyLoadResult {
  rows: HourlyRowResult[];
  entries: HourlyEntry[];
  warnings: HourlyWarning[];
  /** Пояс, в котором считаются смены */
  timeZone: string;
}

export interface HourlyLoadOptions {
  /** Пояс воркспейса: часы смены и границы дней считаются в нём */
  timeZone?: string;
  holidays?: Holidays;
  exceptionsByScope?: ExceptionsByScope;
  /** Длина слота, минут (60 — час, 30 — полчаса) */
  slotMinutes?: number;
}

const hours2 = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);
const MS_MIN = 60_000;
const MS_HOUR = 3_600_000;

/** Пересечение двух интервалов в минутах */
function overlapMinutes(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/**
 * Часовая загрузка: пересечения интервалов исполнителя и ресурсов, перегрузка и работа вне смены.
 * Перегрузка — предупреждение: план сохраняется в любом случае.
 */
export function computeHourlyLoad(rows: HourlyRow[], entries: HourlyEntry[], from: string, to: string, opts: HourlyLoadOptions = {}): HourlyLoadResult {
  const timeZone = opts.timeZone ?? 'UTC';
  const holidays = opts.holidays ?? [];
  const exceptionsByScope = opts.exceptionsByScope ?? {};
  const slotMinutes = opts.slotMinutes ?? 60;
  const fromMs = new Date(from).getTime();
  const toMs = new Date(to).getTime();
  const warnings: HourlyWarning[] = [];
  const results: HourlyRowResult[] = [];

  const dayFrom = zonedParts(new Date(fromMs), timeZone).date;
  const dayTo = zonedParts(new Date(toMs), timeZone).date;
  const days = dateRange(dayFrom, dayTo);
  const slotsPerHour = Math.max(1, Math.round(60 / slotMinutes));

  for (const row of rows) {
    const exc = exceptionsFor(exceptionsByScope, row.rowType, row.id);
    const rowEntries = entries.filter(e => e.rowType === row.rowType && e.rowId === row.id);
    // записи дневного плана (без часов) в часовую загрузку и предупреждения не входят
    const parsed = rowEntries
      .filter(e => !e.allDay)
      .map(e => ({ entry: e, start: new Date(e.startAt).getTime(), end: new Date(e.endAt).getTime() }))
      .filter(e => Number.isFinite(e.start) && Number.isFinite(e.end) && e.end > e.start && e.end > fromMs && e.start < toMs);

    // смены по дням: свои и хвосты ночных смен предыдущих дней
    const spansByDay = new Map<string, ShiftSpan[]>();
    /** Своя смена дня — по ней считаем занятость смены */
    const ownSpans = new Map<string, ShiftSpan>();
    for (const day of [addDays(dayFrom, -1), ...days]) {
      const spans = spansForDay(row.calendar, day, timeZone, holidays, exc);
      spansByDay.set(day, spans);
      if (isWorkingDayWith(row.calendar, day, holidays, exc)) ownSpans.set(day, shiftSpan(row.calendar, day, timeZone, shortReduction(holidays, day)));
    }

    const slots: HourlySlot[] = [];
    let bookedMs = 0;

    for (const day of days) {
      const spans = spansByDay.get(day) ?? [];
      for (let h = 0; h < 24; h++) {
        for (let s = 0; s < slotsPerHour; s++) {
          const slotStart = zonedInstant(day, h, s * slotMinutes, timeZone).getTime();
          const slotEnd = slotStart + slotMinutes * MS_MIN;
          if (slotEnd <= fromMs || slotStart >= toMs) continue;
          const working = spans.some(sp => sp.start.getTime() <= slotStart && slotEnd <= sp.end.getTime());
          let usedMs = 0;
          for (const e of parsed) usedMs += overlapMinutes(slotStart, slotEnd, e.start, e.end);
          const capacityHours = working ? (slotMinutes / 60) * row.capacityUnits : 0;
          const usedHours = usedMs / MS_HOUR;
          slots.push({
            start: new Date(slotStart).toISOString(),
            end: new Date(slotEnd).toISOString(),
            used: hours2(usedHours),
            capacity: hours2(capacityHours),
            working,
            overloaded: usedHours > capacityHours + 1e-9,
          });
        }
      }
    }

    // занятое время по сменам и работа вне смены
    for (const e of parsed) {
      const start = Math.max(e.start, fromMs);
      const end = Math.min(e.end, toMs);
      // интервал может переходить через полночь — покрытие считаем по сменам
      let covered = 0;
      for (const [, sp] of ownSpans) covered += overlapMinutes(start, end, sp.start.getTime(), sp.end.getTime());
      bookedMs += covered;
      if (covered < end - start) {
        warnings.push({
          code: 'outside_shift',
          rowType: row.rowType,
          rowId: row.id,
          entryIds: [e.entry.id],
          message: `${e.entry.title} is planned outside the working hours of ${row.name}`,
        });
      }
    }

    // две записи одного сотрудника в одно время; ресурс занят больше своей мощности
    for (let i = 0; i < parsed.length; i++) {
      for (let j = i + 1; j < parsed.length; j++) {
        if (overlapMinutes(parsed[i]!.start, parsed[i]!.end, parsed[j]!.start, parsed[j]!.end) <= 0) continue;
        if (row.rowType === 'member') {
          warnings.push({
            code: 'member_overlap',
            rowType: row.rowType,
            rowId: row.id,
            entryIds: [parsed[i]!.entry.id, parsed[j]!.entry.id],
            message: `${parsed[i]!.entry.title} and ${parsed[j]!.entry.title} overlap: ${row.name} is booked twice at the same time`,
          });
        }
      }
    }
    if (row.rowType === 'resource') {
      // одновременно идущих работ больше мощности ресурса: проход по началам и концам интервалов
      const points = parsed.flatMap(e => [{ at: e.start, delta: 1, e }, { at: e.end, delta: -1, e }]).sort((a, b) => a.at - b.at || a.delta - b.delta);
      const running = new Set<(typeof parsed)[number]>();
      let group: Set<(typeof parsed)[number]> | null = null;
      let peak = 0;
      const flush = () => {
        if (!group) return;
        warnings.push({
          code: 'resource_overload',
          rowType: row.rowType,
          rowId: row.id,
          entryIds: [...group].map(x => x.entry.id),
          message: `${row.name} is busy with ${peak} works at once, its capacity is ${row.capacityUnits}`,
        });
        group = null;
        peak = 0;
      };
      for (const p of points) {
        if (p.delta > 0) running.add(p.e);
        else running.delete(p.e);
        if (running.size > row.capacityUnits) {
          group ??= new Set();
          for (const x of running) group.add(x);
          peak = Math.max(peak, running.size);
        } else flush();
      }
      flush();
    }

    // плановое время больше длительности смены
    for (const [day, sp] of ownSpans) {
      const booked = parsed.reduce((sum, e) => sum + overlapMinutes(Math.max(e.start, fromMs), Math.min(e.end, toMs), sp.start.getTime(), sp.end.getTime()), 0);
      const capacityMs = (sp.end.getTime() - sp.start.getTime()) * row.capacityUnits;
      if (booked > capacityMs + MS_MIN / 2) {
        warnings.push({
          code: 'over_capacity',
          rowType: row.rowType,
          rowId: row.id,
          entryIds: parsed.filter(e => overlapMinutes(Math.max(e.start, fromMs), Math.min(e.end, toMs), sp.start.getTime(), sp.end.getTime()) > 0).map(e => e.entry.id),
          message: `${row.name} is booked for ${hours2(booked / MS_HOUR)} h on ${day}, the shift is ${hours2(capacityMs / MS_HOUR)} h`,
        });
      }
    }

    const totalHours = parsed.reduce((sum, e) => sum + Number(e.entry.hours || 0), 0);
    results.push({
      rowId: row.id,
      rowType: row.rowType,
      name: row.name,
      capacityUnits: row.capacityUnits,
      slots,
      totalHours: hours2(totalHours),
      bookedHours: hours2(bookedMs / MS_HOUR),
      overloaded: slots.some(s => s.overloaded) || warnings.some(w => w.rowId === row.id),
    });
  }

  return { rows: results, entries, warnings, timeZone };
}

/* ---------------- пакетное перепланирование (APS) и расчёт CTP ---------------- */

export interface AltWorkCenterDef {
  workCenterId: string;
  priority: number;
  efficiency: string;
}

export interface BatchScheduleUnit {
  id: string;
  stageOrder: number;
  memberId?: string | null;
  workCenterId?: string | null;
  /** Часы исполнителя и участка */
  hours: string;
  /** Дополнительные потребности (например, оборудование) */
  resourceDemands?: { rowId: string; hours: string }[];
  setupHours?: string | null;
  overlapPct?: string | null;
  /** Ручные даты: не двигаются и резервируют мощность заранее */
  manualStart?: string | null;
  manualEnd?: string | null;
  /** Альтернативные участки (для переключения при нехватке мощности) */
  altWorkCenters?: AltWorkCenterDef[];
}

export interface BatchOrderInput {
  orderId: string;
  orderNumber?: string;
  /** Приоритет заказа: меньше — важнее (1..10) */
  priority: number;
  /** Самая ранняя дата старта */
  startDate: string;
  /** Целевой срок сдачи (для проверки опоздания и backward) */
  dueDate: string | null;
  direction?: 'forward' | 'backward';
  units: BatchScheduleUnit[];
}

export interface BatchUnitResult {
  id: string;
  start: string | null;
  end: string | null;
  hours: string;
  scheduled: boolean;
  manual: boolean;
  workCenterId: string | null;
  switchedFromWorkCenterId: string | null;
}

export interface BatchOrderResult {
  orderId: string;
  orderNumber?: string;
  priority: number;
  dueDate: string | null;
  forecastStart: string | null;
  /** Реальная дата готовности (Capable-to-Promise) */
  ctpDate: string | null;
  isLate: boolean;
  lateDays: number;
  allScheduled: boolean;
  units: BatchUnitResult[];
}

export interface LateRiskItem {
  orderId: string;
  orderNumber?: string;
  dueDate: string | null;
  ctpDate: string | null;
  lateDays: number;
  reason: 'capacity' | 'unscheduled';
}

export interface BatchScheduleResult {
  orders: BatchOrderResult[];
  lateRisks: LateRiskItem[];
}

function buildDemandsForCandidate(u: BatchScheduleUnit, workCenterId: string | null, efficiency: string): { rowId: string; hours: Dec }[] {
  const baseHours = dec(u.hours);
  const setup = u.setupHours ? dec(u.setupHours) : 0n;
  const eff = dec(efficiency);
  const wcHours = eff > 0n && eff !== ONE ? roundDiv(baseHours * ONE, eff) : baseHours;
  const totalWc = add(wcHours, setup > 0n ? setup : 0n);
  const totalMember = add(baseHours, setup > 0n ? setup : 0n);
  const demands: { rowId: string; hours: Dec }[] = [];
  if (u.memberId && totalMember > 0n) demands.push({ rowId: u.memberId, hours: totalMember });
  if (workCenterId && totalWc > 0n) demands.push({ rowId: workCenterId, hours: totalWc });
  for (const r of u.resourceDemands ?? []) {
    const rh = add(dec(r.hours), setup > 0n ? setup : 0n);
    if (rh > 0n) demands.push({ rowId: r.rowId, hours: rh });
  }
  return demands;
}

/**
 * Пакетное перепланирование открытых заказов по приоритетам с жёстким ограничением конечной мощности,
 * уважением ручных дат (auto_planned = false), переключением на альтернативные участки и расчётом CTP.
 */
export function scheduleBatchFiniteCapacity(orders: BatchOrderInput[], rows: LoadRow[], opts: AutoScheduleOptions = {}): BatchScheduleResult {
  const holidays = opts.holidays ?? [];
  const exceptionsByScope = opts.exceptionsByScope ?? {};
  const busy = opts.busy ?? {};
  const maxDays = opts.maxDays ?? 180;
  const tracker = createCapacityTracker(rows, holidays, exceptionsByScope, busy);

  // 1. Сначала резервируем мощность под все ручные операции (они не двигаются)
  for (const order of orders) {
    for (const u of order.units) {
      if (!u.manualStart || !u.manualEnd) continue;
      const s = u.manualStart <= u.manualEnd ? u.manualStart : u.manualEnd;
      const e = u.manualStart <= u.manualEnd ? u.manualEnd : u.manualStart;
      const demands = buildDemandsForCandidate(u, u.workCenterId ?? null, '1');
      const span = dateRange(s, e);
      for (const d of demands) {
        const working = span.filter(day => tracker.remaining(d.rowId, day) > 0n);
        const targetDays = working.length ? working : span;
        if (!targetDays.length) continue;
        const per = roundDiv(d.hours, BigInt(targetDays.length));
        for (const day of targetDays) tracker.spend(d.rowId, day, per);
      }
    }
  }

  // 2. Сортируем заказы: меньший priority = важнее, далее по dueDate, затем по orderId
  const sortedOrders = [...orders].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const da = a.dueDate ?? '9999-12-31';
    const db = b.dueDate ?? '9999-12-31';
    if (da !== db) return da < db ? -1 : 1;
    return a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0;
  });

  const orderResults: BatchOrderResult[] = [];
  const lateRisks: LateRiskItem[] = [];

  for (const order of sortedOrders) {
    const dir = order.direction ?? 'forward';
    const orderedUnits = [...order.units].sort((a, b) => (dir === 'forward' ? a.stageOrder - b.stageOrder : b.stageOrder - a.stageOrder));
    let cursor = dir === 'backward' && order.dueDate ? order.dueDate : order.startDate;
    let forecastStart: string | null = null;
    let forecastEnd: string | null = null;
    const unitResultsById = new Map<string, BatchUnitResult>();

    for (let idx = 0; idx < orderedUnits.length; idx++) {
      const u = orderedUnits[idx];
      if (u.manualStart && u.manualEnd) {
        const s = u.manualStart <= u.manualEnd ? u.manualStart : u.manualEnd;
        const e = u.manualStart <= u.manualEnd ? u.manualEnd : u.manualStart;
        const demands = buildDemandsForCandidate(u, u.workCenterId ?? null, '1');
        const h = fmt(demands.reduce((acc, d) => add(acc, d.hours), 0n), 3);
        unitResultsById.set(u.id, {
          id: u.id,
          start: s,
          end: e,
          hours: h,
          scheduled: true,
          manual: true,
          workCenterId: u.workCenterId ?? null,
          switchedFromWorkCenterId: null,
        });
        if (!forecastStart || s < forecastStart) forecastStart = s;
        if (!forecastEnd || e > forecastEnd) forecastEnd = e;
        if (dir === 'forward') {
          const nextOverlap = idx + 1 < orderedUnits.length ? overlapDaysCount(s, e, orderedUnits[idx + 1]?.overlapPct) : 0;
          const nextCursor = nextOverlap > 0 ? addDays(e, 1 - nextOverlap) : addDays(e, 1);
          const clamped = nextCursor < s ? s : nextCursor;
          if (clamped > cursor) cursor = clamped;
        } else {
          const curOverlap = overlapDaysCount(s, e, u.overlapPct);
          const prevCursor = curOverlap > 0 ? addDays(s, curOverlap - 1) : addDays(s, -1);
          const clamped = prevCursor > e ? e : prevCursor;
          if (clamped < cursor) cursor = clamped;
        }
        continue;
      }

      const primaryWc = u.workCenterId ?? null;
      const alts = [...(u.altWorkCenters ?? [])].sort((a, b) => a.priority - b.priority);
      const candidates: { workCenterId: string | null; efficiency: string; isAlt: boolean }[] = [
        { workCenterId: primaryWc, efficiency: '1', isAlt: false },
        ...alts.filter(a => a.workCenterId !== primaryWc).map(a => ({ workCenterId: a.workCenterId, efficiency: a.efficiency, isAlt: true })),
      ];

      const step: 1 | -1 = dir === 'forward' ? 1 : -1;
      let best: { wc: string | null; isAlt: boolean; outcome: AllocationOutcome } | null = null;

      for (const cand of candidates) {
        const demands = buildDemandsForCandidate(u, cand.workCenterId, cand.efficiency);
        if (!demands.length) continue;
        const outcome = simulateUnitAllocation(tracker, demands, cursor, step, maxDays);
        if (!best) {
          best = { wc: cand.workCenterId, isAlt: cand.isAlt, outcome };
          // Если основной участок уложился и не опаздывает относительно dueDate, альтернативы не нужны
          if (outcome.scheduled && (!order.dueDate || (outcome.end && outcome.end <= order.dueDate))) break;
          continue;
        }
        // Выбираем альтернативу, если она реально лучше (успела запланироваться, когда основной нет, или заканчивается раньше при forward / начинается позже при backward)
        if (outcome.scheduled && !best.outcome.scheduled) {
          best = { wc: cand.workCenterId, isAlt: cand.isAlt, outcome };
        } else if (outcome.scheduled && best.outcome.scheduled && outcome.end && best.outcome.end) {
          if (dir === 'forward' && outcome.end < best.outcome.end) {
            best = { wc: cand.workCenterId, isAlt: cand.isAlt, outcome };
          } else if (dir === 'backward' && outcome.start && best.outcome.start && outcome.start > best.outcome.start) {
            best = { wc: cand.workCenterId, isAlt: cand.isAlt, outcome };
          }
        }
      }

      if (!best) {
        unitResultsById.set(u.id, {
          id: u.id,
          start: null,
          end: null,
          hours: '0.000',
          scheduled: false,
          manual: false,
          workCenterId: primaryWc,
          switchedFromWorkCenterId: null,
        });
        continue;
      }

      for (const al of best.outcome.allocations) tracker.spend(al.rowId, al.date, al.hours);
      const { start, end, hours, scheduled } = best.outcome;
      unitResultsById.set(u.id, {
        id: u.id,
        start,
        end,
        hours,
        scheduled,
        manual: false,
        workCenterId: best.wc,
        switchedFromWorkCenterId: best.isAlt ? primaryWc : null,
      });

      if (start && end) {
        if (!forecastStart || start < forecastStart) forecastStart = start;
        if (!forecastEnd || end > forecastEnd) forecastEnd = end;
        if (dir === 'forward') {
          const nextOverlap = idx + 1 < orderedUnits.length ? overlapDaysCount(start, end, orderedUnits[idx + 1]?.overlapPct) : 0;
          const nextCursor = nextOverlap > 0 ? addDays(end, 1 - nextOverlap) : addDays(end, 1);
          cursor = nextCursor < start ? start : nextCursor;
        } else {
          const curOverlap = overlapDaysCount(start, end, u.overlapPct);
          const prevCursor = curOverlap > 0 ? addDays(start, curOverlap - 1) : addDays(start, -1);
          cursor = prevCursor > end ? end : prevCursor;
        }
      }
    }

    const unitsOut = [...order.units].sort((a, b) => a.stageOrder - b.stageOrder).map(u => unitResultsById.get(u.id)!);
    const allScheduled = unitsOut.every(u => u.scheduled);
    const isLate = !!(order.dueDate && forecastEnd && forecastEnd > order.dueDate);
    const lateDays = isLate && order.dueDate && forecastEnd ? diffDays(order.dueDate, forecastEnd) : 0;

    orderResults.push({
      orderId: order.orderId,
      orderNumber: order.orderNumber,
      priority: order.priority,
      dueDate: order.dueDate,
      forecastStart,
      ctpDate: forecastEnd,
      isLate,
      lateDays,
      allScheduled,
      units: unitsOut,
    });

    if (!allScheduled || isLate) {
      lateRisks.push({
        orderId: order.orderId,
        orderNumber: order.orderNumber,
        dueDate: order.dueDate,
        ctpDate: forecastEnd,
        lateDays,
        reason: !allScheduled ? 'unscheduled' : 'capacity',
      });
    }
  }

  return { orders: orderResults, lateRisks };
}
