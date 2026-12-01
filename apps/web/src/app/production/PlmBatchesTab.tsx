/* Пакеты импорта PLM Exchange: загрузка файла, фильтр по статусу и таблица буфера.
   Детальный просмотр (сравнение, сопоставления, применение) — отдельный компонент PlmBatchDetail:
   внутри вкладки экран переключается, чтобы не терять контекст списка. */
import * as React from 'react';
import { FileStack, UploadCloud } from 'lucide-react';
import { Alert, Button, EmptyState, Input, Select, Skeleton, toast } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { PlmBatchDetail } from './PlmBatchDetail';
import { PlmStatusBadge } from './plm-badges';
import {
  PLM_BATCH_STATUSES, plmFileProblem, usePlmBatches, useUploadPlmBatch,
  type PlmBatch, type PlmBatchListItem, type PlmBatchStatus,
} from './plm-data';

const PAGE_SIZE = 50;
type StatusFilter = 'all' | PlmBatchStatus;

/** Имя пакета для человека: файл, затем номер пакета в PLM, затем источник */
const batchName = (row: PlmBatchListItem) => row.filename || row.externalBatchId || row.source;

/** Поиск по загруженной странице: сервер умеет фильтровать только по статусу и точному источнику */
function matchesQuery(row: PlmBatchListItem, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [row.filename, row.source, row.externalBatchId, row.ecnNumber].some(value => value?.toLowerCase().includes(q));
}

