/* Реестр кодов маркировки (задача 1380, п. 13): поиск по коду или GTIN, фильтры по товару, статусу, владельцу
   и товарной группе, история событий кода в диалоге. Данные — GET /marking/codes и /marking/codes/:id/events. */
import * as React from 'react';
import { History, ScanBarcode, Search } from 'lucide-react';
import { MARKING_CODE_STATUSES, MARKING_GROUP_IDS, type MarkingCodeStatus, type MarkingGroup } from '@erp/shared';
import { Alert, Badge, Button, Dialog, DialogContent, EmptyState, Input, Select, Skeleton } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { hasKey, t, useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { useProducts } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useMarkingCodeEvents, useMarkingCodes, type MarkingCode, type MarkingCodeEvent } from './data';
import { CODE_STATUS_TONE } from './MarkingOverviewTab';

const PAGE_SIZE = 50;

/** Подпись события кода: ночную синхронизацию переводим, остальные типы (шаги документов, ручные правки) показываем как есть */
const EVENT_LABELS: Record<string, string> = {
  'sync.transferred': 'marking.eventTypes.syncTransferred',
  'sync.retired': 'marking.eventTypes.syncRetired',
};

function eventLabel(eventType: string) {
  const key = EVENT_LABELS[eventType];
  return key && hasKey(key) ? t(key) : eventType;
}

