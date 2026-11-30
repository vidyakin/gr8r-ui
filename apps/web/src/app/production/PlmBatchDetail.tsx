/* Детальный просмотр пакета PLM Exchange: сводка сравнения, конфликты, ручные сопоставления,
   визуальный diff изделий, строк спецификаций и маршрутов, применение и отклонение пакета.
   Экран открывается вместо списка внутри вкладки «Пакеты импорта», кнопка «Назад» возвращает к списку. */
import * as React from 'react';
import { ArrowLeft, CircleAlert, GitPullRequestArrow, PackageCheck, Route } from 'lucide-react';
import {
  Alert, Badge, Button, Dialog, DialogContent, DialogClose, EmptyState, Skeleton, Tab, Tabs, TabsList, toast,
} from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { useProducts } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useSnapshot } from './data';
import { PlmChangeBadge, PlmMatchRuleBadge, PlmStatusBadge, type PlmLineChange } from './plm-badges';
import { PlmMappingsPanel, useMappingDraft } from './PlmMappingsPanel';
import {
  plmRefKey, plmRefLabel, useApplyPlmBatch, usePlmBatch, useRejectPlmBatch,
  type PlmBatch, type PlmBomDiff, type PlmConflict, type PlmLineValues, type PlmPosition, type PlmRef,
} from './plm-data';

type DetailTab = 'mappings' | 'items' | 'bom' | 'routings';

/** Справочники для подписи идентификаторов из сравнения (сервер отдаёт только id) */
interface Names {
  product: (id: string | null) => string;
  spec: (id: string | null) => string;
}

const dash = <span className="faint">—</span>;

/** Значение с прежним вариантом: для изменённых строк показываем «было → стало» */
function Value({ now, before }: { now: string; before?: string }) {
  const changed = before !== undefined && before !== now;
  return (
    <span className="num">
      {changed && <span className="faint" style={{ textDecoration: 'line-through', marginRight: 6 }}>{fmtNumber(before)}</span>}
      {fmtNumber(now)}
    </span>
  );
}

/** Конфликты одной строкой на код и текст: одинаковых записей в большом пакете бывает много */
function groupConflicts(conflicts: PlmConflict[]) {
  const groups = new Map<string, { code: string; message: string; items: PlmRef[] }>();
  for (const conflict of conflicts) {
    const key = `${conflict.code}\u0000${conflict.message}`;
    const group = groups.get(key);
    if (group) group.items.push(conflict.item);
    else groups.set(key, { code: conflict.code, message: conflict.message, items: [conflict.item] });
  }
  return [...groups.values()];
}

/** Заголовок пакета: чем он пришёл, когда и в каком статусе */
function BatchHeader({ batch, onBack }: { batch: PlmBatch; onBack: () => void }) {
  const t = useT();
  const title = batch.filename || batch.externalBatchId || batch.source;
  return (
    <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={14} /> {t('plm.detail.back')}</Button>
      <div className="col" style={{ gap: 2, minWidth: 0 }}>
        <div className="row" style={{ gap: 8 }}>
          <strong className="trunc">{title}</strong>
          <PlmStatusBadge status={batch.status} />
        </div>
        <span className="faint">
          {t('plm.detail.source')}: {batch.source}
          {batch.ecnNumber ? ` · ${t('plm.detail.ecn')}: ${batch.ecnNumber}` : ''}
          {batch.externalBatchId ? ` · ${t('plm.detail.externalBatch')}: ${batch.externalBatchId}` : ''}
          {` · ${t('plm.detail.created')}: ${fmtDateTime(batch.createdAt)}`}
          {batch.appliedAt ? ` · ${t('plm.detail.appliedAt')}: ${fmtDateTime(batch.appliedAt)}` : ''}
        </span>
      </div>
    </div>
  );
}

