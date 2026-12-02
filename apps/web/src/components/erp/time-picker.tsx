/* Поле выбора времени (HH:MM) — замена нативного <input type="time">.
   В поповере сетка часов 00–23 (6×4) и строка минут с шагом 10 (:00–:50). */
import * as React from 'react';
import { Clock } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useT } from '@/i18n';

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = ['00', '10', '20', '30', '40', '50'] as const;

/** Разбор строки HH:MM (или HH:MM:SS) в пару строк [часы, минуты] */
function parseTime(v: string): [string | null, string | null] {
  const m = /^(\d{2}):(\d{2})/.exec(v.trim());
  return m ? [m[1]!, m[2]!] : [null, null];
}

export function TimePicker({
  value,
  onChange,
  disabled,
  placeholder,
  invalid,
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
  size?: 'sm' | 'md';
  required?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const tt = useT();
  const [open, setOpen] = React.useState(false);
  const [hh, mm] = parseTime(value);

  const pickHour = (h: string) => {
    onChange(`${h}:${mm ?? '00'}`);
  };

  const pickMinute = (m: string) => {
    onChange(`${hh ?? '00'}:${m}`);
    if (hh !== null) setOpen(false);
  };

  const clear = () => {
    onChange('');
    setOpen(false);
  };

  const cellStyle = (active: boolean): React.CSSProperties => ({
    height: 28,
    borderRadius: 6,
    border: 0,
    cursor: 'pointer',
    fontSize: 12,
    fontWeight: active ? 600 : 400,
    fontVariantNumeric: 'tabular-nums',
    background: active ? 'var(--accent)' : 'transparent',
    color: active ? 'var(--on-accent)' : 'var(--text)',
    transition: 'background 120ms',
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          id={id}
          disabled={disabled}
          className={cn('input', size === 'sm' && 'search-sm w-full', invalid && 'is-error', className)}
          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, minWidth: 92, ...style }}
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
        >
          <span className="num">{hh && mm ? `${hh}:${mm}` : <span className="faint">{placeholder ?? '--:--'}</span>}</span>
          <Clock size={13} style={{ color: 'var(--text-3)', flexShrink: 0 }} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="!max-w-none !p-2" onClick={e => e.stopPropagation()}>
        <div style={{ width: 222, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 3 }}>
            {HOURS.map(h => {
              const active = hh === h;
              return (
                <button
                  key={h}
                  type="button"
                  className={active ? undefined : 'hover:bg-[var(--bg-subtle)]'}
                  style={cellStyle(active)}
                  onClick={() => pickHour(h)}
                >
                  {h}
                </button>
              );
            })}
          </div>
          <div className="msep" style={{ margin: 0 }} />
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 3 }}>
            {MINUTES.map(m => {
              const active = mm === m;
              return (
                <button
                  key={m}
                  type="button"
                  className={active ? undefined : 'hover:bg-[var(--bg-subtle)]'}
                  style={cellStyle(active)}
                  onClick={() => pickMinute(m)}
                >
                  :{m}
                </button>
              );
            })}
          </div>
          {value && !required && (
            <>
              <div className="msep" style={{ margin: 0 }} />
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="button" className="badge" style={{ color: 'var(--red)', cursor: 'pointer' }} onClick={clear}>
                  {tt('views.field.clear')}
                </button>
              </div>
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
