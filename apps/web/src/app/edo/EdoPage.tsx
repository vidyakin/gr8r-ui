/* Раздел «ЭДО»: обзор, исходящие, входящие документы и журнал синхронизации (задача #1529). */
import * as React from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, RefreshCw, Settings } from 'lucide-react';
import { Badge, Button, EmptyState, Skeleton, Tab, Tabs, TabsList, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime } from '@/i18n/format';
import { useIsAdmin } from '../catalog/data';
import { apiFor, errorMessage, ok } from '../data/api';
import { useWsId } from '../meta/data';
import { EdoIncomingDialog } from './EdoIncomingDialog';

const TABS = ['overview', 'outgoing', 'incoming', 'sync'] as const;
type TabId = (typeof TABS)[number];

const STATUS_TONE: Record<string, 'neutral' | 'accent' | 'green' | 'amber' | 'red'> = {
  signed: 'green',
  sent: 'accent',
  delivered: 'accent',
  awaiting_sign: 'amber',
  rejected: 'red',
  amendment_requested: 'amber',
  revoked: 'red',
  error: 'red',
  ok: 'green',
  running: 'accent',
  auth_expired: 'amber',
};

const edoKey = (ws: string, ...parts: unknown[]) => ['ws', ws, 'edo', ...parts] as const;

