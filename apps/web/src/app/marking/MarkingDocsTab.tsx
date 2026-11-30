/* Документы ЧЗ (задача 1380, п. 13): отчёты о нанесении, ввод и вывод из оборота со статусами обработки в ГИС МТ.
   Ошибки ЧЗ по документу видны в строке — по ним понятно, что повторять после правки кодов. */
import * as React from 'react';
import { FileText } from 'lucide-react';
import { MARKING_DOCUMENT_STATUSES, MARKING_DOCUMENT_TYPES, type MarkingDocumentStatus, type MarkingDocumentType } from '@erp/shared';
import { Alert, Badge, Button, EmptyState, Select, Skeleton } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { fmtDate } from '../lib/dates';
import { errorMessage } from '../data/api';
import { useMarkingDocuments, type MarkingDocument } from './data';

const PAGE_SIZE = 50;

const DOC_STATUS_TONE: Record<MarkingDocumentStatus, 'neutral' | 'accent' | 'green' | 'amber' | 'red' | 'gray'> = {
  draft: 'gray',
  sent: 'amber',
  processing: 'accent',
  accepted: 'green',
  rejected: 'red',
};

export function MarkingDocsTab() {
  const tr = useT();
  const [docType, setDocType] = React.useState<MarkingDocumentType | 'all'>('all');
  const [status, setStatus] = React.useState<MarkingDocumentStatus | 'all'>('all');
  const [offset, setOffset] = React.useState(0);
  const documents = useMarkingDocuments({
    docType: docType === 'all' ? undefined : docType,
    status: status === 'all' ? undefined : status,
    limit: PAGE_SIZE,
    offset,
  });

  const columns: Column<MarkingDocument>[] = [
    { id: 'created', header: tr('marking.docCreated'), width: 160, value: row => row.createdAt, cell: row => fmtDateTime(row.createdAt) },
    { id: 'type', header: tr('marking.docType'), width: 180, cell: row => tr(`marking.docTypes.${row.docType}`) },
    { id: 'group', header: tr('marking.groupLabel'), width: 170, cell: row => tr(`marking.groups.${row.markingGroup}`) },
    {
      id: 'source', header: tr('marking.docSource'), width: 200,
      value: row => row.sourceDocNumber ?? '',
      cell: row => (row.sourceDocId ? `${row.sourceDocNumber ?? '—'}${row.sourceDocDate ? ` · ${fmtDate(row.sourceDocDate)}` : ''}` : '—'),
    },
    { id: 'codes', header: tr('marking.docCodes'), width: 110, align: 'right', value: row => row.codesCount, cell: row => fmtNumber(row.codesCount) },
    { id: 'status', header: tr('common.status'), width: 150, cell: row => <Badge tone={DOC_STATUS_TONE[row.status]} dot>{tr(`marking.docStatus.${row.status}`)}</Badge> },
    { id: 'error', header: tr('marking.docError'), width: 260, cell: row => (row.errorMessage ? <span className="neg">{row.errorMessage}</span> : '—') },
    { id: 'external', header: tr('marking.docExternal'), width: 160, defaultHidden: true, cell: row => row.externalDocId ?? '—' },
  ];
  const table = useDataTable(columns);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label={tr('marking.docType')} value={docType} onValueChange={v => { setDocType(v as typeof docType); setOffset(0); }}
          options={[{ value: 'all', label: tr('marking.allDocTypes') }, ...MARKING_DOCUMENT_TYPES.map(value => ({ value, label: tr(`marking.docTypes.${value}`) }))]} />
        <Select aria-label={tr('common.status')} value={status} onValueChange={v => { setStatus(v as typeof status); setOffset(0); }}
          options={[{ value: 'all', label: tr('marking.allStatuses') }, ...MARKING_DOCUMENT_STATUSES.map(value => ({ value, label: tr(`marking.docStatus.${value}`) }))]} />
      </div>
      {documents.isError ? <Alert tone="danger">{errorMessage(documents.error)}</Alert> : documents.isPending ? <Skeleton w="100%" h={60} /> : (
        <DataTable columns={columns} rows={documents.data.items} table={table} getId={row => row.id} showTotals={false}
          aria-label={tr('marking.docsRegistry')} empty={<EmptyState icon={<FileText size={20} />} title={tr('marking.noDocs')}>{tr('marking.noDocsHint')}</EmptyState>}
          footer={(offset > 0 || documents.data.total > PAGE_SIZE) && <div className="flex items-center gap-3">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{tr('marking.previous')}</Button>
            <span>{fmtNumber(documents.data.total)}</span>
            <Button size="sm" disabled={offset + PAGE_SIZE >= documents.data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>{tr('marking.next')}</Button>
          </div>} />
      )}
    </div>
  );
}