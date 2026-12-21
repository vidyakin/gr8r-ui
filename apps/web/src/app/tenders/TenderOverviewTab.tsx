/* Вкладка «Обзор» карточки тендера: основные поля, опции обеспечения и переторжек. */
import * as React from 'react';
import { ExternalLink, Save } from 'lucide-react';
import { TENDER_SECURITY_KINDS, TENDER_STAGES, TENDER_TYPES, type TenderSecurityKind, type TenderStage, type TenderType } from '@erp/shared';
import { Button, Checkbox, Field, Input, Select, Textarea, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { useT } from '@/i18n';
import { useCompanies } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useWorkspace } from '../data/store';
import { useTenderApi, useTenderPlatforms, type TenderDetail } from './data';

const EMPTY = '__empty__';

export function TenderOverviewTab({ tender }: { tender: TenderDetail }) {
  const t = useT();
  const api = useTenderApi();
  const companies = useCompanies();
  const platforms = useTenderPlatforms();
  const { data: wsData } = useWorkspace();
  const members = wsData.members.filter(m => m.status === 'active');
  const [form, setForm] = React.useState({
    title: tender.title,
    tenderType: tender.tenderType as TenderType,
    stage: tender.stage as TenderStage,
    customerId: tender.customerId ?? EMPTY,
    managerId: tender.managerId ?? EMPTY,
    platformId: tender.platformId ?? EMPTY,
    platform: tender.platform,
    externalNumber: tender.externalNumber,
    externalUrl: tender.externalUrl,
    address: tender.address,
    nmck: tender.nmck ?? '',
    submittedPrice: tender.submittedPrice ?? '',
    submissionDeadline: tender.submissionDeadline ?? '',
    biddingDate: tender.biddingDate ?? '',
    hasSecurity: tender.hasSecurity,
    bidSecurityKind: tender.bidSecurityKind as TenderSecurityKind,
    bidSecurityAmount: tender.bidSecurityAmount ?? '',
    bidSecurityReturnDate: tender.bidSecurityReturnDate ?? '',
    contractSecurityKind: tender.contractSecurityKind as TenderSecurityKind,
    contractSecurityAmount: tender.contractSecurityAmount ?? '',
    contractSecurityReturnDate: tender.contractSecurityReturnDate ?? '',
    allowRebidding: tender.allowRebidding,
    lostReason: tender.lostReason,
    note: tender.note,
  });
  const [busy, setBusy] = React.useState(false);

  const save = async () => {
    setBusy(true);
    try {
      await api.update(tender.id, {
        title: form.title.trim(),
        tenderType: form.tenderType,
        stage: form.stage,
        customerId: form.customerId === EMPTY ? null : form.customerId,
        managerId: form.managerId === EMPTY ? null : form.managerId,
        platformId: form.platformId === EMPTY ? null : form.platformId,
        platform: form.platform.trim(),
        externalNumber: form.externalNumber.trim(),
        externalUrl: form.externalUrl.trim(),
        address: form.address.trim(),
        nmck: form.nmck.trim() || null,
        submittedPrice: form.submittedPrice.trim() || null,
        submissionDeadline: form.submissionDeadline || null,
        biddingDate: form.biddingDate || null,
        hasSecurity: form.hasSecurity,
        bidSecurityKind: form.hasSecurity ? form.bidSecurityKind : 'none',
        bidSecurityAmount: form.hasSecurity ? form.bidSecurityAmount.trim() || null : null,
        bidSecurityReturnDate: form.hasSecurity ? form.bidSecurityReturnDate || null : null,
        contractSecurityKind: form.hasSecurity ? form.contractSecurityKind : 'none',
        contractSecurityAmount: form.hasSecurity ? form.contractSecurityAmount.trim() || null : null,
        contractSecurityReturnDate: form.hasSecurity ? form.contractSecurityReturnDate || null : null,
        allowRebidding: form.allowRebidding,
        lostReason: form.lostReason.trim(),
        note: form.note.trim(),
      });
      toast.success(t('tenders.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const set = <K extends keyof typeof form>(k: K, v: (typeof form)[K]) => setForm(prev => ({ ...prev, [k]: v }));

  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card col" style={{ gap: 12, padding: 16 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <Field label={t('tenders.field.title')}>
            {p => <Input {...p} value={form.title} onChange={e => set('title', e.target.value)} />}
          </Field>
          <Field label={t('tenders.field.type')}>
            {p => <Select {...p} value={form.tenderType} onValueChange={v => set('tenderType', v as TenderType)} options={TENDER_TYPES.map(k => ({ value: k, label: t(`tenders.type.${k}`) }))} />}
          </Field>
          <Field label={t('tenders.field.stage')}>
            {p => <Select {...p} value={form.stage} onValueChange={v => set('stage', v as TenderStage)} options={TENDER_STAGES.map(k => ({ value: k, label: t(`tenders.stage.${k}`) }))} />}
          </Field>
          <Field label={t('tenders.field.customer')}>
            {p => <Select {...p} value={form.customerId} onValueChange={v => set('customerId', v)} options={[{ value: EMPTY, label: t('tenders.noCustomer') }, ...(companies.data ?? []).map(c => ({ value: c.id, label: c.name }))]} />}
          </Field>
          <Field label={t('tenders.field.manager')}>
            {p => <Select {...p} value={form.managerId} onValueChange={v => set('managerId', v)} options={[{ value: EMPTY, label: t('tenders.noManager') }, ...members.map(m => ({ value: m.id, label: m.name }))]} />}
          </Field>
          <Field label={t('tenders.field.platform')}>
            {p => (
              <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                <div style={{ flex: 1 }}>
                  <Select
                    {...p}
                    value={form.platformId}
                    onValueChange={v => set('platformId', v)}
                    options={[
                      { value: EMPTY, label: tender.platform || t('tenders.noPlatform') },
                      ...(platforms.data ?? [])
                        .filter(x => x.isActive || x.id === form.platformId)
                        .map(x => ({ value: x.id, label: x.name })),
                    ]}
                  />
                </div>
                {tender.platformUrl && (
                  <a href={tender.platformUrl} target="_blank" rel="noreferrer" title={tender.platformUrl} style={{ flexShrink: 0 }}>
                    <ExternalLink size={15} />
                  </a>
                )}
              </div>
            )}
          </Field>
          <Field label={t('tenders.field.externalNumber')}>
            {p => <Input {...p} value={form.externalNumber} onChange={e => set('externalNumber', e.target.value)} />}
          </Field>
          <Field label={t('tenders.field.externalUrl')}>
            {p => <Input {...p} value={form.externalUrl} onChange={e => set('externalUrl', e.target.value)} placeholder="https://…" />}
          </Field>
          <Field label={t('tenders.field.address')}>
            {p => <Input {...p} value={form.address} onChange={e => set('address', e.target.value)} />}
          </Field>
          <Field label={t('tenders.field.nmck')}>
            {p => <Input {...p} value={form.nmck} onChange={e => set('nmck', e.target.value)} placeholder="0.00" />}
          </Field>
          <Field label={t('tenders.field.submittedPrice')}>
            {p => <Input {...p} value={form.submittedPrice} onChange={e => set('submittedPrice', e.target.value)} placeholder="0.00" />}
          </Field>
          <Field label={t('tenders.field.submissionDeadline')}>
            {() => <DateInput value={form.submissionDeadline} onChange={v => set('submissionDeadline', v)} />}
          </Field>
          <Field label={t('tenders.field.biddingDate')}>
            {() => <DateInput value={form.biddingDate} onChange={v => set('biddingDate', v)} />}
          </Field>
        </div>
        {form.stage === 'lost' && (
          <Field label={t('tenders.field.lostReason')}>
            {p => <Input {...p} value={form.lostReason} onChange={e => set('lostReason', e.target.value)} />}
          </Field>
        )}
        <Field label={t('tenders.field.note')}>
          {p => <Textarea {...p} rows={3} value={form.note} onChange={e => set('note', e.target.value)} />}
        </Field>
      </div>

      <div className="card col" style={{ gap: 12, padding: 16 }}>
        <div className="row" style={{ gap: 24, flexWrap: 'wrap' }}>
          <label className="row" style={{ gap: 8, cursor: 'pointer', alignItems: 'center' }}>
            <Checkbox checked={form.hasSecurity} onChange={e => set('hasSecurity', e.target.checked)} />
            <span>{t('tenders.field.hasSecurity')}</span>
          </label>
          <label className="row" style={{ gap: 8, cursor: 'pointer', alignItems: 'center' }}>
            <Checkbox checked={form.allowRebidding} onChange={e => set('allowRebidding', e.target.checked)} />
            <span>{t('tenders.field.allowRebidding')}</span>
          </label>
        </div>
        {form.hasSecurity ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
            <Field label={t('tenders.field.bidSecurityKind')}>
              {p => <Select {...p} value={form.bidSecurityKind} onValueChange={v => set('bidSecurityKind', v as TenderSecurityKind)} options={TENDER_SECURITY_KINDS.map(k => ({ value: k, label: t(`tenders.securityKind.${k}`) }))} />}
            </Field>
            <Field label={t('tenders.field.bidSecurityAmount')}>
              {p => <Input {...p} value={form.bidSecurityAmount} onChange={e => set('bidSecurityAmount', e.target.value)} placeholder="0.00" />}
            </Field>
            <Field label={t('tenders.field.bidSecurityReturnDate')}>
              {() => <DateInput value={form.bidSecurityReturnDate} onChange={v => set('bidSecurityReturnDate', v)} />}
            </Field>
            <Field label={t('tenders.field.contractSecurityKind')}>
              {p => <Select {...p} value={form.contractSecurityKind} onValueChange={v => set('contractSecurityKind', v as TenderSecurityKind)} options={TENDER_SECURITY_KINDS.map(k => ({ value: k, label: t(`tenders.securityKind.${k}`) }))} />}
            </Field>
            <Field label={t('tenders.field.contractSecurityAmount')}>
              {p => <Input {...p} value={form.contractSecurityAmount} onChange={e => set('contractSecurityAmount', e.target.value)} placeholder="0.00" />}
            </Field>
            <Field label={t('tenders.field.contractSecurityReturnDate')}>
              {() => <DateInput value={form.contractSecurityReturnDate} onChange={v => set('contractSecurityReturnDate', v)} />}
            </Field>
          </div>
        ) : (
          <div className="muted" style={{ fontSize: 13 }}>{t('tenders.securityOff')}</div>
        )}
      </div>

      <div className="row" style={{ justifyContent: 'flex-end' }}>
        <Button variant="primary" disabled={busy || !form.title.trim()} onClick={() => void save()}>
          <Save size={14} />
          {t('common.save')}
        </Button>
      </div>
    </div>
  );
}
