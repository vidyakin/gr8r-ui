/* Мобильный экран очереди «На погашение» и сканирования кодов ЧЗ при упаковке.
   Поддерживает Bluetooth/USB-сканер (ввод + Enter) и камеру телефона (BarcodeDetector). */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Camera, CheckCircle2, ScanBarcode, Send } from 'lucide-react';
import { MARKING_RETIRE_REASON_IDS, MARKING_RETIRE_REASONS, type MarkingRetireReason } from '@erp/shared';
import { Alert, Badge, Button, EmptyState, Field, Input, Progress, Segmented, Select, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { fmtDate } from '../lib/dates';
import { call, useWsId } from '../meta/data';
import { CameraBarcodeScanner } from './CameraBarcodeScanner';
import { MarkingReturnRemarkPanel } from './MarkingReturnRemarkPanel';

interface QueueItem {
  documentId: string;
  organizationId: string;
  number: string | null;
  date: string;
  docStatus: string;
  note: string;
  needed: number;
  attached: number;
  state: 'scanning' | 'ready' | 'sent';
}

interface WriteoffItem {
  productId: string;
  name: string;
  gtin: string | null;
  needed: number;
  attached: Array<{ id: string; shortCode: string }>;
}

interface WriteoffDetail {
  documentId: string;
  number: string | null;
  date: string;
  status: string;
  reason: MarkingRetireReason | null;
  items: WriteoffItem[];
}

export function MarkingScanQueuePage() {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [mode, setMode] = React.useState<'queue' | 'lifecycle'>('queue');
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState<MarkingRetireReason>('distance_sale');
  const [scanInput, setScanInput] = React.useState('');
  const [cameraOpen, setCameraOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const queueKey = ['marking', ws, 'writeoff-queue'] as const;
  const detailKey = ['marking', ws, 'writeoff-detail', activeId] as const;

  const queueQ = useQuery({
    queryKey: queueKey,
    enabled: !!ws,
    queryFn: () => call<{ items: QueueItem[] }>(ws!, 'GET', '/marking/writeoff-queue').then(r => r.items),
  });

  const detailQ = useQuery({
    queryKey: detailKey,
    enabled: !!ws && !!activeId,
    queryFn: () => call<WriteoffDetail>(ws!, 'GET', `/marking/writeoff/${activeId}`),
  });

  React.useEffect(() => {
    if (detailQ.data?.reason) setReason(detailQ.data.reason);
  }, [detailQ.data?.reason]);

  const submitCode = React.useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!ws || !activeId || !code) return;
      setBusy(true);
      try {
        await call(ws, 'POST', `/marking/writeoff/${activeId}/attach`, {
          reason,
          codes: [code],
          autoPick: false,
        });
        toast.success(t('marking.scanQueue.codeAttached'));
        setScanInput('');
        void qc.invalidateQueries({ queryKey: detailKey });
        void qc.invalidateQueries({ queryKey: queueKey });
        inputRef.current?.focus();
      } catch (e) {
        toast.error(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [ws, activeId, reason, qc, detailKey, queueKey, t],
  );

  const confirmShipment = async () => {
    if (!ws || !activeId) return;
    setBusy(true);
    try {
      const res = await call<{ codesCount: number }>(ws, 'POST', `/marking/writeoff/${activeId}/confirm-shipment`);
      toast.success(t('marking.scanQueue.confirmedShipment', { count: res.codesCount }));
      void qc.invalidateQueries({ queryKey: queueKey });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const prepare = async () => {
    if (!ws || !activeId) return;
    setBusy(true);
    try {
      await call(ws, 'POST', `/marking/writeoff/${activeId}/prepare`);
      toast.success(t('marking.scanQueue.prepared'));
      void qc.invalidateQueries({ queryKey: queueKey });
      void qc.invalidateQueries({ queryKey: detailKey });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const items = queueQ.data ?? [];
  const detail = detailQ.data;

  if (activeId) {
    return (
      <div className="page flush col" style={{ gap: 12, padding: '12px var(--gutter) 24px', maxWidth: 680 }}>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          <Button variant="ghost" size="sm" onClick={() => { setCameraOpen(false); setActiveId(null); }}>
            <ArrowLeft size={14} />
            {t('marking.scanQueue.back')}
          </Button>
          <div style={{ fontWeight: 600 }}>{detail?.number ?? '…'}</div>
          {detail?.date && <span className="muted" style={{ fontSize: 12 }}>{fmtDate(detail.date)}</span>}
        </div>

        <Alert tone="info" title={t('marking.scanQueue.signHint')} />

        <div className="card col" style={{ gap: 10, padding: 14 }}>
          <Field label={t('marking.scanQueue.reason')}>
            {p => (
              <Select
                {...p}
                value={reason}
                onValueChange={v => setReason(v as MarkingRetireReason)}
                options={MARKING_RETIRE_REASON_IDS.map(k => ({ value: k, label: MARKING_RETIRE_REASONS[k].name }))}
              />
            )}
          </Field>

          <form
            className="row"
            style={{ gap: 8 }}
            onSubmit={e => {
              e.preventDefault();
              void submitCode(scanInput);
            }}
          >
            <div style={{ flex: 1 }}>
              <Input
                ref={inputRef}
                value={scanInput}
                onChange={e => setScanInput(e.target.value)}
                placeholder={t('marking.scanQueue.inputPlaceholder')}
                autoFocus
              />
            </div>
            <Button type="submit" variant="primary" disabled={busy || !scanInput.trim()}>
              <ScanBarcode size={14} />
              {t('marking.scanQueue.attach')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setCameraOpen(v => !v)}>
              <Camera size={16} />
            </Button>
          </form>
        </div>

        {cameraOpen && <CameraBarcodeScanner onScan={code => void submitCode(code)} onClose={() => setCameraOpen(false)} />}

        {detailQ.isLoading || !detail ? (
          <Skeleton style={{ height: 140, display: 'block', width: '100%' }} />
        ) : (
          <div className="col" style={{ gap: 8 }}>
            {detail.items.map(it => {
              const done = it.attached.length >= it.needed;
              const pct = it.needed > 0 ? Math.min(100, Math.round((it.attached.length / it.needed) * 100)) : 0;
              return (
                <div key={it.productId} className="card col" style={{ gap: 6, padding: 12 }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <div style={{ fontWeight: 500, fontSize: 14 }}>{it.name}</div>
                    <Badge tone={done ? 'green' : 'amber'}>
                      {done && <CheckCircle2 size={12} style={{ marginRight: 4 }} />}
                      {it.attached.length} / {it.needed}
                    </Badge>
                  </div>
                  {it.gtin && <div className="muted mono" style={{ fontSize: 11 }}>GTIN: {it.gtin}</div>}
                  <Progress value={pct} />
                </div>
              );
            })}
          </div>
        )}

        <div className="col" style={{ gap: 8 }}>
          <Button variant="primary" disabled={busy} onClick={() => void confirmShipment()} style={{ width: '100%', padding: '12px 16px' }}>
            <Send size={15} />
            {t('marking.scanQueue.confirmShipmentBtn')}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void prepare()} style={{ width: '100%', padding: '10px 16px' }}>
            <CheckCircle2 size={15} />
            {t('marking.scanQueue.prepareBtn')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="page flush">
      <div className="ph">
        <div>
          <h1>{t('marking.scanQueue.title')}</h1>
          <p>{t('marking.scanQueue.lead')}</p>
        </div>
      </div>

      <div style={{ padding: '0 var(--gutter) 12px' }}>
        <Segmented
          value={mode}
          onValueChange={v => setMode(v as 'queue' | 'lifecycle')}
          items={[
            { value: 'queue', label: t('marking.lifecycle.tabQueue') },
            { value: 'lifecycle', label: t('marking.lifecycle.tabLifecycle') },
          ]}
        />
      </div>

      {mode === 'lifecycle' ? (
        <div style={{ padding: '0 var(--gutter) 24px' }}>
          <MarkingReturnRemarkPanel />
        </div>
      ) : queueQ.isLoading ? (
        <div style={{ padding: '0 var(--gutter)' }}><Skeleton style={{ height: 160, display: 'block', width: '100%' }} /></div>
      ) : items.length === 0 ? (
        <EmptyState icon={<ScanBarcode size={20} />} title={t('marking.scanQueue.empty')}>
          {t('marking.scanQueue.emptyHint')}
        </EmptyState>
      ) : (
        <div className="col" style={{ gap: 8, padding: '0 var(--gutter) 24px', maxWidth: 760 }}>
          {items.map(it => (
            <button
              key={it.documentId}
              type="button"
              className="card col"
              style={{ gap: 6, padding: 14, textAlign: 'left', cursor: 'pointer', width: '100%' }}
              onClick={() => setActiveId(it.documentId)}
            >
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', width: '100%', gap: 8 }}>
                <div style={{ fontWeight: 600 }}>{it.number ?? it.documentId.slice(0, 8)}</div>
                <Badge tone={it.state === 'sent' ? 'green' : it.state === 'ready' ? 'accent' : 'amber'} dot>
                  {t(`marking.scanQueue.state.${it.state}`)}
                </Badge>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', width: '100%', fontSize: 12 }}>
                <span className="muted">{fmtDate(it.date)}{it.note ? ` · ${it.note}` : ''}</span>
                <span style={{ fontWeight: 500 }}>{it.attached} / {it.needed}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
