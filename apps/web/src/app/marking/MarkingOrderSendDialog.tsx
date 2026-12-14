import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MarkingEnv } from '@erp/shared';
import { Alert, Button, Dialog, DialogContent, Field, Select, Skeleton } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { CadesBrowserSigner, FakeBrowserSigner, type BrowserSigner, type SigningCertificate } from '@/lib/cades-signer';
import { ApiError, apiFor, errorMessage, ok } from '../data/api';
import type { MarkingOrder } from './data';

interface PreparedOrder {
  orderId: string;
  env: MarkingEnv;
  body: string;
  dataBase64: string;
  simulated: boolean;
  signer: BrowserSigner;
  certificates: SigningCertificate[];
}

export function orderErrorMessage(err: unknown): string {
  if (err instanceof ApiError && (err.code === 'marking_order_submit_failed' || err.code === 'marking_connection_failed')) {
    const details = err.details as { reasonCode?: string; httpStatus?: number; remoteMessage?: string; step?: string } | undefined;
    if (details?.reasonCode === 'missing_oms_credentials') {
      return 'Нет активного токена СУЗ: перейдите в «Настройки → Маркировка» и нажмите «Проверить подключение», чтобы получить динамический токен СУЗ по УКЭП.';
    }
    if (details?.reasonCode === 'timeout' || details?.reasonCode === 'network_error') {
      return 'Нет связи с сервером СУЗ «Честного ЗНАКа» (таймаут или сетевая ошибка).';
    }
    const base = errorMessage(err);
    const code = details?.httpStatus ? ` (HTTP ${details.httpStatus})` : '';
    const remote = details?.remoteMessage ? ` Ответ ЧЗ: ${details.remoteMessage}` : '';
    if (code || remote) return `${base}${code}${remote}`;
  }
  return errorMessage(err);
}

/** Подтверждение и подпись УКЭП отправки заказа кодов в СУЗ 3.0 (заголовок X-Signature). */
export function MarkingOrderSendDialog({
  ws,
  order,
  busy,
  submitError,
  onClose,
  onConfirm,
}: {
  ws: string;
  order: MarkingOrder;
  busy: boolean;
  submitError: unknown;
  onClose: () => void;
  onConfirm: (signed: { body: string; signature: string }) => void;
}) {
  const t = useT();
  const [certificateId, setCertificateId] = React.useState('');
  const [signing, setSigning] = React.useState(false);
  const [signError, setSignError] = React.useState<string | null>(null);

  const prep = useQuery({
    queryKey: ['marking-order-prepare', ws, order.id],
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async (): Promise<PreparedOrder> => {
      const prepared = await ok(apiFor(ws).marking.orders[':id'].prepare.$post({ param: { id: order.id } }));
      const signer = prepared.simulated ? new FakeBrowserSigner(prepared.env, true) : new CadesBrowserSigner();
      try {
        const certificates = await signer.listCertificates();
        return { ...prepared, signer, certificates };
      } catch {
        throw new Error(t('marking.pluginUnavailable'));
      }
    },
  });

  React.useEffect(() => {
    if (prep.data?.certificates.length && !certificateId) {
      setCertificateId(prep.data.certificates[0]!.id);
    }
  }, [prep.data, certificateId]);

  const handleConfirm = async () => {
    if (!prep.data || !certificateId) return;
    setSignError(null);
    setSigning(true);
    try {
      const signature = await prep.data.signer.signDetached(prep.data.dataBase64, certificateId);
      onConfirm({ body: prep.data.body, signature });
    } catch {
      setSignError(t('marking.signFailed'));
    } finally {
      setSigning(false);
    }
  };

  const disabled = busy || signing || prep.isPending || !prep.data || !certificateId;
  const err = signError ?? (prep.error ? orderErrorMessage(prep.error) : submitError ? orderErrorMessage(submitError) : null);

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy && !signing) onClose(); }}>
      <DialogContent
        title={t('marking.sendTitle')}
        description={order.productName}
        footer={
          <>
            <Button disabled={busy || signing} onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={busy || signing} disabled={disabled} onClick={() => void handleConfirm()}>
              {t('marking.send')}
            </Button>
          </>
        }
      >
        <Alert tone="warn">{t('marking.paidWarning', { count: fmtNumber(order.quantity) })}</Alert>
        <p className="muted">{t('marking.sendHint')}</p>
        {prep.isPending && <Skeleton w="100%" h={40} />}
        {prep.data && !prep.data.certificates.length && <Alert tone="warn">{t('marking.noCertificates')}</Alert>}
        {prep.data && prep.data.certificates.length > 0 && (
          <Field label={t('marking.certificate')} className="min-w-0">
            {({ id }) => (
              <div className="min-w-0 max-w-full">
                <Select
                  id={id}
                  className="w-full min-w-0 max-w-full overflow-hidden [&>span]:truncate"
                  disabled={busy || signing}
                  value={certificateId}
                  onValueChange={setCertificateId}
                  options={prep.data.certificates.map(cert => ({
                    value: cert.id,
                    label: cert.validTo ? `${cert.subject} · ${fmtDateTime(cert.validTo)}` : t('marking.demoCertificate'),
                  }))}
                />
              </div>
            )}
          </Field>
        )}
        {err && <Alert tone="danger">{err}</Alert>}
      </DialogContent>
    </Dialog>
  );
}
