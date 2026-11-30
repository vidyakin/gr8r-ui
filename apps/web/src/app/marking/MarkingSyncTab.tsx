/* Журнал синхронизации (задача 1380, п. 11 и 13): ночные и ручные проходы по организациям — статус, счётчики и ошибки.
   Истёкший токен True API виден строкой token_expired: по ней понятно, что нужен новый вход с подписью. */
import * as React from 'react';
import { History } from 'lucide-react';
import { MARKING_SYNC_STATUSES, type MarkingSyncStatus } from '@erp/shared';
import { Alert, Badge, Button, EmptyState, Select, Skeleton } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { useMarkingSyncRuns, type MarkingSyncRunRow } from './data';
import { SYNC_STATUS_TONE, syncFailureText } from './MarkingOverviewTab';

const PAGE_SIZE = 50;

export function MarkingSyncTab() {
  const tr = useT();
  const [status, setStatus] = React.useState<MarkingSyncStatus | 'all'>('all');
  const [offset, setOffset] = React.useState(0);
  const runs = useMarkingSyncRuns({ status: status === 'all' ? undefined : status, limit: PAGE_SIZE, offset });

  const columns: Column<MarkingSyncRunRow>[] = [
    { id: 'started', header: tr('marking.syncStarted'), width: 160, value: row => row.startedAt, cell: row => fmtDateTime(row.startedAt) },
    { id: 'finished', header: tr('marking.syncFinished'), width: 160, value: row => row.finishedAt ?? '', cell: row => (row.finishedAt ? fmtDateTime(row.finishedAt) : '—') },
    { id: 'organization', header: tr('marking.organization'), width: 200, cell: row => row.organizationName ?? '—' },
    { id: 'trigger', header: tr('marking.syncTriggerTitle'), width: 130, cell: row => tr(`marking.syncTrigger.${row.trigger}`) },
    { id: 'status', header: tr('common.status'), width: 150, cell: row => <Badge tone={SYNC_STATUS_TONE[row.status]} dot>{tr(`marking.syncStatus.${row.status}`)}</Badge> },
    { id: 'checked', header: tr('marking.syncCheckedShort'), width: 110, align: 'right', value: row => row.checkedCount, cell: row => fmtNumber(row.checkedCount) },
    { id: 'updated', header: tr('marking.syncUpdated'), width: 110, align: 'right', value: row => row.updatedCount, cell: row => fmtNumber(row.updatedCount) },
    { id: 'transferred', header: tr('marking.syncTransferredShort'), width: 120, align: 'right', value: row => row.transferredCount, cell: row => fmtNumber(row.transferredCount) },
    { id: 'retired', header: tr('marking.syncRetiredShort'), width: 110, align: 'right', value: row => row.retiredCount, cell: row => fmtNumber(row.retiredCount) },
    // Ошибку показываем понятным текстом по статусу, техническое сообщение сервера — в подсказке
    { id: 'error', header: tr('marking.docError'), width: 300, cell: row => (row.errorMessage ? <span className="neg" title={row.errorMessage}>{syncFailureText(row.status)}</span> : '—') },
  ];
  const table = useDataTable(columns);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label={tr('common.status')} value={status} onValueChange={v => { setStatus(v as typeof status); setOffset(0); }}
          options={[{ value: 'all', label: tr('marking.allStatuses') }, ...MARKING_SYNC_STATUSES.map(value => ({ value, label: tr(`marking.syncStatus.${value}`) }))]} />
      </div>
      {runs.isError ? <Alert tone="danger">{errorMessage(runs.error)}</Alert> : runs.isPending ? <Skeleton w="100%" h={60} /> : (
        <DataTable columns={columns} rows={runs.data.items} table={table} getId={row => row.id} showTotals={false}
          aria-label={tr('marking.syncJournal')} empty={<EmptyState icon={<History size={20} />} title={tr('marking.noSyncRuns')}>{tr('marking.noSyncRunsHint')}</EmptyState>}
          footer={(offset > 0 || runs.data.total > PAGE_SIZE) && <div className="flex items-center gap-3">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{tr('marking.previous')}</Button>
            <span>{fmtNumber(runs.data.total)}</span>
            <Button size="sm" disabled={offset + PAGE_SIZE >= runs.data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>{tr('marking.next')}</Button>
          </div>} />
      )}
    </div>
  );
}