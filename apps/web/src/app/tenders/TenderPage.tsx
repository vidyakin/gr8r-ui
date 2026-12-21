/* Карточка тендера: шапка, сводка сметы, конверсия в объект и вкладки «Обзор», «Смета и оцифровка», «Переторжки». */
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Archive, ArrowRight, Calculator, CheckCircle2, RotateCcw } from 'lucide-react';
import { Badge, Button, Dialog, DialogContent, EmptyState, Field, Input, Skeleton, Tab, Tabs, TabsContent, TabsList, toast } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useCanWrite } from '../meta/custom-fields';
import { EstimateTab } from '../objects/EstimateTab';
import { SECTIONS } from '../routes';
import { useTender, useTenderApi } from './data';
import { TenderFilesTab } from './TenderFilesTab';
import { TenderOverviewTab } from './TenderOverviewTab';
import { TenderRoundsTab } from './TenderRoundsTab';

export function TenderPage() {
  const { id } = useParams();
  const t = useT();
  const navigate = useNavigate();
  const canWrite = useCanWrite();
  const q = useTender(id);
  const api = useTenderApi();
  const [tab, setTab] = React.useState('overview');
  const [convertOpen, setConvertOpen] = React.useState(false);
  const [objNumber, setObjNumber] = React.useState('');
  const [objName, setObjName] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const tender = q.data;

  React.useEffect(() => {
    if (tender && convertOpen) {
      setObjNumber(tender.number.replace(/^TND-/, 'OBJ-'));
      setObjName(tender.title);
    }
  }, [tender, convertOpen]);

  if (q.isLoading) return <div className="page"><Skeleton style={{ height: 260, display: 'block' }} /></div>;
  if (!tender) return <div className="page"><EmptyState icon={<Calculator size={20} />} title={t('tenders.empty')} /></div>;

  const isConverted = tender.objectId !== null && tender.objectIsDraft === false;

  const startEstimate = async () => {
    setBusy(true);
    try {
      await api.ensureEstimateObject(tender.id);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const convert = async () => {
    setBusy(true);
    try {
      const res = await api.convert(tender.id, { objectNumber: objNumber.trim() || undefined, objectName: objName.trim() || undefined });
      toast.success(t('tenders.convertDone'));
      setConvertOpen(false);
      void navigate(`${SECTIONS.objects.path}/${res.objectId}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    try {
      if (tender.archivedAt) {
        await api.restore(tender.id);
        toast.success(t('tenders.restored'));
      } else {
        await api.archive(tender.id);
        toast.success(t('tenders.archived'));
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="page col" style={{ gap: 16 }}>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div className="col" style={{ gap: 4 }}>
          <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0 }}>{tender.number}</h1>
            <Badge tone="neutral">{t(`tenders.type.${tender.tenderType}`)}</Badge>
            <Badge tone={tender.stage === 'won' ? 'green' : tender.stage === 'lost' ? 'red' : 'accent'}>{t(`tenders.stage.${tender.stage}`)}</Badge>
            {isConverted && tender.objectId && (
              <Link to={`${SECTIONS.objects.path}/${tender.objectId}`} style={{ fontSize: 13 }}>
                <CheckCircle2 size={14} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                {t('tenders.convertedTo')} {tender.objectNumber}
              </Link>
            )}
          </div>
          <div className="muted">{tender.title}</div>
        </div>
        <div className="row" style={{ gap: 8 }}>
          <Button variant="ghost" onClick={() => void toggleArchive()}>
            {tender.archivedAt ? <RotateCcw size={14} /> : <Archive size={14} />}
            {tender.archivedAt ? t('tenders.restore') : t('tenders.archive')}
          </Button>
          {!isConverted && canWrite && (
            <Button variant="primary" onClick={() => setConvertOpen(true)}>
              {t('tenders.convertBtn')}
              <ArrowRight size={14} />
            </Button>
          )}
        </div>
      </div>

      {tender.estimate && (
        <div className="row" style={{ gap: 12, flexWrap: 'wrap' }}>
          <div className="card" style={{ padding: '8px 14px' }}>
            <div className="muted" style={{ fontSize: 11 }}>{t('tenders.summaryRevenue')}</div>
            <div style={{ fontWeight: 600 }}>{fmtAmount(tender.estimate.revenue)}</div>
          </div>
          {tender.estimate.cost !== null && (
            <div className="card" style={{ padding: '8px 14px' }}>
              <div className="muted" style={{ fontSize: 11 }}>{t('tenders.summaryCost')}</div>
              <div style={{ fontWeight: 600 }}>{fmtAmount(tender.estimate.cost)}</div>
            </div>
          )}
          {tender.estimate.margin !== null && (
            <div className="card" style={{ padding: '8px 14px' }}>
              <div className="muted" style={{ fontSize: 11 }}>{t('tenders.summaryMargin')}</div>
              <div style={{ fontWeight: 600 }}>{fmtAmount(tender.estimate.margin)} ({tender.estimate.marginPct}%)</div>
            </div>
          )}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <Tab value="overview">{t('tenders.tabs.overview')}</Tab>
          <Tab value="estimate">{t('tenders.tabs.estimate')}</Tab>
          <Tab value="files">{t('tenders.tabs.files')}</Tab>
          {(tender.allowRebidding || tender.rounds.length > 0) && (
            <Tab value="rounds">{t('tenders.tabs.rounds')} ({tender.rounds.length})</Tab>
          )}
        </TabsList>
        <TabsContent value="overview" style={{ paddingTop: 12 }}>
          <TenderOverviewTab key={`${tender.id}-${tender.updatedAt}`} tender={tender} />
        </TabsContent>
        <TabsContent value="estimate" style={{ paddingTop: 12 }}>
          {tender.objectId ? (
            <EstimateTab objectId={tender.objectId} objectName={tender.title} canWrite={canWrite} />
          ) : (
            <EmptyState
              icon={<Calculator size={20} />}
              title={t('tenders.estimateEmptyTitle')}
              action={
                <Button variant="primary" disabled={busy} onClick={() => void startEstimate()}>
                  <Calculator size={14} />
                  {t('tenders.createEstimate')}
                </Button>
              }
            >
              {t('tenders.estimateEmptyHint')}
            </EmptyState>
          )}
        </TabsContent>
        <TabsContent value="files" style={{ paddingTop: 12 }}>
          <TenderFilesTab tenderId={tender.id} canWrite={canWrite} />
        </TabsContent>
        {(tender.allowRebidding || tender.rounds.length > 0) && (
          <TabsContent value="rounds" style={{ paddingTop: 12 }}>
            <TenderRoundsTab tender={tender} />
          </TabsContent>
        )}
      </Tabs>

      <Dialog open={convertOpen} onOpenChange={v => !v && setConvertOpen(false)}>
        <DialogContent
          title={t('tenders.convertTitle')}
          size="sm"
          footer={
            <>
              <Button variant="ghost" onClick={() => setConvertOpen(false)}>{t('common.cancel')}</Button>
              <Button variant="primary" disabled={busy} onClick={() => void convert()}>{t('tenders.convertApply')}</Button>
            </>
          }
        >
          <div className="col" style={{ gap: 12 }}>
            <div className="muted" style={{ fontSize: 13 }}>{t('tenders.convertDesc')}</div>
            <Field label={t('tenders.field.number')}>
              {p => <Input {...p} value={objNumber} onChange={e => setObjNumber(e.target.value)} />}
            </Field>
            <Field label={t('tenders.field.title')}>
              {p => <Input {...p} value={objName} onChange={e => setObjName(e.target.value)} />}
            </Field>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
