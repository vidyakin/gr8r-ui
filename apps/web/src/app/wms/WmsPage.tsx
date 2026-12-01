/* Экран адресного хранения (WMS, задача 1218): выбор склада с useBins и 4 вкладки (структура, остатки, правила, ABC/XYZ). */
import * as React from 'react';
import { Link } from 'react-router';
import { Warehouse as WarehouseIcon } from 'lucide-react';
import { Button, EmptyState, Select, Skeleton, Tab, Tabs, TabsContent, TabsList } from '@/components/ui';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { useSession } from '../data/session';
import { useWarehouses } from '../docs/data';
import { WmsAbcXyzTab } from './WmsAbcXyzTab';
import { WmsBalancesTab } from './WmsBalancesTab';
import { WmsOrdersTab } from './WmsOrdersTab';
import { WmsPutawayTab } from './WmsPutawayTab';
import { WmsStructureTab } from './WmsStructureTab';
import { WmsTasksTab } from './WmsTasksTab';
import { WmsWavesTab } from './WmsWavesTab';

export function WmsPage() {
  const t = useT();
  const isAdmin = useIsAdmin();
  const { active } = useSession();
  const canOperate = active?.role !== 'guest';
  const warehouses = useWarehouses();
  const binWarehouses = React.useMemo(() => (warehouses.data ?? []).filter(w => w.useBins && !w.archivedAt), [warehouses.data]);
  const [selectedId, setSelectedId] = React.useState('');
  const [tab, setTab] = React.useState('structure');

  React.useEffect(() => {
    if (!binWarehouses.length) return;
    if (!selectedId || !binWarehouses.some(w => w.id === selectedId)) {
      const def = binWarehouses.find(w => w.isDefault) ?? binWarehouses[0]!;
      setSelectedId(def.id);
    }
  }, [binWarehouses, selectedId]);

  const activeWarehouseId = binWarehouses.some(w => w.id === selectedId) ? selectedId : (binWarehouses[0]?.id ?? '');

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('wms.title')}</h1>
          <p>{t('wms.lead')}</p>
        </div>
        {binWarehouses.length > 0 && (
          <div className="acts" style={{ minWidth: 220 }}>
            <Select
              aria-label={t('wms.warehouseLabel')}
              value={activeWarehouseId}
              onValueChange={setSelectedId}
              options={binWarehouses.map(w => ({ value: w.id, label: w.name }))}
            />
          </div>
        )}
      </div>

      {warehouses.isPending ? (
        <div className="p-4"><Skeleton w="100%" h={48} /></div>
      ) : binWarehouses.length === 0 ? (
        <EmptyState
          icon={<WarehouseIcon size={20} />}
          title={t('wms.noWarehouses')}
          action={<Button asChild variant="primary" size="sm"><Link to="/settings/warehouses">{t('wms.openSettings')}</Link></Button>}
        >
          {t('wms.noWarehousesHint')}
        </EmptyState>
      ) : (
        <Tabs value={tab} onValueChange={setTab}>
          <div style={{ padding: '0 16px' }}>
            <TabsList>
              <Tab value="structure">{t('wms.tabs.structure')}</Tab>
              <Tab value="balances">{t('wms.tabs.balances')}</Tab>
              <Tab value="orders">{t('wms.tabs.orders')}</Tab>
              <Tab value="tasks">{t('wms.tabs.tasks')}</Tab>
              <Tab value="waves">{t('wms.tabs.waves')}</Tab>
              <Tab value="putaway">{t('wms.tabs.putaway')}</Tab>
              <Tab value="abcXyz">{t('wms.tabs.abcXyz')}</Tab>
            </TabsList>
          </div>
          <TabsContent value="structure">
            <WmsStructureTab warehouseId={activeWarehouseId} editable={isAdmin} />
          </TabsContent>
          <TabsContent value="balances">
            <WmsBalancesTab warehouseId={activeWarehouseId} />
          </TabsContent>
          <TabsContent value="orders">
            <WmsOrdersTab warehouseId={activeWarehouseId} canOperate={canOperate} />
          </TabsContent>
          <TabsContent value="tasks">
            <WmsTasksTab warehouseId={activeWarehouseId} canOperate={canOperate} />
          </TabsContent>
          <TabsContent value="waves">
            <WmsWavesTab warehouseId={activeWarehouseId} canOperate={canOperate} />
          </TabsContent>
          <TabsContent value="putaway">
            <WmsPutawayTab warehouseId={activeWarehouseId} editable={isAdmin} />
          </TabsContent>
          <TabsContent value="abcXyz">
            <WmsAbcXyzTab warehouseId={activeWarehouseId} editable={isAdmin} />
          </TabsContent>
        </Tabs>
      )}
    </div>
  );
}
