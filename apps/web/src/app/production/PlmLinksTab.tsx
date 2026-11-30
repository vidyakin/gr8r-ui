/* Реестр связей PLM: соответствия внешних объектов PLM записям ERP (товар, спецификация, этап).
   Связь хранится на сервере (plm_links) и переиспользуется при следующих импортах; ручную связь
   автоматика не перезаписывает. Удаление связи не трогает саму запись — только привязку. */
import * as React from 'react';
import { Link2Off, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, EmptyState, Input, Select, Skeleton, toast } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { useProducts } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useSnapshot } from './data';
import { useDeletePlmLink, usePlmLinks, type PlmEntityType, type PlmLink } from './plm-data';

const PAGE_SIZE = 50;
type TypeFilter = 'all' | PlmEntityType;

/**
 * Подпись внешнего объекта: «externalId · ревизия», наименование — второй строкой.
 * У этапа внешний код хранится парой JSON (stageLinkId в plm-diff.ts): [код изделия, код этапа] —
 * разворачиваем её в читаемую пару, а неразобранную строку оставляем как есть.
 */
function externalLabel(link: PlmLink) {
  let id = link.externalId;
  if (link.entityType === 'production_stage') {
    try {
      const pair: unknown = JSON.parse(id);
      if (Array.isArray(pair) && pair.every(part => typeof part === 'string')) id = pair.join(' · ');
    } catch {
      /* не пара — показываем как есть */
    }
  }
  return link.externalRevision ? `${id} · ${link.externalRevision}` : id;
}

export function PlmLinksTab() {
  const t = useT();
  const [offset, setOffset] = React.useState(0);
  const [type, setType] = React.useState<TypeFilter>('all');
  const [query, setQuery] = React.useState('');
  const [removing, setRemoving] = React.useState<PlmLink | null>(null);
  const links = usePlmLinks({ limit: PAGE_SIZE, offset });
  const products = useProducts({ kind: 'goods' });
  const snapshot = useSnapshot();
  const remove = useDeletePlmLink();

  const entityName = React.useCallback((link: PlmLink) => {
    if (link.entityType === 'product') return products.data?.find(product => product.id === link.entityId)?.name ?? '';
    if (link.entityType === 'manufactured_item') return snapshot.data?.items.find(item => item.id === link.entityId)?.name ?? '';
    if (link.entityType === 'production_stage') {
      return snapshot.data?.kinds.flatMap(kind => kind.stages).find(stage => stage.id === link.entityId)?.name ?? '';
    }
    return '';
  }, [products.data, snapshot.data]);

  const columns: Column<PlmLink>[] = [
    {
      id: 'source',
      header: t('plm.links.colSource'),
      width: 140,
      value: link => link.source,
      cell: link => <span className="trunc">{link.source}</span>,
    },
    {
      id: 'external',
      header: t('plm.links.colExternal'),
      width: 240,
      grow: true,
      value: link => externalLabel(link),
      cell: link => (
        <span className="col" style={{ gap: 2, minWidth: 0 }}>
          <span className="mono trunc">{externalLabel(link)}</span>
          {link.externalName && <span className="faint trunc">{link.externalName}</span>}
        </span>
      ),
    },
    {
      id: 'type',
      header: t('plm.links.colType'),
      width: 150,
      value: link => link.entityType,
      cell: link => <Badge tone="gray">{t(`plm.links.type.${link.entityType}` as 'plm.links.type.product')}</Badge>,
    },
    {
      id: 'entity',
      header: t('plm.links.colEntity'),
      width: 240,
      // запись могли удалить уже после импорта — показываем прочерк, а не пустую ячейку
      value: link => entityName(link),
      cell: link => <span className="trunc">{entityName(link) || <span className="faint">{t('plm.links.unknownEntity')}</span>}</span>,
    },
    {
      id: 'matchedBy',
      header: t('plm.links.colMatchedBy'),
      width: 140,
      value: link => link.matchedBy,
      cell: link => (
        <Badge tone={link.matchedBy === 'manual' ? 'violet' : 'gray'}>
          {t(`plm.detail.matchedBy.${link.matchedBy}` as 'plm.detail.matchedBy.auto')}
        </Badge>
      ),
    },
    {
      id: 'updated',
      header: t('plm.links.colUpdated'),
      width: 150,
      value: link => link.updatedAt,
      cell: link => <span className="muted num">{fmtDateTime(link.updatedAt)}</span>,
    },
    {
      id: 'actions',
      header: '',
      width: 56,
      sortable: false,
      resizable: false,
      cell: link => (
        <Button
          variant="ghost"
          size="sm"
          aria-label={t('plm.links.remove')}
          title={t('plm.links.remove')}
          onClick={e => {
            e.stopPropagation();
            setRemoving(link);
          }}
        >
          <Trash2 size={14} />
        </Button>
      ),
    },
  ];
  const table = useDataTable(columns);

  const all = links.data?.items ?? [];
  const q = query.trim().toLowerCase();
  const rows = all.filter(link => (type === 'all' || link.entityType === type)
    && (!q || [link.externalId, link.externalName, link.source, entityName(link)].some(value => value.toLowerCase().includes(q))));
  const total = links.data?.total ?? 0;

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          size="sm"
          aria-label={t('plm.links.search')}
          placeholder={t('plm.links.search')}
          value={query}
          maxLength={200}
          onChange={e => setQuery(e.target.value)}
        />
        <Select
          size="sm"
          aria-label={t('plm.links.colType')}
          value={type}
          onValueChange={value => setType(value as TypeFilter)}
          options={[
            { value: 'all', label: t('plm.links.allTypes') },
            ...(['product', 'manufactured_item', 'production_stage'] as const).map(value => ({
              value,
              label: t(`plm.links.type.${value}` as 'plm.links.type.product'),
            })),
          ]}
        />
        <span className="sp" />
        <span className="muted">{t('plm.batches.total', { count: fmtNumber(total) })}</span>
      </div>
      {links.isError ? (
        <Alert tone="danger" title={t('plm.links.empty')}>{errorMessage(links.error)}</Alert>
      ) : links.isPending ? (
        <Skeleton w="100%" h={120} />
      ) : (
        <DataTable
          aria-label={t('plm.tabs.links')}
          columns={columns}
          rows={rows}
          table={table}
          getId={link => link.id}
          showTotals={false}
          empty={
            <EmptyState icon={<Link2Off size={20} />} title={t('plm.links.empty')}>
              {t('plm.links.emptyHint')}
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

      <ConfirmDialog
        open={!!removing}
        onOpenChange={open => !open && setRemoving(null)}
        title={t('plm.links.confirmTitle')}
        description={t('plm.links.confirmBody')}
        confirmLabel={t('plm.links.remove')}
        cancelLabel={t('plm.detail.cancel')}
        danger
        onConfirm={() => {
          const link = removing;
          if (!link) return;
          remove.mutate(link.id, {
            onSuccess: () => toast(t('plm.links.removed')),
            onError: e => toast.error(errorMessage(e)),
          });
        }}
      />
    </div>
  );
}
