/* Виджет-монитор «сгорающих» кодов ЧЗ (заказаны, но долго не введены в оборот). */
import { useQuery } from '@tanstack/react-query';
import type { MarkingCodeStatus, MarkingGroup } from '@erp/shared';
import { Alert, Badge, Skeleton } from '@/components/ui';
import { useT } from '@/i18n';
import { call, useWsId } from '../meta/data';
import { markingKey } from './data';

interface ExpiringRow {
  productId: string;
  productName: string;
  gtin: string;
  markingGroup: MarkingGroup;
  status: MarkingCodeStatus;
  count: number;
  oldestCreatedAt: string;
  ageDays: number;
  severity: 'fresh' | 'warn' | 'critical';
}

interface ExpiringData {
  warnDays: number;
  criticalDays: number;
  totalUnintroduced: number;
  warnCount: number;
  criticalCount: number;
  items: ExpiringRow[];
}

export function MarkingExpiringWidget() {
  const t = useT();
  const ws = useWsId();
  const q = useQuery({
    queryKey: [...markingKey(ws), 'expiring'],
    enabled: !!ws,
    queryFn: () => call<ExpiringData>(ws!, 'GET', '/marking/expiring?warnDays=30&criticalDays=60'),
  });

  if (q.isPending) return <Skeleton style={{ width: '100%', height: 64, display: 'block' }} />;
  const d = q.data;
  if (!d || d.totalUnintroduced === 0) return null;

  const hasRisk = d.warnCount > 0 || d.criticalCount > 0;

  return (
    <div className="col" style={{ gap: 10 }}>
      {hasRisk ? (
        <Alert
          tone={d.criticalCount > 0 ? 'danger' : 'warn'}
          title={t('marking.expiring.alert', { total: d.totalUnintroduced, warn: d.warnCount, critical: d.criticalCount, warnDays: d.warnDays })}
        />
      ) : (
        <div className="card row" style={{ padding: '10px 14px', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13 }}>{t('marking.expiring.title')}</span>
          <Badge tone="green">{t('marking.expiring.allFresh', { count: d.totalUnintroduced })}</Badge>
        </div>
      )}

      {hasRisk && (
        <div className="table-wrap" style={{ width: '100%' }}>
          <table className="dtbl" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>{t('marking.expiring.colProduct')}</th>
                <th>GTIN</th>
                <th>{t('marking.expiring.colStatus')}</th>
                <th style={{ textAlign: 'right' }}>{t('marking.expiring.colCount')}</th>
                <th style={{ textAlign: 'right' }}>{t('marking.expiring.colAge')}</th>
              </tr>
            </thead>
            <tbody>
              {d.items
                .filter(r => r.severity !== 'fresh')
                .map(r => (
                  <tr key={`${r.productId}-${r.gtin}-${r.status}`}>
                    <td style={{ fontWeight: 500 }}>{r.productName}</td>
                    <td className="mono muted">{r.gtin}</td>
                    <td><Badge tone="gray">{r.status}</Badge></td>
                    <td style={{ textAlign: 'right', fontWeight: 600 }}>{r.count}</td>
                    <td style={{ textAlign: 'right' }}>
                      <Badge tone={r.severity === 'critical' ? 'red' : 'amber'} dot>
                        {r.ageDays} {t('marking.expiring.days')}
                      </Badge>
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