/** Изделия и ревизии: что будет создано, что изменено и какие ревизии новые */
function ItemsTable({ batch, names }: { batch: PlmBatch; names: Names }) {
  const t = useT();
  const diff = batch.diff;
  const positions = diff?.positions ?? [];
  const stateOf = (key: string) => (diff?.newItems.some(ref => plmRefKey(ref) === key) ? 'create'
    : diff?.updatedItems.some(ref => plmRefKey(ref) === key) ? 'update' : 'same');
  const previousRevisions = new Map((diff?.newRevisions ?? []).map(row => [plmRefKey(row.item), row.previousRevisions]));

  const columns: Column<PlmPosition>[] = [
    {
      id: 'item',
      header: t('plm.detail.colExternal'),
      width: 200,
      grow: true,
      value: pos => plmRefLabel(pos.item),
      cell: pos => <span className="mono">{plmRefLabel(pos.item)}</span>,
    },
    { id: 'name', header: t('plm.detail.colName'), width: 220, value: pos => pos.name, cell: pos => <span className="trunc">{pos.name}</span> },
    {
      id: 'match',
      header: t('plm.detail.colMatch'),
      width: 140,
      value: pos => pos.matchedRule,
      // Ручная привязка важнее правила: у выбранной вручную записи сервер оставляет правило none
      cell: pos => (pos.matchedBy === 'manual'
        ? <Badge tone="violet">{t('plm.detail.matchedBy.manual')}</Badge>
        : <PlmMatchRuleBadge rule={pos.matchedRule} />),
    },
    {
      id: 'product',
      header: t('plm.detail.colProduct'),
      width: 240,
      value: pos => pos.product.after.name,
      cell: pos => (
        <span className="col" style={{ gap: 2 }}>
          <span className="trunc">{pos.product.before ? names.product(pos.productId) : pos.product.after.name}</span>
          {!pos.product.before && <Badge tone="green">{t('plm.detail.state.create')}</Badge>}
        </span>
      ),
    },
    {
      id: 'spec',
      header: t('plm.detail.colSpec'),
      width: 220,
      value: pos => pos.specification?.after.name ?? '',
      cell: pos => (pos.specification ? (
        <span className="col" style={{ gap: 2 }}>
          <span className="trunc">{pos.specification.before ? names.spec(pos.specificationId) : pos.specification.after.name}</span>
          {!pos.specification.before && <Badge tone="green">{t('plm.detail.state.create')}</Badge>}
        </span>
      ) : dash),
    },
    {
      id: 'state',
      header: t('plm.detail.colState'),
      width: 170,
      value: pos => stateOf(plmRefKey(pos.item)),
      cell: pos => {
        const key = plmRefKey(pos.item);
        const state = stateOf(key);
        const revisions = previousRevisions.get(key);
        return (
          <span className="col" style={{ gap: 2 }}>
            <Badge tone={state === 'create' ? 'green' : state === 'update' ? 'amber' : 'gray'}>
              {t(`plm.detail.state.${state}` as 'plm.detail.state.create')}
            </Badge>
            {revisions?.length ? (
              <span className="faint">{t('plm.detail.previousRevisions', { list: revisions.join(', ') })}</span>
            ) : null}
          </span>
        );
      },
    },
  ];
  const table = useDataTable(columns);
  return (
    <DataTable
      aria-label={t('plm.detail.tabs.items')}
      columns={columns}
      rows={positions}
      table={table}
      getId={pos => plmRefKey(pos.item)}
      showTotals={false}
      empty={<EmptyState icon={<PackageCheck size={20} />} title={t('plm.detail.noItems')} />}
    />
  );
}

/** Строка diff спецификаций: добавленная, изменённая или удалённая */
interface BomRow {
  id: string;
  item: PlmRef;
  change: PlmLineChange;
  after: PlmLineValues;
  before?: PlmLineValues;
}