/** Блок загрузки: выбор файла и перетаскивание. Проверка расширения и размера — до отправки, чтобы не гонять тело зря */
function UploadBox({ onUploaded }: { onUploaded: (batch: PlmBatch) => void }) {
  const t = useT();
  const upload = useUploadPlmBatch();
  const [over, setOver] = React.useState(false);
  const input = React.useRef<HTMLInputElement>(null);

  const send = (file: File | undefined | null) => {
    if (!file) return;
    const problem = plmFileProblem(file);
    if (problem) {
      toast.error(t(problem === 'size' ? 'plm.upload.tooLarge' : 'plm.upload.wrongType'));
      return;
    }
    upload.mutate(file, {
      onSuccess: batch => {
        toast(t('plm.upload.done', { name: batchName(batch) }));
        onUploaded(batch);
      },
      onError: e => toast.error(errorMessage(e)),
    });
  };

  return (
    <div className="panel">
      <div className="panel-h">
        <h2>{t('plm.upload.title')}</h2>
        {upload.isPending && <span className="muted">{t('plm.upload.uploading')}</span>}
      </div>
      <div className="panel-b">
        <label
          className={'dropzone' + (over ? ' over' : '')}
          onDragOver={e => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={e => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
          onDrop={e => {
            e.preventDefault();
            setOver(false);
            send(e.dataTransfer.files[0]);
          }}
        >
          <UploadCloud size={18} />
          <span className="col" style={{ gap: 2 }}>
            <span>
              {t('plm.upload.drop')} <span className="link">{t('plm.upload.choose')}</span>
            </span>
            <span className="faint">{t('plm.upload.hint')}</span>
          </span>
          <input
            ref={input}
            type="file"
            hidden
            accept=".json,.xml,.xlsx"
            onChange={e => {
              send(e.target.files?.[0]);
              // сбрасываем значение: повторный выбор того же файла снова вызовет onChange
              e.target.value = '';
            }}
          />
        </label>
      </div>
    </div>
  );
}

export function PlmBatchesTab({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const t = useT();
  const [status, setStatus] = React.useState<StatusFilter>('all');
  const [query, setQuery] = React.useState('');
  const [offset, setOffset] = React.useState(0);
  const batches = usePlmBatches({ status: status === 'all' ? undefined : status, limit: PAGE_SIZE, offset });

  const columns: Column<PlmBatchListItem>[] = [
    {
      id: 'file',
      header: t('plm.batches.colFile'),
      width: 280,
      grow: true,
      value: row => batchName(row),
      cell: row => (
        <div className="col" style={{ gap: 2, minWidth: 0 }}>
          <span className="trunc" style={{ fontWeight: 500 }}>{batchName(row)}</span>
          <span className="faint trunc">
            {row.source}
            {row.externalBatchId ? ` · ${row.externalBatchId}` : ''}
            {row.ecnNumber ? ` · ${row.ecnNumber}` : ''}
          </span>
        </div>
      ),
    },
    {
      id: 'status',
      header: t('plm.batches.colStatus'),
      width: 150,
      value: row => row.status,
      cell: row => <PlmStatusBadge status={row.status} />,
    },
    {
      id: 'items',
      header: t('plm.batches.colItems'),
      width: 100,
      align: 'right',
      value: row => row.summary?.items ?? 0,
      cell: row => <span className="num">{fmtNumber(row.summary?.items ?? 0)}</span>,
    },
    {
      id: 'revisions',
      header: t('plm.batches.colRevisions'),
      width: 130,
      align: 'right',
      value: row => row.summary?.newRevisions ?? 0,
      cell: row => <span className="num">{fmtNumber(row.summary?.newRevisions ?? 0)}</span>,
    },
    {
      id: 'conflicts',
      header: t('plm.batches.colConflicts'),
      width: 110,
      align: 'right',
      value: row => row.summary?.conflicts ?? 0,
      // нулевые конфликты не подсвечиваем: в таблице важен только факт проблемы
      cell: row => (row.summary?.conflicts ? <span className="num" style={{ color: 'var(--red)' }}>{fmtNumber(row.summary.conflicts)}</span> : <span className="faint">—</span>),
    },
    {
      id: 'created',
      header: t('plm.batches.colCreated'),
      width: 150,
      value: row => row.createdAt,
      cell: row => <span className="muted num">{fmtDateTime(row.createdAt)}</span>,
    },
    {
      id: 'actions',
      header: '',
      width: 96,
      sortable: false,
      resizable: false,
      cell: row => (
        <Button size="sm" variant="ghost" onClick={e => {
          e.stopPropagation();
          onOpen(row.id);
        }}>
          {t('plm.batches.open')}
        </Button>
      ),
    },
  ];
  const table = useDataTable(columns, { sort: { id: null, dir: -1 } });

  if (openId) return <PlmBatchDetail id={openId} onBack={() => onOpen(null)} />;

  const rows = (batches.data?.items ?? []).filter(row => matchesQuery(row, query));
  const total = batches.data?.total ?? 0;

  return (
    <div className="stack" style={{ gap: 12 }}>
      <UploadBox onUploaded={batch => {
        setOffset(0);
        onOpen(batch.id);
      }} />
      <div className="flex flex-wrap items-center gap-2">
        <Input
          size="sm"
          aria-label={t('plm.batches.search')}
          placeholder={t('plm.batches.search')}
          value={query}
          maxLength={200}
          onChange={e => setQuery(e.target.value)}
        />
        <Select
          size="sm"
          aria-label={t('plm.batches.colStatus')}
          value={status}
          onValueChange={value => {
            setStatus(value as StatusFilter);
            setOffset(0);
          }}
          options={[
            { value: 'all', label: t('plm.batches.allStatuses') },
            ...PLM_BATCH_STATUSES.map(value => ({ value, label: t(`plm.status.${value}` as 'plm.status.pending') })),
          ]}
        />
        <span className="sp" />
        <span className="muted">{t('plm.batches.total', { count: fmtNumber(total) })}</span>
      </div>
      {batches.isError ? (
        <Alert tone="danger" title={t('plm.batches.empty')}>
          {errorMessage(batches.error)}
        </Alert>
      ) : batches.isPending ? (
        <Skeleton w="100%" h={120} />
      ) : (
        <DataTable
          aria-label={t('plm.tabs.batches')}
          columns={columns}
          rows={rows}
          table={table}
          getId={row => row.id}
          showTotals={false}
          onRowClick={row => onOpen(row.id)}
          empty={
            <EmptyState icon={<FileStack size={20} />} title={t('plm.batches.empty')}>
              {t('plm.batches.emptyHint')}
            </EmptyState>
          }
          footer={total > PAGE_SIZE && (
            <div className="row" style={{ gap: 12 }}>
              <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{t('plm.batches.previous')}</Button>
              <span className="muted num">{fmtNumber(total)}</span>
              <Button size="sm" disabled={offset + PAGE_SIZE >= total} onClick={() => setOffset(offset + PAGE_SIZE)}>{t('plm.batches.next')}</Button>
            </div>
          )}
        />
      )}
    </div>
  );
}