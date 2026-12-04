/* Отправка документа по ЭДО (УПД 5.03) с подписанием УКЭП в браузере и бейджем статуса (задача #1528). */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { Badge, Button, Dialog, DialogContent, Input, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { CadesBrowserSigner, FakeDocumentSigner, type BrowserSigner, type SigningCertificate } from '@/lib/cades-signer';
import { apiFor, errorMessage, ok } from '../data/api';
import { useWsId } from '../meta/data';
import { docsKey, type DocDetail } from './data';

const edoDocKey = (ws: string, docId: string) => docsKey(ws, 'edo-doc', docId);

export function useDocumentEdo(docId: string | null, enabled = true) {
  const ws = useWsId();
  return useQuery({
    queryKey: edoDocKey(ws, docId ?? ''),
    enabled: enabled && !!docId,
    queryFn: () => ok(apiFor(ws).edo.documents.$get({ query: { sourceDocId: docId!, limit: '5' } })),
    placeholderData: prev => prev,
  });
}

function makeSigner(provider: string, env: 'sandbox' | 'production'): BrowserSigner {
  if (provider === 'fake' || env === 'sandbox') {
    return new FakeDocumentSigner('sandbox', true);
  }
  return new CadesBrowserSigner();
}

const EDO_BADGE_TONE: Record<string, 'neutral' | 'accent' | 'green' | 'amber' | 'red'> = {
  signed: 'green',
  sent: 'accent',
  delivered: 'accent',
  awaiting_sign: 'amber',
  rejected: 'red',
  amendment_requested: 'amber',
  revoked: 'red',
  error: 'red',
};

export function EdoSendButton({ doc }: { doc: DocDetail }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [open, setOpen] = React.useState(false);
  const [certs, setCerts] = React.useState<SigningCertificate[]>([]);
  const [certId, setCertId] = React.useState('');
  const [mchdGuid, setMchdGuid] = React.useState('');
  const [certError, setCertError] = React.useState<string | null>(null);

  const isEligible = doc.type === 'realization' && doc.status === 'posted';
  const edoQuery = useDocumentEdo(doc.id, isEligible);
  const latest = edoQuery.data?.[0] ?? null;

  const prepare = useMutation({
    mutationFn: () => ok(apiFor(ws).edo.outgoing.prepare.$post({ json: { sourceDocId: doc.id, docType: 'upd' } })),
    onSuccess: async prepared => {
      setMchdGuid(prepared.mchdDefaultGuid ?? '');
      setCertError(null);
      try {
        const list = await makeSigner(prepared.provider, prepared.env).listCertificates();
        setCerts(list);
        setCertId(list[0]?.id ?? '');
      } catch (err) {
        setCerts([]);
        setCertId('');
        setCertError(err instanceof Error ? err.message : String(err));
      }
    },
  });

  const send = useMutation({
    mutationFn: async () => {
      const prepared = prepare.data;
      if (!prepared) throw new Error(t('docs.edo.notPrepared'));
      if (!certId) throw new Error(t('docs.edo.selectCert'));
      const signer = makeSigner(prepared.provider, prepared.env);
      const signatureBase64 = await signer.signDetached(prepared.dataBase64, certId);
      const cleanMchd = mchdGuid.trim();
      return ok(
        apiFor(ws).edo.outgoing[':id'].send.$post({
          param: { id: prepared.edoDocId },
          json: { signatureBase64, ...(cleanMchd ? { mchdGuid: cleanMchd } : {}) },
        }),
      );
    },
    onSuccess: () => {
      toast.success(t('docs.edo.sentToast'));
      setOpen(false);
      void qc.invalidateQueries({ queryKey: edoDocKey(ws, doc.id) });
    },
    onError: err => toast.error(errorMessage(err)),
  });

  if (!isEligible) return null;

  const isLocked = latest && (latest.status === 'sent' || latest.status === 'delivered' || latest.status === 'signed');
  const statusLabel = latest ? t(`docs.edo.status.${latest.status}` as Parameters<typeof t>[0]) : null;

  const handleOpen = () => {
    setOpen(true);
    prepare.reset();
    send.reset();
    prepare.mutate();
  };

  return (
    <>
      {latest && statusLabel && (
        <Badge tone={EDO_BADGE_TONE[latest.status] ?? 'neutral'}>
          {t('docs.edo.badgePrefix')}: {statusLabel}
        </Badge>
      )}
      {!isLocked && (
        <Button onClick={handleOpen}>
          <Send size={14} />
          {t('docs.edo.sendBtn')}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t('docs.edo.dialogTitle')} className="max-w-md space-y-4">
          <p className="text-xs text-[var(--ink-2)]">{t('docs.edo.dialogHint')}</p>

          {prepare.isPending && <p className="text-sm text-[var(--ink-2)]">{t('docs.edo.preparing')}</p>}

          {prepare.isError && (
            <div className="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {errorMessage(prepare.error)}
            </div>
          )}

          {prepare.data && (
            <div className="space-y-3 text-sm">
              <div className="rounded-md border border-[var(--line)] bg-[var(--surface-2)] p-3 text-xs space-y-1">
                <div><strong>{t('docs.edo.fileLabel')}:</strong> {prepare.data.fileName}</div>
                <div><strong>{t('docs.edo.providerLabel')}:</strong> {prepare.data.provider} ({prepare.data.env})</div>
                {prepare.data.updFunction && <div><strong>{t('docs.edo.functionLabel')}:</strong> {prepare.data.updFunction}</div>}
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--ink-2)]">{t('docs.edo.certLabel')}</span>
                <select
                  className="w-full rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-sm"
                  value={certId}
                  onChange={e => setCertId(e.target.value)}
                  disabled={!certs.length}
                >
                  {certs.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.subject || (c.id === 'demo' ? t('docs.edo.demoCert') : c.id)}
                    </option>
                  ))}
                </select>
                {certError && <p className="text-xs text-red-600">{certError}</p>}
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-medium text-[var(--ink-2)]">{t('docs.edo.mchdLabel')}</span>
                <Input
                  value={mchdGuid}
                  onChange={e => setMchdGuid(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                />
              </label>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              disabled={!prepare.data || !certId || send.isPending}
              onClick={() => send.mutate()}
            >
              {send.isPending ? t('docs.edo.sending') : t('docs.edo.signAndSend')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