function bomRows(boms: PlmBomDiff[]): BomRow[] {
  return boms.flatMap(bom => {
    const key = plmRefKey(bom.item);
    return [
      ...bom.added.map((line, i) => ({ id: `${key}/a${i}`, item: bom.item, change: 'added' as const, after: line })),
      ...bom.changed.map((row, i) => ({ id: `${key}/c${i}`, item: bom.item, change: 'changed' as const, after: row.after, before: row.before })),
      ...bom.removed.map((line, i) => ({ id: `${key}/r${i}`, item: bom.item, change: 'removed' as const, after: line })),
    ];
  });
}

/** Визуальное сравнение строк спецификаций: нормы, коэффициенты, единицы, время */
function BomTable({ batch, names }: { batch: PlmBatch; names: Names }) {
  const t = useT();
  const rows = bomRows(batch.diff?.boms ?? []);
  const componentName = (line: PlmLineValues) => line.kind === 'work'
    ? line.operation
    : (line.childItemId ? names.spec(line.childItemId) : names.product(line.productId));

  const columns: Column<BomRow>[] = [
    {
      id: 'item',
      header: t('plm.detail.colItem'),
      width: 180,
      value: row => plmRefLabel(row.item),
      cell: row => <span className="mono trunc">{plmRefLabel(row.item)}</span>,
    },
    { id: 'change', header: t('plm.detail.colChange'), width: 120, value: row => row.change, cell: row => <PlmChangeBadge change={row.change} /> },
    {
      id: 'component',
      header: t('plm.detail.colComponent'),
      width: 240,
      grow: true,
      value: row => componentName(row.after),
      cell: row => (
        <span className="col" style={{ gap: 2 }}>
          <span className="trunc" style={row.change === 'removed' ? { textDecoration: 'line-through' } : undefined}>{componentName(row.after)}</span>
          <span className="faint">{t(`plm.detail.lineKind.${row.after.kind}` as 'plm.detail.lineKind.material')}</span>
        </span>
      ),
    },
    { id: 'qty', header: t('plm.detail.colQty'), width: 110, align: 'right', value: row => Number(row.after.qty), cell: row => <Value now={row.after.qty} before={row.before?.qty} /> },
    { id: 'unit', header: t('plm.detail.unit'), width: 90, value: row => row.after.unitCode ?? '', cell: row => row.after.unitCode ?? dash },
    {
      id: 'factor',
      header: t('plm.detail.colFactor'),
      width: 110,
      align: 'right',
      value: row => Number(row.after.unitFactor),
      cell: row => (Number(row.after.unitFactor) === 1 && !row.before ? <span className="faint">1</span> : <Value now={row.after.unitFactor} before={row.before?.unitFactor} />),
    },
    { id: 'scrap', header: t('plm.detail.colScrap'), width: 100, align: 'right', value: row => Number(row.after.scrapPct), cell: row => <Value now={row.after.scrapPct} before={row.before?.scrapPct} /> },
    { id: 'hours', header: t('plm.detail.colHours'), width: 100, align: 'right', value: row => Number(row.after.hours), cell: row => <Value now={row.after.hours} before={row.before?.hours} /> },
    { id: 'setup', header: t('plm.detail.colSetup'), width: 110, align: 'right', value: row => Number(row.after.setupHours), cell: row => <Value now={row.after.setupHours} before={row.before?.setupHours} /> },
  ];
  const table = useDataTable(columns);
  return (
    <DataTable
      aria-label={t('plm.detail.tabs.bom')}
      columns={columns}
      rows={rows}
      table={table}
      getId={row => row.id}
      showTotals={false}
      empty={<EmptyState icon={<GitPullRequestArrow size={20} />} title={t('plm.detail.noBom')} />}
    />
  );
}

/**
 * Маршрут изделия: этапы до и после, операции с нормами времени.
 * Операция ссылается на этап внешним кодом пакета, а в сравнении лежат только внутренние id этапов,
 * поэтому имя этапа ищем по порядку: этапы пакета и этапы «после» идут в одном порядке (plm-diff.ts).
 */
