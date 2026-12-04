/* Карточка распределения прибыли по документу (реализация / заказ-наряд), видна admin и owner. */
import { useQuery } from '@tanstack/react-query';
import { fmtAmount, useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { call, useWsId } from '../meta/data';

interface DocumentProfitSplit {
  documentId: string;
  revenue: string;
  cost: string;
  grossProfit: string;
  manager: { memberId: string; memberName: string; amount: string } | null;
  executors: { memberId: string; memberName: string; amount: string }[];
  executorsTotal: string;
  companyShare: string;
}

export function DocumentProfitSplitCard({ documentId, docType, status }: { documentId: string | undefined; docType: string; status: string }) {
  const tt = useT();
  const ws = useWsId();
  const isAdmin = useIsAdmin();
  const enabled = isAdmin && !!documentId && status === 'posted' && (docType === 'realization' || docType === 'work_order');

  const q = useQuery({
    queryKey: ['ws', ws, 'documents', documentId, 'profit-split'],
    queryFn: () => call<DocumentProfitSplit>(ws, 'GET', `/documents/${documentId}/profit-split`),
    enabled,
  });

  if (!enabled || !q.data) return null;
  const d = q.data;
  if (Number(d.manager?.amount ?? 0) === 0 && Number(d.executorsTotal) === 0) return null;

  return (
    <section
      className="panel"
      style={{ margin: '12px var(--gutter) 0', padding: '12px 16px', display: 'grid', gap: 8 }}
      aria-label={tt('payroll.profitSplit.cardTitle')}
    >
      <strong style={{ fontSize: 13 }}>{tt('payroll.profitSplit.cardTitle')}</strong>
      <div className="row" style={{ gap: 20, flexWrap: 'wrap', fontSize: 13 }}>
        <span>
          <span className="faint">{tt('payroll.profitSplit.revenue')}: </span>
          <strong>{fmtAmount(d.revenue)}</strong>
        </span>
        <span>
          <span className="faint">{tt('payroll.profitSplit.cost')}: </span>
          <strong>{fmtAmount(d.cost)}</strong>
        </span>
        <span>
          <span className="faint">{tt('payroll.profitSplit.grossProfit')}: </span>
          <strong>{fmtAmount(d.grossProfit)}</strong>
        </span>
        {d.manager && (
          <span>
            <span className="faint">{tt('payroll.profitSplit.managerShare')} ({d.manager.memberName}): </span>
            <strong>{fmtAmount(d.manager.amount)}</strong>
          </span>
        )}
        {d.executors.length > 0 && (
          <span>
            <span className="faint">{tt('payroll.profitSplit.executorsShare')}: </span>
            <strong>{fmtAmount(d.executorsTotal)}</strong>{' '}
            <span className="faint" style={{ fontSize: 12 }}>
              ({d.executors.map(e => `${e.memberName}: ${fmtAmount(e.amount)}`).join(', ')})
            </span>
          </span>
        )}
        <span>
          <span className="faint">{tt('payroll.profitSplit.companyShare')}: </span>
          <strong style={{ color: 'var(--green)' }}>{fmtAmount(d.companyShare)}</strong>
        </span>
      </div>
    </section>
  );
}
