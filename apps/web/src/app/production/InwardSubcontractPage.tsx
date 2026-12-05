/* Заказы давальца на переработку (задача 1386): журнал заказов и сверка остатков/движений.
   Карточка заказа — отдельный экран (`InwardSubcontractOrderPage`). */
import * as React from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Building2, CircleAlert, FilePlus, PackageSearch, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, DialogClose, DialogContent, EmptyState, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { DataTable, columnsMenu, useDataTable, type Column } from '@/components/erp/data-table';
import { FilterBar, useFilterState, type FilterField } from '@/components/erp/filter-bar';
import { DateInput } from '@/components/erp/date-picker';
import { NumberField } from '@/components/erp/number-field';
import { useT } from '@/i18n';
import { cn } from '@/lib/utils';
import { useCompanies, useProducts } from '../catalog/data';
import { fmtDate, parse, today } from '../lib/dates';
import { useCanWrite } from '../meta/custom-fields';
import { errorMessage } from '../data/api';
import { useWarehouses } from '../docs/data';
import { INWARD_STATUS_TONE, useInwardApi, useInwardOrders, useInwardReport, type InwardOrderDetail, type InwardOrderListItem, type InwardReportRow, type InwardStatus } from './inward-data';

const TABS = [{ id: 'orders' }, { id: 'report' }] as const;
type TabId = (typeof TABS)[number]['id'];
const qtyText = (v: string) => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v) || '0';

export function InwardSubcontractPage() {
  const [params, setParams] = useSearchParams();
  const tab: TabId = params.get('tab') === 'report' ? 'report' : 'orders';
  const t = useT();
  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('docs.inward.title')}</h1>
          <p>{t('docs.inward.lead')}</p>
        </div>
      </div>
      <nav className="tabs doc-tabs" aria-label={t('docs.inward.ariaLabel')}>
        {TABS.map(tt => (
          <button
            key={tt.id}
            type="button"
            className={cn('tab', tab === tt.id && 'on')}
            aria-current={tab === tt.id ? 'page' : undefined}
            onClick={() =>
              setParams(
                p => {
                  const n = new URLSearchParams(p);
                  n.set('tab', tt.id);
                  return n;
                },
                { replace: true },
              )
            }
          >
            {t(`docs.inward.tabs.${tt.id}`)}
          </button>
        ))}
      </nav>
      {tab === 'orders' ? <OrdersTab /> : <ReportTab />}
    </div>
  );
}

function statusLabel(status: InwardStatus) {
  return `docs.inward.status.${status}` as const;
}

