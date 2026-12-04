/* Вкладка 3 WMS: правила размещения по приоритету и встроенная проверка подбора ячейки. */
import * as React from 'react';
import { Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, Field, IconButton, Input, Select, Skeleton, toast } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { Panel } from '@/components/erp/panel';
import { fmtNumber, useT } from '@/i18n';
import { useProducts } from '../catalog/data';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { useWmsApi, useWmsPutawayRules, type WmsPutawayRule, type WmsPutawaySuggestion } from './wms-data';
import { WmsPutawayRuleDialog } from './WmsPutawayRuleDialog';

export function WmsPutawayTab({ warehouseId, editable }: { warehouseId: string; editable: boolean }) {
  const t = useT();
  const ws = useWsId();
  const rules = useWmsPutawayRules(warehouseId);
  const products = useProducts({ kind: 'goods', active: true });
  const api = useWmsApi();

  const [ruleModal, setRuleModal] = React.useState<{ rule?: WmsPutawayRule } | null>(null);
  const [deleting, setDeleting] = React.useState<WmsPutawayRule | null>(null);
  const [testProductId, setTestProductId] = React.useState('');
  const [testQty, setTestQty] = React.useState('1');
  const [testing, setTesting] = React.useState(false);
  const [suggestion, setSuggestion] = React.useState<WmsPutawaySuggestion | null>(null);

  React.useEffect(() => {
    if (!testProductId && products.data?.length) setTestProductId(products.data[0]!.id);
  }, [testProductId, products.data]);

  const runSuggest = async () => {
    if (!testProductId || Number(testQty) <= 0 || testing) return;
    setTesting(true);
    try {
      const res = await call<{ items: WmsPutawaySuggestion[] }>(ws, 'POST', '/wms/putaway/suggest', {
        warehouseId,
        items: [{ productId: testProductId, qty: testQty }],
      });
      setSuggestion(res.items[0] ?? null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setTesting(false);
    }
  };

  const columns = React.useMemo<Column<WmsPutawayRule>[]>(() => [
    { id: 'priority', header: t('wms.putaway.fields.priority'), width: 90, align: 'right', value: r => r.priority, cell: r => <span className="num">{r.priority}</span> },
    { id: 'name', header: t('wms.putaway.fields.name'), width: 220, value: r => r.name, cell: r => <span style={{ fontWeight: 500 }}>{r.name}</span> },
    {
      id: 'condition',
      header: `${t('wms.putaway.fields.product')} / ${t('wms.putaway.fields.category')} / ABC/XYZ`,
      width: 240,
      value: r => r.productName ?? r.categoryName ?? `${r.abcClass ?? ''}${r.xyzClass ?? ''}`,
      cell: r => {
        const parts = [
          r.productName,
          r.categoryName,
          r.abcClass ? `ABC:${r.abcClass}` : null,
          r.xyzClass ? `XYZ:${r.xyzClass}` : null,
        ].filter(Boolean);
        return parts.length ? <span>{parts.join(' · ')}</span> : <span className="muted">{t('wms.putaway.any')}</span>;
      },
    },
    {
      id: 'target',
      header: `${t('wms.putaway.fields.targetZone')} / ${t('wms.putaway.fields.targetRack')} / ${t('wms.putaway.fields.targetBin')}`,
      width: 220,
      value: r => r.targetBinCode ?? r.targetRackCode ?? r.targetZoneCode ?? '',
      cell: r => {
        const parts = [
          r.targetZoneCode ? `${r.targetZoneCode} (${r.targetZoneName})` : null,
          r.targetRackCode,
          r.targetBinCode,
        ].filter(Boolean);
        return parts.length ? <span className="mono">{parts.join(' → ')}</span> : <span className="faint">—</span>;
      },
    },
    {
      id: 'strategy',
      header: t('wms.putaway.fields.strategy'),
      width: 190,
      value: r => r.strategy,
      cell: r => <Badge tone="accent">{t(`wms.strategies.${r.strategy}`)}</Badge>,
    },
    {
      id: 'active',
      header: t('wms.putaway.fields.active'),
      width: 96,
      value: r => (r.active ? 1 : 0),
      cell: r => <Badge tone={r.active ? 'green' : 'gray'}>{r.active ? t('wms.putaway.fields.active') : t('common.inactive')}</Badge>,
    },
    ...(editable ? [{
      id: 'actions',
      header: '',
      width: 84,
      cell: (r: WmsPutawayRule) => (
        <div className="row justify-end gap-1" onClick={e => e.stopPropagation()}>
          <IconButton size="xs" label={t('wms.putaway.editRule')} onClick={() => setRuleModal({ rule: r })}><Pencil size={14} /></IconButton>
          <IconButton size="xs" label={t('wms.putaway.deleteRule')} onClick={() => setDeleting(r)}><Trash2 size={14} /></IconButton>
        </div>
      ),
    }] : []),
  ], [t, editable]);

  const table = useDataTable(columns, { sort: { id: 'priority', dir: 1 } });

  return (
    <div className="grid gap-4" style={{ padding: 16 }}>
      <Panel
        title={t('wms.putaway.title')}
        actions={editable ? <Button size="sm" variant="primary" onClick={() => setRuleModal({})}><Plus size={14} /> {t('wms.putaway.addRule')}</Button> : null}
      >
        {rules.isPending ? <Skeleton w="100%" h={48} /> : (
          <DataTable
            aria-label={t('wms.putaway.title')}
            columns={columns}
            rows={rules.data ?? []}
            table={table}
            getId={r => r.id}
            empty={<p className="muted p-4">{t('wms.putaway.noRules')}</p>}
          />
        )}
      </Panel>

      <Panel title={t('wms.putaway.testTitle')}>
        <p className="muted mb-3">{t('wms.putaway.testLead')}</p>
        <div className="grid gap-3 sm:grid-cols-4 items-end">
          <div className="sm:col-span-2">
            <Field label={t('wms.putaway.testProduct')}>
              {p => (
                <Select
                  {...p}
                  value={testProductId || 'none'}
                  onValueChange={v => setTestProductId(v === 'none' ? '' : v)}
                  options={[{ value: 'none', label: '—' }, ...(products.data ?? []).map(pr => ({ value: pr.id, label: pr.sku ? `${pr.name} (${pr.sku})` : pr.name }))]}
                />
              )}
            </Field>
          </div>
          <Field label={t('wms.putaway.testQty')}>
            {p => <Input {...p} type="number" min="0.001" step="1" value={testQty} onChange={e => setTestQty(e.target.value)} />}
          </Field>
          <div>
            <Button variant="primary" disabled={!testProductId || Number(testQty) <= 0 || testing} onClick={() => void runSuggest()}>
              <Play size={14} /> {t('wms.putaway.testRun')}
            </Button>
          </div>
        </div>

        {!suggestion ? (
          <p className="muted mt-4">{t('wms.putaway.testEmpty')}</p>
        ) : !suggestion.recommendedBinCode ? (
          <p className="muted mt-4">{t('wms.putaway.testNoBin')}</p>
        ) : (
          <div className="mt-4 grid gap-3">
            <div className="row gap-4 flex-wrap">
              <div>
                <div className="d">{t('wms.putaway.recommended')}</div>
                <div className="mono" style={{ fontSize: 18, fontWeight: 600 }}>{suggestion.recommendedBinCode}</div>
              </div>
              <div>
                <div className="d">{t('wms.putaway.matchedRule')}</div>
                <div>{suggestion.ruleName ?? t('wms.putaway.fallbackRule')}</div>
              </div>
              <div>
                <div className="d">{t('wms.putaway.targetZone')}</div>
                <div>{suggestion.zoneName ?? '—'}</div>
              </div>
              <div>
                <div className="d">{t('wms.putaway.strategy')}</div>
                <Badge tone="accent">{t(`wms.strategies.${suggestion.strategy}`)}</Badge>
              </div>
            </div>
            {suggestion.suggestions.length > 1 && (
              <div>
                <div className="d mb-1">{t('wms.putaway.candidates')}</div>
                <div className="row gap-2 flex-wrap">
                  {suggestion.suggestions.map(s => (
                    <Badge key={s.binId} tone="gray">
                      {s.binCode}{s.zoneName ? ` (${s.zoneName})` : ''} · {fmtNumber(s.currentQty, { maximumFractionDigits: 1 })}
                      {s.maxWeightKg ? ` / ${fmtNumber(s.maxWeightKg)} kg` : ''}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Panel>

      {ruleModal && <WmsPutawayRuleDialog warehouseId={warehouseId} rule={ruleModal.rule} onClose={() => setRuleModal(null)} />}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={open => !open && setDeleting(null)}
        title={t('wms.putaway.deleteRule')}
        description={t('wms.putaway.deleteRuleHint', { name: deleting?.name ?? '' })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        onConfirm={async () => {
          if (deleting) await api('DELETE', `/wms/putaway-rules/${deleting.id}`);
        }}
      />
    </div>
  );
}
