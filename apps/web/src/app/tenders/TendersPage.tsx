/* Список и канбан-доска раздела «Тендеры». */
import * as React from 'react';
import { Link, useNavigate } from 'react-router';
import { Columns3, Globe, List, Plus, Search } from 'lucide-react';
import { TENDER_STAGES, TENDER_TYPES, type TenderStage } from '@erp/shared';
import { Badge, Button, EmptyState, Input, Segmented, Select, Skeleton, toast, type Tone } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { fmtDate } from '../lib/dates';
import { SECTIONS } from '../routes';
import { useTenderApi, useTenders, type TenderItem } from './data';
import { TenderCreateDialog } from './TenderCreateDialog';
import { TenderPlatformsDialog } from './TenderPlatformsDialog';

const ALL = '__all__';
const BOARD_STAGES: TenderStage[] = ['new', 'prep', 'calculating', 'approval', 'submitted', 'rebidding', 'won', 'lost'];
const STAGE_TONE: Record<TenderStage, Tone> = {
  new: 'neutral',
  prep: 'accent',
  calculating: 'accent',
  approval: 'amber',
  submitted: 'accent',
  rebidding: 'amber',
  won: 'green',
  lost: 'red',
  cancelled: 'gray',
};

export function TendersPage() {
  const t = useT();
  const navigate = useNavigate();
  const api = useTenderApi();
  const [view, setView] = React.useState<'list' | 'board'>('list');
  const [q, setQ] = React.useState('');
  const [stage, setStage] = React.useState(ALL);
  const [tenderType, setTenderType] = React.useState(ALL);
  const [creating, setCreating] = React.useState(false);
  const [platformsOpen, setPlatformsOpen] = React.useState(false);

  const list = useTenders({
    q: q.trim() || undefined,
    stage: stage === ALL ? undefined : stage,
    tenderType: tenderType === ALL ? undefined : tenderType,
  });
  const items = list.data?.items ?? [];

  const moveStage = async (item: TenderItem, next: TenderStage) => {
    if (item.stage === next) return;
    try {
      await api.update(item.id, { stage: next });
      toast.success(t('tenders.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="page flush col" style={{ gap: 16 }}>
      <div className="ph" style={{ marginBottom: 0 }}>
        <div className="row" style={{ gap: 10, alignItems: 'baseline' }}>
          <h1 style={{ margin: 0 }}>{t('tenders.title')}</h1>
          <span className="muted">{items.length}</span>
        </div>
        <div className="acts" style={{ display: 'flex', gap: 8 }}>
          <Button variant="ghost" onClick={() => setPlatformsOpen(true)}>
            <Globe size={14} />
            {t('tenders.platforms.btn')}
          </Button>
          <Button variant="primary" onClick={() => setCreating(true)}>
            <Plus size={14} />
            {t('tenders.new')}
          </Button>
        </div>
      </div>

      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '0 var(--gutter)' }}>
        <Segmented
          value={view}
          onValueChange={v => setView(v as 'list' | 'board')}
          items={[
            { value: 'list', label: t('tenders.viewList'), icon: <List size={14} /> },
            { value: 'board', label: t('tenders.viewBoard'), icon: <Columns3 size={14} /> },
          ]}
        />
        <div style={{ position: 'relative', minWidth: 240, flex: '1 1 240px', maxWidth: 380 }}>
          <Search size={14} style={{ position: 'absolute', left: 10, top: 10, opacity: 0.5, pointerEvents: 'none' }} />
          <Input value={q} onChange={e => setQ(e.target.value)} placeholder={t('tenders.search')} style={{ paddingLeft: 30 }} />
        </div>
        <div style={{ width: 170 }}>
          <Select
            value={tenderType}
            onValueChange={setTenderType}
            options={[{ value: ALL, label: t('tenders.allTypes') }, ...TENDER_TYPES.map(k => ({ value: k, label: t(`tenders.type.${k}`) }))]}
          />
        </div>
        <div style={{ width: 180 }}>
          <Select
            value={stage}
            onValueChange={setStage}
            options={[{ value: ALL, label: t('tenders.allStages') }, ...TENDER_STAGES.map(k => ({ value: k, label: t(`tenders.stage.${k}`) }))]}
          />
        </div>
      </div>

      {list.isLoading ? (
        <div style={{ padding: '0 var(--gutter)' }}>
          <Skeleton style={{ height: 220, display: 'block', width: '100%' }} />
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<Plus size={20} />}
          title={t('tenders.empty')}
          action={<Button variant="primary" onClick={() => setCreating(true)}>{t('tenders.new')}</Button>}
        >
          {t('tenders.emptyHint')}
        </EmptyState>
      ) : view === 'list' ? (
        <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px', width: '100%', boxSizing: 'border-box' }}>
          <table className="dtbl" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>{t('tenders.col.number')}</th>
                <th style={{ width: 140 }}>{t('tenders.col.type')}</th>
                <th style={{ width: 150 }}>{t('tenders.col.stage')}</th>
                <th style={{ width: 200 }}>{t('tenders.col.customer')}</th>
                <th style={{ width: 140, textAlign: 'right' }}>{t('tenders.col.nmck')}</th>
                <th style={{ width: 140, textAlign: 'right' }}>{t('tenders.col.submittedPrice')}</th>
                <th style={{ width: 120 }}>{t('tenders.col.deadline')}</th>
                <th style={{ width: 170 }}>{t('tenders.col.manager')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map(it => (
                <tr key={it.id} style={{ cursor: 'pointer' }} onClick={() => void navigate(`${SECTIONS.tenders.path}/${it.id}`)}>
                  <td>
                    <div className="col" style={{ gap: 2 }}>
                      <Link to={`${SECTIONS.tenders.path}/${it.id}`} onClick={e => e.stopPropagation()} className="crm-link mono" style={{ fontWeight: 500 }}>
                        {it.number}
                      </Link>
                      <span className="muted" style={{ fontSize: 12 }}>{it.title}</span>
                    </div>
                  </td>
                  <td><Badge tone="neutral">{t(`tenders.type.${it.tenderType}`)}</Badge></td>
                  <td><Badge tone={STAGE_TONE[it.stage]} dot>{t(`tenders.stage.${it.stage}`)}</Badge></td>
                  <td>{it.customerName ?? '—'}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{it.nmck ? fmtAmount(it.nmck) : '—'}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{it.submittedPrice ? fmtAmount(it.submittedPrice) : '—'}</td>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{it.submissionDeadline ? fmtDate(it.submissionDeadline) : '—'}</td>
                  <td className="muted">{it.managerName ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div
          className="row"
          style={{
            gap: 12,
            overflowX: 'auto',
            alignItems: 'stretch',
            padding: '0 var(--gutter) 24px',
            width: '100%',
            boxSizing: 'border-box',
          }}
        >
          {BOARD_STAGES.map(st => {
            const colItems = items.filter(i => i.stage === st);
            return (
              <div
                key={st}
                className="card col"
                style={{ minWidth: 220, flex: '1 0 220px', gap: 8, padding: 10 }}
              >
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <Badge tone={STAGE_TONE[st]} dot>{t(`tenders.stage.${st}`)}</Badge>
                  <span className="muted" style={{ fontSize: 12 }}>{colItems.length}</span>
                </div>
                {colItems.map(it => (
                  <div
                    key={it.id}
                    className="card col"
                    style={{ gap: 6, padding: 10, cursor: 'pointer', border: '1px solid var(--border)' }}
                    onClick={() => void navigate(`${SECTIONS.tenders.path}/${it.id}`)}
                  >
                    <div style={{ fontWeight: 500, fontSize: 13 }}>{it.title}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{it.number}{it.customerName ? ` · ${it.customerName}` : ''}</div>
                    {it.nmck && <div style={{ fontSize: 12, fontWeight: 500 }}>{fmtAmount(it.nmck)}</div>}
                    <div onClick={e => e.stopPropagation()}>
                      <Select
                        value={it.stage}
                        onValueChange={v => void moveStage(it, v as TenderStage)}
                        options={TENDER_STAGES.map(s => ({ value: s, label: t(`tenders.stage.${s}`) }))}
                      />
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      )}

      <TenderCreateDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={id => void navigate(`${SECTIONS.tenders.path}/${id}`)}
      />
      <TenderPlatformsDialog open={platformsOpen} onClose={() => setPlatformsOpen(false)} />
    </div>
  );
}
