/* Вкладка WMS «Волновой отбор»: волны отбора, стратегии группировки и запуск заданий. */
import * as React from 'react';
import { Check, Plus, Rocket, XCircle } from 'lucide-react';
import { WMS_WAVE_STATUSES, type WmsWaveStatus } from '@erp/shared';
import { Badge, Button, IconButton, Select, Skeleton } from '@/components/ui';
import { DataTable, columnsMenu, useDataTable, type Column } from '@/components/erp/data-table';
import { FilterBar, useFilterState } from '@/components/erp/filter-bar';
import { fmtDateTime, useT } from '@/i18n';
import { WAVE_STATUS_TONE } from './WmsOrderDialogs';
import { CreateWmsWaveDialog, WmsWaveDrawer } from './WmsWaveDialogs';
import { useWmsOrdersApi, useWmsWaves, type WmsWaveItem } from './wms-orders-data';

export function WmsWavesTab({ warehouseId, canOperate }: { warehouseId: string; canOperate: boolean }) {
  const t = useT();
  const filters = useFilterState();
  const api = useWmsOrdersApi();
  const [status, setStatus] = React.useState('');
  const [createOpen, setCreateOpen] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  const waves = useWmsWaves({
    warehouseId,
    status: (status || undefined) as WmsWaveStatus | undefined,
  });

  const filtered = React.useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const list = waves.data ?? [];
    if (!q) return list;
    return list.filter(w => w.code.toLowerCase().includes(q) || w.name.toLowerCase().includes(q));
  }, [waves.data, filters.q]);

  const columns = React.useMemo<Column<WmsWaveItem>[]>(() => [
    { id: 'code', header: t('wms.structure.fields.code'), width: 130, value: r => r.code, cell: r => <span className="mono font-medium">{r.code}</span> },
    { id: 'name', header: t('wms.structure.fields.name'), width: 200, value: r => r.name, cell: r => <span className="trunc">{r.name || '—'}</span> },
    {
      id: 'strategy',
      header: t('wms.waves.fields.strategy'),
      width: 170,
      value: r => r.strategy,
      cell: r => <Badge tone="neutral">{t(`wms.waves.strategies.${r.strategy}`)}</Badge>,
    },
    {
      id: 'status',
      header: t('wms.orders.fields.status'),
      width: 140,
      value: r => r.status,
      cell: r => <Badge tone={WAVE_STATUS_TONE[r.status]}>{t(`wms.waves.statuses.${r.status}`)}</Badge>,
    },
    { id: 'orders', header: t('wms.tabs.orders'), width: 100, align: 'right', value: r => r.orderCount, cell: r => <span className="num">{r.orderCount}</span> },
    {
      id: 'tasks',
      header: t('wms.tabs.tasks'),
      width: 110,
      align: 'right',
      value: r => r.taskCount,
      cell: r => (r.taskCount ? <span className="num">{r.doneTaskCount} / {r.taskCount}</span> : <span className="faint">—</span>),
    },
    {
      id: 'createdAt',
      header: t('wms.orders.fields.createdAt'),
      width: 150,
      value: r => r.createdAt,
      cell: r => <span className="muted text-xs">{fmtDateTime(r.createdAt)}</span>,
    },
    ...(canOperate ? [{
      id: 'actions',
      header: '',
      width: 120,
      cell: (r: WmsWaveItem) => (
        <div className="row justify-end gap-1" onClick={e => e.stopPropagation()}>
          {r.status === 'draft' && r.orderCount > 0 && (
            <IconButton size="xs" label={t('wms.waves.actions.release')} onClick={() => void api('POST', `/wms/waves/${r.id}/release`)}>
              <Rocket size={13} />
            </IconButton>
          )}
          {(r.status === 'released' || r.status === 'in_progress') && (
            <IconButton size="xs" label={t('wms.waves.actions.complete')} onClick={() => void api('POST', `/wms/waves/${r.id}/complete`)}>
              <Check size={13} />
            </IconButton>
          )}
          {r.status !== 'completed' && r.status !== 'cancelled' && (
            <IconButton size="xs" label={t('common.cancel')} onClick={() => void api('POST', `/wms/waves/${r.id}/cancel`)}>
              <XCircle size={13} />
            </IconButton>
          )}
        </div>
      ),
    }] : []),
  ], [t, canOperate, api]);

  const table = useDataTable(columns, { sort: { id: 'createdAt', dir: -1 } });

  return (
    <div>
      <FilterBar
        search={{ value: filters.q, onChange: filters.setQ, placeholder: t('wms.waves.searchPlaceholder') }}
        filters={filters}
        sort={{ options: columns.filter(c => c.value).map(c => ({ id: c.id, name: c.header })), value: table.sort.id, dir: table.sort.dir, onChange: table.setSort }}
        columns={columnsMenu(columns, table)}
        extra={<>
          <Select
            size="sm"
            aria-label={t('wms.orders.fields.status')}
            value={status || 'all'}
            onValueChange={v => setStatus(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.orders.allStatuses') }, ...WMS_WAVE_STATUSES.map(s => ({ value: s, label: t(`wms.waves.statuses.${s}`) }))]}
          />
          {canOperate && (
            <Button size="sm" variant="primary" onClick={() => setCreateOpen(true)}>
              <Plus size={14} /> {t('wms.waves.newWave')}
            </Button>
          )}
        </>}
      />

      {waves.isPending && !waves.data ? (
        <div className="p-4"><Skeleton w="100%" h={160} /></div>
      ) : (
        <DataTable
          aria-label={t('wms.tabs.waves')}
          columns={columns}
          rows={filtered}
          table={table}
          getId={r => r.id}
          onRowClick={r => setSelectedId(r.id)}
          empty={<p className="muted p-4">{t('wms.waves.empty')}</p>}
        />
      )}

      {createOpen && <CreateWmsWaveDialog warehouseId={warehouseId} onClose={() => setCreateOpen(false)} />}
      <WmsWaveDrawer waveId={selectedId} canOperate={canOperate} onClose={() => setSelectedId(null)} />
    </div>
  );
}
