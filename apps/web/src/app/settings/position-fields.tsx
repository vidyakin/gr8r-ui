import * as React from 'react';
import type { FieldPermission } from '@erp/shared';
import { Alert, Button, Checkbox, Field, Input, Select } from '@/components/ui';
import { useT } from '@/i18n';
import { useFieldCatalog } from '../positions/data';

const entityLabels = {
  case: 'positions.fieldAccess.entities.case',
  company: 'positions.fieldAccess.entities.company',
  contact: 'positions.fieldAccess.entities.contact',
  deal: 'positions.fieldAccess.entities.deal',
  document: 'positions.fieldAccess.entities.document',
  document_line: 'positions.fieldAccess.entities.document_line',
  lead: 'positions.fieldAccess.entities.lead',
  product: 'positions.fieldAccess.entities.product',
  project: 'positions.fieldAccess.entities.project',
  task: 'positions.fieldAccess.entities.task',
} as const;

type Props = { value: FieldPermission[]; onChange: (permissions: FieldPermission[]) => void };

export function PositionFieldPermissions(props: Props) {
  const t = useT();
  const [open, setOpen] = React.useState(false);
  return (
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t('positions.fieldAccess.title')}</summary>
      {open && <FieldPermissionsMatrix {...props} />}
    </details>
  );
}

function FieldPermissionsMatrix({ value, onChange }: Props) {
  const t = useT();
  const catalog = useFieldCatalog();
  const [selected, setSelected] = React.useState('');
  const [search, setSearch] = React.useState('');
  const rules = new Map(value.map(rule => [rule.fieldKey, rule]));
  const choices = (catalog.data ?? []).map(entity => {
    const translation = entityLabels[entity.key as keyof typeof entityLabels];
    return { value: entity.key, label: translation ? t(translation) : entity.name ?? entity.key.replaceAll('_', ' ') };
  }).sort((a, b) => a.label.localeCompare(b.label));
  const entity = catalog.data?.find(entry => entry.key === selected);
  const term = search.trim().toLocaleLowerCase();
  const fields = entity?.fields.filter(field => [field.label, field.name].some(name => name?.toLocaleLowerCase().includes(term))) ?? [];
  const toggle = (fieldKey: string, right: 'canRead' | 'canWrite') => {
    const previous = rules.get(fieldKey) ?? { fieldKey, canRead: true, canWrite: true };
    const next = { ...previous, [right]: !previous[right] };
    const rest = value.filter(rule => rule.fieldKey !== fieldKey);
    onChange(next.canRead && next.canWrite ? rest : [...rest, next]);
  };

  if (catalog.isPending) return <p role="status" className="muted text-sm mt-2">{t('common.loading')}</p>;
  if (catalog.isError) return (
    <Alert tone="danger" className="mt-2">
      {t('positions.fieldAccess.loadError')}
      <Button size="sm" variant="secondary" className="ml-2" onClick={() => void catalog.refetch()}>{t('common.retry')}</Button>
    </Alert>
  );

  return (
    <div className="stack gap-3 mt-2">
      <p className="muted text-sm">{t('positions.fieldAccess.hint')}</p>
      <Field label={t('positions.fieldAccess.entity')}>
        {p => (
          <Select id={p.id} value={selected} placeholder={t('positions.fieldAccess.chooseEntity')} options={choices}
            onValueChange={key => { setSelected(key); setSearch(''); }} />
        )}
      </Field>
      {entity && (
        <>
          <Field label={t('positions.fieldAccess.search')}>
            {p => <Input {...p} value={search} onChange={event => setSearch(event.target.value)} />}
          </Field>
          {fields.length ? (
            <div className="max-h-64 overflow-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr>
                    <th scope="col" className="text-left p-2">{t('positions.fieldAccess.field')}</th>
                    <th scope="col" className="p-2">{t('positions.fieldAccess.read')}</th>
                    <th scope="col" className="p-2">{t('positions.fieldAccess.write')}</th>
                  </tr>
                </thead>
                <tbody>
                  {fields.map(field => {
                    const rule = rules.get(field.key);
                    const name = field.label ?? field.name;
                    return (
                      <tr key={field.key}>
                        <th scope="row" className="text-left font-normal p-2">{name}</th>
                        <td className="text-center p-2"><Checkbox checked={rule?.canRead ?? true} onChange={() => toggle(field.key, 'canRead')} aria-label={t('positions.fieldAccess.readField', { name })} /></td>
                        <td className="text-center p-2"><Checkbox checked={rule?.canWrite ?? true} onChange={() => toggle(field.key, 'canWrite')} aria-label={t('positions.fieldAccess.writeField', { name })} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="muted text-sm">{t('positions.fieldAccess.noFields')}</p>}
        </>
      )}
    </div>
  );
}
