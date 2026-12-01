/* Карточка складского ордера WMS: шапка, связь с учётным документом, строки (план/факт) и задания. */
import * as React from 'react';
import { Link } from 'react-router';
import { Check, FilePlus2, FileText, Layers, ListChecks, Play, Warehouse, XCircle } from 'lucide-react';
import { Badge, Button, Skeleton, toast } from '@/components/ui';
import { EntityDrawer } from '@/components/erp/entity-drawer';
import { fmtNumber, useT } from '@/i18n';
import { unitSymbol, useUnits } from '../catalog/data';
import { typeLabel } from '../docs/data';
import { ORDER_STATUS_TONE, TASK_STATUS_TONE } from './WmsOrderDialogs';
import { CompleteWmsTaskDialog } from './WmsTaskDialogs';
import { useWmsOrder, useWmsOrdersApi, type WmsTaskItem } from './wms-orders-data';

export function WmsOrderDrawer({
  orderId,
  canOperate,
  onClose,
}: {
  orderId: string | null;
  canOperate: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const units = useUnits();
  const order = useWmsOrder(orderId);
  const api = useWmsOrdersApi();
  const [completingTask, setCompletingTask] = React.useState<WmsTaskItem | null>(null);
  const [busy, setBusy] = React.useState(false);

  const d = order.data;

  const runAction = async (path: string, body?: unknown, successText?: string) => {
    if (busy) return;
    setBusy(true);
    const res = await api('POST', path, body);
    setBusy(false);
    if (res && successText) toast.success(successText);
  };

  const docLink = d?.documentId ? (
    <Link className="crm-link" to={`/documents/${d.documentId}`}>
      {d.documentType ? typeLabel(d.documentType) : ''} {d.documentNumber ?? d.documentId.slice(0, 8)}
    </Link>
  ) : (
    <span className="muted">{t('wms.orders.noDocument')}</span>
  );

  if (!orderId) return null;

  return (
    <>
      <EntityDrawer
        onClose={onClose}
        trackName="wms_order"
        label={d ? `${t(`wms.orders.kinds.${d.kind}`)} ${d.number}` : t('wms.orders.title')}
        crumb={d ? `${t(`wms.orders.kinds.${d.kind}`)} · ${d.warehouseName}` : t('wms.orders.title')}
        title={d?.number ?? '…'}
        subtitle={d?.note || undefined}
        banner={d ? <Badge tone={ORDER_STATUS_TONE[d.status]}>{t(`wms.orders.statuses.${d.status}`)}</Badge> : undefined}
        actions={d && canOperate ? (
          <div className="row gap-2 flex-wrap">
            {(d.status === 'draft' || d.status === 'in_progress') && d.tasks.filter(x => x.status !== 'cancelled').length === 0 && (
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void runAction(`/wms/orders/${d.id}/generate-tasks`)}>
                <ListChecks size={14} /> {t('wms.orders.actions.generateTasks')}
              </Button>
            )}
            {!d.documentId && d.status !== 'cancelled' && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void runAction(`/wms/orders/${d.id}/create-document`, {}, t('wms.orders.documentCreated'))}
              >
                <FilePlus2 size={14} /> {t('wms.orders.actions.createDocument')}
              </Button>
            )}
            {(d.status === 'draft' || d.status === 'in_progress') && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void runAction(`/wms/orders/${d.id}/complete`)}>
                <Check size={14} /> {t('wms.orders.actions.complete')}
              </Button>
            )}
            {(d.status === 'draft' || d.status === 'in_progress') && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void runAction(`/wms/orders/${d.id}/cancel`)}>
                <XCircle size={14} /> {t('common.cancel')}
              </Button>
            )}
          </div>
        ) : undefined}
        fields={d ? [
          { icon: Warehouse, label: t('wms.warehouseLabel'), value: d.warehouseName },
          { icon: FileText, label: t('wms.orders.fields.document'), value: docLink },
          { icon: Layers, label: t('wms.orders.fields.wave'), value: d.waveCode ? <span className="mono">{d.waveCode}</span> : <span className="faint">—</span> },
        ] : undefined}
        tabs={d ? [
          {
            id: 'lines',
            label: t('wms.orders.linesTitle'),
            count: d.lines.length,
            content: (
              <div className="grid gap-2">
                {d.lines.map(l => (
                  <div key={l.id} className="row justify-between items-center p-2 rounded border border-[var(--line)]">
                    <div className="grid gap-0.5">
                      <span className="font-medium text-sm">{l.productName}</span>
                      <span className="text-xs muted mono">
                        {l.sku || '—'} {l.binCode ? `· ${l.binCode}` : ''} {l.batchNumber ? `· ${l.batchNumber}` : ''}
                      </span>
                    </div>
                    <div className="text-right num text-sm">
                      <div>{fmtNumber(l.factQty, { maximumFractionDigits: 3 })} / {fmtNumber(l.plannedQty, { maximumFractionDigits: 3 })} {unitSymbol(units.data, l.unitCode)}</div>
                    </div>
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
              <p className="muted text-sm">{t('wms.orders.noTasksYet')}</p>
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
                        {task.assigneeName ? ` · ${task.assigneeName}` : ''}
                      </span>
                    </div>
                    {canOperate && task.status !== 'done' && task.status !== 'cancelled' && (
                      <div className="row gap-1">
                        {(task.status === 'pending' || task.status === 'assigned') && (
                          <Button size="sm" variant="secondary" onClick={() => void runAction(`/wms/tasks/${task.id}/start`)}>
                            <Play size={12} /> {t('wms.tasks.actions.start')}
                          </Button>
                        )}
                        <Button size="sm" variant="primary" onClick={() => setCompletingTask(task)}>
                          <Check size={12} /> {t('wms.tasks.actions.complete')}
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
        {order.isPending && <Skeleton w="100%" h={120} />}
      </EntityDrawer>

      {completingTask && <CompleteWmsTaskDialog task={completingTask} onClose={() => setCompletingTask(null)} />}
    </>
  );
}