function RoutingsTable({ batch }: { batch: PlmBatch }) {
  const t = useT();
  const routings = batch.diff?.routings ?? [];
  /** имя этапа по внешнему коду для конкретного изделия пакета */
  const stageName = (item: PlmRef, externalId: string | undefined) => {
    if (!externalId) return '';
    const incoming = batch.payload.routings.find(routing => plmRefKey(routing.item) === plmRefKey(item));
    const index = incoming?.stages.findIndex(stage => stage.externalId === externalId) ?? -1;
    const diff = routings.find(routing => plmRefKey(routing.item) === plmRefKey(item));
    return (index >= 0 ? diff?.after[index]?.name : undefined) ?? externalId;
  };
  const columns: Column<(typeof routings)[number]['operations'][number] & { item: PlmRef; key: string }>[] = [
    { id: 'item', header: t('plm.detail.colExternal'), width: 180, value: row => plmRefLabel(row.item), cell: row => <span className="mono trunc">{plmRefLabel(row.item)}</span> },
    { id: 'operation', header: t('plm.detail.colOperation'), width: 240, grow: true, value: row => row.name, cell: row => <span className="trunc">{row.name}</span> },
    { id: 'stage', header: t('plm.detail.colStage'), width: 160, value: row => stageName(row.item, row.stageExternalId), cell: row => stageName(row.item, row.stageExternalId) || dash },
    { id: 'hours', header: t('plm.detail.colHours'), width: 100, align: 'right', value: row => Number(row.hours), cell: row => <span className="num">{fmtNumber(row.hours)}</span> },
    { id: 'setup', header: t('plm.detail.colSetup'), width: 110, align: 'right', value: row => Number(row.setupHours), cell: row => <span className="num">{fmtNumber(row.setupHours)}</span> },
  ];
  const table = useDataTable(columns);
  const rows = routings.flatMap(routing => routing.operations.map((operation, i) => ({
    ...operation, item: routing.item, key: `${plmRefKey(routing.item)}/${i}`,
  })));

  if (!routings.length) return <EmptyState icon={<Route size={20} />} title={t('plm.detail.noRoutings')} />;

  return (
    <div className="stack" style={{ gap: 14 }}>
      {routings.map(routing => (
        <div key={plmRefKey(routing.item)} className="panel">
          <div className="panel-h">
            <h2 className="mono">{plmRefLabel(routing.item)}</h2>
          </div>
          <div className="panel-b stack" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <span className="muted">{t('plm.detail.stagesBefore')}:</span>
              {routing.before.length
                ? routing.before.map(stage => <Badge key={stage.id} tone="gray">{stage.name}</Badge>)
                : <span className="faint">—</span>}
              <span className="muted" style={{ marginLeft: 8 }}>{t('plm.detail.stagesAfter')}:</span>
              {routing.after.map(stage => <Badge key={stage.id} tone={stage.isFinal ? 'green' : 'neutral'}>{stage.name}</Badge>)}
            </div>
          </div>
        </div>
      ))}
      <DataTable
        aria-label={t('plm.detail.operations')}
        columns={columns}
        rows={rows}
        table={table}
        getId={row => row.key}
        showTotals={false}
        empty={<EmptyState icon={<Route size={20} />} title={t('plm.detail.noOperations')} />}
      />
    </div>
  );
}

