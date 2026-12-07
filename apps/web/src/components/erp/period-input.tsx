/* Период «с … по …» одной строкой: две DateInput с взаимными ограничениями min/max
   и опциональным выпадающим меню быстрых пресетов (текущий/прошлый месяц, квартал, год). */
import { CalendarRange } from 'lucide-react';
import { Button, Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui';
import { useT } from '@/i18n';
import { DateInput } from './date-picker';

const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

const lastDay = (y: number, m: number) => new Date(y, m + 1, 0).getDate();

function presetRanges(now = new Date()): { id: string; label: string; from: string; to: string }[] {
  const y = now.getFullYear();
  const m = now.getMonth();
  const prevM = m === 0 ? 11 : m - 1;
  const prevMY = m === 0 ? y - 1 : y;
  const qStart = Math.floor(m / 3) * 3;
  const prevQStart = qStart === 0 ? 9 : qStart - 3;
  const prevQY = qStart === 0 ? y - 1 : y;

  return [
    { id: 'this_month', label: 'Текущий месяц', from: iso(y, m, 1), to: iso(y, m, lastDay(y, m)) },
    { id: 'prev_month', label: 'Прошлый месяц', from: iso(prevMY, prevM, 1), to: iso(prevMY, prevM, lastDay(prevMY, prevM)) },
    { id: 'this_quarter', label: 'Текущий квартал', from: iso(y, qStart, 1), to: iso(y, qStart + 2, lastDay(y, qStart + 2)) },
    { id: 'prev_quarter', label: 'Прошлый квартал', from: iso(prevQY, prevQStart, 1), to: iso(prevQY, prevQStart + 2, lastDay(prevQY, prevQStart + 2)) },
    { id: 'this_year', label: 'Текущий год', from: iso(y, 0, 1), to: iso(y, 11, 31) },
    { id: 'prev_year', label: 'Прошлый год', from: iso(y - 1, 0, 1), to: iso(y - 1, 11, 31) },
  ];
}

export function PeriodInput({
  from,
  to,
  onChange,
  size,
  presets,
  'aria-label': ariaLabel,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  size?: 'sm' | 'md';
  /** Показать кнопку быстрого выбора периода (месяц, квартал, год) */
  presets?: boolean;
  'aria-label'?: string;
}) {
  const t = useT();
  return (
    <div className="row" role="group" aria-label={ariaLabel} style={{ gap: 6, alignItems: 'center', flexWrap: 'nowrap', fontSize: 13 }}>
      <span className="faint">{t('common.period.from')}</span>
      <DateInput size={size} aria-label={t('common.period.fromLabel')} value={from} max={to} onChange={v => v && onChange(v, to)} required style={{ width: 150 }} />
      <span className="faint">{t('common.period.to')}</span>
      <DateInput size={size} aria-label={t('common.period.toLabel')} value={to} min={from} onChange={v => v && onChange(from, v)} required style={{ width: 150 }} />
      {presets && (
        <Menu>
          <MenuTrigger asChild>
            <Button size={size === 'sm' ? 'sm' : 'md'} variant="secondary" title="Быстрый выбор периода">
              <CalendarRange size={14} /> Период
            </Button>
          </MenuTrigger>
          <MenuContent align="end">
            {presetRanges().map(p => (
              <MenuItem key={p.id} onSelect={() => onChange(p.from, p.to)}>
                {p.label}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
    </div>
  );
}
