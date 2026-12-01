/* Вкладка WMS «Задания»: задания на приёмку, размещение, отбор (пикинг) и упаковку. */
import * as React from 'react';
import { Check, Play, Plus, UserPlus, XCircle } from 'lucide-react';
import { WMS_TASK_KINDS, WMS_TASK_STATUSES, type WmsTaskKind, type WmsTaskStatus } from '@erp/shared';
import { Badge, Button, IconButton, Select, Skeleton } from '@/components/ui';
import { DataTable, columnsMenu, useDataTable, type Column } from '@/components/erp/data-table';
import { FilterBar, useFilterState } from '@/components/erp/filter-bar';
import { fmtNumber, useT } from '@/i18n';
import { unitSymbol, useUnits } from '../catalog/data';
import { useWorkspace } from '../data/store';
import { TASK_STATUS_TONE } from './WmsOrderDialogs';
import { AssignWmsTaskDialog, CompleteWmsTaskDialog, CreateWmsTaskDialog } from './WmsTaskDialogs';
import { useWmsOrdersApi, useWmsTasks, type WmsTaskItem } from './wms-orders-data';

export function WmsTasksTab({ warehouseId, canOperate }: { warehouseId: string; canOperate: boolean }) {
  const t = useT();
  const units = useUnits();
  const { data: wsData } = useWorkspace();
  const filters = useFilterState();
  const api = useWmsOrdersApi();

  const [kind, setKind] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [assigneeId, setAssigneeId] = React.useState('');
  const [createOpen, setCreateOpen] = React.useState(false);
  const [completing, setCompleting] = React.useState<WmsTaskItem | null>(null);
  const [assigning, setAssigning] = React.useState<WmsTaskItem | null>(null);

  const tasks = useWmsTasks({
    warehouseId,
    kind: (kind || undefined) as WmsTaskKind | undefined,
    status: (status || undefined) as WmsTaskStatus | undefined,
    assigneeId: assigneeId || undefined,
  });

  const filtered = React.useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const list = tasks.data ?? [];
    if (!q) return list;
    return list.filter(x =>
      x.productName.toLowerCase().includes(q)
      || (x.sku ?? '').toLowerCase().includes(q)
      || (x.orderNumber ?? '').toLowerCase().includes(q)
      || (x.waveCode ?? '').toLowerCase().includes(q)
      || (x.fromBinCode ?? '').toLowerCase().includes(q)
      || (x.toBinCode ?? '').toLowerCase().includes(q),
    );
  }, [tasks.data, filters.q]);

  const activeMembers = React.useMemo(() => wsData.members.filter(m => m.status === 'active'), [wsData.members]);

  const columns = React.useMemo<Column<WmsTaskItem>[]>(() => [
    {
      id: 'kind',
      header: t('wms.tasks.fields.kind'),
      width: 120,
      value: r => r.kind,
      cell: r => <Badge tone="neutral">{t(`wms.tasks.kinds.${r.kind}`)}</Badge>,
    },
    {
      id: 'status',
      header: t('wms.orders.fields.status'),
      width: 130,
      value: r => r.status,
      cell: r => <Badge tone={TASK_STATUS_TONE[r.status]}>{t(`wms.tasks.statuses.${r.status}`)}</Badge>,
    },
    {
      id: 'product',
      header: t('wms.tasks.fields.product'),
      width: 220,
      value: r => r.productName,
      cell: r => <span className="trunc font-medium">{r.productName} {r.sku ? <span className="mono muted text-xs">({r.sku})</span> : null}</span>,
    },
    {
      id: 'route',
      header: t('wms.tasks.fields.route'),
      width: 190,
      value: r => `${r.fromBinCode ?? ''} ${r.toBinCode ?? ''}`,
      cell: r => <span className="mono text-sm">{r.fromBinCode ?? '—'} → {r.toBinCode ?? '—'}</span>,
    },
    {
      id: 'qty',
      header: t('wms.orders.fields.factPlanned'),
      width: 140,
      align: 'right',
      value: r => Number(r.plannedQty),
      cell: r => <span className="num">{fmtNumber(r.factQty, { maximumFractionDigits: 3 })} / {fmtNumber(r.plannedQty, { maximumFractionDigits: 3 })} <span className="faint">{unitSymbol(units.data, r.unitCode)}</span></span>,
    },
    {
      id: 'ref',
      header: t('wms.tasks.fields.orderWave'),
      width: 160,
      value: r => r.orderNumber ?? r.waveCode ?? '',
      cell: r => (
        <span className="mono text-xs">
          {r.orderNumber ?? '—'} {r.waveCode ? `· ${r.waveCode}` : ''}
        </span>
      ),
    },
    {
      id: 'assignee',
      header: t('wms.tasks.fields.assignee'),
      width: 150,
      value: r => r.assigneeName ?? '',
      cell: r => (r.assigneeName ? <span>{r.assigneeName}</span> : <span className="faint">{t('wms.tasks.unassigned')}</span>),
    },
    ...(canOperate ? [{
      id: 'actions',
      header: '',
      width: 156,
      cell: (r: WmsTaskItem) => {
        if (r.status === 'done' || r.status === 'cancelled') return null;
        return (
          <div className="row justify-end gap-1" onClick={e => e.stopPropagation()}>
            <IconButton size="xs" label={t('wms.tasks.actions.assign')} onClick={() => setAssigning(r)}>
              <UserPlus size={13} />
            </IconButton>
            {(r.status === 'pending' || r.status === 'assigned') && (
              <IconButton size="xs" label={t('wms.tasks.actions.start')} onClick={() => void api('POST', `/wms/tasks/${r.id}/start`)}>
                <Play size={13} />
              </IconButton>
            )}
            <IconButton size="xs" label={t('wms.tasks.actions.complete')} onClick={() => setCompleting(r)}>
              <Check size={13} />
            </IconButton>
            <IconButton size="xs" label={t('common.cancel')} onClick={() => void api('POST', `/wms/tasks/${r.id}/cancel`)}>
              <XCircle size={13} />
            </IconButton>
          </div>
        );
      },
    }] : []),
  ], [t, units.data, canOperate, api]);

  const table = useDataTable(columns, { sort: { id: 'status', dir: 1 } });

  return (
    <div>
      <FilterBar
        search={{ value: filters.q, onChange: filters.setQ, placeholder: t('wms.tasks.searchPlaceholder') }}
        filters={filters}
        sort={{ options: columns.filter(c => c.value).map(c => ({ id: c.id, name: c.header })), value: table.sort.id, dir: table.sort.dir, onChange: table.setSort }}
        columns={columnsMenu(columns, table)}
        extra={<>
          <Select
            size="sm"
            aria-label={t('wms.tasks.fields.kind')}
            value={kind || 'all'}
            onValueChange={v => setKind(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.tasks.allKinds') }, ...WMS_TASK_KINDS.map(k => ({ value: k, label: t(`wms.tasks.kinds.${k}`) }))]}
          />
          <Select
            size="sm"
            aria-label={t('wms.orders.fields.status')}
            value={status || 'all'}
            onValueChange={v => setStatus(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.orders.allStatuses') }, ...WMS_TASK_STATUSES.map(s => ({ value: s, label: t(`wms.tasks.statuses.${s}`) }))]}
          />
          <Select
            size="sm"
            aria-label={t('wms.tasks.fields.assignee')}
            value={assigneeId || 'all'}
            onValueChange={v => setAssigneeId(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.tasks.allAssignees') }, ...activeMembers.map(m => ({ value: m.id, label: m.name }))]}
          />
          {canOperate && (
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus size={14} /> {t('wms.tasks.newTask')}
            </Button>
          )}
        </>}
      />

      {tasks.isPending && !tasks.data ? (
        <div className="p-4"><Skeleton w="100%" h={160} /></div>
      ) : (
        <DataTable
          aria-label={t('wms.tabs.tasks')}
          columns={columns}
          rows={filtered}
          table={table}
          getId={r => r.id}
          empty={<p className="muted p-4">{t('wms.tasks.empty')}</p>}
        />
      )}

      {createOpen && <CreateWmsTaskDialog warehouseId={warehouseId} onClose={() => setCreateOpen(false)} />}
      {completing && <CompleteWmsTaskDialog task={completing} onClose={() => setCompleting(null)} />}
      {assigning && <AssignWmsTaskDialog task={assigning} onClose={() => setAssigning(null)} />}
    </div>
  );
}
