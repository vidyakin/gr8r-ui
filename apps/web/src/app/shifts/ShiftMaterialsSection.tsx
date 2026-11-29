/* Списание материалов в смене объекта: выбор товара со склада объекта, количество и примечание.
   При подтверждении смены сервер автоматически создаёт и проводит документ «Списание» (write_off). */
import * as React from 'react';
import { Link } from 'react-router';
import { Plus, Trash2 } from 'lucide-react';
import { Button, IconButton, Input, Select } from '@/components/ui';
import { fmtNumber } from '@/i18n/format';
import { useT } from '@/i18n';
import type { ShiftDocumentRef, ShiftMaterialInput, ShiftOptions } from '../objects/shifts-data';

interface Props {
  rows: ShiftMaterialInput[];
  onChange: (rows: ShiftMaterialInput[]) => void;
  products: ShiftOptions['products'];
  warehouseId: string | null;
  writeOffDocument: ShiftDocumentRef | null;
  canEdit: boolean;
}

export function ShiftMaterialsSection({ rows, onChange, products, warehouseId, writeOffDocument, canEdit }: Props) {
  const tt = useT();
  const [productId, setProductId] = React.useState('');
  const [qty, setQty] = React.useState('');
  const [note, setNote] = React.useState('');
  const byId = React.useMemo(() => new Map(products.map(p => [p.id, p])), [products]);

  const add = () => {
    if (!productId || !(Number(qty) > 0)) return;
    onChange([...rows, { productId, qty, note: note.trim() }]);
    setProductId('');
    setQty('');
    setNote('');
  };

  const remove = (idx: number) => onChange(rows.filter((_, i) => i !== idx));

  const updateQty = (idx: number, nextQty: string) => onChange(rows.map((r, i) => (i === idx ? { ...r, qty: nextQty } : r)));

  return (
    <section className="panel panel-b stack" aria-label={tt('shifts.materials.title')} style={{ gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{tt('shifts.materials.title')}</h2>
        {writeOffDocument && (
          <Link className="btn btn-sm btn-secondary" to={`/documents/${writeOffDocument.id}`}>
            {tt('shifts.field.writeOffDoc')}: {writeOffDocument.number ?? tt('shifts.status.draft')}
          </Link>
        )}
      </div>
      <p className="faint" style={{ margin: 0, fontSize: 12 }}>
        {warehouseId ? tt('shifts.materials.hint') : tt('shifts.materials.noWarehouse')}
      </p>

      {rows.length > 0 ? (
        <div className="stack" style={{ gap: 8 }}>
          {rows.map((r, i) => {
            const p = byId.get(r.productId);
            return (
              <div key={`${r.productId}-${i}`} className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                  <div style={{ fontWeight: 500 }}>{p?.name ?? r.productId}</div>
                  {p?.stockQty != null && (
                    <span className="faint" style={{ fontSize: 11 }}>
                      {tt('shifts.materials.stock', { qty: fmtNumber(Number(p.stockQty), { maximumFractionDigits: 3 }), unit: p.unitSymbol })}
                    </span>
                  )}
                </div>
                <Input
                  style={{ width: 110 }}
                  inputMode="decimal"
                  disabled={!canEdit}
                  aria-label={`${tt('shifts.materials.qty')}: ${p?.name ?? ''}`}
                  value={r.qty}
                  onChange={e => updateQty(i, e.target.value)}
                />
                <span className="faint" style={{ minWidth: 32, fontSize: 12 }}>{p?.unitSymbol ?? ''}</span>
                {canEdit && (
                  <IconButton size="sm" label={tt('shifts.materials.remove')} onClick={() => remove(i)}>
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>{tt('shifts.materials.empty')}</p>
      )}

      {canEdit && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 220px' }}>
            <Select
              value={productId}
              onValueChange={setProductId}
              aria-label={tt('shifts.materials.product')}
              options={[
                { value: '', label: tt('shifts.materials.product') },
                ...products.map(p => ({
                  value: p.id,
                  label: p.stockQty != null ? `${p.name} (${fmtNumber(Number(p.stockQty), { maximumFractionDigits: 3 })} ${p.unitSymbol})` : p.name,
                })),
              ]}
            />
          </div>
          <Input
            style={{ width: 110 }}
            inputMode="decimal"
            placeholder={tt('shifts.materials.qty')}
            aria-label={tt('shifts.materials.qty')}
            value={qty}
            onChange={e => setQty(e.target.value)}
          />
          <Input
            style={{ flex: '1 1 140px' }}
            placeholder={tt('shifts.materials.note')}
            aria-label={tt('shifts.materials.note')}
            value={note}
            onChange={e => setNote(e.target.value)}
          />
          <Button variant="secondary" disabled={!productId || !(Number(qty) > 0)} onClick={add}>
            <Plus size={14} />
            {tt('shifts.materials.add')}
          </Button>
        </div>
      )}
    </section>
  );
}
