/* Диалог создания и редактирования правила размещения WMS. */
import * as React from 'react';
import {
  ABC_CLASSES,
  WMS_PUTAWAY_STRATEGIES,
  XYZ_CLASSES,
  wmsPutawayRuleCreate,
  wmsPutawayRuleUpdate,
  type AbcClass,
  type WmsPutawayStrategy,
  type XyzClass,
} from '@erp/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, Input, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { buildCategoryTree, useCategories, useProducts, type CategoryNode } from '../catalog/data';
import { useWarehouseBins } from '../docs/data';
import { useWmsApi, useWmsRacks, useWmsZones, type WmsPutawayRule } from './wms-data';

const flatten = (nodes: CategoryNode[]): CategoryNode[] => nodes.flatMap(n => [n, ...flatten(n.children)]);

export function WmsPutawayRuleDialog({ warehouseId, rule, onClose }: { warehouseId: string; rule?: WmsPutawayRule; onClose: () => void }) {
  const t = useT();
  const api = useWmsApi();
  const products = useProducts({ kind: 'goods', active: true });
  const categories = useCategories();
  const zones = useWmsZones(warehouseId);
  const racks = useWmsRacks(warehouseId);
  const bins = useWarehouseBins(warehouseId);
  const formId = React.useId();

  const [form, setForm] = React.useState({
    name: rule?.name ?? '',
    priority: String(rule?.priority ?? 100),
    productId: rule?.productId ?? null as string | null,
    categoryId: rule?.categoryId ?? null as string | null,
    abcClass: rule?.abcClass ?? null as AbcClass | null,
    xyzClass: rule?.xyzClass ?? null as XyzClass | null,
    targetZoneId: rule?.targetZoneId ?? null as string | null,
    targetRackId: rule?.targetRackId ?? null as string | null,
    targetBinId: rule?.targetBinId ?? null as string | null,
    strategy: (rule?.strategy ?? 'empty_first') as WmsPutawayStrategy,
    active: rule?.active ?? true,
  });
  const [busy, setBusy] = React.useState(false);

  const catOptions = React.useMemo(() => flatten(buildCategoryTree(categories.data ?? [])), [categories.data]);

  const submit = async () => {
    if (busy) return;
    const payload = { ...form, warehouseId, priority: Number(form.priority) || 100 };
    const parsed = (rule ? wmsPutawayRuleUpdate : wmsPutawayRuleCreate).safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api(rule ? 'PATCH' : 'POST', rule ? `/wms/putaway-rules/${rule.id}` : '/wms/putaway-rules', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={rule ? t('wms.putaway.editRule') : t('wms.putaway.addRule')}
        size="lg"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.save')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-3">
            <div className="sm:col-span-2">
              <Field label={t('wms.putaway.fields.name')}>
                {p => <Input {...p} autoFocus required maxLength={200} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />}
              </Field>
            </div>
            <Field label={t('wms.putaway.fields.priority')}>
              {p => <Input {...p} type="number" min={0} max={10000} value={form.priority} onChange={e => setForm({ ...form, priority: e.target.value })} />}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('wms.putaway.fields.product')}>
              {p => (
                <Select
                  {...p}
                  value={form.productId ?? 'any'}
                  onValueChange={v => setForm({ ...form, productId: v === 'any' ? null : v })}
                  options={[{ value: 'any', label: t('wms.putaway.any') }, ...(products.data ?? []).map(pr => ({ value: pr.id, label: pr.sku ? `${pr.name} (${pr.sku})` : pr.name }))]}
                />
              )}
            </Field>
            <Field label={t('wms.putaway.fields.category')}>
              {p => (
                <Select
                  {...p}
                  value={form.categoryId ?? 'any'}
                  onValueChange={v => setForm({ ...form, categoryId: v === 'any' ? null : v })}
                  options={[{ value: 'any', label: t('wms.putaway.any') }, ...catOptions.map(c => ({ value: c.id, label: c.name }))]}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.putaway.fields.abcClass')}>
              {p => (
                <Select
                  {...p}
                  value={form.abcClass ?? 'any'}
                  onValueChange={v => setForm({ ...form, abcClass: v === 'any' ? null : (v as AbcClass) })}
                  options={[{ value: 'any', label: t('wms.putaway.any') }, ...ABC_CLASSES.map(c => ({ value: c, label: c }))]}
                />
              )}
            </Field>
            <Field label={t('wms.putaway.fields.xyzClass')}>
              {p => (
                <Select
                  {...p}
                  value={form.xyzClass ?? 'any'}
                  onValueChange={v => setForm({ ...form, xyzClass: v === 'any' ? null : (v as XyzClass) })}
                  options={[{ value: 'any', label: t('wms.putaway.any') }, ...XYZ_CLASSES.map(c => ({ value: c, label: c }))]}
                />
              )}
            </Field>
            <Field label={t('wms.putaway.fields.strategy')}>
              {p => (
                <Select
                  {...p}
                  value={form.strategy}
                  onValueChange={v => setForm({ ...form, strategy: v as WmsPutawayStrategy })}
                  options={WMS_PUTAWAY_STRATEGIES.map(s => ({ value: s, label: t(`wms.strategies.${s}`) }))}
                />
              )}
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.putaway.fields.targetZone')}>
              {p => (
                <Select
                  {...p}
                  value={form.targetZoneId ?? 'any'}
                  onValueChange={v => setForm({ ...form, targetZoneId: v === 'any' ? null : v })}
                  options={[{ value: 'any', label: '—' }, ...(zones.data ?? []).map(z => ({ value: z.id, label: `${z.code} · ${z.name}` }))]}
                />
              )}
            </Field>
            <Field label={t('wms.putaway.fields.targetRack')}>
              {p => (
                <Select
                  {...p}
                  value={form.targetRackId ?? 'any'}
                  onValueChange={v => setForm({ ...form, targetRackId: v === 'any' ? null : v })}
                  options={[{ value: 'any', label: '—' }, ...(racks.data ?? []).map(r => ({ value: r.id, label: r.code }))]}
                />
              )}
            </Field>
            <Field label={t('wms.putaway.fields.targetBin')}>
              {p => (
                <Select
                  {...p}
                  value={form.targetBinId ?? 'any'}
                  onValueChange={v => setForm({ ...form, targetBinId: v === 'any' ? null : v })}
                  options={[{ value: 'any', label: '—' }, ...(bins.data ?? []).filter(b => b.active).map(b => ({ value: b.id, label: b.code }))]}
                />
              )}
            </Field>
          </div>
          <label className="row gap-2 cursor-pointer">
            <Checkbox checked={form.active} onChange={e => setForm({ ...form, active: e.target.checked })} />
            <span>{t('wms.putaway.fields.active')}</span>
          </label>
        </form>
      </DialogContent>
    </Dialog>
  );
}