/** История событий кода: как серийные номера — шаги документов, ручные правки и ночная синхронизация */
function CodeHistoryDialog({ code, onClose }: { code: MarkingCode; onClose: () => void }) {
  const tr = useT();
  const history = useMarkingCodeEvents(code.id);
  const events: MarkingCodeEvent[] = history.data?.items ?? [];
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent title={tr('marking.historyTitle')} description={code.shortCode} size="lg"
        footer={<Button variant="ghost" onClick={onClose}>{tr('common.close')}</Button>}>
        <div className="stack" style={{ gap: 10 }}>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={CODE_STATUS_TONE[code.status]} dot>{tr(`marking.status.${code.status}`)}</Badge>
            <Badge>{tr(`marking.groups.${code.markingGroup}`)}</Badge>
            <span className="mono muted">{code.gtin}</span>
            {code.ownerInn && <span className="muted">{tr('marking.ownerInn')}: {code.ownerInn}</span>}
            {code.lastCheckedAt && <span className="muted">{tr('marking.lastCheckedAt')}: {fmtDateTime(code.lastCheckedAt)}</span>}
          </div>
          {code.retiredAt && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="gray">{tr('marking.retiredAt')}: {fmtDateTime(code.retiredAt)}</Badge>
              {code.retireReason && <Badge tone="gray">{tr('marking.retireReason')}: {code.retireReason}</Badge>}
            </div>
          )}
          {code.lastError && <Alert tone="warn">{code.lastError}</Alert>}
          {history.isPending ? <Skeleton w="100%" h={80} /> : history.isError ? <Alert tone="danger">{errorMessage(history.error)}</Alert> : !events.length ? (
            <EmptyState icon={<History size={20} />} title={tr('marking.noEvents')}>{tr('marking.noEventsHint')}</EmptyState>
          ) : (
            <ol className="stack" style={{ gap: 6 }}>
              {events.map(event => (
                <li key={event.id} className="row" style={{ gap: 8, flexWrap: 'wrap', borderTop: '1px solid var(--line)', paddingTop: 6 }}>
                  <span className="muted tabular-nums">{fmtDateTime(event.createdAt)}</span>
                  <strong>{eventLabel(event.eventType)}</strong>
                  {event.fromStatus && <Badge tone="gray">{tr(`marking.status.${event.fromStatus}`)}</Badge>}
                  <span aria-hidden>→</span>
                  <Badge tone={CODE_STATUS_TONE[event.toStatus]}>{tr(`marking.status.${event.toStatus}`)}</Badge>
                  {event.actorName && <span className="muted">{event.actorName}</span>}
                </li>
              ))}
            </ol>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function MarkingCodesTab() {
  const tr = useT();
  const [search, setSearch] = React.useState('');
  const [q, setQ] = React.useState('');
  const [status, setStatus] = React.useState<MarkingCodeStatus | 'all'>('all');
  const [group, setGroup] = React.useState<MarkingGroup | 'all'>('all');
  const [productId, setProductId] = React.useState('all');
  const [ownerInn, setOwnerInn] = React.useState('');
  const [ownerFilter, setOwnerFilter] = React.useState('');
  const [ownerInvalid, setOwnerInvalid] = React.useState(false);
  const [offset, setOffset] = React.useState(0);
  const [opened, setOpened] = React.useState<MarkingCode | null>(null);
  const products = useProducts({ kind: 'goods', active: true });
  const codes = useMarkingCodes({
    q: q || undefined,
    status: status === 'all' ? undefined : status,
    markingGroup: group === 'all' ? undefined : group,
    productId: productId === 'all' ? undefined : productId,
    ownerInn: ownerFilter || undefined,
    limit: PAGE_SIZE,
    offset,
  });
  const productNames = new Map((products.data ?? []).map(product => [product.id, product.name]));

  const columns: Column<MarkingCode>[] = [
    { id: 'code', header: tr('marking.shortCode'), width: 300, cell: code => <span className="mono">{code.shortCode}</span> },
    { id: 'gtin', header: tr('marking.gtin'), width: 150, cell: code => <span className="mono">{code.gtin}</span> },
    // Товар может быть удалён из каталога — показываем прочерк, код всё равно остаётся в реестре
    { id: 'product', header: tr('marking.product'), width: 200, value: code => productNames.get(code.productId) ?? '', cell: code => productNames.get(code.productId) ?? '—' },
    { id: 'group', header: tr('marking.groupLabel'), width: 180, cell: code => tr(`marking.groups.${code.markingGroup}`) },
    { id: 'status', header: tr('common.status'), width: 140, cell: code => <Badge tone={CODE_STATUS_TONE[code.status]}>{tr(`marking.status.${code.status}`)}</Badge> },
    { id: 'owner', header: tr('marking.ownerInn'), width: 130, cell: code => code.ownerInn ?? '—' },
    { id: 'checked', header: tr('marking.lastCheckedAt'), width: 160, value: code => code.lastCheckedAt ?? '', cell: code => (code.lastCheckedAt ? fmtDateTime(code.lastCheckedAt) : '—') },
    { id: 'error', header: tr('marking.codeError'), width: 60, cell: code => (code.lastError ? <Badge tone="red" title={code.lastError}>!</Badge> : '') },
  ];
  const table = useDataTable(columns);

  return (
    <div className="stack" style={{ gap: 10 }}>
      <form className="grid gap-2 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] items-center" onSubmit={e => {
        e.preventDefault();
        // ИНН владельца — 10 или 12 цифр: иначе сервер отклонит запрос, лучше подсказать сразу
        const owner = ownerInn.trim();
        const valid = !owner || /^\d{10}(\d{2})?$/.test(owner);
        setOwnerInvalid(!valid);
        if (!valid) return;
        setQ(search.trim());
        setOwnerFilter(owner);
        setOffset(0);
      }}>
        <Input className="w-full min-w-0" aria-label={tr('marking.searchCode')} placeholder={tr('marking.searchCodeOrGtin')} value={search} maxLength={256}
          onChange={e => { setSearch(e.target.value); if (!e.target.value) { setQ(''); setOffset(0); } }} />
        <Select className="w-full min-w-0" aria-label={tr('common.status')} value={status} onValueChange={v => { setStatus(v as typeof status); setOffset(0); }}
          options={[{ value: 'all', label: tr('marking.allStatuses') }, ...MARKING_CODE_STATUSES.map(value => ({ value, label: tr(`marking.status.${value}`) }))]} />
        <Select className="w-full min-w-0" aria-label={tr('marking.groupLabel')} value={group} onValueChange={v => { setGroup(v as typeof group); setOffset(0); }}
          options={[{ value: 'all', label: tr('marking.allGroups') }, ...MARKING_GROUP_IDS.map(value => ({ value, label: tr(`marking.groups.${value}`) }))]} />
        <Select className="w-full min-w-0" aria-label={tr('marking.product')} value={productId} onValueChange={v => { setProductId(v); setOffset(0); }}
          options={[{ value: 'all', label: tr('marking.allProducts') }, ...(products.data ?? []).map(product => ({ value: product.id, label: product.name }))]} />
        <Input className="w-full min-w-0" aria-label={tr('marking.ownerInn')} placeholder={tr('marking.ownerInnFilter')} value={ownerInn} inputMode="numeric" maxLength={12}
          aria-invalid={ownerInvalid || undefined}
          onChange={e => { setOwnerInn(e.target.value.replace(/\D/g, '')); if (!e.target.value) { setOwnerFilter(''); setOwnerInvalid(false); } }} />
        <Button type="submit" className="whitespace-nowrap"><Search size={14} /> {tr('sections.search')}</Button>
      </form>
      {ownerInvalid && <Alert tone="warn">{tr('marking.ownerInnInvalid')}</Alert>}
      {codes.isError ? <Alert tone="danger">{errorMessage(codes.error)}</Alert> : codes.isPending ? <Skeleton w="100%" h={60} /> : (
        <DataTable columns={columns} rows={codes.data.items} table={table} getId={row => row.id} showTotals={false}
          onRowClick={row => setOpened(row)} aria-label={tr('marking.registry')} empty={<EmptyState icon={<ScanBarcode size={20} />} title={tr('marking.noCodes')}>{tr('marking.noCodesHint')}</EmptyState>}
          footer={(offset > 0 || codes.data.total > PAGE_SIZE) && <div className="flex items-center gap-3">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{tr('marking.previous')}</Button>
            <span>{fmtNumber(codes.data.total)}</span>
            <Button size="sm" disabled={offset + PAGE_SIZE >= codes.data.total} onClick={() => setOffset(offset + PAGE_SIZE)}>{tr('marking.next')}</Button>
          </div>} />
      )}
      {opened && <CodeHistoryDialog code={opened} onClose={() => setOpened(null)} />}
    </div>
  );
}