/* Раздел «Маркировка» (задачи 1378, 1380): обзор, заказы кодов, реестр кодов, документы ЧЗ и журнал синхронизации. */
import * as React from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { PackageX, ScanBarcode } from 'lucide-react';
import { Button, EmptyState, Skeleton, Tab, Tabs, TabsList } from '@/components/ui';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { apiFor, ok } from '../data/api';
import { useLicense, useModuleReady } from '../licensing/data';
import { useWsId } from '../meta/data';
import { SECTIONS } from '../routes';
import { markingKey } from './data';
import { MarkingCodesTab } from './MarkingCodesTab';
import { MarkingDocsTab } from './MarkingDocsTab';
import { MarkingOrdersTab } from './MarkingOrdersTab';
import { MarkingOverviewTab } from './MarkingOverviewTab';
import { MarkingSyncTab } from './MarkingSyncTab';
import { MarkingUnintroducedTab } from './MarkingUnintroducedTab';

const TABS = ['overview', 'orders', 'codes', 'documents', 'unintroduced', 'sync'] as const;
type TabId = (typeof TABS)[number];

function tabFromPath(pathname: string): TabId | null {
  if (pathname === SECTIONS.markingCodes.path) return 'codes';
  return null;
}

export function MarkingPage() {
  const t = useT();
  const ws = useWsId();
  const isAdmin = useIsAdmin();
  const license = useLicense();
  const enabled = useModuleReady('marking');
  const location = useLocation();
  const [tab, setTab] = React.useState<TabId>(() => tabFromPath(location.pathname) ?? 'overview');

  React.useEffect(() => {
    const fromPath = tabFromPath(location.pathname);
    if (fromPath) setTab(fromPath);
  }, [location.pathname]);

  const overview = useQuery({
    queryKey: [...markingKey(ws), 'overview', null],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.overview.$get({ query: {} })),
    staleTime: 30_000,
  });
  const registry = overview.data ? Object.values(overview.data.counts).reduce((sum, n) => sum + n, 0) : 0;

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>{t('sections.marking')}</h1>
          <p>{tab === 'orders' ? t('marking.ordersLead') : t(`marking.lead.${tab}`)}</p>
        </div>
        {isAdmin && <div className="acts"><Button asChild><Link to="/settings/marking">{t('sections.settings')}</Link></Button></div>}
      </div>
      {license.isPending ? <Skeleton w="100%" h={160} /> : !enabled ? (
        <EmptyState icon={<PackageX size={20} />} title={t('licensing.disabled.title')}>
          {t('licensing.disabled.body', { module: t('licensing.modules.marking.name') })}
        </EmptyState>
      ) : (
        <>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Tabs value={tab} onValueChange={value => setTab(value as TabId)}>
              <TabsList>
                <Tab value="overview">{t('marking.tabs.overview')}</Tab>
                <Tab value="orders">{t('marking.tabs.orders')}</Tab>
                <Tab value="codes" count={registry || undefined}>{t('marking.tabs.codes')}</Tab>
                <Tab value="documents">{t('marking.tabs.documents')}</Tab>
                <Tab value="unintroduced">{t('marking.tabs.unintroduced')}</Tab>
                <Tab value="sync">{t('marking.tabs.sync')}</Tab>
              </TabsList>
            </Tabs>
            <Link to={SECTIONS.markingScanQueue.path} className="btn btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <ScanBarcode size={14} />
              {t('marking.scanQueue.title')}
            </Link>
          </div>
          <div style={{ marginTop: 14 }}>
            {tab === 'orders' ? <MarkingOrdersTab ws={ws} isAdmin={isAdmin} />
              : tab === 'codes' ? <MarkingCodesTab />
                : tab === 'documents' ? <MarkingDocsTab />
                  : tab === 'unintroduced' ? <MarkingUnintroducedTab />
                    : tab === 'sync' ? <MarkingSyncTab />
                    : <MarkingOverviewTab />}
          </div>
        </>
      )}
    </div>
  );
}
