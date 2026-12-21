/* Вкладка «Переторжки» карточки тендера: раунды снижения цены с расчётом маржи от себестоимости сметы. */
import * as React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { TENDER_ROUND_KINDS, TENDER_ROUND_STATUSES, type TenderRoundKind, type TenderRoundStatus } from '@erp/shared';
import { Badge, Button, EmptyState, Field, IconButton, Input, Select, toast, type Tone } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { fmtAmount, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { fmtDate } from '../lib/dates';
import { useTenderApi, type TenderDetail } from './data';

const STATUS_TONE: Record<TenderRoundStatus, Tone> = {
  draft: 'neutral',
  submitted: 'accent',
  accepted: 'green',
  rejected: 'red',
};

export function TenderRoundsTab({ tender }: { tender: TenderDetail }) {
  const t = useT();
  const api = useTenderApi();
  const today = new Date().toISOString().slice(0, 10);
  const [kind, setKind] = React.useState<TenderRoundKind>(tender.rounds.length === 0 ? 'initial' : 'rebid');
  const [roundDate, setRoundDate] = React.useState(today);
  const [proposedPrice, setProposedPrice] = React.useState(tender.submittedPrice ?? tender.estimate?.revenue ?? '');
  const [costEstimate, setCostEstimate] = React.useState(tender.estimate?.cost ?? '');
  const [status, setStatus] = React.useState<TenderRoundStatus>('submitted');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const add = async () => {
    if (!proposedPrice.trim()) return;
    setBusy(true);
    try {
      await api.addRound(tender.id, {
        kind,
        roundDate,
        proposedPrice: proposedPrice.trim(),
        costEstimate: costEstimate.trim() || null,
        status,
        note: note.trim(),
      });
      setNote('');
      setKind('rebid');
      toast.success(t('tenders.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (roundId: string) => {
    try {
      await api.deleteRound(tender.id, roundId);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card col" style={{ gap: 10, padding: 14 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, alignItems: 'flex-end' }}>
          <Field label={t('tenders.col.kind')}>
            {p => <Select {...p} value={kind} onValueChange={v => setKind(v as TenderRoundKind)} options={TENDER_ROUND_KINDS.map(k => ({ value: k, label: t(`tenders.roundKind.${k}`) }))} />}
          </Field>
          <Field label={t('tenders.col.date')}>
            {() => <DateInput value={roundDate} onChange={setRoundDate} />}
          </Field>
          <Field label={t('tenders.col.price')}>
            {p => <Input {...p} value={proposedPrice} onChange={e => setProposedPrice(e.target.value)} placeholder="0.00" />}
          </Field>
          {tender.canSeeCost && (
            <Field label={t('tenders.col.cost')}>
              {p => <Input {...p} value={costEstimate} onChange={e => setCostEstimate(e.target.value)} placeholder="0.00" />}
            </Field>
          )}
          <Field label={t('tenders.col.status')}>
            {p => <Select {...p} value={status} onValueChange={v => setStatus(v as TenderRoundStatus)} options={TENDER_ROUND_STATUSES.map(k => ({ value: k, label: t(`tenders.roundStatus.${k}`) }))} />}
          </Field>
          <Button variant="primary" disabled={busy || !proposedPrice.trim()} onClick={() => void add()}>
            <Plus size={14} />
            {t('tenders.addRound')}
          </Button>
        </div>
        <Input value={note} onChange={e => setNote(e.target.value)} placeholder={t('tenders.field.note')} />
      </div>

      {tender.rounds.length === 0 ? (
        <EmptyState icon={<Plus size={20} />} title={t('tenders.roundEmpty')} />
      ) : (
        <div className="table-wrap" style={{ width: '100%' }}>
          <table className="dtbl" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>{t('tenders.col.round')}</th>
                <th>{t('tenders.col.kind')}</th>
                <th>{t('tenders.col.date')}</th>
                <th style={{ textAlign: 'right' }}>{t('tenders.col.price')}</th>
                {tender.canSeeCost && <th style={{ textAlign: 'right' }}>{t('tenders.col.cost')}</th>}
                {tender.canSeeCost && <th style={{ textAlign: 'right' }}>{t('tenders.col.margin')}</th>}
                <th>{t('tenders.col.status')}</th>
                <th>{t('tenders.field.note')}</th>
                <th style={{ width: 44 }} />
              </tr>
            </thead>
            <tbody>
              {tender.rounds.map(r => (
                <tr key={r.id}>
                  <td>#{r.roundNumber}</td>
                  <td>{t(`tenders.roundKind.${r.kind}`)}</td>
                  <td>{fmtDate(r.roundDate)}</td>
                  <td style={{ textAlign: 'right' }}>{fmtAmount(r.proposedPrice)}</td>
                  {tender.canSeeCost && <td style={{ textAlign: 'right' }}>{r.costEstimate ? fmtAmount(r.costEstimate) : '—'}</td>}
                  {tender.canSeeCost && (
                    <td style={{ textAlign: 'right', color: r.marginAmount && Number(r.marginAmount) < 0 ? 'var(--danger)' : undefined }}>
                      {r.marginAmount ? `${fmtAmount(r.marginAmount)} (${r.marginPct}%)` : '—'}
                    </td>
                  )}
                  <td><Badge tone={STATUS_TONE[r.status]}>{t(`tenders.roundStatus.${r.status}`)}</Badge></td>
                  <td className="muted">{r.note || '—'}</td>
                  <td>
                    <IconButton label={t('common.delete')} onClick={() => void remove(r.id)}>
                      <Trash2 size={14} />
                    </IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
