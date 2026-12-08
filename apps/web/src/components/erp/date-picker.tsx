/* Поле выбора даты с календарём проекта — замена нативного <input type="date">.
   Внешне обычный .input: по клику открывается поповер с быстрыми датами (сегодня, завтра…),
   очисткой и календарём react-day-picker, как в карточке задачи. Значение — строка ISO (YYYY-MM-DD). */
import * as React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, IconButton, Popover, PopoverContent, PopoverTrigger } from '@/components/ui';
import { Calendar } from '@/components/shadcn/calendar';
import { cn } from '@/lib/utils';
import { getLocale, useT, weekStartsOn } from '@/i18n';
import { dOff, fmtDate, iso, parse, today } from '@/app/lib/dates';

const nextMonday = () => 7 - ((today().getDay() + 6) % 7);

export function DateInput({
  value,
  onChange,
  disabled,
  placeholder,
  invalid,
  min,
  max,
  size,
  required,
  id,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  className,
  style,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
  invalid?: boolean;
  /** Запретить даты раньше указанной */
  min?: string;
  /** Запретить даты позже указанной (включительно с ней) */
  max?: string;
  /** Размер как у Input: sm — для фильтров и строк таблиц */
  size?: 'sm' | 'md';
  /** Обязательное поле: без кнопки «Очистить» (фильтры периода, дата документа) */
  required?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const tt = useT();
  const [open, setOpen] = React.useState(false);
  const set = (v: string | null) => {
    onChange(v ?? '');
    setOpen(false);
  };
  const quick = [
    { label: tt('views.drawer.dateToday'), n: () => 0 },
    { label: tt('views.drawer.dateTomorrow'), n: () => 1 },
    { label: tt('views.drawer.dateNextWeek'), n: nextMonday },
    { label: tt('views.drawer.dateIn2Weeks'), n: () => 14 },
  ];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          className={cn('input', size === 'sm' && 'search-sm w-full', invalid && 'is-error', className)}
          // пустое поле в строке с flex не должно сжиматься до кнопки без текста — ширина под дату «18 нояб. 2026»
          style={{ minWidth: size === 'sm' ? 120 : 140, ...style }}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
        >
          {value ? fmtDate(value) : <span className="faint">{placeholder}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="!max-w-none !p-1" onClick={e => e.stopPropagation()}>
        <div className="flex max-w-[252px] flex-wrap gap-1 p-1">
          {quick.map(q => (
            <button key={q.label} type="button" className="badge" onClick={() => set(dOff(q.n()))}>
              {q.label}
            </button>
          ))}
          {value && !required && (
            <button type="button" className="badge" style={{ color: 'var(--red)' }} onClick={() => set(null)}>
              {tt('views.field.clear')}
            </button>
          )}
        </div>
        <div className="msep" />
        <Calendar
          compact
          mode="single"
          weekStartsOn={weekStartsOn()}
          selected={value ? parse(value) : undefined}
          defaultMonth={value ? parse(value) : undefined}
          disabled={min || max ? [...(min ? [{ before: parse(min) }] : []), ...(max ? [{ after: parse(max) }] : [])] : undefined}
          onSelect={d => d && set(iso(d))}
        />
      </PopoverContent>
    </Popover>
  );
}

/** Локализованная подпись месяца YYYY-MM: «Ноябрь 2026» */
function fmtMonthLabel(ym: string, locale: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const raw = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1));
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** Поле выбора месяца (YYYY-MM) — замена нативного <input type="month"> в стиле проекта */
export function MonthInput({
  value,
  onChange,
  disabled,
  placeholder,
  invalid,
  min,
  max,
  size,
  required,
  id,
  'aria-label': ariaLabel,
  'aria-describedby': ariaDescribedBy,
  className,
  style,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
  invalid?: boolean;
  min?: string;
  max?: string;
  size?: 'sm' | 'md';
  required?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const tt = useT();
  const locale = getLocale();
  const [open, setOpen] = React.useState(false);
  const nowYm = iso(today()).slice(0, 7);
  const parsedYear = Number(value?.slice(0, 4)) || today().getFullYear();
  const [year, setYear] = React.useState(parsedYear);

  React.useEffect(() => {
    if (open) setYear(Number(value?.slice(0, 4)) || today().getFullYear());
  }, [open, value]);

  const months = React.useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const raw = new Intl.DateTimeFormat(locale, { month: 'short' }).format(new Date(2026, idx, 1)).replace(/\.$/, '');
        return { num: String(idx + 1).padStart(2, '0'), label: raw.charAt(0).toUpperCase() + raw.slice(1) };
      }),
    [locale],
  );

  const pick = (ym: string) => {
    onChange(ym);
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          className={cn('input', size === 'sm' && 'search-sm w-full', invalid && 'is-error', className)}
          style={{ minWidth: size === 'sm' ? 130 : 156, textAlign: 'left', ...style }}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
        >
          {value ? fmtMonthLabel(value, locale) : <span className="faint">{placeholder}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="!max-w-none !p-2" style={{ width: 244 }} onClick={e => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <IconButton size="xs" label={String(year - 1)} onClick={() => setYear(y => y - 1)}>
            <ChevronLeft size={14} />
          </IconButton>
          <span style={{ fontWeight: 600, fontSize: 13.5 }} className="num">{year}</span>
          <IconButton size="xs" label={String(year + 1)} onClick={() => setYear(y => y + 1)}>
            <ChevronRight size={14} />
          </IconButton>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4 }}>
          {months.map(m => {
            const ym = `${year}-${m.num}`;
            const selected = value === ym;
            const outOfRange = (!!min && ym < min) || (!!max && ym > max);
            return (
              <Button
                key={m.num}
                size="sm"
                variant={selected ? 'primary' : 'ghost'}
                disabled={outOfRange}
                style={{ justifyContent: 'center', fontWeight: selected ? 600 : 400 }}
                onClick={() => pick(ym)}
              >
                {m.label}
              </Button>
            );
          })}
        </div>
        <div className="msep" style={{ margin: '8px 0 6px' }} />
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
          <button
            type="button"
            className="badge"
            disabled={(!!min && nowYm < min) || (!!max && nowYm > max)}
            onClick={() => pick(nowYm)}
          >
            {tt('views.drawer.dateToday')}
          </button>
          {value && !required && (
            <button type="button" className="badge" style={{ color: 'var(--red)' }} onClick={() => pick('')}>
              {tt('views.field.clear')}
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
