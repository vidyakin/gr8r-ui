/* Работа техники в смене: выбор машины из Автопарка или произвольной строкой, расчёт часов по норме
   (объём × норма ч/ед.) с ручной корректировкой, ставка/стоимость (только admin/owner). */
import * as React from 'react';
import { Calculator, Plus, Trash2 } from 'lucide-react';
import { Button, IconButton, Input, Select } from '@/components/ui';
import { dec, fmt, mul } from '@erp/shared';
import { fmtAmount, fmtNumber } from '@/i18n/format';
import { useT } from '@/i18n';
import type { ShiftEquipmentInput, ShiftOptions } from '../objects/shifts-data';

interface Props {
  rows: ShiftEquipmentInput[];
  onChange: (rows: ShiftEquipmentInput[]) => void;
  vehicles: ShiftOptions['vehicles'];
  volumeItems: ShiftOptions['volumeItems'];
  shiftVolumes: Record<string, string>;
  canEdit: boolean;
  canSeeCost: boolean;
}

const calcHours = (vol: string | null | undefined, norm: string | null | undefined): string => {
  if (!vol || !norm || !(Number(vol) > 0) || !(Number(norm) > 0)) return '';
  return fmt(mul(dec(vol), dec(norm)), 2);
};

export function ShiftEquipmentSection({ rows, onChange, vehicles, volumeItems, shiftVolumes, canEdit, canSeeCost }: Props) {
  const tt = useT();
  const vehById = React.useMemo(() => new Map(vehicles.map(v => [v.id, v])), [vehicles]);
  const itemById = React.useMemo(() => new Map(volumeItems.map(i => [i.id, i])), [volumeItems]);

  const addRow = () =>
    onChange([...rows, { vehicleId: null, equipmentName: '', estimateItemId: null, volumeQty: null, hoursNorm: null, hours: '1', hourlyRate: null, note: '' }]);

  const patch = (idx: number, p: Partial<ShiftEquipmentInput>) => onChange(rows.map((r, i) => (i === idx ? { ...r, ...p } : r)));

  const remove = (idx: number) => onChange(rows.filter((_, i) => i !== idx));

  const onVehicle = (idx: number, vehicleId: string) => {
    const v = vehById.get(vehicleId);
    patch(idx, {
      vehicleId: vehicleId || null,
      equipmentName: v ? [v.name, v.plate].filter(Boolean).join(' · ') : rows[idx]?.equipmentName ?? '',
      hourlyRate: v?.hourlyRate ?? rows[idx]?.hourlyRate ?? null,
    });
  };

  const onItem = (idx: number, itemId: string) => {
    const item = itemById.get(itemId);
    const vol = itemId ? shiftVolumes[itemId] || rows[idx]?.volumeQty || '' : rows[idx]?.volumeQty || '';
    const norm = item && Number(item.equipmentHoursNorm) > 0 ? item.equipmentHoursNorm : rows[idx]?.hoursNorm || '';
    const hours = calcHours(vol, norm) || rows[idx]?.hours || '';
    patch(idx, { estimateItemId: itemId || null, volumeQty: vol || null, hoursNorm: norm || null, hours });
  };

  const onVolOrNorm = (idx: number, field: 'volumeQty' | 'hoursNorm', value: string) => {
    const cur = rows[idx]!;
    const vol = field === 'volumeQty' ? value : cur.volumeQty ?? '';
    const norm = field === 'hoursNorm' ? value : cur.hoursNorm ?? '';
    const auto = calcHours(vol, norm);
    patch(idx, { [field]: value || null, ...(auto ? { hours: auto } : {}) });
  };

  /** Автозаполнение строк техники для всех введённых объёмов смены, у которых в смете задана норма часов техники */
  const fillFromVolumes = () => {
    const existingItems = new Set(rows.map(r => r.estimateItemId).filter(Boolean));
    const additions: ShiftEquipmentInput[] = [];
    for (const [itemId, qty] of Object.entries(shiftVolumes)) {
      if (!(Number(qty) > 0) || existingItems.has(itemId)) continue;
      const item = itemById.get(itemId);
      if (!item || !(Number(item.equipmentHoursNorm) > 0)) continue;
      const hours = calcHours(qty, item.equipmentHoursNorm);
      if (!hours) continue;
      additions.push({
        vehicleId: vehicles[0]?.id ?? null,
        equipmentName: vehicles[0] ? [vehicles[0].name, vehicles[0].plate].filter(Boolean).join(' · ') : item.name,
        estimateItemId: itemId,
        volumeQty: qty,
        hoursNorm: item.equipmentHoursNorm,
        hours,
        hourlyRate: vehicles[0]?.hourlyRate ?? null,
        note: '',
      });
    }
    if (additions.length) onChange([...rows, ...additions]);
  };

  const hasNormVolumes = Object.entries(shiftVolumes).some(([id, qty]) => Number(qty) > 0 && Number(itemById.get(id)?.equipmentHoursNorm ?? 0) > 0);

  return (
    <section className="panel panel-b stack" aria-label={tt('shifts.equipment.title')} style={{ gap: 10 }}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <h2 style={{ margin: 0, fontSize: 'var(--fs-lg)' }}>{tt('shifts.equipment.title')}</h2>
        {canEdit && (
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {hasNormVolumes && (
              <Button size="sm" variant="secondary" onClick={fillFromVolumes}>
                <Calculator size={14} />
                {tt('shifts.equipment.calcFromVolumes')}
              </Button>
            )}
            <Button size="sm" variant="secondary" onClick={addRow}>
              <Plus size={14} />
              {tt('shifts.equipment.add')}
            </Button>
          </div>
        )}
      </div>
      <p className="faint" style={{ margin: 0, fontSize: 12 }}>{tt('shifts.equipment.hint')}</p>

      {rows.length > 0 ? (
        <div className="stack" style={{ gap: 10 }}>
          {rows.map((r, i) => {
            const amount = r.hours && r.hourlyRate && Number(r.hours) > 0 && Number(r.hourlyRate) >= 0 ? fmt(mul(dec(r.hours), dec(r.hourlyRate)), 2) : null;
            return (
              <div key={i} className="stack" style={{ gap: 6, paddingTop: i > 0 ? 8 : 0, borderTop: i > 0 ? '1px solid var(--border)' : undefined }}>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <div style={{ flex: '1 1 200px' }}>
                    <Select
                      disabled={!canEdit}
                      value={r.vehicleId ?? ''}
                      onValueChange={v => onVehicle(i, v)}
                      aria-label={tt('shifts.equipment.vehicle')}
                      options={[
                        { value: '', label: tt('shifts.equipment.customVehicle') },
                        ...vehicles.map(v => ({ value: v.id, label: [v.name, v.plate].filter(Boolean).join(' · ') })),
                      ]}
                    />
                  </div>
                  {!r.vehicleId && (
                    <Input
                      style={{ flex: '1 1 180px' }}
                      disabled={!canEdit}
                      placeholder={tt('shifts.equipment.name')}
                      aria-label={tt('shifts.equipment.name')}
                      value={r.equipmentName ?? ''}
                      onChange={e => patch(i, { equipmentName: e.target.value })}
                    />
                  )}
                  <div style={{ flex: '1 1 200px' }}>
                    <Select
                      disabled={!canEdit}
                      value={r.estimateItemId ?? ''}
                      onValueChange={v => onItem(i, v)}
                      aria-label={tt('shifts.equipment.item')}
                      options={[
                        { value: '', label: tt('shifts.equipment.noItem') },
                        ...volumeItems.map(it => ({ value: it.id, label: it.name })),
                      ]}
                    />
                  </div>
                  {canEdit && (
                    <IconButton size="sm" label={tt('shifts.equipment.remove')} onClick={() => remove(i)}>
                      <Trash2 size={14} />
                    </IconButton>
                  )}
                </div>
                <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <Input
                    style={{ width: 100 }}
                    inputMode="decimal"
                    disabled={!canEdit}
                    placeholder={tt('shifts.equipment.volume')}
                    aria-label={tt('shifts.equipment.volume')}
                    value={r.volumeQty ?? ''}
                    onChange={e => onVolOrNorm(i, 'volumeQty', e.target.value)}
                  />
                  <span className="faint" style={{ fontSize: 12 }}>×</span>
                  <Input
                    style={{ width: 110 }}
                    inputMode="decimal"
                    disabled={!canEdit}
                    placeholder={tt('shifts.equipment.norm')}
                    aria-label={tt('shifts.equipment.norm')}
                    value={r.hoursNorm ?? ''}
                    onChange={e => onVolOrNorm(i, 'hoursNorm', e.target.value)}
                  />
                  <span className="faint" style={{ fontSize: 12 }}>=</span>
                  <Input
                    style={{ width: 95 }}
                    inputMode="decimal"
                    disabled={!canEdit}
                    placeholder={tt('shifts.equipment.hours')}
                    aria-label={tt('shifts.equipment.hours')}
                    value={r.hours ?? ''}
                    onChange={e => patch(i, { hours: e.target.value })}
                  />
                  <span className="faint" style={{ fontSize: 12 }}>{tt('shifts.equipment.hours')}</span>
                  {canSeeCost && (
                    <>
                      <Input
                        style={{ width: 110 }}
                        inputMode="decimal"
                        disabled={!canEdit}
                        placeholder={tt('shifts.equipment.rate')}
                        aria-label={tt('shifts.equipment.rate')}
                        value={r.hourlyRate ?? ''}
                        onChange={e => patch(i, { hourlyRate: e.target.value || null })}
                      />
                      <span className="num faint" style={{ fontSize: 12 }}>
                        {amount ? fmtAmount(amount) : `${fmtNumber(Number(r.hours || 0), { maximumFractionDigits: 2 })} ч`}
                      </span>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="faint" style={{ margin: 0, fontSize: 12 }}>{tt('shifts.equipment.empty')}</p>
      )}
    </section>
  );
}
