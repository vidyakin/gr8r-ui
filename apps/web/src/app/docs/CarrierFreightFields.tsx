/* Габариты, страховка и грузовые параметры сборного груза для расчёта и оформления в ТК (задача 1225). */
import { Field, Input, Switch } from '@/components/ui';
import { useT } from '@/i18n';

export interface CarrierCargoState {
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  declaredValue: string;
  volumeM3: string;
  places: string;
  pallets: string;
  oversized: boolean;
  rigidPackaging: boolean;
}

export const emptyCarrierCargo = (): CarrierCargoState => ({
  lengthCm: '',
  widthCm: '',
  heightCm: '',
  declaredValue: '',
  volumeM3: '',
  places: '1',
  pallets: '',
  oversized: false,
  rigidPackaging: false,
});

export function buildCarrierCargoPayload(c: CarrierCargoState, supportsFreight: boolean) {
  const numPos = (v: string) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  };
  const intPos = (v: string) => {
    const n = Number(v);
    return Number.isInteger(n) && n >= 1 ? n : undefined;
  };
  return {
    ...(numPos(c.lengthCm) !== undefined ? { lengthCm: numPos(c.lengthCm) } : {}),
    ...(numPos(c.widthCm) !== undefined ? { widthCm: numPos(c.widthCm) } : {}),
    ...(numPos(c.heightCm) !== undefined ? { heightCm: numPos(c.heightCm) } : {}),
    ...(c.declaredValue.trim() ? { declaredValue: c.declaredValue.trim() } : {}),
    ...(supportsFreight
      ? {
          ...(c.volumeM3.trim() ? { volumeM3: c.volumeM3.trim() } : {}),
          ...(intPos(c.places) !== undefined ? { places: intPos(c.places) } : {}),
          ...(Number(c.pallets) >= 0 && c.pallets.trim() !== '' ? { pallets: Math.floor(Number(c.pallets)) } : {}),
          oversized: c.oversized,
          rigidPackaging: c.rigidPackaging,
        }
      : {}),
  };
}

export function CarrierFreightFields({
  value,
  onChange,
  supportsFreight,
}: {
  value: CarrierCargoState;
  onChange: (next: CarrierCargoState) => void;
  supportsFreight: boolean;
}) {
  const t = useT();
  const set = (patch: Partial<CarrierCargoState>) => onChange({ ...value, ...patch });

  return (
    <div className="stack" style={{ gap: 8 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 }}>
        <Field label={t('delivery.carrier.lengthCm')}>{p => <Input {...p} inputMode="decimal" value={value.lengthCm} onChange={e => set({ lengthCm: e.target.value })} />}</Field>
        <Field label={t('delivery.carrier.widthCm')}>{p => <Input {...p} inputMode="decimal" value={value.widthCm} onChange={e => set({ widthCm: e.target.value })} />}</Field>
        <Field label={t('delivery.carrier.heightCm')}>{p => <Input {...p} inputMode="decimal" value={value.heightCm} onChange={e => set({ heightCm: e.target.value })} />}</Field>
        <Field label={t('delivery.carrier.declaredValue')}>{p => <Input {...p} inputMode="decimal" value={value.declaredValue} onChange={e => set({ declaredValue: e.target.value })} />}</Field>
        {supportsFreight && (
          <>
            <Field label={t('delivery.carrier.volumeM3')}>{p => <Input {...p} inputMode="decimal" value={value.volumeM3} onChange={e => set({ volumeM3: e.target.value })} />}</Field>
            <Field label={t('delivery.carrier.places')}>{p => <Input {...p} inputMode="numeric" value={value.places} onChange={e => set({ places: e.target.value })} />}</Field>
            <Field label={t('delivery.carrier.pallets')}>{p => <Input {...p} inputMode="numeric" value={value.pallets} onChange={e => set({ pallets: e.target.value })} />}</Field>
          </>
        )}
      </div>
      {supportsFreight && (
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <label className="row" style={{ gap: 6, fontSize: 12 }}>
            <Switch checked={value.oversized} aria-label={t('delivery.carrier.oversized')} onChange={e => set({ oversized: e.target.checked })} />
            {t('delivery.carrier.oversized')}
          </label>
          <label className="row" style={{ gap: 6, fontSize: 12 }}>
            <Switch checked={value.rigidPackaging} aria-label={t('delivery.carrier.rigidPackaging')} onChange={e => set({ rigidPackaging: e.target.checked })} />
            {t('delivery.carrier.rigidPackaging')}
          </label>
        </div>
      )}
    </div>
  );
}