function OrdersTab() {
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const t = useT();
  const filters = useFilterState();
  const [q, setQ] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  React.useEffect(() => {
    const tt = setTimeout(() => setQ(filters.q.trim()), 250);
    return () => clearTimeout(tt);
  }, [filters.q]);
  const status = (filters.values.status ?? [])[0];
  const company = (filters.values.company ?? [])[0];
  const list = useInwardOrders({ status, companyId: company, q: q || undefined });
  const companies = useCompanies();
  const rows = list.data?.items ?? [];

  const columns = React.useMemo<Column<InwardOrderListItem>[]>(
    () => [
      { id: 'status', header: t('docs.inward.col.status'), width: 140, value: d => d.status, cell: d => <Badge tone={INWARD_STATUS_TONE[d.status]}>{t(statusLabel(d.status))}</Badge> },
      { id: 'number', header: t('docs.inward.col.number'), width: 150, value: d => d.number, cell: d => <span className="mono">{d.number}</span> },
      { id: 'date', header: t('docs.inward.col.date'), width: 112, value: d => d.date, cell: d => <span className="num muted">{fmtDate(parse(d.date))}</span> },
      { id: 'company', grow: true, header: t('docs.inward.col.company'), width: 240, value: d => d.companyName, cell: d => <span className="trunc">{d.companyName}</span> },
      { id: 'warehouse', header: t('docs.inward.col.warehouse'), width: 170, value: d => d.warehouseName, cell: d => <span className="trunc muted">{d.warehouseName}</span> },
      { id: 'materials', header: t('docs.inward.col.materials'), width: 100, align: 'right', value: d => d.materialCount },
      { id: 'products', header: t('docs.inward.col.products'), width: 100, align: 'right', value: d => d.productCount, defaultHidden: true },
      { id: 'qty', header: t('docs.inward.col.plannedQty'), width: 120, align: 'right', value: d => Number(d.plannedQty), cell: d => <span className="num">{qtyText(d.plannedQty)}</span> },
    ],
    [t],
  );
  const table = useDataTable(columns, { sort: { id: 'date', dir: -1 } });
  const filterFields: FilterField[] = [
    { id: 'status', name: t('docs.inward.col.status'), icon: <PackageSearch size={15} />, options: (['draft', 'confirmed', 'in_progress', 'completed', 'cancelled'] as const).map(s => ({ id: s, name: t(statusLabel(s)) })) },
    ...((companies.data?.length ?? 0) > 1 ? [{ id: 'company', name: t('docs.inward.col.company'), icon: <Building2 size={15} />, options: (companies.data ?? []).map(c => ({ id: c.id, name: c.name })) }] : []),
  ];

  return (
    <>
      <FilterBar
        search={{ value: filters.q, onChange: filters.setQ, placeholder: t('docs.inward.searchPlaceholder') }}
        fields={filterFields}
        filters={filters}
        sort={{ options: columns.filter(c => c.value).map(c => ({ id: c.id, name: c.header })), value: table.sort.id, dir: table.sort.dir, onChange: table.setSort }}
        columns={columnsMenu(columns, table)}
        extra={
          canWrite ? (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus size={14} />
              {t('docs.inward.newOrder')}
            </Button>
          ) : undefined
        }
      />
      {list.isError ? (
        <EmptyState icon={<CircleAlert size={20} />} error title={t('docs.inward.loadError')} action={<Button size="sm" onClick={() => list.refetch()}>{t('common.retry')}</Button>}>
          {(list.error as Error).message}
        </EmptyState>
      ) : list.isPending ? (
        <div style={{ padding: 16 }}>
          <Skeleton w="100%" h={36} />
        </div>
      ) : (
        <DataTable
          aria-label={t('docs.inward.ordersAria')}
          columns={columns}
          totalLabelCol={1}
          rows={rows}
          table={table}
          getId={d => d.id}
          onRowClick={d => navigate(`/production/inward-subcontract/${d.id}`)}
          empty={
            <EmptyState
              icon={<PackageSearch size={20} />}
              title={t('docs.inward.emptyTitle')}
              action={canWrite ? <Button size="sm" variant="primary" onClick={() => setCreating(true)}>{t('docs.inward.newOrder')}</Button> : undefined}
            >
              {t('docs.inward.emptyHint')}
            </EmptyState>
          }
        />
      )}
      {creating && <CreateOrderDialog onClose={() => setCreating(false)} onCreated={id => navigate(`/production/inward-subcontract/${id}`)} />}
    </>
  );
}

interface DraftLine {
  key: string;
  kind: 'material' | 'product';
  productId: string;
  qty: number;
}

function CreateOrderDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT();
  const api = useInwardApi();
  const companies = useCompanies();
  const warehouses = useWarehouses();
  const products = useProducts({ kind: 'goods' }, { all: true });
  const [companyId, setCompanyId] = React.useState('');
  const [warehouseId, setWarehouseId] = React.useState('');
  const [date, setDate] = React.useState(today().toISOString().slice(0, 10));
  const [plannedFrom, setPlannedFrom] = React.useState('');
  const [plannedTo, setPlannedTo] = React.useState('');
  const [comment, setComment] = React.useState('');
  const [lines, setLines] = React.useState<DraftLine[]>([{ key: '1', kind: 'material', productId: '', qty: 1 }]);
  const [busy, setBusy] = React.useState(false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});

  const productOptions = (products.data ?? []).map(p => ({ value: p.id, label: `${p.name}${p.sku ? ` · ${p.sku}` : ''}` }));
  const addLine = (kind: 'material' | 'product') => setLines(l => [...l, { key: String(Date.now() + l.length), kind, productId: '', qty: 1 }]);
  const patch = (key: string, v: Partial<DraftLine>) => setLines(l => l.map(x => (x.key === key ? { ...x, ...v } : x)));

  const submit = async () => {
    const errs: Record<string, string> = {};
    if (!companyId) errs.company = t('common.required');
    if (!warehouseId) errs.warehouse = t('common.required');
    if (!lines.some(l => l.kind === 'material')) errs.lines = t('docs.inward.needMaterial');
    if (lines.some(l => !l.productId || !(l.qty > 0))) errs.lines = errs.lines ?? t('docs.inward.lineInvalid');
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setBusy(true);
    try {
      const r = await api<InwardOrderDetail>('POST', '/inward-subcontract/orders', {
        date,
        companyId,
        warehouseId,
        plannedFrom: plannedFrom || null,
        plannedTo: plannedTo || null,
        comment,
        lines: lines.map(l => ({ kind: l.kind, productId: l.productId, qty: String(l.qty) })),
      });
      if (r) {
        toast(t('docs.inward.created'));
        onCreated(r.id);
      }
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        size="lg"
        title={t('docs.inward.newOrder')}
        description={t('docs.inward.newOrderHint')}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="ghost">{t('common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>
              {t('docs.inward.create')}
            </Button>
          </>
        }
      >
        <div className="grid2">
          <Field label={t('docs.inward.col.company')} error={errors.company}>
            {p => <Select {...p} value={companyId} onValueChange={setCompanyId} options={(companies.data ?? []).map(c => ({ value: c.id, label: c.name }))} placeholder={t('docs.inward.pickCompany')} />}
          </Field>
          <Field label={t('docs.inward.col.warehouse')} error={errors.warehouse}>
            {p => <Select {...p} value={warehouseId} onValueChange={setWarehouseId} options={(warehouses.data ?? []).filter(w => !w.archivedAt).map(w => ({ value: w.id, label: w.name }))} placeholder={t('docs.inward.pickWarehouse')} />}
          </Field>
          <Field label={t('docs.inward.col.date')}>
            {p => <DateInput {...p} value={date} onChange={setDate} required />}
          </Field>
          <Field label={t('docs.inward.planned')}>
            {p => (
              <div className="row" style={{ gap: 8 }}>
                <DateInput {...p} value={plannedFrom} onChange={setPlannedFrom} />
                <DateInput value={plannedTo} onChange={setPlannedTo} min={plannedFrom || undefined} aria-label={t('docs.inward.plannedTo')} />
              </div>
            )}
          </Field>
        </div>
        <Field label={t('docs.inward.comment')}>
          {p => <Input {...p} value={comment} onChange={e => setComment(e.target.value)} />}
        </Field>
        <div className="panel" style={{ padding: 0 }}>
          <div className="row" style={{ padding: '8px 12px', borderBottom: '1px solid var(--line)' }}>
            <strong>{t('docs.inward.lines')}</strong>
            <span className="sp" />
            <Button size="sm" variant="secondary" onClick={() => addLine('material')}>
              <Plus size={13} /> {t('docs.inward.addMaterial')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => addLine('product')}>
              <Plus size={13} /> {t('docs.inward.addProduct')}
            </Button>
          </div>
          <div className="table-wrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th style={{ width: 140 }}>{t('docs.inward.lineKind')}</th>
                  <th>{t('docs.inward.product')}</th>
                  <th style={{ width: 130 }}>{t('docs.inward.col.plannedQty')}</th>
                  <th style={{ width: 44 }} />
                </tr>
              </thead>
              <tbody>
                {lines.map(l => (
                  <tr key={l.key}>
                    <td>
                      <Select
                        size="sm"
                        value={l.kind}
                        onValueChange={v => patch(l.key, { kind: v as DraftLine['kind'] })}
                        options={[
                          { value: 'material', label: t('docs.inward.kind.material') },
                          { value: 'product', label: t('docs.inward.kind.product') },
                        ]}
                      />
                    </td>
                    <td>
                      <Select size="sm" value={l.productId} onValueChange={v => patch(l.key, { productId: v })} options={productOptions} placeholder={t('docs.inward.pickProduct')} />
                    </td>
                    <td>
                      <NumberField decimal min={0.001} step={0.001} value={l.qty} onChange={v => patch(l.key, { qty: v })} aria-label={t('docs.inward.col.plannedQty')} />
                    </td>
                    <td>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t('docs.inward.removeLine')}
                        disabled={lines.length === 1}
                        onClick={() => setLines(x => x.filter(y => y.key !== l.key))}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {errors.lines && <p className="err" style={{ padding: '4px 12px' }}>{errors.lines}</p>}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function ReportTab() {
  const t = useT();
  const filters = useFilterState();
  const [q, setQ] = React.useState('');
  React.useEffect(() => {
    const tt = setTimeout(() => setQ(filters.q.trim()), 250);
    return () => clearTimeout(tt);
  }, [filters.q]);
  const status = (filters.values.status ?? [])[0];
  const company = (filters.values.company ?? [])[0];
  const list = useInwardReport({ companyId: company, status, q: q || undefined });
  const companies = useCompanies();
  const rows = list.data?.items ?? [];
  const columns = React.useMemo<Column<InwardReportRow>[]>(
    () => [
      { id: 'company', grow: true, header: t('docs.inward.col.company'), width: 210, value: r => r.companyName, cell: r => <span className="trunc">{r.companyName}</span> },
      { id: 'order', header: t('docs.inward.col.number'), width: 140, value: r => r.orderNumber, cell: r => <span className="mono">{r.orderNumber}</span> },
      { id: 'date', header: t('docs.inward.col.date'), width: 112, value: r => r.orderDate, cell: r => <span className="num muted">{fmtDate(parse(r.orderDate))}</span> },
      { id: 'product', header: t('docs.inward.product'), width: 240, value: r => r.productName, cell: r => <span className="trunc">{r.productName}</span> },
      { id: 'planned', header: t('docs.inward.col.planned'), width: 100, align: 'right', value: r => Number(r.planned), cell: r => <span className="num">{qtyText(r.planned)}</span> },
      { id: 'received', header: t('docs.inward.col.received'), width: 100, align: 'right', value: r => Number(r.received), cell: r => <span className="num">{qtyText(r.received)}</span> },
      { id: 'consumed', header: t('docs.inward.col.consumed'), width: 100, align: 'right', value: r => Number(r.consumed), cell: r => <span className="num muted">{qtyText(r.consumed)}</span> },
      { id: 'returned', header: t('docs.inward.col.returned'), width: 110, align: 'right', value: r => Number(r.returnedUnused) + Number(r.returnedDefect), cell: r => <span className="num muted">{qtyText(String(Number(r.returnedUnused) + Number(r.returnedDefect)))}</span> },
      { id: 'reserved', header: t('docs.inward.col.reserved'), width: 100, align: 'right', value: r => Number(r.reserved), cell: r => <span className="num">{qtyText(r.reserved)}</span> },
      { id: 'balance', header: t('docs.inward.col.balance'), width: 110, align: 'right', value: r => Number(r.balance), cell: r => <span className="num" style={{ fontWeight: 500 }}>{qtyText(r.balance)}</span> },
      { id: 'available', header: t('docs.inward.col.available'), width: 110, align: 'right', value: r => Number(r.available), cell: r => <span className="num muted">{qtyText(r.available)}</span> },
    ],
    [t],
  );
  const table = useDataTable(columns, { sort: { id: 'company', dir: 1 } });
  const filterFields: FilterField[] = [
    { id: 'status', name: t('docs.inward.col.status'), icon: <PackageSearch size={15} />, options: (['draft', 'confirmed', 'in_progress', 'completed', 'cancelled'] as const).map(s => ({ id: s, name: t(statusLabel(s)) })) },
    ...((companies.data?.length ?? 0) > 1 ? [{ id: 'company', name: t('docs.inward.col.company'), icon: <Building2 size={15} />, options: (companies.data ?? []).map(c => ({ id: c.id, name: c.name })) }] : []),
  ];
  return (
    <>
      <FilterBar
        search={{ value: filters.q, onChange: filters.setQ, placeholder: t('docs.inward.reportSearch') }}
        fields={filterFields}
        filters={filters}
        sort={{ options: columns.filter(c => c.value).map(c => ({ id: c.id, name: c.header })), value: table.sort.id, dir: table.sort.dir, onChange: table.setSort }}
        columns={columnsMenu(columns, table)}
      />
      {list.isError ? (
        <EmptyState icon={<CircleAlert size={20} />} error title={t('docs.inward.loadError')} action={<Button size="sm" onClick={() => list.refetch()}>{t('common.retry')}</Button>}>
          {(list.error as Error).message}
        </EmptyState>
      ) : list.isPending ? (
        <div style={{ padding: 16 }}>
          <Skeleton w="100%" h={36} />
        </div>
      ) : (
        <DataTable
          aria-label={t('docs.inward.reportAria')}
          columns={columns}
          totalLabelCol={1}
          rows={rows}
          table={table}
          getId={r => `${r.orderId}:${r.lineId}`}
          empty={<EmptyState icon={<FilePlus size={20} />} title={t('docs.inward.reportEmpty')}>{t('docs.inward.reportEmptyHint')}</EmptyState>}
        />
      )}
    </>
  );
}
