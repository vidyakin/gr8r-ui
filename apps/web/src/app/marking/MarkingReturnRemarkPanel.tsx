/* Панель поиска кода ЧЗ, возврата в оборот и пометки на перемаркировку в мобильном сканере. */
import * as React from 'react';
import { Camera, RefreshCw, RotateCcw, Search } from 'lucide-react';
import type { MarkingCodeStatus } from '@erp/shared';
import { Badge, Button, Field, Input, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { fmtDate } from '../lib/dates';
import { call, useWsId } from '../meta/data';
import { CameraBarcodeScanner } from './CameraBarcodeScanner';

interface FoundCode {
  id: string;
  productName: string;
  sku: string | null;
  gtin: string;
  shortCode: string;
  status: MarkingCodeStatus;
  retiredAt: string | null;
  retireReason: string | null;
  lastError: string | null;
}

const STATUS_TONE: Record<MarkingCodeStatus, 'neutral' | 'accent' | 'green' | 'amber' | 'red' | 'gray'> = {
  received: 'gray',
  printed: 'gray',
  applied: 'amber',
  introduced: 'green',
  transferred: 'accent',
  retired: 'neutral',
  rejected: 'red',
};

export function MarkingReturnRemarkPanel() {
  const t = useT();
  const ws = useWsId();
  const [query, setQuery] = React.useState('');
  const [reason, setReason] = React.useState('');
  const [found, setFound] = React.useState<FoundCode | null>(null);
  const [cameraOpen, setCameraOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const lookup = React.useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!ws || !code) return;
      setBusy(true);
      try {
        const res = await call<FoundCode>(ws, 'POST', '/marking/codes/lookup', { code });
        setFound(res);
        setQuery('');
      } catch (e) {
        setFound(null);
        toast.error(errorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [ws],
  );

  const doReturn = async () => {
    if (!ws || !found) return;
    setBusy(true);
    try {
      await call(ws, 'POST', `/marking/codes/${found.id}/return`, { reason: reason.trim() });
      toast.success(t('marking.lifecycle.returned'));
      setFound({ ...found, status: 'introduced', retiredAt: null, retireReason: null });
      setReason('');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const doRemark = async () => {
    if (!ws || !found) return;
    setBusy(true);
    try {
      await call(ws, 'POST', `/marking/codes/${found.id}/remark`, { reason: reason.trim() });
      toast.success(t('marking.lifecycle.remarked'));
      setFound({ ...found, status: 'rejected', lastError: reason.trim() || t('marking.lifecycle.remarkDefault') });
      setReason('');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="col" style={{ gap: 12, maxWidth: 680 }}>
      <div className="card col" style={{ gap: 10, padding: 14 }}>
        <form
          className="row"
          style={{ gap: 8 }}
          onSubmit={e => {
            e.preventDefault();
            void lookup(query);
          }}
        >
          <div style={{ flex: 1 }}>
            <Input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder={t('marking.lifecycle.searchPlaceholder')}
              autoFocus
            />
          </div>
          <Button type="submit" variant="primary" disabled={busy || !query.trim()}>
            <Search size={14} />
            {t('marking.lifecycle.find')}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setCameraOpen(v => !v)}>
            <Camera size={16} />
          </Button>
        </form>
      </div>

      {cameraOpen && (
        <CameraBarcodeScanner
          onScan={code => {
            setCameraOpen(false);
            void lookup(code);
          }}
          onClose={() => setCameraOpen(false)}
        />
      )}

      {found && (
        <div className="card col" style={{ gap: 12, padding: 14 }}>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
            <div className="col" style={{ gap: 2 }}>
              <div style={{ fontWeight: 600 }}>{found.productName}</div>
              <div className="muted mono" style={{ fontSize: 12 }}>GTIN: {found.gtin} · {found.shortCode}</div>
            </div>
            <Badge tone={STATUS_TONE[found.status]} dot>{found.status}</Badge>
          </div>
          {found.retiredAt && (
            <div className="muted" style={{ fontSize: 12 }}>
              {t('marking.lifecycle.retiredInfo', { date: fmtDate(found.retiredAt.slice(0, 10)), reason: found.retireReason ?? '—' })}
            </div>
          )}
          {found.lastError && <div className="muted" style={{ fontSize: 12 }}>{found.lastError}</div>}

          <Field label={t('marking.lifecycle.reasonLabel')}>
            {p => <Input {...p} value={reason} onChange={e => setReason(e.target.value)} placeholder={t('marking.lifecycle.reasonPlaceholder')} />}
          </Field>

          <div className="col" style={{ gap: 8 }}>
            <Button
              variant="primary"
              disabled={busy || found.status !== 'retired'}
              onClick={() => void doReturn()}
              style={{ width: '100%', padding: '11px 16px' }}
            >
              <RotateCcw size={15} />
              {t('marking.lifecycle.returnBtn')}
            </Button>
            <Button
              variant="ghost"
              disabled={busy || found.status === 'rejected'}
              onClick={() => void doRemark()}
              style={{ width: '100%', padding: '10px 16px' }}
            >
              <RefreshCw size={15} />
              {t('marking.lifecycle.remarkBtn')}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
