/* Вкладка «Маркировка» документа списания (задача 1381, docs/plans/2026-11-07-marking.md, п. 10).
   Что делает вкладка:
   — привязывает коды к маркируемым строкам (сканером/вставкой или кнопкой «Подобрать автоматически») и хранит
     причину вывода из оборота (брак, порча, образцы, собственные нужды, утрата);
   — после проведения готовит тело документа ЧЗ, подписывает его в браузере (УКЭП, КриптоПро) и отправляет: коды
     переходят в «Выведен из оборота».
   Ошибки ЧЗ показываются строкой документа: привязка и статусы кодов при отказе сохраняются, отправку можно повторить. */
import * as React from 'react';
import { PackageX } from 'lucide-react';
import { MARKING_RETIRE_REASON_IDS, type MarkingRetireReason } from '@erp/shared';
import { Alert, Badge, Button, Chip, Dialog, DialogClose, DialogContent, EmptyState, Field, Select, Textarea, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { CadesBrowserSigner, FakeDocumentSigner, type BrowserSigner, type SigningCertificate } from '@/lib/cades-signer';
import { errorMessage } from '../data/api';
import type { DocDetail } from './data';
import {
  useAttachWriteoffCodes, usePrepareWriteoffRetire, useSendWriteoffRetire, useWriteoffRetire,
  type PreparedRetire, type WriteoffItem,
} from './marking-writeoff-data';

const STATUS_TONE = { draft: 'gray', sent: 'amber', processing: 'accent', accepted: 'green', rejected: 'red' } as const;

interface PendingSigning {
  prepared: PreparedRetire;
  signer: BrowserSigner;
  certificates: SigningCertificate[];
  certificateId: string;
}

export function MarkingWriteoffTab({ doc, canWrite }: { doc: DocDetail; canWrite: boolean }) {
  const t = useT();
  const state = useWriteoffRetire(doc.id);
  const attach = useAttachWriteoffCodes(doc.id);
  const prepare = usePrepareWriteoffRetire(doc.id);
  const send = useSendWriteoffRetire(doc.id);

  // Локальный набор кодов: null — показываем серверный набор. Любое действие пользователя начинает с него.
  const [picked, setPicked] = React.useState<string[] | null>(null);
  const [reason, setReason] = React.useState<MarkingRetireReason | null>(null);
  const [entered, setEntered] = React.useState('');
  const [signing, setSigning] = React.useState<PendingSigning | null>(null);
  const [busy, setBusy] = React.useState(false);

  const data = state.data;
  const items = data?.items ?? [];
  const attachedList = React.useMemo(() => items.flatMap(item => item.attached), [items]);
  const selected = picked ?? attachedList.map(code => code.shortCode);
  // Товар кода: по привязанным и доступным кодам видно, к какой строке относится отсканированный код
  const productOf = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) for (const code of [...item.attached, ...item.available]) map.set(code.shortCode, code.productId);
    return map;
  }, [items]);
  const effectiveReason = reason ?? data?.reason ?? 'defect';
  const scanned = entered.split('\n').map(value => value.trim()).filter(Boolean);
  const selectedCount = (item: WriteoffItem) => selected.filter(code => productOf.get(code) === item.productId).length;

  /** Привязка: сервер заменяет набор целиком, поэтому отправляем привязанные и отсканированные коды вместе */
  const save = async (opts: { autoPick?: boolean } = {}) => {
    setBusy(true);
    try {
      await attach.mutateAsync({ reason: effectiveReason, codes: opts.autoPick ? [] : [...selected, ...scanned], autoPick: opts.autoPick });
      setPicked(null);
      setEntered('');
      toast(t('marking.writeoff.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  /** Подпись и отправка всех подготовленных документов: у каждой товарной группы свой документ ЧЗ */
  const signAndSend = async (prepared: PreparedRetire, signer: BrowserSigner, certificateId: string) => {
    setBusy(true);
    try {
      let sent = 0;
      for (const row of prepared.documents) {
        let signature: string;
        try {
          signature = await signer.signDetached(row.dataBase64, certificateId);
        } catch {
          toast.error(t('marking.signFailed'));
          return;
        }
        const result = await send.mutateAsync({ signature, markingGroup: row.markingGroup });
        if (!result) continue;
        if (!result.ok) {
          toast.error(t('marking.writeoff.rejected'));
          return;
        }
        sent += result.codesCount;
      }
      if (sent) toast(t('marking.writeoff.sent', { count: fmtNumber(sent) }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
      setSigning(null);
    }
  };

  /** Подготовка: сервер собирает тело документа; в песочнице подписываем демо-подписью, иначе спрашиваем сертификат */
  const startRetire = async () => {
    setBusy(true);
    try {
      const prepared = await prepare.mutateAsync();
      if (!prepared) return;
      if (prepared.simulated) {
        const signer = new FakeDocumentSigner(prepared.env, prepared.simulated);
        toast(t('marking.writeoff.demoSigned'));
        await signAndSend(prepared, signer, 'demo');
        return;
      }
      const signer = new CadesBrowserSigner();
      let certificates: SigningCertificate[];
      try {
        certificates = await signer.listCertificates();
      } catch {
        toast.error(t('marking.pluginUnavailable'));
        return;
      }
      if (!certificates.length) {
        toast.error(t('marking.noCertificates'));
        return;
      }
      setSigning({ prepared, signer, certificates, certificateId: certificates[0]!.id });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (state.isError) return <Alert tone="danger">{errorMessage(state.error)}</Alert>;
  if (!data) return null;
  if (!items.length && !data.documents.length) {
    return (
      <EmptyState icon={<PackageX size={20} />} title={t('marking.writeoff.empty')}>
        {t('marking.writeoff.emptyHint')}
      </EmptyState>
    );
  }

  const editable = canWrite && doc.status === 'draft';
  const hasSent = data.documents.some(row => row.status === 'sent' || row.status === 'processing' || row.status === 'accepted');
  const removable = (code: string) => setPicked(selected.filter(value => value !== code));
  const addable = (code: string) => {
    if (!selected.includes(code)) setPicked([...selected, code]);
  };

  return (
    <div className="stack" style={{ gap: 12 }}>
      <p className="faint" style={{ margin: 0 }}>{t('marking.writeoff.hint')}</p>

      {!!items.length && (
        <>
          <Field label={t('marking.writeoff.reason')} hint={t('marking.writeoff.reasonHint')}>
            {p => (
              <Select
                id={p.id}
                disabled={!editable || busy}
                value={effectiveReason}
                onValueChange={value => setReason(value as MarkingRetireReason)}
                options={MARKING_RETIRE_REASON_IDS.map(id => ({ value: id, label: t(`marking.writeoff.reasons.${id}`) }))}
                aria-label={t('marking.writeoff.reason')}
              />
            )}
          </Field>

          <div className="table-wrap">
            <table className="tbl" aria-label={t('marking.writeoff.title')}>
              <thead>
                <tr>
                  <th>{t('marking.writeoff.colProduct')}</th>
                  <th className="r" style={{ width: 90 }}>{t('marking.writeoff.colNeeded')}</th>
                  <th className="r" style={{ width: 100 }}>{t('marking.writeoff.colAttached')}</th>
                  <th>{t('marking.writeoff.colAttached')}</th>
                  <th>{t('marking.writeoff.colAvailable')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map(item => (
                  <tr key={item.productId}>
                    <td>
                      {item.name}
                      <div className="faint" style={{ fontSize: 12 }}>{t(`marking.groups.${item.markingGroup}`)}{item.gtin ? ` · ${item.gtin}` : ''}</div>
                    </td>
                    <td className="r num">{fmtNumber(item.needed)}</td>
                    <td className="r num" style={{ color: selectedCount(item) === item.needed ? 'var(--green)' : 'var(--amber)' }}>
                      {t('marking.writeoff.count', { attached: selectedCount(item), needed: item.needed })}
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1">
                        {selected.filter(code => productOf.get(code) === item.productId).map(code => (
                          <Chip key={code} className="mono" onRemove={editable ? () => removable(code) : undefined}>{code}</Chip>
                        ))}
                        {!selected.some(code => productOf.get(code) === item.productId) && <span className="faint">—</span>}
                      </div>
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1">
                        {item.available.filter(code => !selected.includes(code.shortCode)).slice(0, 20).map(code => (
                          <button key={code.id} type="button" className="chip mono" disabled={!editable} onClick={() => addable(code.shortCode)} title={code.shortCode}>
                            {code.shortCode}
                          </button>
                        ))}
                        {!item.available.filter(code => !selected.includes(code.shortCode)).length && <span className="faint">—</span>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {editable ? (
            <>
              <Field label={t('marking.writeoff.scan')} hint={t('marking.writeoff.scanHint')}>
                {p => (
                  <Textarea
                    {...p}
                    rows={3}
                    className="mono"
                    value={entered}
                    onChange={event => setEntered(event.target.value)}
                    placeholder={'01…21…\n01…21…'}
                  />
                )}
              </Field>
              <div className="flex flex-wrap items-center gap-2">
                <Button loading={busy} onClick={() => void save()}>{t('marking.writeoff.save')}</Button>
                <Button variant="secondary" disabled={busy} onClick={() => void save({ autoPick: true })}>
                  {t('marking.writeoff.autoPick')}
                </Button>
              </div>
            </>
          ) : (
            <p className="faint" style={{ margin: 0 }}>{t('marking.writeoff.postedHint')}</p>
          )}
        </>
      )}

      {!!data.orphans.length && (
        <Alert tone="warn" title={t('marking.writeoff.orphans', { count: fmtNumber(data.orphans.length) })}>
          {data.orphans.map(code => code.shortCode).join(', ')}
        </Alert>
      )}

      {(!!data.documents.length || hasSent) && (
        <section className="panel" aria-label={t('marking.writeoff.retireTitle')}>
          <h2>{t('marking.writeoff.retireTitle')}</h2>
          <p className="faint" style={{ marginTop: 0 }}>{t('marking.writeoff.retireHint')}</p>
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('marking.writeoff.groupLabel')}</th>
                <th className="r" style={{ width: 100 }}>{t('marking.docCodes')}</th>
                <th style={{ width: 160 }}>{t('common.status')}</th>
                <th>{t('marking.docError')}</th>
              </tr>
            </thead>
            <tbody>
              {data.documents.map(row => (
                <tr key={row.id}>
                  <td>{t(`marking.groups.${row.markingGroup}`)}</td>
                  <td className="r num">{fmtNumber(row.codesCount)}</td>
                  <td>
                    <Badge tone={STATUS_TONE[row.status]} dot>{t(`marking.docStatus.${row.status}`)}</Badge>
                    <div className="faint" style={{ fontSize: 12 }}>{fmtDateTime(row.updatedAt)}</div>
                  </td>
                  <td>
                    {row.errorMessage ? <span className="neg">{row.errorMessage}</span>
                      : row.externalDocId ? <span className="mono faint">{row.externalDocId}</span> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {doc.status === 'posted' && !!items.length && !hasSent && canWrite && (
        <div>
          <Button loading={busy || prepare.isPending} onClick={() => void startRetire()}>{t('marking.writeoff.retire')}</Button>
        </div>
      )}
      {doc.status !== 'posted' && !!items.length && (
        <p className="faint" style={{ margin: 0 }}>{t('marking.writeoff.prepareRequired')}</p>
      )}

      {signing && (
        <Dialog open onOpenChange={open => !open && setSigning(null)}>
          <DialogContent
            title={t('marking.writeoff.signTitle')}
            description={t('marking.writeoff.signHint')}
            footer={
              <>
                <span className="sp" />
                <DialogClose asChild>
                  <Button variant="secondary">{t('common.cancel')}</Button>
                </DialogClose>
                <Button variant="primary" loading={busy} onClick={() => void signAndSend(signing.prepared, signing.signer, signing.certificateId)}>
                  {busy ? t('marking.writeoff.signing') : t('marking.writeoff.send')}
                </Button>
              </>
            }
          >
            <Field label={t('marking.certificate')}>
              {p => (
                <Select
                  id={p.id}
                  value={signing.certificateId}
                  onValueChange={value => setSigning(current => (current ? { ...current, certificateId: value } : current))}
                  options={signing.certificates.map(cert => ({ value: cert.id, label: cert.subject || cert.id }))}
                  aria-label={t('marking.certificate')}
                />
              )}
            </Field>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}