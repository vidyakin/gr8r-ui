/* Поле «Объект» объектного учёта: видно при подключённом модуле «Строительство» или если значение уже задано
   (отключение модуля только прячет поле, данные не меняются). Используется в шапке документа, строке платежа и задаче. */
import { Field, Select } from '@/components/ui';
import { useT } from '@/i18n';
import { useSectionAccess } from '../positions/access';
import { useObjectOptions } from './data';
import { useObjectUnits } from './units-data';

export function useObjectFieldVisible(value: string | null | undefined): boolean {
  const access = useSectionAccess();
  return access.module('construction') || !!value;
}

export function ObjectSelect({ id, value, current, disabled, onChange, ariaLabel }: { id?: string; value: string | null; current?: { id: string; number: string; name: string } | null; disabled?: boolean; onChange: (v: string | null) => void; ariaLabel?: string }) {
  const tt = useT();
  const options = useObjectOptions();
  const items = [...(options.data ?? [])];
  if (current && !items.some(x => x.id === current.id)) items.push({ ...current, status: 'closed' } as (typeof items)[number]);
  const label = ariaLabel ?? tt('objects.field.object');
  return (
    <Select
      id={id}
      disabled={disabled}
      value={value ?? ''}
      onValueChange={v => onChange(v || null)}
      options={[{ value: '', label: tt('objects.field.none') }, ...items.map(x => ({ value: x.id, label: `${x.number} · ${x.name}` }))]}
      aria-label={label}
    />
  );
}

export function ObjectField({ value, current, disabled, onChange, className }: { value: string | null; current?: { id: string; number: string; name: string } | null; disabled: boolean; onChange: (v: string | null) => void; className?: string }) {
  const tt = useT();
  if (!useObjectFieldVisible(value)) return null;
  return (
    <Field className={className} label={tt('objects.field.object')}>
      {p => <ObjectSelect id={p.id} value={value} current={current} disabled={disabled} onChange={onChange} />}
    </Field>
  );
}

/** Поле «Квартира / помещение» для списания/перемещения на объект (модуль development, задача 1538) */
export function ObjectUnitField({
  objectId,
  value,
  current,
  disabled,
  onChange,
  className,
}: {
  objectId: string | null;
  value: string | null;
  current?: { id: string; entrance: string; floor: number; number: string } | null;
  disabled: boolean;
  onChange: (v: string | null) => void;
  className?: string;
}) {
  const tt = useT();
  const hasDev = useSectionAccess().module('development');
  const units = useObjectUnits(hasDev && objectId ? objectId : undefined);
  if (!objectId || (!hasDev && !value)) return null;
  const items = [...(units.data?.items ?? [])];
  if (current && !items.some(u => u.id === current.id)) items.push(current as (typeof items)[number]);
  const formatUnit = (u: { entrance: string; floor: number; number: string }) =>
    `${u.entrance ? `${u.entrance} · ` : ''}${u.floor} эт. · №${u.number}`;
  return (
    <Field className={className} label={tt('objects.dev.lzkUnit')}>
      {p => (
        <Select
          id={p.id}
          disabled={disabled}
          value={value ?? ''}
          onValueChange={v => onChange(v || null)}
          options={[
            { value: '', label: tt('objects.field.none') },
            ...items.map(u => ({ value: u.id, label: formatUnit(u) })),
          ]}
          aria-label={tt('objects.dev.lzkUnit')}
        />
      )}
    </Field>
  );
}
