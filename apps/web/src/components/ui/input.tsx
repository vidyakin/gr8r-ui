import * as React from 'react';
import { CircleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { formatDecimal, handleDecimalKeyDown, handleDecimalPaste, setInputValue } from '@/lib/numeric-step';

export interface InputProps extends Omit<React.ComponentProps<'input'>, 'size'> {
  size?: 'sm' | 'md' | 'lg';
  /** Иконка слева, например <Search size={14} /> */
  icon?: React.ReactNode;
  /** Подсказка клавиши справа, например "/" */
  kbd?: string;
  invalid?: boolean;
  /** При уходе с поля округлить до указанного числа знаков с нулями (например, 2 для сумм: 100 → 100.00) */
  decimals?: number;
}

export function Input({ className, size = 'md', icon, kbd, invalid, decimals, onKeyDown, onPaste, onBlur, ...props }: InputProps) {
  // поле количества или суммы (inputMode="decimal"): запрет нечисловых символов, замена знаков после точки,
  // стрелки вверх/вниз (шаг 1, с Shift — 10) и выравнивание по правому краю;
  // inputMode="numeric" — коды (ИНН, БИК, счёт), их не трогаем
  const numeric = props.inputMode === 'decimal';
  const input = (
    <input
      className={cn('input', size === 'lg' && 'input-lg', size === 'sm' && 'search-sm w-full', invalid && 'is-error', className)}
      aria-invalid={invalid || undefined}
      onKeyDown={e => {
        onKeyDown?.(e);
        if (numeric && !e.defaultPrevented) handleDecimalKeyDown(e);
      }}
      onPaste={e => {
        onPaste?.(e);
        if (numeric && !e.defaultPrevented) handleDecimalPaste(e);
      }}
      onBlur={e => {
        if (decimals !== undefined && !e.currentTarget.disabled && !e.currentTarget.readOnly) {
          const next = formatDecimal(e.currentTarget.value, decimals);
          if (next !== e.currentTarget.value) setInputValue(e.currentTarget, next);
        }
        onBlur?.(e);
      }}
      {...props}
    />
  );
  if (!icon && !kbd) return input;
  return (
    <span className="inwrap">
      {icon}
      {input}
      {kbd && <kbd className="kbd">{kbd}</kbd>}
    </span>
  );
}

export function Textarea({ className, invalid, ...props }: React.ComponentProps<'textarea'> & { invalid?: boolean }) {
  return <textarea className={cn('textarea', invalid && 'is-error', className)} aria-invalid={invalid || undefined} {...props} />;
}

export interface FieldProps {
  label?: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  className?: string;
  /** Поле получает id, связанный с label, hint и error */
  children: (ids: { id: string; 'aria-describedby'?: string; invalid: boolean }) => React.ReactNode;
}

/** Обёртка: подпись + поле + подсказка/ошибка, связанные через id и aria-describedby */
export function Field({ label, hint, error, className, children }: FieldProps) {
  const id = React.useId();
  const descId = hint || error ? id + '-d' : undefined;
  return (
    <div className={cn('field', className)}>
      {label && (
        <label className="label" htmlFor={id}>
          {label}
        </label>
      )}
      {children({ id, 'aria-describedby': descId, invalid: !!error })}
      {error ? (
        <span className="err" id={descId}>
          <CircleAlert size={12} />
          {error}
        </span>
      ) : (
        hint && (
          <span className="hint" id={descId}>
            {hint}
          </span>
        )
      )}
    </div>
  );
}