/** Тело пакета: всё, что требует данных пакета (черновик сопоставлений и справочники подписей) */
function BatchBody({ batch, onBack }: { batch: PlmBatch; onBack: () => void }) {
  const t = useT();
  const [tab, setTab] = React.useState<DetailTab>('mappings');
  const [rejecting, setRejecting] = React.useState(false);
  const draft = useMappingDraft(batch);
  const apply = useApplyPlmBatch(batch.id);
  const reject = useRejectPlmBatch(batch.id);
  const products = useProducts({ kind: 'goods' });
  const snapshot = useSnapshot();

  // Новые записи в сравнении идут под виртуальными ключами («new:product:1»): их имена есть только в diff.positions
  const names: Names = React.useMemo(() => {
    const positions = batch.diff?.positions ?? [];
    const productById = new Map((products.data ?? []).map(product => [product.id, product]));
    const specById = new Map((snapshot.data?.items ?? []).map(item => [item.id, item]));
    const plannedProducts = new Map(positions.map(position => [position.productKey, position.product.after.name]));
    const plannedSpecs = new Map(positions.flatMap(position => (position.specificationKey ? [[position.specificationKey, position.specification!.after.name] as const] : [])));
    return {
      product: id => (id ? productById.get(id)?.name ?? plannedProducts.get(id) ?? id.slice(0, 8) : ''),
      spec: id => (id ? specById.get(id)?.name ?? plannedSpecs.get(id) ?? id.slice(0, 8) : ''),
    };
  }, [batch.diff, products.data, snapshot.data]);

  const summary = batch.summary;
  const conflicts = batch.diff?.conflicts ?? [];
  const pending = batch.status === 'pending';
  const blocked = conflicts.length > 0;
  const applyHint = blocked ? t('plm.detail.applyBlocked') : draft.dirty ? t('plm.detail.mappingsDirty') : null;

  const doApply = () => apply.mutate(undefined, {
    onSuccess: () => toast(t('plm.detail.applied')),
    onError: e => toast.error(errorMessage(e)),
  });

  return (
    <div className="stack" style={{ gap: 14 }}>
      <BatchHeader batch={batch} onBack={onBack} />

      {batch.errorMessage && <Alert tone="danger" title={t('plm.detail.error')}>{batch.errorMessage}</Alert>}

      {!pending && (
        <Alert tone={batch.status === 'applied' ? 'ok' : batch.status === 'rejected' ? 'info' : 'warn'}>
          {t(`plm.detail.statusHint.${batch.status}` as 'plm.detail.statusHint.applied')}
        </Alert>
      )}

      <div className="stats">
        <div className="stat">
          <div className="k">{t('plm.detail.summaryItems')}</div>
          <div className="v">{fmtNumber(summary?.items ?? 0)}</div>
          <div className="d">{t('plm.detail.summaryNew')}: {fmtNumber(summary?.newItems ?? 0)} · {t('plm.detail.summaryUpdated')}: {fmtNumber(summary?.updatedItems ?? 0)}</div>
        </div>
        <div className="stat">
          <div className="k">{t('plm.detail.summaryRevisions')}</div>
          <div className="v">{fmtNumber(summary?.newRevisions ?? 0)}</div>
        </div>
        <div className="stat">
          <div className="k">{t('plm.detail.summaryBom')}</div>
          <div className="v">
            {fmtNumber((summary?.bomLines.added ?? 0) + (summary?.bomLines.changed ?? 0) + (summary?.bomLines.removed ?? 0))}
          </div>
          <div className="d">
            +{fmtNumber(summary?.bomLines.added ?? 0)} · ~{fmtNumber(summary?.bomLines.changed ?? 0)} · −{fmtNumber(summary?.bomLines.removed ?? 0)}
          </div>
        </div>
        <div className="stat">
          <div className="k">{t('plm.detail.summaryConflicts')}</div>
          <div className="v" style={blocked ? { color: 'var(--red)' } : undefined}>{fmtNumber(conflicts.length)}</div>
        </div>
      </div>

      {pending && (
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          <Button onClick={doApply} disabled={apply.isPending || blocked || draft.dirty || !draft.valid}>
            <PackageCheck size={15} /> {apply.isPending ? t('plm.detail.applying') : t('plm.detail.apply')}
          </Button>
          <Button variant="ghost" onClick={() => setRejecting(true)} disabled={reject.isPending}>
            <CircleAlert size={15} /> {t('plm.detail.reject')}
          </Button>
          {applyHint && <span className="muted">{applyHint}</span>}
          {!applyHint && conflicts.length === 0 && <span className="muted">{t('plm.detail.noConflicts')}</span>}
          <span className="sp" />
          {batch.diff?.substitutes.length ? (
            <span className="muted">{t('plm.detail.substitutesCount', { count: fmtNumber(batch.diff.substitutes.length) })}</span>
          ) : null}
          {batch.payload.attachments.length ? (
            <span className="muted">{t('plm.detail.attachmentsCount', { count: fmtNumber(batch.payload.attachments.length) })}</span>
          ) : null}
        </div>
      )}

      {blocked && (
        <Alert tone="danger" title={t('plm.detail.conflictsTitle')}>
          <div className="stack" style={{ gap: 4 }}>
            <span>{t('plm.detail.conflictsHint')}</span>
            <ul className="stack" style={{ gap: 2, margin: 0, paddingLeft: 18 }}>
              {groupConflicts(conflicts).map(group => (
                <li key={`${group.code}/${group.message}`}>
                  <strong>{t(`plm.conflict.${group.code}` as 'plm.conflict.conflict')}</strong>
                  {' · '}
                  <span className="muted">{group.message}</span>
                  {' · '}
                  <span className="mono">{group.items.slice(0, 3).map(plmRefLabel).join(', ')}{group.items.length > 3 ? '…' : ''}</span>
                </li>
              ))}
            </ul>
          </div>
        </Alert>
      )}

      <Tabs value={tab} onValueChange={value => setTab(value as DetailTab)}>
        <TabsList aria-label={t('plm.detail.tabs.mappings')}>
          <Tab value="mappings">{t('plm.detail.tabs.mappings')}</Tab>
          <Tab value="items" count={batch.diff?.positions.length || undefined}>{t('plm.detail.tabs.items')}</Tab>
          <Tab value="bom" count={batch.diff?.boms.length || undefined}>{t('plm.detail.tabs.bom')}</Tab>
          <Tab value="routings" count={batch.diff?.routings.length || undefined}>{t('plm.detail.tabs.routings')}</Tab>
        </TabsList>
      </Tabs>

      {tab === 'mappings' && <PlmMappingsPanel batch={batch} draft={draft} disabled={!pending} />}
      {tab === 'items' && <ItemsTable batch={batch} names={names} />}
      {tab === 'bom' && <BomTable batch={batch} names={names} />}
      {tab === 'routings' && <RoutingsTable batch={batch} />}

      <Dialog open={rejecting} onOpenChange={setRejecting}>
        <DialogContent
          size="sm"
          title={t('plm.detail.rejectTitle')}
          description={t('plm.detail.rejectBody')}
          footer={
            <>
              <span className="sp" />
              <DialogClose asChild><Button variant="ghost">{t('plm.detail.cancel')}</Button></DialogClose>
              <Button variant="danger" disabled={reject.isPending} onClick={() => reject.mutate(undefined, {
                onSuccess: () => {
                  setRejecting(false);
                  toast(t('plm.detail.rejected'));
                },
                onError: e => toast.error(errorMessage(e)),
              })}>
                {t('plm.detail.reject')}
              </Button>
            </>
          }
        />
      </Dialog>

    </div>
  );
}

export function PlmBatchDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useT();
  const batch = usePlmBatch(id);

  if (batch.isPending) return <Skeleton w="100%" h={200} />;
  if (batch.isError) {
    return (
      <Alert tone="danger" title={t('plm.detail.error')} action={<Button size="sm" onClick={() => batch.refetch()}>{t('plm.detail.retry')}</Button>}>
        {errorMessage(batch.error)}
      </Alert>
    );
  }
  // Ключ по id: черновик сопоставлений не должен переезжать на другой пакет
  return <BatchBody key={batch.data.id} batch={batch.data} onBack={onBack} />;
}
