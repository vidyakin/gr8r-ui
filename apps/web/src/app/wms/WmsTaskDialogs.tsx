/* Диалоги создания, назначения и выполнения складских заданий WMS. */
import * as React from 'react';
import { WMS_TASK_KINDS, wmsTaskCompleteBody, wmsTaskCreate, type WmsTaskKind } from '@erp/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useProducts } from '../catalog/data';
import { useWorkspace } from '../data/store';
import { useWarehouseBins } from '../docs/data';
import { useWmsOrdersApi, type WmsTaskItem } from './wms-orders-data';

export function CreateWmsTaskDialog({ warehouseId, onClose }: { warehouseId: string; onClose: () => void }) {
  const t = useT();
  const api = useWmsOrdersApi();
  const products = useProducts({ kind: 'goods', active: true });
  const bins = useWarehouseBins(warehouseId);
  const { data: wsData } = useWorkspace();
  const formId = React.useId();

  const [kind, setKind] = React.useState<WmsTaskKind>('putaway');
  const [productId, setProductId] = React.useState('');
  const [plannedQty, setPlannedQty] = React.useState('1');
  const [fromBinId, setFromBinId] = React.useState('');
  const [toBinId, setToBinId] = React.useState('');
  const [assigneeId, setAssigneeId] = React.useState('');
  const [priority, setPriority] = React.useState('100');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!productId && products.data?.length) setProductId(products.data[0]!.id);
  }, [productId, products.data]);

  const activeBins = React.useMemo(() => (bins.data ?? []).filter(b => b.active), [bins.data]);
  const activeMembers = React.useMemo(() => wsData.members.filter(m => m.status === 'active'), [wsData.members]);

  const submit = async () => {
    if (busy || !productId) return;
    const payload = {
      warehouseId,
      kind,
      productId,
      plannedQty,
      fromBinId: fromBinId || null,
      toBinId: toBinId || null,
      assigneeId: assigneeId || null,
      priority: Number(priority) || 100,
      note: note.trim(),
    };
    const parsed = wmsTaskCreate.safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api('POST', '/wms/tasks', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={t('wms.tasks.newTask')}
        size="md"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy || !productId}>{t('common.create')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.tasks.fields.kind')}>
              {() => (
                <Select
                  value={kind}
                  onValueChange={v => setKind(v as WmsTaskKind)}
                  options={WMS_TASK_KINDS.map(k => ({ value: k, label: t(`wms.tasks.kinds.${k}`) }))}
                />
              )}
            </Field>
            <Field label={t('wms.structure.fields.priority')}>
              {p => <Input {...p} type="number" min={0} max={10000} value={priority} onChange={e => setPriority(e.target.value)} />}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Field label={t('wms.tasks.fields.product')}>
                {() => (
                  <Select
                    value={productId}
                    onValueChange={setProductId}
                    options={(products.data ?? []).map(p => ({ value: p.id, label: p.sku ? `${p.sku} · ${p.name}` : p.name }))}
                  />
                )}
              </Field>
            </div>
            <Field label={t('wms.tasks.fields.plannedQty')}>
              {p => <Input {...p} value={plannedQty} onChange={e => setPlannedQty(e.target.value)} />}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.tasks.fields.fromBin')}>
              {() => (
                <Select
                  value={fromBinId || 'none'}
                  onValueChange={v => setFromBinId(v === 'none' ? '' : v)}
                  options={[{ value: 'none', label: '—' }, ...activeBins.map(b => ({ value: b.id, label: b.code }))]}
                />
              )}
            </Field>
            <Field label={t('wms.tasks.fields.toBin')}>
              {() => (
                <Select
                  value={toBinId || 'none'}
                  onValueChange={v => setToBinId(v === 'none' ? '' : v)}
                  options={[{ value: 'none', label: '—' }, ...activeBins.map(b => ({ value: b.id, label: b.code }))]}
                />
              )}
            </Field>
          </div>
          <Field label={t('wms.tasks.fields.assignee')}>
            {() => (
              <Select
                value={assigneeId || 'none'}
                onValueChange={v => setAssigneeId(v === 'none' ? '' : v)}
                options={[{ value: 'none', label: t('wms.tasks.unassigned') }, ...activeMembers.map(m => ({ value: m.id, label: m.name }))]}
              />
            )}
          </Field>
          <Field label={t('wms.orders.fields.note')}>
            {p => <Input {...p} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />}
          </Field>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CompleteWmsTaskDialog({ task, onClose }: { task: WmsTaskItem; onClose: () => void }) {
  const t = useT();
  const api = useWmsOrdersApi();
  const bins = useWarehouseBins(task.warehouseId);
  const formId = React.useId();

  const [factQty, setFactQty] = React.useState(task.plannedQty);
  const [fromBinId, setFromBinId] = React.useState(task.fromBinId ?? '');
  const [toBinId, setToBinId] = React.useState(task.toBinId ?? '');
  const [note, setNote] = React.useState(task.note ?? '');
  const [busy, setBusy] = React.useState(false);

  const activeBins = React.useMemo(() => (bins.data ?? []).filter(b => b.active), [bins.data]);

  const submit = async () => {
    if (busy) return;
    const payload = {
      factQty,
      fromBinId: fromBinId || null,
      toBinId: toBinId || null,
      note: note.trim(),
    };
    const parsed = wmsTaskCompleteBody.safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api('POST', `/wms/tasks/${task.id}/complete`, parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={`${t(`wms.tasks.kinds.${task.kind}`)} · ${task.productName}`}
        size="md"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('wms.tasks.actions.complete')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <Field label={t('wms.tasks.fields.factQty')}>
            {p => <Input {...p} autoFocus value={factQty} onChange={e => setFactQty(e.target.value)} />}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.tasks.fields.fromBin')}>
              {() => (
                <Select
                  value={fromBinId || 'none'}
                  onValueChange={v => setFromBinId(v === 'none' ? '' : v)}
                  options={[{ value: 'none', label: '—' }, ...activeBins.map(b => ({ value: b.id, label: b.code }))]}
                />
              )}
            </Field>
            <Field label={t('wms.tasks.fields.toBin')}>
              {() => (
                <Select
                  value={toBinId || 'none'}
                  onValueChange={v => setToBinId(v === 'none' ? '' : v)}
                  options={[{ value: 'none', label: '—' }, ...activeBins.map(b => ({ value: b.id, label: b.code }))]}
                />
              )}
            </Field>
          </div>
          <Field label={t('wms.orders.fields.note')}>
            {p => <Input {...p} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />}
          </Field>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AssignWmsTaskDialog({ task, onClose }: { task: WmsTaskItem; onClose: () => void }) {
  const t = useT();
  const api = useWmsOrdersApi();
  const { data: wsData } = useWorkspace();
  const formId = React.useId();
  const [assigneeId, setAssigneeId] = React.useState(task.assigneeId ?? '');
  const [busy, setBusy] = React.useState(false);

  const activeMembers = React.useMemo(() => wsData.members.filter(m => m.status === 'active'), [wsData.members]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    const res = await api('POST', `/wms/tasks/${task.id}/assign`, { assigneeId: assigneeId || null });
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={t('wms.tasks.actions.assign')}
        size="sm"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.save')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <Field label={t('wms.tasks.fields.assignee')}>
            {() => (
              <Select
                value={assigneeId || 'none'}
                onValueChange={v => setAssigneeId(v === 'none' ? '' : v)}
                options={[{ value: 'none', label: t('wms.tasks.unassigned') }, ...activeMembers.map(m => ({ value: m.id, label: m.name }))]}
              />
            )}
          </Field>
        </form>
      </DialogContent>
    </Dialog>
  );
}
