/* Диалоги создания/правки зон, стеллажей, генерации ячеек и редактирования ячеек WMS. */
import * as React from 'react';
import {
  WMS_BIN_TYPES,
  WMS_ZONE_KINDS,
  generateBinsBody,
  warehouseBinCreate,
  warehouseBinUpdate,
  wmsRackCreate,
  wmsRackUpdate,
  wmsZoneCreate,
  wmsZoneUpdate,
  type WmsBinType,
  type WmsZoneKind,
} from '@erp/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, toast, type Tone } from '@/components/ui';
import { useT } from '@/i18n';
import { useDocsApi, type WarehouseBin } from '../docs/data';
import { useWmsApi, type WmsRack, type WmsZone } from './wms-data';

export const ZONE_TONE: Record<WmsZoneKind, Tone> = {
  receiving: 'accent',
  storage: 'neutral',
  picking: 'green',
  shipping: 'violet',
  quarantine: 'red',
  cold: 'accent',
  bulk: 'amber',
};

export function ZoneDialog({ warehouseId, zone, onClose }: { warehouseId: string; zone?: WmsZone; onClose: () => void }) {
  const t = useT();
  const api = useWmsApi();
  const formId = React.useId();
  const [form, setForm] = React.useState({
    code: zone?.code ?? '',
    name: zone?.name ?? '',
    kind: (zone?.kind ?? 'storage') as WmsZoneKind,
    priority: String(zone?.priority ?? 100),
    active: zone?.active ?? true,
  });
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    if (busy) return;
    const payload = { ...form, warehouseId, priority: Number(form.priority) || 100 };
    const parsed = (zone ? wmsZoneUpdate : wmsZoneCreate).safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api(zone ? 'PATCH' : 'POST', zone ? `/wms/zones/${zone.id}` : '/wms/zones', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={zone ? t('wms.structure.editZone') : t('wms.structure.addZone')}
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.save')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.code')}>
              {p => <Input {...p} autoFocus required maxLength={64} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.kind')}>
              {p => (
                <Select
                  {...p}
                  value={form.kind}
                  onValueChange={v => setForm({ ...form, kind: v as WmsZoneKind })}
                  options={WMS_ZONE_KINDS.map(k => ({ value: k, label: t(`wms.zoneKinds.${k}`) }))}
                />
              )}
            </Field>
          </div>
          <Field label={t('wms.structure.fields.name')}>
            {p => <Input {...p} required maxLength={200} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.priority')}>
              {p => <Input {...p} type="number" min={0} max={10000} value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })} />}
            </Field>
            <div className="flex items-end pb-1">
              <label className="row gap-2 cursor-pointer">
                <Checkbox checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} />
                <span>{t('wms.structure.fields.active')}</span>
              </label>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function RackDialog({ warehouseId, rack, zones, onClose }: { warehouseId: string; rack?: WmsRack; zones: WmsZone[]; onClose: () => void }) {
  const t = useT();
  const api = useWmsApi();
  const formId = React.useId();
  const [form, setForm] = React.useState({
    code: rack?.code ?? '',
    name: rack?.name ?? '',
    zoneId: rack?.zoneId ?? null as string | null,
    aisle: rack?.aisle ?? '',
    levels: String(rack?.levels ?? 3),
    cellsPerLevel: String(rack?.cellsPerLevel ?? 4),
    sortOrder: String(rack?.sortOrder ?? 0),
    active: rack?.active ?? true,
  });
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    if (busy) return;
    const payload = {
      ...form,
      warehouseId,
      levels: Number(form.levels) || 1,
      cellsPerLevel: Number(form.cellsPerLevel) || 1,
      sortOrder: Number(form.sortOrder) || 0,
    };
    const parsed = (rack ? wmsRackUpdate : wmsRackCreate).safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api(rack ? 'PATCH' : 'POST', rack ? `/wms/racks/${rack.id}` : '/wms/racks', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={rack ? t('wms.structure.editRack') : t('wms.structure.addRack')}
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.save')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.code')}>
              {p => <Input {...p} autoFocus required maxLength={64} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.zone')}>
              {p => (
                <Select
                  {...p}
                  value={form.zoneId ?? 'none'}
                  onValueChange={v => setForm({ ...form, zoneId: v === 'none' ? null : v })}
                  options={[{ value: 'none', label: '—' }, ...zones.map(z => ({ value: z.id, label: `${z.code} · ${z.name}` }))]}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.name')}>
              {p => <Input {...p} maxLength={200} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.aisle')}>
              {p => <Input {...p} maxLength={64} value={form.aisle} onChange={e => setForm({ ...form, aisle: e.target.value })} />}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.structure.fields.levels')}>
              {p => <Input {...p} type="number" min={1} max={50} value={form.levels} onChange={e => setForm({ ...form, levels: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.cellsPerLevel')}>
              {p => <Input {...p} type="number" min={1} max={200} value={form.cellsPerLevel} onChange={e => setForm({ ...form, cellsPerLevel: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.sortOrder')}>
              {p => <Input {...p} type="number" min={0} max={100000} value={form.sortOrder} onChange={e => setForm({ ...form, sortOrder: e.target.value })} />}
            </Field>
          </div>
          <label className="row gap-2 cursor-pointer">
            <Checkbox checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} />
            <span>{t('wms.structure.fields.active')}</span>
          </label>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function GenerateBinsDialog({ rack, onClose }: { rack: WmsRack; onClose: () => void }) {
  const t = useT();
  const api = useWmsApi();
  const formId = React.useId();
  const [form, setForm] = React.useState({
    levels: String(rack.levels),
    cellsPerLevel: String(rack.cellsPerLevel),
    prefix: rack.code,
    binType: 'cell' as WmsBinType,
    maxWeightKg: '',
  });
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    if (busy) return;
    const parsed = generateBinsBody.safeParse({
      rackId: rack.id,
      levels: Number(form.levels) || 1,
      cellsPerLevel: Number(form.cellsPerLevel) || 1,
      prefix: form.prefix.trim() || undefined,
      binType: form.binType,
      maxWeightKg: form.maxWeightKg.trim() ? form.maxWeightKg.trim() : null,
    });
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api<{ created: number; skipped: number }>('POST', `/wms/racks/${rack.id}/generate-bins`, parsed.data);
    setBusy(false);
    if (res) {
      toast.success(t('wms.structure.generatedToast', { created: res.created, skipped: res.skipped }));
      onClose();
    }
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={t('wms.structure.generateTitle', { code: rack.code })}
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('wms.structure.generateBins')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.prefix')}>
              {p => <Input {...p} maxLength={32} value={form.prefix} onChange={e => setForm({ ...form, prefix: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.binType')}>
              {p => (
                <Select
                  {...p}
                  value={form.binType}
                  onValueChange={v => setForm({ ...form, binType: v as WmsBinType })}
                  options={WMS_BIN_TYPES.map(k => ({ value: k, label: t(`wms.binTypes.${k}`) }))}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.structure.fields.levels')}>
              {p => <Input {...p} type="number" min={1} max={50} value={form.levels} onChange={e => setForm({ ...form, levels: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.cellsPerLevel')}>
              {p => <Input {...p} type="number" min={1} max={200} value={form.cellsPerLevel} onChange={e => setForm({ ...form, cellsPerLevel: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.maxWeightKg')}>
              {p => <Input {...p} placeholder="—" value={form.maxWeightKg} onChange={e => setForm({ ...form, maxWeightKg: e.target.value })} />}
            </Field>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WmsBinDialog({
  warehouseId, bin, zones, racks, onClose,
}: { warehouseId: string; bin?: WarehouseBin; zones: WmsZone[]; racks: WmsRack[]; onClose: () => void }) {
  const t = useT();
  const docsApi = useDocsApi();
  const formId = React.useId();
  const [form, setForm] = React.useState({
    code: bin?.code ?? '',
    name: bin?.name ?? '',
    zoneId: bin?.zoneId ?? null as string | null,
    rackId: bin?.rackId ?? null as string | null,
    binType: (bin?.binType ?? 'shelf') as WmsBinType,
    sortOrder: String(bin?.sortOrder ?? 0),
    maxWeightKg: bin?.maxWeightKg ?? '',
    maxVolumeM3: bin?.maxVolumeM3 ?? '',
  });
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    if (busy) return;
    const z = zones.find(item => item.id === form.zoneId);
    const r = racks.find(item => item.id === form.rackId);
    const payload = {
      code: form.code,
      name: form.name,
      zone: z?.code ?? bin?.zone ?? '',
      rack: r?.code ?? bin?.rack ?? '',
      shelf: bin?.shelf ?? '',
      cell: bin?.cell ?? '',
      zoneId: form.zoneId,
      rackId: form.rackId,
      binType: form.binType,
      sortOrder: Number(form.sortOrder) || 0,
      maxWeightKg: form.maxWeightKg.trim() ? form.maxWeightKg.trim() : null,
      maxVolumeM3: form.maxVolumeM3.trim() ? form.maxVolumeM3.trim() : null,
    };
    const parsed = (bin ? warehouseBinUpdate : warehouseBinCreate).safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const base = `/warehouses/${warehouseId}/bins`;
    const res = await docsApi(bin ? 'PATCH' : 'POST', bin ? `${base}/${bin.id}` : base, parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={bin ? t('settings.warehouses.bins.edit', { code: bin.code }) : t('settings.warehouses.bins.add')}
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.save')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.code')}>
              {p => <Input {...p} autoFocus required maxLength={64} value={form.code} onChange={e => setForm({ ...form, code: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.binType')}>
              {p => (
                <Select
                  {...p}
                  value={form.binType}
                  onValueChange={v => setForm({ ...form, binType: v as WmsBinType })}
                  options={WMS_BIN_TYPES.map(k => ({ value: k, label: t(`wms.binTypes.${k}`) }))}
                />
              )}
            </Field>
          </div>
          <Field label={t('wms.structure.fields.name')}>
            {p => <Input {...p} maxLength={100} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.structure.fields.zone')}>
              {p => (
                <Select
                  {...p}
                  value={form.zoneId ?? 'none'}
                  onValueChange={v => setForm({ ...form, zoneId: v === 'none' ? null : v })}
                  options={[{ value: 'none', label: '—' }, ...zones.map(z => ({ value: z.id, label: `${z.code} · ${z.name}` }))]}
                />
              )}
            </Field>
            <Field label={t('wms.structure.fields.rack')}>
              {p => (
                <Select
                  {...p}
                  value={form.rackId ?? 'none'}
                  onValueChange={v => setForm({ ...form, rackId: v === 'none' ? null : v })}
                  options={[{ value: 'none', label: '—' }, ...racks.map(r => ({ value: r.id, label: r.code }))]}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.structure.fields.sortOrder')}>
              {p => <Input {...p} type="number" min={0} max={100000} value={form.sortOrder} onChange={e => setForm({ ...form, sortOrder: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.maxWeightKg')}>
              {p => <Input {...p} placeholder="—" value={form.maxWeightKg} onChange={e => setForm({ ...form, maxWeightKg: e.target.value })} />}
            </Field>
            <Field label={t('wms.structure.fields.maxVolumeM3')}>
              {p => <Input {...p} placeholder="—" value={form.maxVolumeM3} onChange={e => setForm({ ...form, maxVolumeM3: e.target.value })} />}
            </Field>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
