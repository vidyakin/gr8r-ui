import * as React from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ScanBarcode } from 'lucide-react';
import { MARKING_CODE_STATUSES, type MarkingCodeStatus } from '@erp/shared';
import { Alert, Badge, Button, EmptyState, Input, Select, Skeleton } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { cn } from '@/lib/utils';
import { useIsAdmin } from '../catalog/data';
import { apiFor, errorMessage, ok } from '../data/api';
import { useModuleReady } from '../licensing/data';
import { useWsId } from '../meta/data';
import { markingKey, type MarkingCodesPage } from './data';
import { MarkingOrdersTab } from './MarkingOrdersTab';

const PAGE_SIZE = 50;
/** Вкладки раздела: реестр кодов и заказы кодов (п. 7–8 плана). Держим в состоянии страницы: это один экран */
const TABS = ['codes', 'orders'] as const;
type Tab = (typeof TABS)[number];

export function MarkingPage() {
  const t = useT();
  const ws = useWsId();
  const isAdmin = useIsAdmin();
  const enabled = useModuleReady('marking');
  const [tab, setTab] = React.useState<Tab>('codes');

  return (
    <div className="page flush">
      <div className="ph">
        <div><h1>{t('sections.marking')}</h1><p>{tab === 'codes' ? t('marking.registry') : t('marking.ordersLead')}</p></div>
        {isAdmin && <div className="acts"><Button asChild><Link to="/settings/marking">{t('sections.settings')}</Link></Button></div>}
      </div>
      <nav className="tabs" aria-label={t('sections.marking')}>
        {TABS.map(value => (
          <button key={value} type="button" className={cn('tab', tab === value && 'on')} aria-current={tab === value ? 'page' : undefined}
            onClick={() => setTab(value)}>
            {t(`marking.tabs.${value}`)}
          </button>
        ))}
      </nav>
      {tab === 'codes' ? <CodesRegistry ws={ws} enabled={enabled} /> : <MarkingOrdersTab ws={ws} isAdmin={isAdmin} />}
    </div>
  );
}

/** Реестр кодов: поиск по коду и фильтр по статусу (Волна 1) */
function CodesRegistry({ ws, enabled }: { ws: string; enabled: boolean }) {
  const t = useT();
  const [search, setSearch] = React.useState('');
  const [q, setQ] = React.useState('');
  const [status, setStatus] = React.useState<MarkingCodeStatus | 'all'>('all');
  const [offset, setOffset] = React.useState(0);
  const query = { q: q || undefined, status: status === 'all' ? undefined : status, limit: String(PAGE_SIZE), offset: String(offset) };
  const codes = useQuery({
    queryKey: [...markingKey(ws), 'codes', query],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.codes.$get({ query })),
  });
  const columns: Column<MarkingCodesPage['items'][number]>[] = [
    { id: 'code', header: t('marking.shortCode'), width: 300, cell: code => <span className="mono">{code.shortCode}</span> },
    { id: 'gtin', header: t('marking.gtin'), width: 150, cell: code => <span className="mono">{code.gtin}</span> },
    { id: 'group', header: t('marking.groupLabel'), width: 220, cell: code => t(`marking.groups.${code.markingGroup}`) },
    { id: 'status', header: t('common.status'), width: 150, cell: code => <Badge>{t(`marking.status.${code.status}`)}</Badge> },
    { id: 'owner', header: t('marking.ownerInn'), width: 150, cell: code => code.ownerInn ?? '—' },
  ];
  const table = useDataTable(columns);

  return (
    <>
      <form className="flex flex-wrap items-center gap-2 px-4 pb-3" onSubmit={e => { e.preventDefault(); setQ(search.trim()); setOffset(0); }}>
        <Input aria-label={t('marking.searchCode')} placeholder={t('marking.searchCode')} value={search} maxLength={256}
          onChange={e => { setSearch(e.target.value); if (!e.target.value) { setQ(''); setOffset(0); } }} />
        <Select aria-label={t('common.status')} value={status} onValueChange={v => { setStatus(v as typeof status); setOffset(0); }}
          options={[{ value: 'all', label: t('marking.allStatuses') }, ...MARKING_CODE_STATUSES.map(value => ({ value, label: t(`marking.status.${value}`) }))]} />
        <Button type="submit">{t('sections.search')}</Button>
      </form>
      {codes.isError ? <Alert tone="danger">{errorMessage(codes.error)}</Alert> : codes.isPending ? <Skeleton w="100%" h={60} /> : (
        <DataTable columns={columns} rows={codes.data.items} table={table} getId={row => row.id} showTotals={false}
          aria-label={t('marking.registry')} empty={<EmptyState icon={<ScanBarcode size={20} />} title={t('marking.noCodes')} />}
          footer={(offset > 0 || codes.data.total > PAGE_SIZE) && <div className="flex items-center gap-3">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{t('marking.previous')}</Button>
            <span>{fmtNumber(codes.data.total)}</span>
            <Button size="sm" disabled={offset + PAGE_SIZE >= codes.data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>{t('marking.next')}</Button>
          </div>} />
      )}
    </>
  );
}
