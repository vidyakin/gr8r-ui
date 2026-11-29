import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useMemo } from 'react';
import { Button } from '@/components/ui';
import { useT } from '@/i18n';
import { useCategories } from '../catalog/data';
import { searchCompanies } from '../docs/data';
import { Combo } from '../docs/pickers';
import { call, useRefTitle, useWsId } from '../meta/data';

type Source = 'warehouses' | 'product_categories' | 'companies';
type Option = { id: string; name: string };

function Selection({ id, source, name, disabled, onRemove }: { id: string; source: Source; name?: string; disabled?: boolean; onRemove: () => void }) {
  const t = useT();
  const ws = useWsId();
  const companyTitle = useRefTitle('company', source === 'companies' ? id : undefined);
  const warehouse = useQuery({
    queryKey: ['ws', ws, 'stock-report', 'warehouse', id],
    queryFn: () => call<Option>(ws, 'GET', `/warehouses/${id}`),
    enabled: source === 'warehouses',
    retry: false,
  });
  const title = name || companyTitle || warehouse.data?.name || id;
  return (
    <Button type="button" size="sm" disabled={disabled} aria-label={t('automations.stockReport.remove', { name: title })} onClick={onRemove}>
      <span className="trunc">{title}</span>
      <X size={12} />
    </Button>
  );
}

export function StockReportPicker({ id, label, source, ids, onChange, disabled, invalid }: {
  id: string;
  label: string;
  source: Source;
  ids: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
  invalid?: boolean;
}) {
  const t = useT();
  const ws = useWsId();
  const categories = useCategories(source === 'product_categories').data;
  const paths = useMemo(() => {
    const names = new Map(categories?.map(c => [c.id, c.name]));
    return new Map(categories?.map(c => [c.id, c.path.split('/').map(id => names.get(id)).filter(Boolean).join(' / ') || c.name]));
  }, [categories]);
  const search = async (q: string): Promise<Option[]> => {
    if (source === 'companies') return (await searchCompanies(ws, q, 20)).filter(c => !ids.includes(c.id));
    if (source === 'warehouses') {
      const params = new URLSearchParams({ q, limit: '20' });
      return (await call<{ items: Option[] }>(ws, 'GET', `/warehouses?${params}`)).items.filter(w => !ids.includes(w.id));
    }
    const term = q.toLowerCase();
    return [...paths]
      .filter(([category, name]) => !ids.includes(category) && name.toLowerCase().includes(term))
      .slice(0, 20)
      .map(([id, name]) => ({ id, name }));
  };
  return (
    <div className="col gap-2">
      <Combo<Option>
        id={id}
        aria-label={label}
        value=""
        placeholder={t('automations.stockReport.search')}
        disabled={disabled}
        invalid={invalid}
        search={search}
        itemKey={item => item.id}
        renderItem={item => item.name}
        onPick={item => onChange([...new Set([...ids, item.id])])}
      />
      {ids.length > 0 && (
        <div className="row wrap gap-1">
          {ids.map(selected => (
            <Selection
              key={selected}
              id={selected}
              source={source}
              name={paths.get(selected)}
              disabled={disabled}
              onRemove={() => onChange(ids.filter(v => v !== selected))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
