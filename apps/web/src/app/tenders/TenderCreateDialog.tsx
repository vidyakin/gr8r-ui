/* Диалог быстрого создания тендера. */
import * as React from 'react';
import { TENDER_TYPES, type TenderType } from '@erp/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { useT } from '@/i18n';
import { useCompanies } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useTenderApi, useTenderPlatforms } from './data';

const EMPTY = '__empty__';

export function TenderCreateDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const t = useT();
  const api = useTenderApi();
  const companies = useCompanies();
  const platforms = useTenderPlatforms();
  const [title, setTitle] = React.useState('');
  const [number, setNumber] = React.useState('');
  const [tenderType, setTenderType] = React.useState<TenderType>('commercial');
  const [customerId, setCustomerId] = React.useState<string>(EMPTY);
  const [platformId, setPlatformId] = React.useState<string>(EMPTY);
  const [nmck, setNmck] = React.useState('');
  const [deadline, setDeadline] = React.useState<string | null>(null);
  const [hasSecurity, setHasSecurity] = React.useState(false);
  const [allowRebidding, setAllowRebidding] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    if (!title.trim()) return;
    setBusy(true);
    try {
      const created = await api.create({
        title: title.trim(),
        number: number.trim() || undefined,
        tenderType,
        stage: 'new',
        customerId: customerId === EMPTY ? null : customerId,
        platformId: platformId === EMPTY ? null : platformId,
        platform: '',
        nmck: nmck.trim() || null,
        submissionDeadline: deadline,
        hasSecurity,
        allowRebidding,
        bidSecurityKind: 'none',
        contractSecurityKind: 'none',
        externalNumber: '',
        externalUrl: '',
        address: '',
        lostReason: '',
        note: '',
      });
      toast.success(t('tenders.created'));
      setTitle('');
      setNumber('');
      setPlatformId(EMPTY);
      setNmck('');
      setDeadline(null);
      setCustomerId(EMPTY);
      setHasSecurity(false);
      setAllowRebidding(false);
      onCreated(created.id);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent
        title={t('tenders.new')}
        size="md"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" disabled={busy || !title.trim()} onClick={() => void submit()}>{t('common.create')}</Button>
          </>
        }
      >
        <div className="col" style={{ gap: 12 }}>
          <Field label={t('tenders.field.title')}>
            {p => <Input {...p} value={title} onChange={e => setTitle(e.target.value)} autoFocus />}
          </Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <Field label={t('tenders.field.number')}>
              {p => <Input {...p} value={number} onChange={e => setNumber(e.target.value)} placeholder="TND-2026-001" />}
            </Field>
            <Field label={t('tenders.field.type')}>
              {p => (
                <Select
                  {...p}
                  value={tenderType}
                  onValueChange={v => setTenderType(v as TenderType)}
                  options={TENDER_TYPES.map(k => ({ value: k, label: t(`tenders.type.${k}`) }))}
                />
              )}
            </Field>
            <Field label={t('tenders.field.customer')}>
              {p => (
                <Select
                  {...p}
                  value={customerId}
                  onValueChange={setCustomerId}
                  options={[{ value: EMPTY, label: t('tenders.noCustomer') }, ...(companies.data ?? []).map(c => ({ value: c.id, label: c.name }))]}
                />
              )}
            </Field>
            <Field label={t('tenders.field.platform')}>
              {p => (
                <Select
                  {...p}
                  value={platformId}
                  onValueChange={setPlatformId}
                  options={[
                    { value: EMPTY, label: t('tenders.noPlatform') },
                    ...(platforms.data ?? []).filter(x => x.isActive).map(x => ({ value: x.id, label: x.name })),
                  ]}
                />
              )}
            </Field>
            <Field label={t('tenders.field.nmck')}>
              {p => <Input {...p} value={nmck} onChange={e => setNmck(e.target.value)} placeholder="0.00" />}
            </Field>
            <Field label={t('tenders.field.submissionDeadline')}>
              {() => <DateInput value={deadline ?? ''} onChange={v => setDeadline(v || null)} />}
            </Field>
          </div>
          <div className="row" style={{ gap: 20, paddingTop: 4 }}>
            <label className="row" style={{ gap: 8, cursor: 'pointer', alignItems: 'center' }}>
              <Checkbox checked={hasSecurity} onChange={e => setHasSecurity(e.target.checked)} />
              <span>{t('tenders.field.hasSecurity')}</span>
            </label>
            <label className="row" style={{ gap: 8, cursor: 'pointer', alignItems: 'center' }}>
              <Checkbox checked={allowRebidding} onChange={e => setAllowRebidding(e.target.checked)} />
              <span>{t('tenders.field.allowRebidding')}</span>
            </label>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
