import * as React from 'react';
import { Link } from 'react-router';
import { PhoneCall, PhoneIncoming, PhoneMissed, PhoneOutgoing, Search } from 'lucide-react';
import { CALL_DIRECTIONS, CALL_STATUSES, type CrmCallsListQuery } from '@erp/shared';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { Alert, Button, EmptyState, Field, Input, Select, Skeleton } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { useWorkspace } from '../data/store';
import { useSectionAccess } from '../positions/access';
import { CallDetails, CallStatusBadge, formatCallDuration } from './CallDetails';
import { useTelephonyCalls, type TelephonyCall } from './telephony-data';
import { callRecords } from './telephony-links';
import { useCrm } from './store';

const PAGE_SIZE = 50;
const ALL = 'all';
const INITIAL_FILTERS: CrmCallsListQuery = { limit: PAGE_SIZE, offset: 0 };

function CallDirectionIcon({ call }: { call: TelephonyCall }) {
  const t = useT();
  const label = t(`telephony.direction.${call.direction}`);
  const isMissed = call.status === 'missed';
  const Icon = isMissed ? PhoneMissed : call.direction === 'in' ? PhoneIncoming : PhoneOutgoing;
  const color = isMissed ? 'var(--red, #dc2626)' : call.direction === 'in' ? 'var(--green, #16a34a)' : 'var(--accent, #2563eb)';
  return (
    <span className="flex items-center justify-center" title={label} aria-label={label} style={{ color }}>
      <Icon size={16} aria-hidden />
    </span>
  );
}

function CallClient({ call, canOpen, names }: { call: TelephonyCall; canOpen: ReturnType<typeof useSectionAccess>['id']; names: ReadonlyMap<string, string> }) {
  const t = useT();
  const phone = (call.direction === 'in' ? call.fromNumber : call.toNumber) || call.phoneNorm;
  const person = callRecords(call).find(r => r.kind === 'contact' || r.kind === 'lead');
  const personName = person ? (person.name || names.get(person.id) || t(`telephony.entity.${person.kind}`)) : null;

  if (!person || !personName) {
    return <span className="num font-semibold">{phone || t('telephony.journal.unknownNumber')}</span>;
  }
  return (
    <div className="grid gap-0.5">
      {canOpen(person.section) ? (
        <Link className="crm-link font-semibold break-words" to={person.href}>{personName}</Link>
      ) : (
        <span className="font-semibold break-words">{personName}</span>
      )}
      <span className="num muted text-xs">{phone || t('telephony.journal.unknownNumber')}</span>
    </div>
  );
}

function CallCompanyDeal({ call, canOpen, names }: { call: TelephonyCall; canOpen: ReturnType<typeof useSectionAccess>['id']; names: ReadonlyMap<string, string> }) {
  const t = useT();
  const items = callRecords(call).filter(r => (r.kind === 'company' || r.kind === 'deal') && canOpen(r.section));
  if (!items.length) return <span className="muted">—</span>;
  return (
    <div className="grid gap-0.5">
      {items.map(record => (
        <Link key={record.kind} className={record.kind === 'deal' ? 'crm-link muted text-xs break-words' : 'crm-link break-words'} to={record.href}>
          {record.name || names.get(record.id) || t(`telephony.entity.${record.kind}`)}
        </Link>
      ))}
    </div>
  );
}

