/* Диалог предпросмотра входящего УПД ЭДО: подписание 2-го титула, отказ/уточнение и создание «Поступления» (задача #1530). */
import * as React from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Dialog, DialogContent, Input, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { CadesBrowserSigner, FakeDocumentSigner, type BrowserSigner } from '@/lib/cades-signer';
import { apiFor, errorMessage, ok } from '../data/api';
import { useWsId } from '../meta/data';

function makeSigner(provider: string, env: 'sandbox' | 'production'): BrowserSigner {
  return provider === 'fake' || env === 'sandbox' ? new FakeDocumentSigner('sandbox', true) : new CadesBrowserSigner();
}

export function EdoIncomingDialog({ edoDocId, onClose }: { edoDocId: string | null; onClose: () => void }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [mchdGuid, setMchdGuid] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [rejectMode, setRejectMode] = React.useState<'reject' | 'amendment' | null>(null);

  const preview = useQuery({
    queryKey: ['ws', ws, 'edo', 'incoming-preview', edoDocId],
    enabled: Boolean(edoDocId),
    queryFn: () => ok(apiFor(ws).edo.incoming[':id'].preview.$get({ param: { id: edoDocId! } })),
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ['ws', ws, 'edo'] });

  const sign = useMutation({
    mutationFn: async () => {
      const prep = await ok(apiFor(ws).edo.incoming[':id']['prepare-title2'].$post({ param: { id: edoDocId! } }));
      const signer = makeSigner(prep.provider, prep.env);
      const certs = await signer.listCertificates();
      const certId = certs[0]?.id;
      if (!certId) throw new Error(t('docs.edo.selectCert'));
      const signatureBase64 = await signer.signDetached(prep.dataBase64, certId);
      const guid = mchdGuid.trim() || prep.mchdDefaultGuid || undefined;
      return ok(
        apiFor(ws).edo.incoming[':id'].sign.$post({
          param: { id: edoDocId! },
          json: { signatureBase64, ...(guid ? { mchdGuid: guid } : {}) },
        }),
      );
    },
    onSuccess: () => {
      toast.success(t('docs.edo.incoming.signedToast'));
      refresh();
      onClose();
    },
    onError: err => toast.error(errorMessage(err)),
  });

  const reject = useMutation({
    mutationFn: async (mode: 'reject' | 'amendment') => {
      if (!reason.trim()) throw new Error(t('docs.edo.incoming.reasonRequired'));
      const route = mode === 'reject' ? apiFor(ws).edo.incoming[':id'].reject : apiFor(ws).edo.incoming[':id'].amendment;
      return ok(route.$post({ param: { id: edoDocId! }, json: { reason: reason.trim() } }));
    },
    onSuccess: () => {
      toast.success(t('docs.edo.incoming.rejectedToast'));
      setRejectMode(null);
      setReason('');
      refresh();
      onClose();
    },
    onError: err => toast.error(errorMessage(err)),
  });

  const createPurchase = useMutation({
    mutationFn: () =>
      ok(apiFor(ws).edo.incoming[':id']['create-purchase'].$post({ param: { id: edoDocId! }, json: {} })),
    onSuccess: () => {
      toast.success(t('docs.edo.incoming.purchaseCreated'));
      refresh();
    },
    onError: err => toast.error(errorMessage(err)),
  });

  const data = preview.data;
  const upd = data?.parsedUpd;
  const canSign = data?.edoDoc.status === 'awaiting_sign' || data?.edoDoc.status === 'error';

  return (
    <Dialog open={Boolean(edoDocId)} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent title={t('docs.edo.incoming.title')} className="max-w-2xl space-y-4">
        {preview.isPending ? (
          <Skeleton w="100%" h={140} />
        ) : preview.isError ? (
          <div className="text-sm text-red-600">{errorMessage(preview.error)}</div>
        ) : data ? (
          <div className="space-y-4 text-sm">
            <div className="rounded-md border border-[var(--line)] bg-[var(--surface-2)] p-3 text-xs space-y-1">
              <div><strong>{t('docs.edo.fileLabel')}:</strong> {data.edoDoc.fileName || data.edoDoc.id}</div>
              {upd && (
                <>
                  <div><strong>{t('docs.edo.incoming.seller')}:</strong> {upd.seller.name} (ИНН {upd.seller.inn}{upd.seller.kpp ? ` / КПП ${upd.seller.kpp}` : ''})</div>
                  <div><strong>{t('docs.edo.page.colDoc')}:</strong> № {upd.number} от {upd.date} ({upd.function})</div>
                  <div><strong>{t('docs.edo.page.colAmount')}:</strong> {upd.totals.total} (НДС: {upd.totals.vat})</div>
                </>
              )}
              {data.edoDoc.sourceDocId && (
                <div>
                  <Link className="crm-link" to={`/documents/${data.edoDoc.sourceDocId}`} onClick={onClose}>
                    {t('docs.edo.incoming.openPurchase')}
                  </Link>
                </div>
              )}
            </div>

            {upd && upd.lines.length > 0 && (
              <div className="max-h-60 overflow-auto rounded-md border border-[var(--line)]">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[var(--line)] bg-[var(--surface-2)] text-left">
                      <th className="p-2">#</th>
                      <th className="p-2">{t('docs.edo.incoming.colItem')}</th>
                      <th className="p-2">{t('docs.edo.incoming.colQty')}</th>
                      <th className="p-2">{t('docs.edo.page.colAmount')}</th>
                      <th className="p-2">{t('docs.edo.incoming.colMatch')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {upd.lines.map(line => {
                      const match = data.suggestedMatches[String(line.n)];
                      return (
                        <tr key={line.n} className="border-b border-[var(--line)]">
                          <td className="p-2">{line.n}</td>
                          <td className="p-2">{line.name}</td>
                          <td className="p-2">{line.qty} {line.unitSymbol}</td>
                          <td className="p-2">{line.total}</td>
                          <td className="p-2">
                            {match ? <Badge tone="green">{match.productName}</Badge> : <Badge tone="amber">{t('docs.edo.incoming.unmatched')}</Badge>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {canSign && (
              <label className="block space-y-1">
                <span className="text-xs text-[var(--ink-2)]">{t('docs.edo.mchdLabel')}</span>
                <Input value={mchdGuid} onChange={e => setMchdGuid(e.target.value)} placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx" />
              </label>
            )}

            {rejectMode && (
              <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50/40 p-3">
                <Input value={reason} onChange={e => setReason(e.target.value)} placeholder={t('docs.edo.incoming.reasonPlaceholder')} />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" onClick={() => setRejectMode(null)}>{t('common.cancel')}</Button>
                  <Button variant="danger" disabled={reject.isPending} onClick={() => reject.mutate(rejectMode)}>
                    {rejectMode === 'reject' ? t('docs.edo.incoming.rejectBtn') : t('docs.edo.incoming.amendBtn')}
                  </Button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2 pt-2">
              {upd && !data.edoDoc.sourceDocId && (
                <Button disabled={createPurchase.isPending} onClick={() => createPurchase.mutate()}>
                  {t('docs.edo.incoming.createPurchaseBtn')}
                </Button>
              )}
              {canSign && !rejectMode && (
                <>
                  <Button variant="ghost" onClick={() => setRejectMode('amendment')}>{t('docs.edo.incoming.amendBtn')}</Button>
                  <Button variant="danger" onClick={() => setRejectMode('reject')}>{t('docs.edo.incoming.rejectBtn')}</Button>
                  <Button variant="primary" disabled={sign.isPending} onClick={() => sign.mutate()}>
                    {t('docs.edo.incoming.signBtn')}
                  </Button>
                </>
              )}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
