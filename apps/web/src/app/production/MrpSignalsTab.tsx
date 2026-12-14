/* Вкладка «Сигналы MRP» в /production/needs (задача #1488):
   фильтры по статусу, типу и критичности, кнопки «Запустить пересчёт», «Применить» и «Скрыть». */
import * as React from 'react';
import { BellRing, Check, RotateCw, X } from 'lucide-react';
import { Badge, Button, EmptyState, Select, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useCanWrite } from '../meta/custom-fields';
import { ProductCard } from '../docs/position-field';
import { useMrpSignals, useMrpSignalsApi, type MrpSignalKind, type MrpSignalSeverity, type MrpSignalsFilter } from './plans-data';

const ALL = '__all__';

const SEVERITY_TONE: Record<MrpSignalSeverity, 'neutral' | 'amber' | 'red'> = {
  info: 'neutral',
  warn: 'amber',
  critical: 'red',
};

export function MrpSignalsTab() {
  const tt = useT();
  const canWrite = useCanWrite();
  const [filter, setFilter] = React.useState<MrpSignalsFilter>({ status: 'open' });
  const [openProductId, setOpenProductId] = React.useState<string | null>(null);
  const list = useMrpSignals(filter, true);
  const api = useMrpSignalsApi();
  const rows = list.data ?? [];

  const kindLabel = (k: MrpSignalKind) => {
    switch (k) {
      case 'expedite': return tt('production.needs.signals.kind.expedite');
      case 'de_expedite': return tt('production.needs.signals.kind.de_expedite');
      case 'cancel': return tt('production.needs.signals.kind.cancel');
      case 'shortage': return tt('production.needs.signals.kind.shortage');
      case 'late_order': return tt('production.needs.signals.kind.late_order');
    }
  };

  const severityLabel = (s: MrpSignalSeverity) => {
    switch (s) {
      case 'info': return tt('production.needs.signals.severity.info');
      case 'warn': return tt('production.needs.signals.severity.warn');
      case 'critical': return tt('production.needs.signals.severity.critical');
    }
  };

  const handleRun = async () => {
    const res = await api.run.mutateAsync({});
    toast(tt('production.needs.signals.runResult', { count: res.createdCount, critical: res.criticalCount }));
  };

  const handleApply = async (id: string) => {
    await api.apply.mutateAsync({ id });
    toast(tt('production.needs.signals.appliedToast'));
  };

  const handleDismiss = async (id: string) => {
    await api.dismiss.mutateAsync(id);
    toast(tt('production.needs.signals.dismissedToast'));
  };

  return (
    <div className="stack" style={{ gap: 12, padding: '12px var(--gutter) 24px' }}>
      <div className="panel" style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', padding: '12px 14px' }}>
        <label className="field" style={{ width: 150 }}>
          <span className="label">{tt('production.needs.signals.filterStatus')}</span>
          <Select
            aria-label={tt('production.needs.signals.filterStatus')}
            value={filter.status ?? 'open'}
            onValueChange={v => setFilter(f => ({ ...f, status: v as MrpSignalsFilter['status'] }))}
            options={[
              { value: 'open', label: tt('production.needs.signals.status.open') },
              { value: 'applied', label: tt('production.needs.signals.status.applied') },
              { value: 'dismissed', label: tt('production.needs.signals.status.dismissed') },
              { value: 'all', label: tt('production.needs.signals.all') },
            ]}
          />
        </label>
        <label className="field" style={{ width: 170 }}>
          <span className="label">{tt('production.needs.signals.filterKind')}</span>
          <Select
            aria-label={tt('production.needs.signals.filterKind')}
            value={filter.kind ?? ALL}
            onValueChange={v => setFilter(f => ({ ...f, kind: v === ALL ? undefined : (v as MrpSignalKind) }))}
            options={[
              { value: ALL, label: tt('production.needs.signals.all') },
              { value: 'shortage', label: tt('production.needs.signals.kind.shortage') },
              { value: 'late_order', label: tt('production.needs.signals.kind.late_order') },
              { value: 'expedite', label: tt('production.needs.signals.kind.expedite') },
              { value: 'de_expedite', label: tt('production.needs.signals.kind.de_expedite') },
              { value: 'cancel', label: tt('production.needs.signals.kind.cancel') },
            ]}
          />
        </label>
        <label className="field" style={{ width: 150 }}>
          <span className="label">{tt('production.needs.signals.filterSeverity')}</span>
          <Select
            aria-label={tt('production.needs.signals.filterSeverity')}
            value={filter.severity ?? ALL}
            onValueChange={v => setFilter(f => ({ ...f, severity: v === ALL ? undefined : (v as MrpSignalSeverity) }))}
            options={[
              { value: ALL, label: tt('production.needs.signals.all') },
              { value: 'critical', label: tt('production.needs.signals.severity.critical') },
              { value: 'warn', label: tt('production.needs.signals.severity.warn') },
              { value: 'info', label: tt('production.needs.signals.severity.info') },
            ]}
          />
        </label>
        {canWrite && (
          <div style={{ marginLeft: 'auto' }}>
            <Button variant="primary" disabled={api.run.isPending} onClick={() => void handleRun()}>
              <RotateCw size={14} />
              {api.run.isPending ? tt('production.needs.signals.running') : tt('production.needs.signals.run')}
            </Button>
          </div>
        )}
      </div>

      {list.isPending ? (
        <Skeleton w="100%" h={48} />
      ) : !rows.length ? (
        <EmptyState icon={<BellRing size={20} />} title={tt('production.needs.signals.emptyTitle')}>
          {tt('production.needs.signals.emptyHint')}
        </EmptyState>
      ) : (
        <div className="table-wrap cq">
          <table className="dtbl wth" aria-label={tt('production.needs.signals.title')}>
            <thead>
              <tr>
                <th style={{ width: 130 }}>{tt('production.needs.signals.col.kind')}</th>
                <th style={{ width: 100 }}>{tt('production.needs.signals.col.severity')}</th>
                <th>{tt('production.needs.signals.col.product')}</th>
                <th style={{ width: 130 }}>{tt('production.needs.signals.col.warehouse')}</th>
                <th style={{ width: 140 }}>{tt('production.needs.signals.col.document')}</th>
                <th style={{ width: 88 }} className="r">{tt('production.needs.signals.col.qty')}</th>
                <th style={{ width: 120 }}>{tt('production.needs.signals.col.suggestedDate')}</th>
                {canWrite && <th style={{ width: 170 }}>{tt('production.needs.signals.col.actions')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.id}>
                  <td><Badge tone={SEVERITY_TONE[r.severity]}>{kindLabel(r.kind)}</Badge></td>
                  <td><Badge tone={SEVERITY_TONE[r.severity]}>{severityLabel(r.severity)}</Badge></td>
                  <td className="trunc">
                    <button
                      type="button"
                      className="hover:underline"
                      style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'inherit', textAlign: 'left', font: 'inherit' }}
                      onClick={() => setOpenProductId(r.productId)}
                    >
                      {r.productName}
                    </button>
                    {r.productSku && <span className="faint" style={{ marginLeft: 6, fontSize: 11 }}>{r.productSku}</span>}
                  </td>
                  <td className="trunc muted">{r.warehouseName ?? tt('production.needs.company')}</td>
                  <td className="trunc muted">{r.documentNumber ?? (r.payload.customerOrderNumber as string | undefined) ?? '—'}</td>
                  <td className="r num">{r.qty}</td>
                  <td className="num muted">{r.suggestedDate ?? '—'}</td>
                  {canWrite && (
                    <td>
                      {r.status === 'open' ? (
                        <div className="row" style={{ gap: 6 }}>
                          <Button size="sm" variant="primary" disabled={api.apply.isPending} onClick={() => void handleApply(r.id)}>
                            <Check size={13} />
                            {tt('production.needs.signals.apply')}
                          </Button>
                          <Button size="sm" disabled={api.dismiss.isPending} onClick={() => void handleDismiss(r.id)}>
                            <X size={13} />
                            {tt('production.needs.signals.dismiss')}
                          </Button>
                        </div>
                      ) : (
                        <span className="faint" style={{ fontSize: 12 }}>
                          {r.status === 'applied' ? tt('production.needs.signals.status.applied') : tt('production.needs.signals.status.dismissed')}
                        </span>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {openProductId && <ProductCard id={openProductId} onClose={() => setOpenProductId(null)} />}
    </div>
  );
}