export function CallsPage() {
  const t = useT();
  const { data: ws } = useWorkspace();
  const { data: crm } = useCrm();
  const { id: canOpen } = useSectionAccess();
  const names = React.useMemo(() => new Map([...crm.contacts, ...crm.companies, ...crm.deals, ...ws.members].map(record => [record.id, record.name])), [crm.contacts, crm.companies, crm.deals, ws.members]);
  const [search, setSearch] = React.useState('');
  const [filters, setFilters] = React.useState(INITIAL_FILTERS);
  const filter = (patch: Partial<CrmCallsListQuery>) => setFilters(current => ({ ...current, ...patch, offset: 0 }));
  const q = search.trim();
  React.useEffect(() => {
    const timer = setTimeout(() => setFilters(current => (current.q ?? '') === q ? current : { ...current, q, offset: 0 }), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const calls = useTelephonyCalls(filters);
  const total = calls.data?.total ?? 0;
  const offset = filters.offset;
  const searching = q !== (filters.q ?? '');
  React.useEffect(() => {
    if (calls.data && offset > 0 && total <= offset) {
      const last = Math.max(0, Math.ceil(total / PAGE_SIZE) - 1) * PAGE_SIZE;
      setFilters(current => current.offset === offset ? { ...current, offset: last } : current);
    }
  }, [calls.data, offset, total]);

  const columns: Column<TelephonyCall>[] = [
    { id: 'direction', header: '', width: 44, cell: call => <CallDirectionIcon call={call} /> },
    { id: 'client', header: t('telephony.journal.client'), width: 200, cell: call => <CallClient call={call} canOpen={canOpen} names={names} /> },
    { id: 'companyDeal', header: t('telephony.journal.companyDeal'), width: 210, cell: call => <CallCompanyDeal call={call} canOpen={canOpen} names={names} /> },
    { id: 'started', header: t('telephony.journal.startedAt'), width: 150, sortable: false, value: call => call.startedAt ? fmtDateTime(call.startedAt) : '—' },
    { id: 'manager', header: t('telephony.journal.manager'), width: 140, sortable: false, value: call => call.memberName || names.get(call.memberId ?? '') || '—' },
    { id: 'duration', header: t('telephony.journal.duration'), width: 95, sortable: false, value: call => formatCallDuration(call.durationSec ?? call.talkSec) },
    { id: 'status', header: t('common.status'), width: 110, cell: call => <CallStatusBadge status={call.status} /> },
    { id: 'recording', header: t('telephony.journal.recording'), width: 340, grow: true, cell: call => <CallDetails call={call} /> },
  ];
  const table = useDataTable(columns);
  const previous = offset > 0;
  const next = !searching && offset + PAGE_SIZE < total;
  const filtered = !!(q || filters.direction || filters.status || filters.memberId);

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>{t('sections.crmCalls')}</h1>
          <p>{t('telephony.journal.intro')}</p>
        </div>
      </div>
      <div className="mb-3 grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t('telephony.journal.search')}>
          {p => <Input {...p} type="search" icon={<Search size={15} />} value={search} maxLength={120} onChange={e => setSearch(e.target.value)} />}
        </Field>
        <Field label={t('telephony.journal.direction')}>
          {p => <Select {...p} value={filters.direction ?? ALL} onValueChange={value => filter({ direction: CALL_DIRECTIONS.find(direction => direction === value) })}
            options={[{ value: ALL, label: t('common.all') }, ...CALL_DIRECTIONS.map(value => ({ value, label: t(`telephony.direction.${value}`) }))]} />}
        </Field>
        <Field label={t('common.status')}>
          {p => <Select {...p} value={filters.status ?? ALL} onValueChange={value => filter({ status: CALL_STATUSES.find(status => status === value) })}
            options={[{ value: ALL, label: t('common.all') }, ...CALL_STATUSES.map(value => ({ value, label: t(`telephony.status.${value}`) }))]} />}
        </Field>
        <Field label={t('telephony.journal.manager')}>
          {p => <Select {...p} value={filters.memberId ?? ALL} onValueChange={value => filter({ memberId: value === ALL ? undefined : value })}
            options={[{ value: ALL, label: t('common.all') }, ...ws.members.map(m => ({ value: m.id, label: m.name }))]} />}
        </Field>
      </div>
      {calls.isError && <Alert tone="danger" className="mb-3" action={<Button size="sm" onClick={() => void calls.refetch()}>{t('common.retry')}</Button>}>{errorMessage(calls.error)}</Alert>}
      {calls.isPending ? <Skeleton w="100%" h={96} /> : calls.data && (
        <>
          <DataTable aria-label={t('sections.crmCalls')} columns={columns} rows={calls.data.items} table={table} getId={call => call.id}
            renderCard={call => (
              <div className="panel dt-card cursor-default">
                <div className="flex items-start gap-2.5">
                  <div className="pt-0.5"><CallDirectionIcon call={call} /></div>
                  <CallClient call={call} canOpen={canOpen} names={names} />
                </div>
                <dl className="dt-card-kv">
                  {columns.slice(2, -1).map(column => (
                    <React.Fragment key={column.id}>
                      <dt className="faint">{column.header}</dt>
                      <dd className="dt-card-v">{column.cell ? column.cell(call) : column.value?.(call)}</dd>
                    </React.Fragment>
                  ))}
                </dl>
                <CallDetails call={call} />
              </div>
            )}
            empty={<EmptyState size="sm" icon={<PhoneCall />} title={t(filtered ? 'common.noResults' : 'telephony.journal.empty')}
              action={filtered ? <Button size="sm" onClick={() => { setSearch(''); setFilters(INITIAL_FILTERS); }}>{t('common.clearFilters')}</Button> : undefined}>
              {!filtered && t('telephony.journal.emptyHint')}
            </EmptyState>}
          />
          {total > 0 && (
            <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              <span className="muted">{t('telephony.journal.range', { from: fmtNumber(offset + 1), to: fmtNumber(Math.min(offset + calls.data.items.length, total)), total: fmtNumber(total) })}</span>
              <Button size="sm" disabled={!previous || searching} onClick={() => setFilters(current => ({ ...current, offset: Math.max(0, current.offset - PAGE_SIZE) }))}>{t('common.previous')}</Button>
              <Button size="sm" disabled={!next} onClick={() => setFilters(current => ({ ...current, offset: current.offset + PAGE_SIZE }))}>{t('common.next')}</Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
