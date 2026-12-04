/* Диалог создания и редактирования квартиры / помещения (модуль development, задача 1535). */
import * as React from 'react';
import { UNIT_KINDS, UNIT_STATUSES, type UnitKind, type UnitStatus } from '@erp/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useFinishPackages } from './templates-data';
import type { ObjectUnit, ObjectUnitInput } from './units-data';

interface Props {
  unit: ObjectUnit | null;
  onSave: (body: ObjectUnitInput) => Promise<unknown>;
  onClose: () => void;
}

const initForm = (u: ObjectUnit | null): ObjectUnitInput => ({
  entrance: u?.entrance ?? '',
  floor: u?.floor ?? 1,
  number: u?.number ?? '',
  unitKind: u?.unitKind ?? 'apartment',
  layoutCode: u?.layoutCode ?? '',
  finishPackageId: u?.finishPackageId ?? null,
  totalArea: u?.totalArea ?? '0',
  floorArea: u?.floorArea ?? '0',
  wallArea: u?.wallArea ?? '0',
  ceilingArea: u?.ceilingArea ?? '0',
  wetZoneArea: u?.wetZoneArea ?? '0',
  roomsCount: u?.roomsCount ?? 1,
  status: u?.status ?? 'pending',
  note: u?.note ?? '',
});

export function UnitDialog({ unit, onSave, onClose }: Props) {
  const tt = useT();
  const packages = useFinishPackages();
  const [form, setForm] = React.useState<ObjectUnitInput>(() => initForm(unit));
  const [busy, setBusy] = React.useState(false);

  const set = <K extends keyof ObjectUnitInput>(k: K, v: ObjectUnitInput[K]) => setForm(f => ({ ...f, [k]: v }));

  const submit = async () => {
    if (!form.number.trim()) {
      toast.error(tt('objects.dev.unitNumber'));
      return;
    }
    setBusy(true);
    try {
      await onSave({ ...form, number: form.number.trim() });
      toast.success(tt('objects.common.saved'));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent
        title={unit ? tt('objects.dev.unitEdit') : tt('objects.dev.unitNew')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{tt('common.cancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>{tt('objects.common.save')}</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
          <Field label={tt('objects.dev.unitNumber')}>
            {p => <Input {...p} value={form.number} onChange={e => set('number', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitEntrance')}>
            {p => <Input {...p} value={form.entrance ?? ''} onChange={e => set('entrance', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitFloor')}>
            {p => <Input {...p} type="number" value={String(form.floor ?? 1)} onChange={e => set('floor', Number(e.target.value) || 0)} />}
          </Field>
          <Field label={tt('objects.dev.unitKind')}>
            {p => (
              <Select
                {...p}
                value={form.unitKind ?? 'apartment'}
                onValueChange={v => set('unitKind', v as UnitKind)}
                options={UNIT_KINDS.map(k => ({ value: k, label: tt(`objects.dev.unitKindLabel.${k}`) }))}
              />
            )}
          </Field>
          <Field label={tt('objects.dev.unitLayout')}>
            {p => <Input {...p} value={form.layoutCode ?? ''} onChange={e => set('layoutCode', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitRooms')}>
            {p => <Input {...p} type="number" min={0} value={String(form.roomsCount ?? 1)} onChange={e => set('roomsCount', Math.max(0, Number(e.target.value) || 0))} />}
          </Field>
          <Field label={tt('objects.dev.unitTotalArea')}>
            {p => <Input {...p} inputMode="decimal" value={form.totalArea ?? '0'} onChange={e => set('totalArea', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitFloorArea')}>
            {p => <Input {...p} inputMode="decimal" value={form.floorArea ?? '0'} onChange={e => set('floorArea', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitWallArea')}>
            {p => <Input {...p} inputMode="decimal" value={form.wallArea ?? '0'} onChange={e => set('wallArea', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitCeilingArea')}>
            {p => <Input {...p} inputMode="decimal" value={form.ceilingArea ?? '0'} onChange={e => set('ceilingArea', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitWetArea')}>
            {p => <Input {...p} inputMode="decimal" value={form.wetZoneArea ?? '0'} onChange={e => set('wetZoneArea', e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.unitStatus')}>
            {p => (
              <Select
                {...p}
                value={form.status ?? 'pending'}
                onValueChange={v => set('status', v as UnitStatus)}
                options={UNIT_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.unitStatusLabel.${s}`) }))}
              />
            )}
          </Field>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label={tt('objects.dev.unitPackage')}>
              {p => (
                <Select
                  {...p}
                  value={form.finishPackageId ?? ''}
                  onValueChange={v => set('finishPackageId', v || null)}
                  options={[{ value: '', label: tt('objects.field.none') }, ...(packages.data ?? []).map(x => ({ value: x.id, label: `${x.code} · ${x.name}` }))]}
                />
              )}
            </Field>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label={tt('objects.field.note')}>
              {p => <Input {...p} value={form.note ?? ''} onChange={e => set('note', e.target.value)} />}
            </Field>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
