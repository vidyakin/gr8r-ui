/* Раздел «Маркировка» (задача 1380, docs/plans/2026-11-07-marking.md, п. 13): обзор, реестр кодов, документы ЧЗ
   и журнал синхронизации. Раздел меню «Коды маркировки» открывает страницу сразу на реестре.
   Вкладку «Заказы кодов» добавит задача 1378 — для неё оставлен слот в списке вкладок. */
import * as React from 'react';
import { Link, useLocation } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { PackageX } from 'lucide-react';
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
import { MarkingOverviewTab } from './MarkingOverviewTab';
import { MarkingSyncTab } from './MarkingSyncTab';

/** Вкладки раздела. Слот «Заказы кодов» (задача 1378): добавить 'orders' в TABS, <Tab value="orders"> и содержимое ниже. */
const TABS = ['overview', 'codes', 'documents', 'sync'] as const;
type TabId = (typeof TABS)[number];

/** Путь раздела задаёт стартовую вкладку: «Коды маркировки» открывается сразу реестром */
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
  // Переход по пункту меню меняет адрес, но та же страница остаётся смонтированной — вкладку берём из адреса
  React.useEffect(() => {
    const fromPath = tabFromPath(location.pathname);
    if (fromPath) setTab(fromPath);
  }, [location.pathname]);

  // Счётчик для бейджа реестра: ключ совпадает с ключом обзора, отдельного запроса нет
  const overview = useQuery({
    queryKey: [...markingKey(ws), 'overview', null],
    enabled,
    queryFn: () => ok(apiFor(ws).marking.overview.$get({ query: {} })),
    staleTime: 30_000,
  });
  const registry = overview.data ? Object.values(overview.data.counts).reduce((sum, n) => sum + n, 0) : 0;

  return (
    <div className="page flush">
      <div className="ph">
        <div><h1>{t('sections.marking')}</h1><p>{t(`marking.lead.${tab}`)}</p></div>
        {isAdmin && <div className="acts"><Button asChild><Link to="/settings/marking">{t('sections.settings')}</Link></Button></div>}
      </div>
      {license.isPending ? <Skeleton w="100%" h={160} /> : !enabled ? (
        <div style={{ padding: 16 }}>
          <EmptyState icon={<PackageX size={20} />} title={t('licensing.disabled.title')}>
            {t('licensing.disabled.body', { module: t('licensing.modules.marking.name') })}
          </EmptyState>
        </div>
      ) : (
        <>
          <div style={{ padding: '0 16px' }}>
            <Tabs value={tab} onValueChange={value => setTab(value as TabId)}>
              <TabsList>
                <Tab value="overview">{t('marking.tabs.overview')}</Tab>
                <Tab value="codes" count={registry || undefined}>{t('marking.tabs.codes')}</Tab>
                <Tab value="documents">{t('marking.tabs.documents')}</Tab>
                <Tab value="sync">{t('marking.tabs.sync')}</Tab>
              </TabsList>
            </Tabs>
          </div>
          <div className="pane" style={{ marginTop: 12 }}>
            {tab === 'codes' ? <MarkingCodesTab /> : tab === 'documents' ? <MarkingDocsTab /> : tab === 'sync' ? <MarkingSyncTab /> : <MarkingOverviewTab />}
          </div>
        </>
      )}
    </div>
  );
}