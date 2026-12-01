/* Вкладка «Сверка счетов ТК» (задача 1215): запуск сверки начислений провайдера с расчётными суммами и журнал расхождений. */
import * as React from 'react';
import { Link } from 'react-router';
import { FileCheck2, RefreshCw } from 'lucide-react';
import { CARRIER_PROVIDERS, type CarrierProviderId } from '@erp/shared';
import { Alert, Badge, Button, EmptyState, Field, Input, Select, Skeleton, toast, type Tone } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { DateInput } from '@/components/erp/date-picker';
import { fmtAmount, useT } from '@/i18n';
import { fmtDate, iso, parse, today } from '../../lib/dates';
import { useIsAdmin } from '../../catalog/data';
import { useDocsApi } from '../../docs/data';
import { useCarrierProviders, useCarrierReconciliations, type CarrierReconciliationItem } from '../../docs/delivery-data';

const ALL = 'all';
const STATUS_TONE: Record<CarrierReconciliationItem['status'], Tone> = {
  matched: 'green',
  mismatch: 'red',
  unmatched: 'amber',
};

export function CarrierReconciliationTab() {
  const t = useT();
  const isAdmin = useIsAdmin();
  const api = useDocsApi();
  const providers = useCarrierProviders();
  const providerList = providers.data ?? [];

  const [provider, setProvider] = React.useState<string>(providerList[0]?.id ?? 'cdek');
  const [statusFilter, setStatusFilter] = React.useState<string>(ALL);
  const [from, setFrom] = React.useState(iso(new Date(today().getFullYear(), today().getMonth(), 1)));
  const [to, setTo] = React.useState(iso(today()));
  const [invoiceNumber, setInvoiceNumber] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (providerList.length && !providerList.some(p => p.id === provider)) {
      setProvider((providerList.find(p => p.configured) ?? providerList[0])!.id);
    }
  }, [providerList, provider]);

  const list = useCarrierReconciliations(
    { provider: provider === ALL ? undefined : provider, status: statusFilter === ALL ? undefined : statusFilter },
    isAdmin,
  );
  const rows = list.data?.items ?? [];

  const runReconcile = async () => {
    if (!isAdmin || !provider || provider === ALL) return;
    setBusy(true);
    const r = (await api('POST', `/deliveries/carriers/${provider}/reconcile`, {
      from,
      to,
      invoiceNumber: invoiceNumber.trim() || undefined,
    })) as { summary?: { total: number } } | null;
    setBusy(false);
    if (r?.summary) {
      toast(t('delivery.carrier.reconcileDone', { total: r.summary.total }));
      void list.refetch();
    }
  };

  const columns = React.useMemo<Column<CarrierReconciliationItem>[]>(
    () => [
      { id: 'createdAt', header: t('delivery.carrier.reconcileCol.createdAt'), width: 110, value: r => r.createdAt, cell: r => <span className="num">{fmtDate(parse(r.createdAt.slice(0, 10)))}</span> },
      { id: 'provider', header: t('delivery.carrier.reconcileCol.provider'), width: 130, value: r => r.provider, cell: r => <span>{CARRIER_PROVIDERS[r.provider]?.name ?? r.provider}</span> },
      { id: 'invoice', header: t('delivery.carrier.reconcileCol.invoice'), width: 130, value: r => r.invoiceNumber, cell: r => <span className="num">{r.invoiceNumber || '—'}</span> },
      { id: 'tracking', header: t('delivery.carrier.reconcileCol.tracking'), width: 160, value: r => r.trackingNumber, cell: r => <span className="num">{r.trackingNumber || '—'}</span> },
      {
        id: 'document',
        header: t('delivery.carrier.reconcileCol.document'),
        width: 140,
        value: r => r.documentNumber ?? '',
        cell: r => (r.documentId ? <Link className="crm-link" to={`/documents/${r.documentId}`}>{r.documentNumber ?? r.documentId.slice(0, 8)}</Link> : <span className="faint">—</span>),
      },
      { id: 'expected', header: t('delivery.carrier.reconcileCol.expected'), width: 110, align: 'r', value: r => r.expectedAmount ?? '', cell: r => <span className="num">{r.expectedAmount !== null ? fmtAmount(r.expectedAmount) : '—'}</span> },
      { id: 'billed', header: t('delivery.carrier.reconcileCol.billed'), width: 110, align: 'r', value: r => r.billedAmount, cell: r => <span className="num">{fmtAmount(r.billedAmount)}</span> },
      { id: 'diff', header: t('delivery.carrier.reconcileCol.diff'), width: 110, align: 'r', value: r => r.diffAmount, cell: r => <span className="num">{fmtAmount(r.diffAmount)}</span> },
      {
        id: 'status',
        header: t('delivery.carrier.reconcileCol.status'),
        width: 130,
        value: r => r.status,
        cell: r => <Badge tone={STATUS_TONE[r.status]}>{t(`delivery.carrier.reconcileStatus.${r.status}`)}</Badge>,
      },
    ],
    [t],
  );

  const table = useDataTable(columns, { sort: { id: 'createdAt', dir: -1 } });

  if (!isAdmin) {
    return (
      <div style={{ margin: '0 var(--gutter)' }}>
        <Alert tone="info">{t('delivery.carrier.reconcileAdminOnly')}</Alert>
      </div>
    );
  }

  const matchedCount = rows.filter(r => r.status === 'matched').length;
  const mismatchCount = rows.filter(r => r.status === 'mismatch').length;
  const unmatchedCount = rows.filter(r => r.status === 'unmatched').length;

  return (
    <>
      <section className="panel plain" style={{ margin: '0 var(--gutter) 16px' }}>
        <p className="faint" style={{ fontSize: 12, marginTop: 0 }}>{t('delivery.carrier.reconcileLead')}</p>
        <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <Field label={t('delivery.carrier.provider')}>
            {p => (
              <Select
                id={p.id}
                value={provider}
                onValueChange={setProvider}
                aria-label={t('delivery.carrier.provider')}
                options={providerList.map(x => ({ value: x.id, label: x.name }))}
              />
            )}
          </Field>
          <Field label={t('delivery.list.from')}>{p => <DateInput {...p} value={from} max={to} onChange={v => setFrom(v || from)} required />}</Field>
          <Field label={t('delivery.list.to')}>{p => <DateInput {...p} value={to} min={from} onChange={v => setTo(v || to)} required />}</Field>
          <Field label={t('delivery.carrier.reconcileInvoice')}>
            {p => <Input {...p} value={invoiceNumber} onChange={e => setInvoiceNumber(e.target.value)} />}
          </Field>
          <Field label={t('delivery.list.statusFilter')}>
            {p => (
              <Select
                id={p.id}
                value={statusFilter}
                onValueChange={setStatusFilter}
                aria-label={t('delivery.list.statusFilter')}
                options={[
                  { value: ALL, label: t('delivery.list.allStatuses') },
                  { value: 'matched', label: t('delivery.carrier.reconcileStatus.matched') },
                  { value: 'mismatch', label: t('delivery.carrier.reconcileStatus.mismatch') },
                  { value: 'unmatched', label: t('delivery.carrier.reconcileStatus.unmatched') },
                ]}
              />
            )}
          </Field>
          <Button size="sm" variant="primary" disabled={busy || !provider} onClick={() => void runReconcile()}>
            <RefreshCw size={13} />
            {t('delivery.carrier.reconcileRun')}
          </Button>
        </div>
        {rows.length > 0 && (
          <div className="row" style={{ gap: 12, marginTop: 12, fontSize: 12 }}>
            <Badge tone="neutral">{t('delivery.carrier.summaryTotal')}: {rows.length}</Badge>
            <Badge tone="green">{t('delivery.carrier.summaryMatched')}: {matchedCount}</Badge>
            <Badge tone="red">{t('delivery.carrier.summaryMismatch')}: {mismatchCount}</Badge>
            <Badge tone="amber">{t('delivery.carrier.summaryUnmatched')}: {unmatchedCount}</Badge>
          </div>
        )}
      </section>
      {list.isPending ? (
        <div style={{ padding: 16 }}>
          <Skeleton w="100%" h={36} />
        </div>
      ) : (
        <DataTable
          aria-label={t('delivery.carrier.reconcileTitle')}
          columns={columns}
          rows={rows}
          table={table}
          getId={r => r.id}
          empty={<EmptyState icon={<FileCheck2 size={20} />} title={t('delivery.carrier.reconcileEmpty')} />}
        />
      )}
    </>
  );
}