export function EdoPage() {
  const t = useT();
  const ws = useWsId();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();
  const [tab, setTab] = React.useState<TabId>('overview');
  const [selectedIncomingId, setSelectedIncomingId] = React.useState<string | null>(null);

  const overview = useQuery({
    queryKey: edoKey(ws, 'overview'),
    queryFn: () => ok(apiFor(ws).edo.overview.$get()),
  });

  const connections = useQuery({
    queryKey: edoKey(ws, 'connections'),
    enabled: isAdmin,
    queryFn: () => ok(apiFor(ws).edo.connections.$get()),
  });

  const docs = useQuery({
    queryKey: edoKey(ws, 'documents', tab),
    enabled: tab === 'outgoing' || tab === 'incoming',
    queryFn: () =>
      ok(
        apiFor(ws).edo.documents.$get({
          query: { direction: tab === 'outgoing' ? 'out' : 'in', limit: '100' },
        }),
      ),
  });

  const runs = useQuery({
    queryKey: edoKey(ws, 'sync-runs'),
    enabled: tab === 'sync',
    queryFn: () => ok(apiFor(ws).edo['sync-runs'].$get({ query: { limit: '50' } })),
  });

  const syncNow = useMutation({
    mutationFn: (connectionId: string) => ok(apiFor(ws).edo.sync.$post({ json: { connectionId } })),
    onSuccess: run => {
      toast.success(t('docs.edo.page.syncDone', { count: String(run.updatedCount) }));
      void qc.invalidateQueries({ queryKey: edoKey(ws) });
    },
    onError: err => toast.error(errorMessage(err)),
  });

  const ov = overview.data;

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('docs.edo.page.title')}</h1>
          <p>{t('docs.edo.page.lead')}</p>
        </div>
        {isAdmin && (
          <div className="acts">
            <Button asChild>
              <Link to="/settings/edo">
                <Settings size={14} />
                {t('sections.settings')}
              </Link>
            </Button>
          </div>
        )}
      </div>

      <div style={{ padding: '0 16px' }}>
        <Tabs value={tab} onValueChange={v => setTab(v as TabId)}>
          <TabsList>
            <Tab value="overview">{t('docs.edo.page.tabs.overview')}</Tab>
            <Tab value="outgoing">{t('docs.edo.page.tabs.outgoing')}</Tab>
            <Tab value="incoming">
              {t('docs.edo.page.tabs.incoming')}
              {ov && ov.inAwaitingSign > 0 && <Badge tone="amber" className="ml-1.5">{ov.inAwaitingSign}</Badge>}
            </Tab>
            <Tab value="sync">{t('docs.edo.page.tabs.sync')}</Tab>
          </TabsList>
        </Tabs>
      </div>

      <div style={{ padding: 16 }}>
        {tab === 'overview' && (
          overview.isPending ? (
            <Skeleton w="100%" h={120} />
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <KpiCard label={t('docs.edo.page.kpi.outTotal')} value={ov?.outTotal ?? 0} sub={`${t('docs.edo.status.signed')}: ${ov?.outSigned ?? 0}`} />
                <KpiCard label={t('docs.edo.page.kpi.inTotal')} value={ov?.inTotal ?? 0} sub={`${t('docs.edo.status.awaiting_sign')}: ${ov?.inAwaitingSign ?? 0}`} />
                <KpiCard label={t('docs.edo.page.kpi.errors')} value={ov?.errors ?? 0} />
                <KpiCard label={t('docs.edo.page.kpi.connections')} value={ov?.connectionsActive ?? 0} sub={ov?.lastSyncAt ? fmtDateTime(ov.lastSyncAt) : '—'} />
              </div>

              {isAdmin && connections.data && connections.data.length > 0 && (
                <div className="sblock boxed space-y-2">
                  <div className="text-sm font-medium">{t('docs.edo.page.connectionsTitle')}</div>
                  {connections.data.map(conn => (
                    <div key={conn.id} className="flex items-center justify-between gap-2 border-t border-[var(--line)] pt-2 text-sm">
                      <div>
                        <span className="font-medium">{conn.organizationName}</span>{' '}
                        <Badge tone={conn.enabled ? 'green' : 'neutral'}>{conn.provider} · {conn.env}</Badge>
                        {conn.lastError && <div className="text-xs text-red-600">{conn.lastError}</div>}
                      </div>
                      <Button
                        disabled={!conn.enabled || syncNow.isPending}
                        onClick={() => syncNow.mutate(conn.id)}
                      >
                        <RefreshCw size={14} />
                        {t('docs.edo.page.syncNow')}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )
        )}

        {(tab === 'outgoing' || tab === 'incoming') && (
          docs.isPending ? (
            <Skeleton w="100%" h={140} />
          ) : !docs.data?.length ? (
            <EmptyState icon={<FileText size={20} />} title={t('docs.edo.page.emptyDocs')} />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--line)] text-left text-xs text-[var(--ink-2)]">
                  <th className="py-2 pr-3">{t('docs.edo.page.colDoc')}</th>
                  <th className="py-2 pr-3">{t('docs.edo.page.colType')}</th>
                  <th className="py-2 pr-3">{t('docs.edo.page.colAmount')}</th>
                  <th className="py-2 pr-3">{t('docs.edo.page.colStatus')}</th>
                  <th className="py-2">{t('docs.edo.page.colDate')}</th>
                </tr>
              </thead>
              <tbody>
                {docs.data.map(d => (
                  <tr key={d.id} className="border-b border-[var(--line)]">
                    <td className="py-2 pr-3 font-medium">
                      {tab === 'incoming' ? (
                        <button type="button" className="crm-link text-left" onClick={() => setSelectedIncomingId(d.id)}>
                          {d.docNumber || d.fileName || d.id.slice(0, 8)}
                        </button>
                      ) : d.sourceDocId ? (
                        <Link className="crm-link" to={`/documents/${d.sourceDocId}`}>{d.docNumber || d.fileName || d.id.slice(0, 8)}</Link>
                      ) : (
                        d.docNumber || d.fileName || d.id.slice(0, 8)
                      )}
                    </td>
                    <td className="py-2 pr-3">{d.docType.toUpperCase()}{d.updFunction ? ` (${d.updFunction})` : ''}</td>
                    <td className="py-2 pr-3">{d.totalAmount ?? '—'}</td>
                    <td className="py-2 pr-3">
                      <Badge tone={STATUS_TONE[d.status] ?? 'neutral'}>
                        {t(`docs.edo.status.${d.status}` as Parameters<typeof t>[0])}
                      </Badge>
                    </td>
                    <td className="py-2 text-xs text-[var(--ink-2)]">{fmtDateTime(d.sentAt ?? d.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}

        {tab === 'sync' && (
          runs.isPending ? (
            <Skeleton w="100%" h={120} />
          ) : !runs.data?.length ? (
            <EmptyState icon={<RefreshCw size={20} />} title={t('docs.edo.page.emptyRuns')} />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--line)] text-left text-xs text-[var(--ink-2)]">
                  <th className="py-2 pr-3">{t('docs.edo.page.colDate')}</th>
                  <th className="py-2 pr-3">{t('docs.edo.page.colStatus')}</th>
                  <th className="py-2 pr-3">{t('docs.edo.page.colFetched')}</th>
                  <th className="py-2">{t('docs.edo.page.colError')}</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.map(r => (
                  <tr key={r.id} className="border-b border-[var(--line)]">
                    <td className="py-2 pr-3 text-xs">{fmtDateTime(r.startedAt)}</td>
                    <td className="py-2 pr-3"><Badge tone={STATUS_TONE[r.status] ?? 'neutral'}>{r.status}</Badge></td>
                    <td className="py-2 pr-3">{r.fetchedCount} / {r.updatedCount}</td>
                    <td className="py-2 text-xs text-red-600">{r.errorText ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>
      <EdoIncomingDialog edoDocId={selectedIncomingId} onClose={() => setSelectedIncomingId(null)} />
    </div>
  );
}

function KpiCard({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="sblock boxed">
      <div className="text-xs text-[var(--ink-2)]">{label}</div>
      <div className="mt-1 text-2xl font-semibold">{value}</div>
      {sub && <div className="mt-1 text-xs text-[var(--ink-2)]">{sub}</div>}
    </div>
  );
}
