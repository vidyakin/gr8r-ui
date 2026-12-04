/* Диалог создания волны отбора и карточка волны с заданиями (задача 1219). */
import * as React from 'react';
import { Check, Layers, Play, Rocket, Warehouse, XCircle } from 'lucide-react';
import { WMS_WAVE_STRATEGIES, wmsWaveCreate, type WmsWaveStrategy } from '@erp/shared';
import { Badge, Button, Checkbox, Dialog, DialogContent, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { EntityDrawer } from '@/components/erp/entity-drawer';
import { fmtNumber, useT } from '@/i18n';
import { ORDER_STATUS_TONE, TASK_STATUS_TONE, WAVE_STATUS_TONE } from './WmsOrderDialogs';
import { CompleteWmsTaskDialog } from './WmsTaskDialogs';
import { useWmsOrders, useWmsOrdersApi, useWmsWave, type WmsTaskItem } from './wms-orders-data';

export function CreateWmsWaveDialog({ warehouseId, onClose }: { warehouseId: string; onClose: () => void }) {
  const t = useT();
  const api = useWmsOrdersApi();
  const outboundDrafts = useWmsOrders({ warehouseId, kind: 'outbound', status: 'draft' });
  const formId = React.useId();

  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [strategy, setStrategy] = React.useState<WmsWaveStrategy>('by_order');
  const [priority, setPriority] = React.useState('100');
  const [note, setNote] = React.useState('');
  const [selectedOrders, setSelectedOrders] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);

  const availableOrders = React.useMemo(
    () => (outboundDrafts.data ?? []).filter(o => !o.waveId && o.taskCount === 0),
    [outboundDrafts.data],
  );

  const toggleOrder = (id: string) => {
    setSelectedOrders(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const submit = async () => {
    if (busy) return;
    const payload = {
      warehouseId,
      ...(code.trim() ? { code: code.trim() } : {}),
      name: name.trim(),
      strategy,
      priority: Number(priority) || 100,
      note: note.trim(),
      orderIds: selectedOrders,
    };
    const parsed = wmsWaveCreate.safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api('POST', '/wms/waves', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={t('wms.waves.newWave')}
        size="lg"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.create')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.structure.fields.code')}>
              {p => <Input {...p} placeholder={t('wms.orders.autoNumberHint')} value={code} onChange={e => setCode(e.target.value)} />}
            </Field>
            <Field label={t('wms.structure.fields.name')}>
              {p => <Input {...p} maxLength={200} value={name} onChange={e => setName(e.target.value)} />}
            </Field>
            <Field label={t('wms.structure.fields.priority')}>
              {p => <Input {...p} type="number" min={0} max={10000} value={priority} onChange={e => setPriority(e.target.value)} />}
            </Field>
          </div>
          <Field label={t('wms.waves.fields.strategy')}>
            {() => (
              <Select
                value={strategy}
                onValueChange={v => setStrategy(v as WmsWaveStrategy)}
                options={WMS_WAVE_STRATEGIES.map(s => ({ value: s, label: t(`wms.waves.strategies.${s}`) }))}
              />
            )}
          </Field>
          <Field label={t('wms.orders.fields.note')}>
            {p => <Input {...p} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />}
          </Field>

          <div className="grid gap-2">
            <span className="text-sm font-medium">{t('wms.waves.selectOrders')}</span>
            {availableOrders.length === 0 ? (
              <p className="muted text-sm">{t('wms.waves.noAvailableOrders')}</p>
            ) : (
              <div className="grid gap-1.5 max-h-48 overflow-y-auto p-2 rounded border border-[var(--line)]">
                {availableOrders.map(o => (
                  <label key={o.id} className="row items-center justify-between gap-2 text-sm cursor-pointer">
                    <span className="row items-center gap-2">
                      <Checkbox checked={selectedOrders.includes(o.id)} onChange={() => toggleOrder(o.id)} />
                      <span className="mono font-medium">{o.number}</span>
                      {o.documentNumber && <span className="muted text-xs">({o.documentNumber})</span>}
                    </span>
                    <span className="num text-xs muted">{fmtNumber(o.totalPlannedQty, { maximumFractionDigits: 3 })}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function WmsWaveDrawer({ waveId, canOperate, onClose }: { waveId: string | null; canOperate: boolean; onClose: () => void }) {
  const t = useT();
  const wave = useWmsWave(waveId);
  const api = useWmsOrdersApi();
  const [completingTask, setCompletingTask] = React.useState<WmsTaskItem | null>(null);
  const [busy, setBusy] = React.useState(false);

  const d = wave.data;

  const runAction = async (path: string) => {
    if (busy) return;
    setBusy(true);
    await api('POST', path);
    setBusy(false);
  };

  if (!waveId) return null;

  return (
    <>
      <EntityDrawer
        onClose={onClose}
        trackName="wms_wave"
        label={d ? `${t('wms.waves.waveLabel')} ${d.code}` : t('wms.tabs.waves')}
        crumb={d ? `${t(`wms.waves.strategies.${d.strategy}`)} · ${d.warehouseName}` : t('wms.tabs.waves')}
        title={d ? `${d.code}${d.name && d.name !== d.code ? ` · ${d.name}` : ''}` : '…'}
        subtitle={d?.note || undefined}
        banner={d ? <Badge tone={WAVE_STATUS_TONE[d.status]}>{t(`wms.waves.statuses.${d.status}`)}</Badge> : undefined}
        actions={d && canOperate ? (
          <div className="row gap-2 flex-wrap">
            {d.status === 'draft' && (
              <Button size="sm" variant="primary" disabled={busy || d.orders.length === 0} onClick={() => void runAction(`/wms/waves/${d.id}/release`)}>
                <Rocket size={14} /> {t('wms.waves.actions.release')}
              </Button>
            )}
            {(d.status === 'released' || d.status === 'in_progress') && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void runAction(`/wms/waves/${d.id}/complete`)}>
                <Check size={14} /> {t('wms.waves.actions.complete')}
              </Button>
            )}
            {d.status !== 'completed' && d.status !== 'cancelled' && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void runAction(`/wms/waves/${d.id}/cancel`)}>
                <XCircle size={14} /> {t('common.cancel')}
              </Button>
            )}
          </div>
        ) : undefined}
        fields={d ? [
          { icon: Warehouse, label: t('wms.warehouseLabel'), value: d.warehouseName },
          { icon: Layers, label: t('wms.waves.fields.strategy'), value: t(`wms.waves.strategies.${d.strategy}`) },
        ] : undefined}
        tabs={d ? [
          {
            id: 'orders',
            label: t('wms.tabs.orders'),
            count: d.orders.length,
            content: (
              <div className="grid gap-2">
                {d.orders.map(o => (
                  <div key={o.id} className="row justify-between items-center p-2 rounded border border-[var(--line)]">
                    <span className="mono font-medium text-sm">{o.number}</span>
                    <Badge tone={ORDER_STATUS_TONE[o.status]}>{t(`wms.orders.statuses.${o.status}`)}</Badge>
                  </div>
                ))}
              </div>
            ),
          },
          {
            id: 'tasks',
            label: t('wms.tabs.tasks'),
            count: d.tasks.length,
            content: d.tasks.length === 0 ? (
              <p className="muted text-sm">{t('wms.waves.releaseHint')}</p>
            ) : (
              <div className="grid gap-2">
                {d.tasks.map(task => (
                  <div key={task.id} className="row justify-between items-center gap-2 p-2 rounded border border-[var(--line)]">
                    <div className="grid gap-0.5">
                      <div className="row items-center gap-2">
                        <Badge tone="neutral">{t(`wms.tasks.kinds.${task.kind}`)}</Badge>
                        <Badge tone={TASK_STATUS_TONE[task.status]}>{t(`wms.tasks.statuses.${task.status}`)}</Badge>
                        <span className="text-sm font-medium">{task.productName}</span>
                      </div>
                      <span className="text-xs muted mono">
                        {task.fromBinCode ?? '—'} → {task.toBinCode ?? '—'} · {fmtNumber(task.factQty, { maximumFractionDigits: 3 })} / {fmtNumber(task.plannedQty, { maximumFractionDigits: 3 })}
                        {task.orderNumber ? ` · ${task.orderNumber}` : ''}
                      </span>
                    </div>
                    {canOperate && task.status !== 'done' && task.status !== 'cancelled' && (
                      <div className="row gap-1">
                        {(task.status === 'pending' || task.status === 'assigned') && (
                          <Button size="sm" variant="secondary" onClick={() => void runAction(`/wms/tasks/${task.id}/start`)}>
                            <Play size={12} />
                          </Button>
                        )}
                        <Button size="sm" variant="primary" onClick={() => setCompletingTask(task)}>
                          <Check size={12} />
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ),
          },
        ] : undefined}
      >
        {wave.isPending && <Skeleton w="100%" h={120} />}
      </EntityDrawer>

      {completingTask && <CompleteWmsTaskDialog task={completingTask} onClose={() => setCompletingTask(null)} />}
    </>
  );
}
