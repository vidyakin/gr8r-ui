/* Вкладка 2 WMS: остатки по ячейкам с фильтрами по зоне, стеллажу, классу ABC/XYZ, поиску и загрузкой по весу. */
import * as React from 'react';
import { ABC_CLASSES, XYZ_CLASSES } from '@erp/shared';
import { Badge, Select, Skeleton } from '@/components/ui';
import { DataTable, columnsMenu, useDataTable, type Column } from '@/components/erp/data-table';
import { FilterBar, useFilterState } from '@/components/erp/filter-bar';
import { fmtNumber, useT } from '@/i18n';
import { unitSymbol, useUnits } from '../catalog/data';
import { useWmsBalances, useWmsRacks, useWmsZones, type WmsBalanceItem } from './wms-data';
import { ZONE_TONE } from './WmsStructureDialogs';

export function WmsBalancesTab({ warehouseId }: { warehouseId: string }) {
  const t = useT();
  const units = useUnits();
  const zones = useWmsZones(warehouseId);
  const racks = useWmsRacks(warehouseId);
  const filters = useFilterState();
  const [zoneId, setZoneId] = React.useState('');
  const [rackId, setRackId] = React.useState('');
  const [abcClass, setAbcClass] = React.useState('');
  const [xyzClass, setXyzClass] = React.useState('');
  const [q, setQ] = React.useState('');

  React.useEffect(() => {
    const timer = setTimeout(() => setQ(filters.q.trim()), 250);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const balances = useWmsBalances({
    warehouseId,
    zoneId: zoneId || undefined,
    rackId: rackId || undefined,
    abcClass: abcClass || undefined,
    xyzClass: xyzClass || undefined,
    q: q || undefined,
  });

  const columns = React.useMemo<Column<WmsBalanceItem>[]>(() => [
    { id: 'bin', header: t('wms.balances.col.bin'), width: 150, value: r => r.binCode, cell: r => <span className="mono" style={{ fontWeight: 500 }}>{r.binCode}</span> },
    {
      id: 'zone',
      header: t('wms.balances.col.zone'),
      width: 140,
      value: r => r.zoneCode ?? '',
      cell: r => (r.zoneKind ? <Badge tone={ZONE_TONE[r.zoneKind]}>{r.zoneCode}</Badge> : <span className="faint">—</span>),
    },
    { id: 'rack', header: t('wms.balances.col.rack'), width: 100, value: r => r.rackCode ?? '', cell: r => <span className="mono muted">{r.rackCode || '—'}</span> },
    { id: 'product', header: t('wms.balances.col.product'), width: 250, value: r => r.productName, cell: r => <span className="trunc" style={{ fontWeight: 450 }}>{r.productName}</span> },
    { id: 'sku', header: t('wms.balances.col.sku'), width: 120, value: r => r.sku, cell: r => <span className="mono muted">{r.sku || '—'}</span> },
    {
      id: 'class',
      header: t('wms.balances.col.class'),
      width: 96,
      value: r => (r.abcClass && r.xyzClass ? `${r.abcClass}${r.xyzClass}` : ''),
      cell: r => (r.abcClass && r.xyzClass ? <Badge tone={r.abcClass === 'A' ? 'green' : r.abcClass === 'B' ? 'amber' : 'gray'}>{r.abcClass}{r.xyzClass}</Badge> : <span className="faint">—</span>),
    },
    {
      id: 'qty',
      header: t('wms.balances.col.qty'),
      width: 120,
      align: 'right',
      value: r => Number(r.qty),
      cell: r => <span className="num">{fmtNumber(r.qty, { maximumFractionDigits: 3 })} <span className="faint">{unitSymbol(units.data, r.unitCode)}</span></span>,
    },
    {
      id: 'weight',
      header: t('wms.balances.col.weight'),
      width: 120,
      align: 'right',
      value: r => Number(r.itemWeightKg ?? 0),
      cell: r => (r.itemWeightKg !== null ? <span className="num">{fmtNumber(r.itemWeightKg, { maximumFractionDigits: 3 })}</span> : <span className="faint">—</span>),
    },
    {
      id: 'load',
      header: t('wms.balances.col.load'),
      width: 170,
      align: 'right',
      value: r => Number(r.loadPct ?? 0),
      cell: r => {
        if (!r.maxWeightKg) return <span className="num muted">{fmtNumber(r.binWeightKg, { maximumFractionDigits: 2 })} / —</span>;
        const pct = Number(r.loadPct ?? 0);
        const tone = pct > 100 ? 'red' : pct >= 85 ? 'amber' : 'green';
        return (
          <div className="row justify-end gap-2">
            <span className="num muted">{fmtNumber(r.binWeightKg, { maximumFractionDigits: 1 })} / {fmtNumber(r.maxWeightKg, { maximumFractionDigits: 1 })}</span>
            <Badge tone={tone}>{fmtNumber(pct, { maximumFractionDigits: 0 })}%</Badge>
          </div>
        );
      },
    },
  ], [t, units.data]);

  const table = useDataTable(columns, { sort: { id: 'bin', dir: 1 } });

  return (
    <div>
      <FilterBar
        search={{ value: filters.q, onChange: filters.setQ, placeholder: t('wms.balances.searchPlaceholder') }}
        filters={filters}
        sort={{ options: columns.filter(c => c.value).map(c => ({ id: c.id, name: c.header })), value: table.sort.id, dir: table.sort.dir, onChange: table.setSort }}
        columns={columnsMenu(columns, table)}
        extra={<>
          <Select
            size="sm"
            aria-label={t('wms.balances.col.zone')}
            value={zoneId || 'all'}
            onValueChange={v => setZoneId(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.balances.allZones') }, ...(zones.data ?? []).map(z => ({ value: z.id, label: `${z.code} · ${z.name}` }))]}
          />
          <Select
            size="sm"
            aria-label={t('wms.balances.col.rack')}
            value={rackId || 'all'}
            onValueChange={v => setRackId(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.balances.allRacks') }, ...(racks.data ?? []).map(r => ({ value: r.id, label: r.code }))]}
          />
          <Select
            size="sm"
            aria-label="ABC"
            value={abcClass || 'all'}
            onValueChange={v => setAbcClass(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.balances.allAbc') }, ...ABC_CLASSES.map(c => ({ value: c, label: `ABC: ${c}` }))]}
          />
          <Select
            size="sm"
            aria-label="XYZ"
            value={xyzClass || 'all'}
            onValueChange={v => setXyzClass(v === 'all' ? '' : v)}
            options={[{ value: 'all', label: t('wms.balances.allXyz') }, ...XYZ_CLASSES.map(c => ({ value: c, label: `XYZ: ${c}` }))]}
          />
        </>}
      />
      {balances.isPending ? (
        <div className="p-4"><Skeleton w="100%" h={48} /></div>
      ) : (
        <DataTable
          aria-label={t('wms.tabs.balances')}
          columns={columns}
          rows={balances.data ?? []}
          table={table}
          getId={r => `${r.binId}:${r.productId}`}
          empty={<p className="muted p-4">{t('wms.balances.empty')}</p>}
        />
      )}
    </div>
  );
}
