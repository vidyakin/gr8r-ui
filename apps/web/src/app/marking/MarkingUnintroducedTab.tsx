/* Отчёт «Не введено в оборот» (задача 1379, план п. 9): проведённые выпуски, где маркируемые коды ещё не стали
   `introduced`. Показывает, сколько кодов привязано, сколько введено и чем закончился последний документ ЧЗ —
   чтобы доделать ввод или увидеть ошибку «Честного ЗНАКа», не открывая каждый выпуск. */
import * as React from 'react';
import { Link } from 'react-router';
import { PackageSearch } from 'lucide-react';
import { Alert, Badge, Button, EmptyState, Skeleton } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtNumber } from '@/i18n/format';
import { fmtDate } from '../lib/dates';
import { errorMessage } from '../data/api';
import { useUnintroduced, type MarkingUnintroduced } from './data';

const PAGE_SIZE = 50;

const STATUS_TONE: Record<string, 'gray' | 'accent' | 'green' | 'amber' | 'red'> = {
  no_codes: 'gray', attached: 'amber', sent: 'amber', processing: 'accent', accepted: 'green', rejected: 'red', draft: 'gray',
};

export function MarkingUnintroducedTab() {
  const tr = useT();
  const [offset, setOffset] = React.useState(0);
  const report = useUnintroduced({ limit: PAGE_SIZE, offset });

  const columns: Column<MarkingUnintroduced>[] = [
    { id: 'date', header: tr('marking.unintroduced.date'), width: 120, value: row => row.date, cell: row => fmtDate(row.date) },
    {
      id: 'document', header: tr('marking.docSource'), width: 190,
      value: row => row.number ?? '',
      cell: row => <Link className="crm-link" to={`/documents/${row.documentId}`}>{row.number ?? '—'}</Link>,
    },
    { id: 'organization', header: tr('marking.organization'), width: 180, cell: row => row.organizationName },
    { id: 'product', header: tr('marking.product'), width: 240, grow: true, value: row => row.productName, cell: row => `${row.productName} · ${row.sku}` },
    { id: 'group', header: tr('marking.groupLabel'), width: 160, cell: row => tr(`marking.groups.${row.markingGroup}`) },
    { id: 'quantity', header: tr('marking.unintroduced.quantity'), width: 100, align: 'right', value: row => row.quantity, cell: row => fmtNumber(row.quantity) },
    { id: 'codes', header: tr('marking.unintroduced.codes'), width: 100, align: 'right', value: row => row.codes, cell: row => fmtNumber(row.codes) },
    { id: 'introduced', header: tr('marking.status.introduced'), width: 110, align: 'right', value: row => row.introduced, cell: row => fmtNumber(row.introduced) },
    { id: 'pending', header: tr('marking.unintroduced.pending'), width: 110, align: 'right', value: row => row.pending, cell: row => <strong>{fmtNumber(row.pending)}</strong> },
    {
      id: 'status', header: tr('common.status'), width: 150,
      cell: row => <Badge tone={STATUS_TONE[row.status] ?? 'gray'} dot>{tr(`marking.unintroduced.status.${row.status}`)}</Badge>,
    },
    { id: 'error', header: tr('marking.docError'), width: 260, cell: row => (row.error ? <span className="neg">{row.error}</span> : '—') },
  ];
  const table = useDataTable(columns);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <p className="faint" style={{ fontSize: 12 }}>{tr('marking.unintroduced.lead')}</p>
      {report.isError ? <Alert tone="danger">{errorMessage(report.error)}</Alert> : report.isPending ? <Skeleton w="100%" h={80} /> : (
        <DataTable columns={columns} rows={report.data.items} table={table} getId={row => row.lineId} showTotals={false}
          aria-label={tr('marking.unintroduced.title')}
          empty={<EmptyState icon={<PackageSearch size={20} />} title={tr('marking.unintroduced.empty')}>{tr('marking.unintroduced.emptyHint')}</EmptyState>}
          footer={(offset > 0 || report.data.total > PAGE_SIZE) && <div className="flex items-center gap-3">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{tr('marking.previous')}</Button>
            <span>{fmtNumber(report.data.total)}</span>
            <Button size="sm" disabled={offset + PAGE_SIZE >= report.data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>{tr('marking.next')}</Button>
          </div>} />
      )}
    </div>
  );
}
