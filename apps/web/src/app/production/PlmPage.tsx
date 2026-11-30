/* PLM Exchange: обмен инженерными данными с PLM.
   Шапка раздела — шаблоны пакета и демо-пакет одним нажатием; вкладки — буфер импорта и реестр связей.
   Доступ к модулю проверяет лицензия (как в «Маркировке»), данные — /plm/* (apps/api/src/routes/plm.ts). */
import * as React from 'react';
import { Link } from 'react-router';
import { FileJson, FileSpreadsheet, FileStack, PackagePlus } from 'lucide-react';
import { Button, EmptyState, Skeleton, Tab, Tabs, TabsList, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useLicense, useModuleReady } from '../licensing/data';
import { useWsId } from '../meta/data';
import { PlmBatchesTab } from './PlmBatchesTab';
import { PlmLinksTab } from './PlmLinksTab';
import { downloadPlmTemplate, useUploadPlmDemo } from './plm-data';

type PlmTab = 'batches' | 'links';

export function PlmPage() {
  const t = useT();
  const ws = useWsId();
  const license = useLicense();
  const enabled = useModuleReady('plm');
  const [tab, setTab] = React.useState<PlmTab>('batches');
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [downloading, setDownloading] = React.useState<'json' | 'xlsx' | null>(null);
  const demo = useUploadPlmDemo();

  const template = async (format: 'json' | 'xlsx') => {
    setDownloading(format);
    try {
      await downloadPlmTemplate(ws, format);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setDownloading(null);
    }
  };

  return (
    <div className="page wide">
      <div className="ph">
        <div>
          <h1>{t('sections.plm')}</h1>
          <p>{t('plm.lead')}</p>
        </div>
        <div className="acts">
          <Button variant="ghost" disabled={downloading !== null} onClick={() => void template('json')}>
            <FileJson size={15} /> {t('plm.templateJson')}
          </Button>
          <Button variant="ghost" disabled={downloading !== null} onClick={() => void template('xlsx')}>
            <FileSpreadsheet size={15} /> {t('plm.templateXlsx')}
          </Button>
          <Button
            title={t('plm.demoPackHint')}
            disabled={demo.isPending || !enabled}
            onClick={() => demo.mutate(undefined, {
              onSuccess: batch => {
                setTab('batches');
                setOpenId(batch.id);
                toast(t('plm.demoPackDone', { name: batch.filename ?? batch.source }));
              },
              onError: e => toast.error(errorMessage(e)),
            })}
          >
            <PackagePlus size={15} /> {demo.isPending ? t('plm.upload.uploading') : t('plm.demoPack')}
          </Button>
          <Button asChild variant="ghost">
            <Link to="/production">{t('plm.openItems')}</Link>
          </Button>
        </div>
      </div>

      {license.isPending ? <Skeleton w="100%" h={160} /> : !enabled ? (
        <EmptyState icon={<FileStack size={20} />} title={t('licensing.disabled.title')}>
          {t('licensing.disabled.body', { module: t('licensing.modules.plm.name') })}
        </EmptyState>
      ) : (
        <div className="stack" style={{ gap: 12 }}>
          <Tabs value={tab} onValueChange={value => setTab(value as PlmTab)}>
            <TabsList aria-label={t('sections.plm')}>
              <Tab value="batches">{t('plm.tabs.batches')}</Tab>
              <Tab value="links">{t('plm.tabs.links')}</Tab>
            </TabsList>
          </Tabs>
          {tab === 'batches'
            ? <PlmBatchesTab openId={openId} onOpen={setOpenId} />
            : <PlmLinksTab />}
        </div>
      )}
    </div>
  );
}