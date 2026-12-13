import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import { Button, Input, toast } from '@/components/ui';
import { DrawerSection } from '@/components/erp/entity-drawer';
import { NumberField } from '@/components/erp/number-field';
import { t } from '@/i18n';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { useProducts } from './data';

interface ProductSubstituteRow {
  id: string;
  productId: string;
  substituteProductId: string;
  substituteName: string;
  substituteSku: string;
  substituteUnitCode: string;
  ratio: string;
  priority: number;
  note: string;
}

export function ProductSubstitutesSection({ productId, canWrite, bare = false }: { productId: string; canWrite: boolean; bare?: boolean }) {
  const ws = useWsId();
  const qc = useQueryClient();
  const key = ['ws', ws, 'catalog', 'product-substitutes', productId] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () => call<{ items: ProductSubstituteRow[] }>(ws, 'GET', `/products/${productId}/substitutes`),
    enabled: !!ws && !!productId,
  });
  const goods = useProducts({ kind: 'goods' });
  const [subId, setSubId] = React.useState('');
  const [ratio, setRatio] = React.useState('1');
  const [priority, setPriority] = React.useState('1');
  const [note, setNote] = React.useState('');

  const add = useMutation({
    mutationFn: () => call<ProductSubstituteRow>(ws, 'POST', `/products/${productId}/substitutes`, { substituteProductId: subId, ratio: ratio || '1', priority: Number(priority) || 1, note }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      setSubId('');
      setRatio('1');
      setPriority('1');
      setNote('');
    },
    onError: e => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => call(ws, 'DELETE', `/products/${productId}/substitutes/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: e => toast.error(errorMessage(e)),
  });

  const items = q.data?.items ?? [];
  const used = new Set(items.map(i => i.substituteProductId));
  const options = (goods.data ?? []).filter(g => g.id !== productId && !used.has(g.id));

  const body = (
    <>
      {!items.length ? (
        <p className="muted" style={{ margin: '0 0 8px' }}>{t('catalog.substitutes.empty')}</p>
      ) : (
        <ul className="col" style={{ gap: 6, margin: '0 0 10px', padding: 0, listStyle: 'none' }}>
          {items.map(s => (
            <li key={s.id} className="row" style={{ justifyContent: 'space-between', gap: 8 }}>
              <span className="trunc">
                <strong>#{s.priority}</strong> {s.substituteName}
                <span className="muted"> × {Number(s.ratio)}</span>
                {s.note ? <span className="faint"> — {s.note}</span> : null}
              </span>
              {canWrite && (
                <button type="button" className="ibtn ibtn-xs" aria-label={t('common.delete')} onClick={() => remove.mutate(s.id)} disabled={remove.isPending}>
                  <Trash2 size={13} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {canWrite && (
        <div className="col" style={{ gap: 6 }}>
          <div className="row" style={{ gap: 6 }}>
            <select className="select" style={{ flex: 1 }} aria-label={t('catalog.substitutes.product')} value={subId} onChange={e => setSubId(e.target.value)}>
              <option value="">{t('catalog.substitutes.choose')}</option>
              {options.map(o => (
                <option key={o.id} value={o.id}>{o.name}{o.sku ? ` (${o.sku})` : ''}</option>
              ))}
            </select>
            <NumberField aria-label={t('catalog.substitutes.ratio')} decimal min={0.000001} value={ratio} onChange={v => setRatio(String(v))} style={{ width: 80 }} />
            <NumberField aria-label={t('catalog.substitutes.priority')} min={1} value={priority} onChange={v => setPriority(String(Math.max(1, Math.round(Number(v) || 1))))} style={{ width: 64 }} />
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Input aria-label={t('catalog.substitutes.note')} placeholder={t('catalog.substitutes.note')} value={note} onChange={e => setNote(e.target.value)} style={{ flex: 1 }} />
            <Button size="sm" variant="secondary" disabled={!subId || add.isPending} onClick={() => add.mutate()}>
              <Plus size={14} />
              {t('catalog.substitutes.add')}
            </Button>
          </div>
        </div>
      )}
    </>
  );

  if (bare) return body;
  return (
    <DrawerSection title={t('catalog.substitutes.title')} count={items.length || undefined}>
      {body}
    </DrawerSection>
  );
}
