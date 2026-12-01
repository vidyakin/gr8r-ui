/* Вкладка WMS «Ордера»: приходные и расходные складские ордера (отдельно от учётных документов). */
import * as React from 'react';
import { Link } from 'react-router';
import { FileInput, Plus } from 'lucide-react';
import { WMS_ORDER_KINDS, WMS_ORDER_STATUSES, type WmsOrderKind, type WmsOrderStatus } from '@erp/shared';
import { Badge, Button, Select, Skeleton } from '@/components/ui';
import { DataTable, columnsMenu, useDataTable, type Column } from '@/components/erp/data-table';
import { FilterBar, useFilterState } from '@/components/erp/filter-bar';
import { fmtDateTime, fmtNumber, useT } from '@/i18n';
import { typeLabel } from '../docs/data';
import { CreateFromDocumentDialog, CreateWmsOrderDialog, ORDER_STATUS_TONE } from './WmsOrderDialogs';
import { WmsOrderDrawer } from './WmsOrderDrawer';
import { useWmsOrders, type WmsOrderItem } from './wms-orders-data';

export function WmsOrdersTab({ warehouseId, canOperate }: { warehouseId: string; canOperate: boolean }) {
  const t = useT();
  const filters = useFilterState();
  const [kind, setKind] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [q, setQ] = React.useState('');
  const [creatingKind, setCreatingKind] = React.useState<WmsOrderKind | null>(null);
  const [fromDocOpen, setFromDocOpen] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);

  React.useEffect(() => {
    const timer = setTimeout(() => setQ(filters.q.trim()), 250);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const orders = useWmsOrders({
    warehouseId,
    kind: (kind || undefined) as WmsOrderKind | undefined,
    status: (status || undefined) as WmsOrderStatus | undefined,
    q: q || undefined,
  });

  const columns = React.useMemo<Column<WmsOrderItem>[]>(() => [
    { id: 'number', header: t('wms.orders.fields.number'), width: 150, value: r => r.number, cell: r => <span className="mono font-medium">{r.number}</span> },
    {
      id: 'kind',
      header: t('wms.orders.fields.kind'),
      width: 150,
      value: r => r.kind,
      cell: r => <Badge tone={r.kind === 'inbound' ? 'accent' : 'violet'}>{t(`wms.orders.kinds.${r.kind}`)}</Badge>,
    },
    {
      id: 'status',
      header: t('wms.orders.fields.status'),
      width: 130,
      value: r => r.status,
      cell: r => <Badge tone={ORDER_STATUS_TONE[r.status]}>{t(`wms.orders.statuses.${r.status}`)}</Badge>,
    },
    {
      id: 'document',
      header: t('wms.orders.fields.document'),
      width: 190,
      value: r => r.documentNumber ?? '',
      cell: r => r.documentId ? (
        <Link className="crm-link" to={`/documents/${r.documentId}`} onClick={e => e.stopPropagation()}>
          {r.documentType ? typeLabel(r.documentType) : ''} {r.documentNumber ?? r.documentId.slice(0, 8)}
        </Link>
      ) : (
        <span className="faint">—</span>
      ),
    },
    {
      id: 'wave',
      header: t('wms.orders.fields.wave'),
      width: 120,
      value: r => r.waveCode ?? '',
      cell: r => (r.waveCode ? <span className="mono">{r.waveCode}</span> : <span className="faint">—</span>),
    },
    {
      id: 'qty',
      header: t('wms.orders.fields.factPlanned'),
      width: 150,
      align: 'right',
      value: r => Number(r.totalPlannedQty),
      cell: r => <span className="num">{fmtNumber(r.totalFactQty, { maximumFractionDigits: 3 })} / {fmtNumber(r.totalPlannedQty, { maximumFractionDigits: 3 })}</span>,
    },
    {
      id: 'tasks',
      header: t('wms.tabs.tasks'),
      width: 100,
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
  ], [t]);

  const table = useDataTable(columns, { sort: { id: 'createdAt', dir: -1 } });

  return (
    <div>
      <FilterBar
        search={{ value: filters.q, onChange: filters.setQ, placeholder: t('wms.orders.searchPlaceholder') }}
        filters={filters}
        sort={{ options: columns.filter(c => c.value).map(c => ({ id: c.id, name: c.header })), value: table.sort.id, dir: table.sort.dir, onChange: table.setSort }}
        columns={columnsMenu(columns, table)}
        extra={<>
          <Select
            size="sm"
            aria-label={t('wms.orders.fields.kind')}
            value={kind || 'all'}
            onValueChange={v => setKind(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.orders.allKinds') }, ...WMS_ORDER_KINDS.map(k => ({ value: k, label: t(`wms.orders.kinds.${k}`) }))]}
          />
          <Select
            size="sm"
            aria-label={t('wms.orders.fields.status')}
            value={status || 'all'}
            onValueChange={v => setStatus(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.orders.allStatuses') }, ...WMS_ORDER_STATUSES.map(s => ({ value: s, label: t(`wms.orders.statuses.${s}`) }))]}
          />
          {canOperate && (
            <>
              <Button size="sm" variant="secondary" onClick={() => setFromDocOpen(true)}>
                <FileInput size={14} /> {t('wms.orders.fromDocument')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setCreatingKind('inbound')}>
                <Plus size={14} /> {t('wms.orders.newInbound')}
              </Button>
              <Button size="sm" variant="primary" onClick={() => setCreatingKind('outbound')}>
                <Plus size={14} /> {t('wms.orders.newOutbound')}
              </Button>
            </>
          )}
        </>}
      />

      {orders.isPending && !orders.data ? (
        <div className="p-4"><Skeleton w="100%" h={160} /></div>
      ) : (
        <DataTable
          aria-label={t('wms.tabs.orders')}
          columns={columns}
          rows={orders.data ?? []}
          table={table}
          getId={r => r.id}
          onRowClick={r => setSelectedId(r.id)}
          empty={<p className="muted p-4">{t('wms.orders.empty')}</p>}
        />
      )}

      {creatingKind && <CreateWmsOrderDialog warehouseId={warehouseId} initialKind={creatingKind} onClose={() => setCreatingKind(null)} />}
      {fromDocOpen && <CreateFromDocumentDialog warehouseId={warehouseId} onClose={() => setFromDocOpen(false)} />}
      <WmsOrderDrawer orderId={selectedId} canOperate={canOperate} onClose={() => setSelectedId(null)} />
    </div>
  );
}
