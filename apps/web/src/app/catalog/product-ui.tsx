/* Карточка товара (EntityDrawer) и форма создания. Характеристики категории рисуются теми же FieldInput / FieldValue и
   проверяются той же zod-схемой (validateRecord), что и поля конструктора. */
import * as React from 'react';
import { ProductPricesBlock } from '../pricing/ProductPrices';
import { useProductKinds } from '../positions/data';
import { useIndustry } from '../industry/data';
import { Barcode, Building2, Factory, CircleAlert, FolderTree, Hash, Layers, Package, Percent, Power, Repeat, Ruler, Scale, ScanBarcode, Shapes, Star, Tag, Tags, Timer, Trash2, Truck, Upload, Wrench, type LucideIcon } from 'lucide-react';
import { MARKING_GROUPS, MARKING_KINDS, isValidGtin, getCountryPack, type MarkingGroup, PRODUCT_KINDS, validateRecord, type CountryPack, type ProductKind } from '@erp/shared';
import { AttachmentsPanel } from '@/components/erp/attachments-panel';
import { Button, ConfirmDialog, Dialog, DialogClose, DialogContent, Field, Input, IconButton, MenuItem, Segmented, Select, Switch, toast, Badge } from '@/components/ui';
import { EntityDrawer } from '@/components/erp/entity-drawer';
import { fmtDate } from '../lib/dates';
import { useHasModule, useLicense } from '../licensing/data';
import { useCanWrite, useCustomRows } from '../meta/custom-fields';
import { FieldInput, FieldValue } from '../meta/field-ui';
import type { MetaField } from '../meta/data';
import { attributeAsField, flattenTree, useAttributes, useCatalogApi, useSuppliers, useIsAdmin, useGenerateVariants, useProductMutations, useSaveWorkNorm, useUnits, useVariants, useWorkCenters, useWorkNorms, type CategoryNode, type Product } from './data';
import { useMarkingGroups } from '../marking/data';
import { StockLevelsTab } from './stock-levels';
import { ProductUnitsSection } from './product-units';
import { ProductKitSection } from './product-kits';
import { ProductSubstitutesSection } from './ProductSubstitutesSection';
import { useDefaultOrganization } from '../docs/data';
import { vatLabel } from '../docs/vat';
import { ProductPartnerArticles } from '../docs/partner-codes';
import { t, useT } from '@/i18n';
import { parseNumber } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { API_BASE } from '../data/api';
import { useAttachments, useAttachmentActions } from '../data/attachments';
import { useWsId } from '../meta/data';
import { Link } from 'react-router';
import { useSnapshot } from '../production/data';
import { SECTIONS } from '../routes';

/** Служебное «поле» для обычной колонки товара, чтобы редактировать её тем же FieldInput */
const col = (key: string, name: string, type: MetaField['type']): MetaField => ({
  id: key,
  entityId: 'product',
  key,
  name,
  type,
  required: false,
  unique: false,
  filterable: false,
  options: {},
  sortOrder: 0,
  isSystem: true,
  archivedAt: null,
});

const F = {
  get sku() { return col('sku', t('catalog.product.sku'), 'text'); },
  get gtin() { return col('gtin', t('marking.gtin'), 'text'); },
  get barcode() { return col('barcode', t('catalog.product.barcode'), 'text'); },
  get price() { return col('price', t('catalog.col.price'), 'number'); },
  get purchasePrice() { return col('purchasePrice', t('catalog.product.purchasePrice'), 'number'); },
  get normHours() { return col('normHours', t('catalog.product.normHours'), 'number'); },
  get warrantyMonths() { return col('warrantyMonths', t('serials.product.warrantyMonths'), 'number'); },
  get shelfLifeDays() { return col('shelfLifeDays', t('serials.product.shelfLifeDays'), 'number'); },
  get repeatSaleDays() { return col('repeatSaleDays', t('repeat.product.repeatDays'), 'number'); },
  get appointmentMinutes() { return col('appointmentMinutes', t('appt.product.minutes'), 'number'); },
  get weightKg() { return col('weightKg', t('delivery.product.weight'), 'number'); },
  get bulkDensity() { return col('bulkDensity', t('catalog.product.bulkDensity'), 'number'); },
  get leadDays() { return col('leadDays', t('catalog.product.leadDays'), 'number'); },
};

const kindLabel = (k: ProductKind) => t(`catalog.kind.${k}`);

export function CategorySelect({ tree, value, onChange, id, label = t('catalog.product.category'), allowNone = true }: { tree: CategoryNode[]; value: string | null; onChange: (v: string | null) => void; id?: string; label?: string; allowNone?: boolean }) {
  return (
    <select className="select" id={id} aria-label={label} value={value ?? ''} onChange={e => onChange(e.target.value || null)}>
      {allowNone && <option value="">{t('catalog.product.noCategory')}</option>}
      {flattenTree(tree).map(n => (
        <option key={n.id} value={n.id}>
          {' '.repeat(n.depth)}
          {n.name}
        </option>
      ))}
    </select>
  );
}

export function UnitSelect({ value, onChange, id, label = t('catalog.product.unit') }: { value: string; onChange: (v: string) => void; id?: string; label?: string }) {
  const units = useUnits();
  const isAdmin = useIsAdmin();
  const [adding, setAdding] = React.useState(false);
  const options = React.useMemo(() => {
    const list = (units.data ?? [])
      .filter(u => u.code)
      .map(u => ({ value: u.code, label: `${u.symbol} — ${u.name} (${u.code})` }));
    if (isAdmin) list.push({ value: NEW_UNIT, label: t('catalog.product.addUnit') });
    return list;
  }, [units.data, isAdmin]);
  return (
    <>
      <Select
        className="w-full min-w-0"
        id={id}
        aria-label={label}
        value={value}
        onValueChange={v => (v === NEW_UNIT ? setAdding(true) : onChange(v))}
        options={options}
      />
      {adding && <UnitDialog onClose={() => setAdding(false)} onCreated={onChange} />}
    </>
  );
}

const NEW_UNIT = '__new_unit__';

/** Своя единица измерения (справочник единиц воркспейса, добавляет admin и выше) */
function UnitDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (code: string) => void }) {
  const tt = useT();
  const api = useCatalogApi();
  const [code, setCode] = React.useState('');
  const [name, setName] = React.useState('');
  const [symbol, setSymbol] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const valid = /^\d{3,4}$/.test(code.trim()) && !!name.trim() && !!symbol.trim();
  const submit = async () => {
    if (!valid) return toast.error(tt('catalog.product.unitError'));
    setBusy(true);
    const r = await api('POST', '/units', { code: code.trim(), name: name.trim(), symbol: symbol.trim() });
    setBusy(false);
    if (!r) return;
    toast(tt('catalog.product.unitAdded', { name: name.trim() }));
    onCreated(code.trim());
    onClose();
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        size="sm"
        title={tt('catalog.product.addUnitTitle')}
        description={tt('catalog.product.addUnitDesc')}
        footer={
          <>
            <span className="sp" />
            <Button variant="ghost" onClick={onClose}>
              {tt('common.cancel')}
            </Button>
            <Button variant="primary" disabled={busy || !valid} onClick={() => void submit()}>
              {tt('common.save')}
            </Button>
          </>
        }
      >
        <form
          className="stack"
          style={{ gap: 12 }}
          onSubmit={e => {
            e.preventDefault();
            e.stopPropagation();
            void submit();
          }}
        >
          <Field label={tt('catalog.product.unitCode')} hint={tt('catalog.product.unitCodeHint')}>{p => <Input {...p} autoFocus inputMode="numeric" value={code} onChange={e => setCode(e.target.value)} />}</Field>
          <Field label={tt('catalog.product.unitName')}>{p => <Input {...p} value={name} onChange={e => setName(e.target.value)} />}</Field>
          <Field label={tt('catalog.product.unitSymbol')}>{p => <Input {...p} value={symbol} maxLength={20} onChange={e => setSymbol(e.target.value)} />}</Field>
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function VatSelect({ value, onChange, id, pack, disabled }: { value: string; onChange: (v: string) => void; id?: string; pack: CountryPack; disabled?: boolean }) {
  return (
    <select className="select" id={id} aria-label={t('catalog.product.vatRate')} value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
      {!pack.vatRates.includes(value) && <option value={value} disabled>{vatLabel(pack, value)}</option>}
      {pack.vatRates.map(v => (
        <option key={v} value={v}>
          {vatLabel(pack, v)}
        </option>
      ))}
    </select>
  );
}

/* ---------------- галерея картинок (задача 1192) ---------------- */

/** URL картинки-вложения: воркспейс — query-параметром (с cookie сессии <img> проходит сам) */
export const attachmentImageUrl = (id: string, size: 128 | 256 | 512, ws: string) => `${API_BASE()}/attachments/${id}/content?thumb=${size}&workspace=${ws}`;

/** Сетка миниатюр image-вложений товара: загрузка, «сделать основной», архив; порядок — по дате загрузки */
function ProductGallery({ product: p, canWrite, onSetMain }: { product: Product; canWrite: boolean; onSetMain: (attachmentId: string | null) => void }) {
  const t = useT();
  const ws = useWsId();
  const list = useAttachments('product', p.id);
  const act = useAttachmentActions();
  const [busy, setBusy] = React.useState<string[]>([]);
  const input = React.useRef<HTMLInputElement>(null);
  const images = (list.data ?? []).filter(a => (a.mime ?? '').startsWith('image/')).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const guard = (pr: Promise<unknown>) => pr.catch(e => toast.error(errorMessage(e)));

  const upload = async (files: FileList | null) => {
    if (!files) return;
    for (const f of [...files]) {
      if (!f.type.startsWith('image/')) continue;
      setBusy(b => [...b, f.name]);
      try {
        await act.upload('product', p.id, f);
      } catch (e) {
        toast.error(t('attachments.uploadFailed', { name: f.name, reason: errorMessage(e) }));
      } finally {
        setBusy(b => b.filter(x => x !== f.name));
      }
    }
  };

  if (!images.length && !canWrite) return <p className="muted" style={{ margin: 0 }}>{t('catalog.product.noImages')}</p>;
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      {canWrite && (
        <div>
          <input ref={input} type="file" accept="image/*" multiple hidden onChange={e => { void upload(e.target.files); e.target.value = ''; }} />
          <Button size="sm" onClick={() => input.current?.click()} disabled={!!busy.length}>
            <Upload size={14} /> {t('catalog.product.uploadImage')}
          </Button>
          {busy.map(name => (
            <div key={name} role="status" style={{ color: 'var(--text-2)', fontSize: 12, marginTop: 4 }}>
              {t('attachments.uploading', { name })}
            </div>
          ))}
        </div>
      )}
      {!images.length ? (
        <p className="muted" style={{ margin: 0 }}>{t('catalog.product.noImages')}</p>
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {images.map(a => {
            const main = a.id === p.imageAttachmentId;
            return (
              <figure key={a.id} style={{ margin: 0, position: 'relative', width: 96, borderRadius: 8, border: main ? '2px solid var(--accent)' : '1px solid var(--border)', padding: 4, background: 'var(--surface)' }}>
                <img src={attachmentImageUrl(a.id, 256, ws)} alt={a.name} style={{ width: '100%', height: 84, objectFit: 'contain', display: 'block' }} loading="lazy" />
                {main && <span className="badge" style={{ position: 'absolute', top: 6, left: 6 }}>{t('catalog.product.mainImage')}</span>}
                <figcaption style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'center', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</figcaption>
                {canWrite && (
                  <div style={{ display: 'flex', gap: 4, justifyContent: 'center', marginTop: 2 }}>
                    {!main && (
                      <Button size="sm" variant="ghost" onClick={() => onSetMain(a.id)}>
                        <Star size={12} /> {t('catalog.product.makeMain')}
                      </Button>
                    )}
                    <IconButton size="xs" label={t('attachments.archive')} onClick={() => void guard(act.archive(a.id))}>
                      <Trash2 size={12} />
                    </IconButton>
                  </div>
                )}
              </figure>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------- карточка ---------------- */

export function ProductDrawer({ product: p, tree, onClose, onOpenCategory }: { product: Product; tree: CategoryNode[]; onClose: () => void; onOpenCategory: (id: string) => void }) {
  const canWrite = useCanWrite();
  // Партии — отраслевая опция «Пищевое производство» (задача 1258): без неё полей нет, но
  // у товара с уже включённым учётом переключатель остаётся, чтобы его можно было выключить
  const batchUi = useIndustry('food') || p.trackBatches;
  const hasMining = useHasModule('mining');
  const markingGroups = useMarkingGroups().data ?? [];
  const markingState = useLicense().data?.states.marking.state;
  const canMark = canWrite && markingState === 'active';
  const group = p.markingGroup && markingGroups.includes(p.markingGroup) ? p.markingGroup : undefined;
  const groupToEnable = group ?? (markingGroups.length === 1 ? markingGroups[0] : undefined);
  const requiresBatch = !!(p.markingEnabled && p.markingGroup && MARKING_GROUPS[p.markingGroup].requiresBatch);
  const m = useProductMutations();
  const { organization, isPending: orgPending } = useDefaultOrganization();
  const pack = getCountryPack(organization?.country);
  const attrs = useAttributes(p.categoryId);
  const [confirm, setConfirm] = React.useState(false);
  const [weighted, setWeighted] = React.useState(() => Number(p.weightKg ?? 0) > 0 || Number(p.bulkDensity ?? 0) > 0);
  React.useEffect(() => {
    setWeighted(Number(p.weightKg ?? 0) > 0 || Number(p.bulkDensity ?? 0) > 0);
  }, [p.id]);
  const t = useT();
  const save = (patch: Record<string, unknown>) => m.update.mutate({ id: p.id, patch });
  const saveAttr = (a: MetaField, v: unknown) => {
    const check = validateRecord([a], { [a.key]: v }, 'patch');
    if (!check.ok) return void toast.error(check.errors[a.key] ?? t('common.invalidValue'));
    save({ attrs: { [a.key]: v ?? null } });
  };
  const custom = useCustomRows('product', p.custom, patch => save({ custom: patch }));
  const variants = useVariants(p.id);
  const gen = useGenerateVariants();
  const attrFields = (attrs.data ?? []).map(attributeAsField);
  const KindIcon = p.kind === 'service' ? Wrench : Package;

  // норма времени и участок по умолчанию — только у работ (вид номенклатуры «Работа»)
  const norms = useWorkNorms();
  const centers = useWorkCenters();
  const companies = useSuppliers(p.defaultSupplierId);
  const productKinds = useProductKinds();
  const saveNorm = useSaveWorkNorm();
  const norm = p.kind === 'work' ? (norms.data?.items ?? []).find(n => n.productId === p.id) : undefined;
  const centerName = (id: string | null | undefined) => (centers.data?.items ?? []).find(c => c.id === id)?.name ?? '';

  const row = (icon: LucideIcon, label: string, edit: React.ReactNode, view: React.ReactNode) => ({ icon, label, value: canWrite ? edit : view });

  return (
    <>
      <EntityDrawer
        closeOnOutside
        trackName="catalog-product"
        label={t('catalog.product.label', { name: p.name })}
        onClose={onClose}
        crumb={
          <span className="row" style={{ gap: 6, fontSize: 12.5 }}>
            <KindIcon size={14} />
            {kindLabel(p.kind)}
            {p.isKit && <Badge tone="accent">{t('catalog.kitBadge')}</Badge>}
            {p.sku && <span className="mono faint">{p.sku}</span>}
          </span>
        }
        title={p.name}
        onTitleChange={canWrite ? name => save({ name }) : undefined}
        subtitle={<span className="faint">{t('catalog.product.updated', { date: fmtDate(new Date(p.updatedAt)) })}</span>}
        banner={!p.isActive ? <span className="badge gray">{t('common.inactive')}</span> : undefined}
        menu={
          canWrite ? (
            <MenuItem icon={<Trash2 size={15} />} danger onSelect={() => setConfirm(true)}>
              {t('catalog.product.archive')}
            </MenuItem>
          ) : undefined
        }
        fields={[
          row(
            Tag,
            t('catalog.product.type'),
            <Segmented aria-label={t('catalog.product.type')} value={p.kind} onValueChange={kind => save({ kind })} items={PRODUCT_KINDS.map(k => ({ value: k, label: kindLabel(k) }))} />,
            kindLabel(p.kind),
          ),
          row(Hash, t('catalog.product.sku'), <FieldInput field={F.sku} value={p.sku} onChange={v => save({ sku: v ?? '' })} />, p.sku || <span className="faint">—</span>),
          row(Barcode, t('catalog.product.barcode'), <FieldInput field={F.barcode} value={p.barcode} onChange={v => save({ barcode: v ?? '' })} />, p.barcode || <span className="faint">—</span>),
          {
            icon: FolderTree,
            label: t('catalog.product.category'),
            value: canWrite ? (
              <CategorySelect tree={tree} value={p.categoryId} onChange={categoryId => save({ categoryId })} />
            ) : p.categoryId ? (
              <button type="button" className="crm-link" onClick={() => onOpenCategory(p.categoryId!)}>
                {t('catalog.product.openCategory')}
              </button>
            ) : (
              <span className="faint">—</span>
            ),
          },
          {
            icon: Factory,
            label: t('catalog.product.producedBy'),
            value: <ProducedBy productId={p.id} />,
          },
          {
            icon: Shapes,
            label: t('positions.product.kind'),
            value: canWrite ? (
              <select className="select" aria-label={t('positions.product.kind')} value={p.productKindId ?? ''} onChange={e => save({ productKindId: e.target.value || null })}>
                <option value="">{t('positions.product.none')}</option>
                {(productKinds.data ?? []).filter(k => k.type === p.kind).map(k => (
                  <option key={k.id} value={k.id}>
                    {k.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="muted">{(productKinds.data ?? []).find(k => k.id === p.productKindId)?.name ?? '—'}</span>
            ),
          },
          row(Ruler, t('catalog.product.unit'), <UnitSelect value={p.unitCode} onChange={unitCode => save({ unitCode })} />, p.unitCode),
          row(Percent, t('catalog.product.vat'), <VatSelect value={p.vatRate} onChange={vatRate => save({ vatRate })} pack={pack} disabled={orgPending} />, vatLabel(pack, p.vatRate)),
          { icon: Tags, label: t('pricing.card.title'), value: <ProductPricesBlock productId={p.id} /> },
          row(Timer, t('catalog.product.leadDays'), <FieldInput field={F.leadDays} value={p.leadDays ?? 0} onChange={v => save({ leadDays: v ?? 0 })} />, String(p.leadDays ?? 0)),
          {
            icon: Building2,
            label: t('catalog.product.defaultSupplier'),
            value: canWrite ? (
              <select className="select" aria-label={t('catalog.product.defaultSupplier')} value={p.defaultSupplierId ?? ''} onChange={e => save({ defaultSupplierId: e.target.value || null })}>
                <option value="">{t('catalog.product.noSupplier')}</option>
                {(companies.data ?? []).map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            ) : p.defaultSupplierId ? (
              <span className="muted">{(companies.data ?? []).find(c => c.id === p.defaultSupplierId)?.name ?? '—'}</span>
            ) : (
              <span className="faint">—</span>
            ),
          },
          row(Power, t('catalog.product.active'), <Switch checked={p.isActive} aria-label={t('catalog.product.active')} onChange={e => save({ isActive: e.target.checked })} />, p.isActive ? t('common.yes') : t('common.no')),
          ...(p.kind === 'goods'
            ? [
                row(Layers, t('catalog.product.isKit'), <Switch checked={p.isKit} aria-label={t('catalog.product.isKit')} onChange={e => save({ isKit: e.target.checked })} />, p.isKit ? t('common.yes') : t('common.no')),
                ...(!p.isKit
                  ? [
                      ...(markingGroups.length ? [
                        row(ScanBarcode, t('marking.enabled'), <Switch checked={!!p.markingEnabled} disabled={!canMark || (!p.markingEnabled && !groupToEnable)} aria-label={t('marking.enabled')} onChange={e => {
                          save(e.target.checked ? { markingEnabled: true, markingGroup: groupToEnable } : { markingEnabled: false });
                        }} />, p.markingEnabled ? t('common.yes') : t('common.no')),
                        ...(p.markingEnabled ? [
                          row(Tags, t('marking.groupLabel'), <Select value={group ?? ''} disabled={!canMark} aria-label={t('marking.groupLabel')}
                            placeholder={t('marking.pickGroup')} onValueChange={v => save({ markingGroup: v as MarkingGroup })}
                            options={markingGroups.map(value => ({ value, label: t(`marking.groups.${value}`) }))} />, p.markingGroup ? t(`marking.groups.${p.markingGroup}`) : '—'),
                          row(Barcode, t('marking.gtin'), canMark ? <FieldInput field={F.gtin} value={p.gtin ?? ''} onChange={value => {
                            const gtin = String(value ?? '').trim();
                            if (gtin && !isValidGtin(gtin)) return void toast.error(t('marking.csvError.invalid_gtin'));
                            save({ gtin: gtin || null });
                          }} /> : p.gtin ?? '—', p.gtin ?? '—'),
                          row(Package, t('marking.kindLabel'), <Select value={p.markingKind ?? 'unit'} disabled={!canMark} aria-label={t('marking.kindLabel')}
                            onValueChange={markingKind => save({ markingKind })}
                            options={MARKING_KINDS.map(value => ({ value, label: t(`marking.kind.${value}`) }))} />, t(`marking.kind.${p.markingKind ?? 'unit'}`)),
                        ] : []),
                      ] : []),
                      row(ScanBarcode, t('serials.product.track'), <Switch checked={p.trackSerials} aria-label={t('serials.product.track')} onChange={e => save({ trackSerials: e.target.checked })} />, p.trackSerials ? t('common.yes') : t('common.no')),
                      ...(p.trackSerials
                        ? [row(Timer, t('serials.product.warrantyMonths'), <FieldInput field={F.warrantyMonths} value={p.warrantyMonths ?? 0} onChange={v => save({ warrantyMonths: Number(v) ? Math.round(Number(v)) : null })} />, String(p.warrantyMonths ?? '—'))]
                        : []),
                      ...(batchUi
                        ? [
                            row(Package, t('serials.product.trackBatches'), <Switch checked={p.trackBatches} disabled={requiresBatch} aria-label={t('serials.product.trackBatches')} onChange={e => save({ trackBatches: e.target.checked })} />, p.trackBatches ? t('common.yes') : t('common.no')),
                            ...(p.trackBatches ? [row(Timer, t('serials.product.shelfLifeDays'), <FieldInput field={F.shelfLifeDays} value={p.shelfLifeDays ?? 0} onChange={v => save({ shelfLifeDays: Number(v) > 0 ? Math.round(Number(v)) : null })} />, String(p.shelfLifeDays ?? '—'))] : []),
                          ]
                        : []),
                    ]
                  : []),
              ]
            : []),
          ...(p.kind === 'goods'
            ? [
                row(
                  Scale,
                  t('catalog.product.weighted'),
                  <Switch
                    checked={weighted}
                    aria-label={t('catalog.product.weighted')}
                    onChange={e => {
                      const on = e.target.checked;
                      setWeighted(on);
                      if (!on && (p.weightKg != null || p.bulkDensity != null)) {
                        save({ weightKg: null, ...(hasMining ? { bulkDensity: null } : {}) });
                      }
                    }}
                  />,
                  weighted ? t('common.yes') : t('common.no'),
                ),
                ...(weighted
                  ? [
                      row(Truck, t('delivery.product.weight'), <FieldInput field={F.weightKg} value={Number(p.weightKg ?? 0)} onChange={v => save({ weightKg: Number(v) > 0 ? String(v) : null })} />, p.weightKg ? p.weightKg : '—'),
                      ...(hasMining ? [row(Scale, t('catalog.product.bulkDensity'), <FieldInput field={F.bulkDensity} value={Number(p.bulkDensity ?? 0)} onChange={v => save({ bulkDensity: Number(v) > 0 ? Number(v) : null })} />, p.bulkDensity ? p.bulkDensity : '—')] : []),
                    ]
                  : []),
              ]
            : []),
          row(Repeat, t('repeat.product.repeatDays'), <FieldInput field={F.repeatSaleDays} value={p.repeatSaleDays ?? 0} onChange={v => save({ repeatSaleDays: Number(v) ? Math.round(Number(v)) : null })} />, p.repeatSaleDays ? String(p.repeatSaleDays) : '—'),
          ...(p.kind === 'service'
            ? [row(Timer, t('appt.product.minutes'), <FieldInput field={F.appointmentMinutes} value={p.appointmentMinutes ?? 0} onChange={v => save({ appointmentMinutes: Number(v) ? Math.round(Number(v)) : null })} />, p.appointmentMinutes ? String(p.appointmentMinutes) : '—')]
            : []),
          ...(p.kind === 'work'
            ? [
                row(Timer, t('catalog.product.normHours'), <FieldInput field={F.normHours} value={Number(norm?.normHours ?? 0)} onChange={v => saveNorm.mutate({ productId: p.id, normHours: String(v ?? 0), workCenterId: norm?.workCenterId ?? null })} />, norm?.normHours ?? '—'),
                {
                  icon: Wrench,
                  label: t('catalog.product.workCenter'),
                  value: canWrite ? (
                    <select
                      className="select"
                      aria-label={t('catalog.product.workCenter')}
                      value={norm?.workCenterId ?? ''}
                      onChange={e => saveNorm.mutate({ productId: p.id, normHours: norm?.normHours ?? '0', workCenterId: e.target.value || null })}
                    >
                      <option value="">{t('catalog.product.noWorkCenter')}</option>
                      {(centers.data?.items ?? []).map(c => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    centerName(norm?.workCenterId) || <span className="faint">—</span>
                  ),
                },
              ]
            : []),
        ]}
        tabs={[
          {
            id: 'characteristics',
            label: t('catalog.product.characteristics'),
            count: attrFields.length || undefined,
            content: (
              <div className="stack" style={{ gap: 12 }}>
                {!p.categoryId ? (
                  <p className="muted" style={{ margin: 0 }}>{t('catalog.product.chooseCategory')}</p>
                ) : attrs.isPending ? (
                  <p className="faint" style={{ margin: 0 }}>{t('common.loading')}</p>
                ) : !attrFields.length ? (
                  <p className="muted" style={{ margin: 0 }}>{t('catalog.product.noCharacteristics')}</p>
                ) : (
                  <dl className="kv" aria-label={t('catalog.product.characteristics')}>
                    {attrFields.map(f => (
                      <React.Fragment key={f.key}>
                        <dt title={f.name}>
                          {f.name}
                          {f.required && <span className="faint"> *</span>}
                        </dt>
                        <dd>{canWrite ? <FieldInput field={f} value={p.attrs[f.key]} onChange={v => saveAttr(f, v)} /> : <FieldValue field={f} value={p.attrs[f.key]} />}</dd>
                      </React.Fragment>
                    ))}
                  </dl>
                )}
                {!!custom.length && (
                  <dl className="kv" aria-label={t('catalog.product.customFields')}>
                    {custom.map(r => (
                      <React.Fragment key={r.field.key}>
                        <dt>
                          <r.icon size={14} />
                          {r.label}
                        </dt>
                        <dd>{r.node}</dd>
                      </React.Fragment>
                    ))}
                  </dl>
                )}
              </div>
            ),
          },
          {
            id: 'files',
            label: t('attachments.title'),
            content: (
              <div className="stack" style={{ gap: 12 }}>
                <ProductGallery product={p} canWrite={canWrite} onSetMain={id => save({ imageAttachmentId: id })} />
                <AttachmentsPanel entityType="product" entityId={p.id} />
              </div>
            ),
          },
          ...(p.kind === 'goods'
            ? [
                {
                  id: 'substitutes',
                  label: t('catalog.substitutes.title'),
                  content: <ProductSubstitutesSection productId={p.id} canWrite={canWrite} bare />,
                },
              ]
            : []),
          ...(!p.parentProductId
            ? [
                {
                  id: 'variants',
                  label: t('catalog.product.variants'),
                  count: variants.data?.length || undefined,
                  content: (
                    <div>
                      <p className="muted" style={{ margin: '0 0 8px' }}>
                        {t('catalog.product.variantsText')}
                      </p>
                      {canWrite && (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={gen.isPending}
                          onClick={() =>
                            gen.mutate(p.id, {
                              onSuccess: r => toast(t('catalog.product.variantsCreated', { created: r.created, total: r.total })),
                              onError: e => toast.error(errorMessage(e)),
                            })
                          }
                        >
                          <Layers size={14} />
                          {t('catalog.product.generateVariants')}
                        </Button>
                      )}
                      {!!variants.data?.length && (
                        <ul className="muted" style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                          {variants.data.map(v => (
                            <li key={v.id}>
                              {v.name} <span className="faint mono">{v.sku}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ),
                },
              ]
            : []),
        ]}
      >
        {p.kind === 'goods' && p.isKit && <ProductKitSection product={p} />}
        {p.kind === 'goods' && <ProductUnitsSection product={p} />}
        <StockLevelsTab productId={p.id} />
        <ProductPartnerArticles productId={p.id} baseUnit={p.unitCode} />
      </EntityDrawer>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        danger
        title={t('catalog.product.archiveTitle')}
        description={t('catalog.product.archiveText', { name: p.name })}
        confirmLabel={t('catalog.product.archive')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => {
          m.remove.mutate(p.id);
          toast(t('catalog.product.archived', { name: p.name }));
          onClose();
        }}
      />
    </>
  );
}

/* ---------------- создание ---------------- */

export function ProductFormDialog({ tree, initialCategory, initialName = '', initialUnitCode = '796', onClose, onCreated }: { tree: CategoryNode[]; initialCategory: string | null; initialName?: string; initialUnitCode?: string; onClose: () => void; onCreated: (p: Product) => void }) {
  const m = useProductMutations();
  const hasMining = useHasModule('mining');
  const [kind, setKind] = React.useState<ProductKind>('goods');
  const [name, setName] = React.useState(initialName);
  const [sku, setSku] = React.useState('');
  const [barcode, setBarcode] = React.useState('');
  const [categoryId, setCategoryId] = React.useState<string | null>(initialCategory);
  const [unitCode, setUnitCode] = React.useState(initialUnitCode);
  const { organization, isPending: orgPending } = useDefaultOrganization();
  const pack = getCountryPack(organization?.country);
  const [selectedVat, setVat] = React.useState<string>();
  const vat = selectedVat && pack.vatRates.includes(selectedVat) ? selectedVat : undefined;
  const defaultVat = pack.code === 'RU' ? pack.defaultVatRate : organization?.defaultVatRate ?? pack.defaultVatRate;
  const [price, setPrice] = React.useState('');
  const [purchase, setPurchase] = React.useState('');
  const [bulkDensity, setBulkDensity] = React.useState('');
  const [isKit, setIsKit] = React.useState(false);
  const [attrs, setAttrs] = React.useState<Record<string, unknown>>({});
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);
  const attrList = useAttributes(categoryId);
  const t = useT();
  const fields = (attrList.data ?? []).map(attributeAsField);

  React.useEffect(() => setAttrs({}), [categoryId]);

  const submit = async () => {
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = t('common.enterName');
    // цены вводят по правилам языка: «500,00» в русском интерфейсе
    const num = (v: string) => (v.trim() === '' ? 0 : parseNumber(v));
    for (const [k, v] of [['price', price], ['purchasePrice', purchase]] as const) if (!(num(v) >= 0)) errs[k] = t('catalog.product.nonNegative');
    if (barcode.trim() && !/^\d{8,14}$/.test(barcode.trim())) errs.barcode = t('catalog.product.barcodeDigits');
    const check = validateRecord(fields, attrs, 'create');
    if (!check.ok) for (const [k, msg] of Object.entries(check.errors)) errs[`attr:${k}`] = msg;
    setErrors(errs);
    if (Object.keys(errs).length || !check.ok) return;
    setBusy(true);
    try {
      const row = await m.create.mutateAsync({ kind, isKit: kind === 'goods' ? isKit : false, name: name.trim(), sku: sku.trim(), barcode: barcode.trim(), categoryId, unitCode, vatRate: vat, price: String(num(price)), purchasePrice: String(num(purchase)), ...(hasMining && kind === 'goods' && num(bulkDensity) > 0 ? { bulkDensity: num(bulkDensity) } : {}), attrs: check.data });
      toast(t('catalog.product.added', { name: row.name }));
      onCreated(row);
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        size="lg"
        title={t('catalog.newProduct')}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="secondary">{t('common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" disabled={busy} onClick={submit}>
              {t('catalog.product.create')}
            </Button>
          </>
        }
      >
        <form
          className="contents"
          noValidate
          onSubmit={e => {
            e.preventDefault();
            void submit();
          }}
        >
          <Segmented aria-label={t('catalog.product.type')} value={kind} onValueChange={next => {
            setKind(next);
            if (next !== 'goods') setIsKit(false);
            setUnitCode(unit => next === 'service' && unit === '796' ? '356' : next === 'goods' && unit === '356' ? '796' : unit);
          }} items={PRODUCT_KINDS.map(k => ({ value: k, label: kindLabel(k) }))} />
          {kind === 'goods' && (
            <label className="row" style={{ gap: 8, fontSize: 13 }}>
              <Switch checked={isKit} aria-label={t('catalog.product.isKit')} onChange={e => setIsKit(e.target.checked)} />
              <span>{t('catalog.product.isKit')}</span>
            </label>
          )}
          <Field label={t('common.name')} error={errors.name}>
            {p => <Input {...p} autoFocus value={name} onChange={e => (setName(e.target.value), setErrors(s => ({ ...s, name: '' })))} />}
          </Field>
          <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
            <Field label={t('catalog.product.sku')} className="grow">
              {p => <Input {...p} value={sku} onChange={e => setSku(e.target.value)} />}
            </Field>
            <Field label={t('catalog.product.barcode')} className="grow" error={errors.barcode}>
              {p => <Input {...p} inputMode="numeric" value={barcode} onChange={e => setBarcode(e.target.value)} />}
            </Field>
          </div>
          <Field label={t('catalog.product.category')}>{p => <CategorySelect tree={tree} value={categoryId} onChange={setCategoryId} id={p.id} />}</Field>
          <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
            <Field label={t('catalog.product.unit')} className="grow">
              {p => <UnitSelect value={unitCode} onChange={setUnitCode} id={p.id} />}
            </Field>
            <Field label={t('catalog.product.vat')} className="grow">
              {p => <VatSelect value={vat ?? defaultVat} onChange={setVat} id={p.id} pack={pack} disabled={orgPending} />}
            </Field>
          </div>
          <div className="row" style={{ gap: 10, alignItems: 'flex-start' }}>
            <Field label={t('catalog.product.salePrice')} className="grow" error={errors.price}>
              {p => <Input {...p} inputMode="decimal" placeholder="0.00" value={price} onChange={e => setPrice(e.target.value)} />}
            </Field>
            <Field label={t('catalog.product.purchasePrice')} className="grow" error={errors.purchasePrice}>
              {p => <Input {...p} inputMode="decimal" placeholder="0.00" value={purchase} onChange={e => setPurchase(e.target.value)} />}
            </Field>
          </div>
          {hasMining && kind === 'goods' && (
            <Field label={t('catalog.product.bulkDensity')}>
              {p => <Input {...p} inputMode="decimal" placeholder="1.6" value={bulkDensity} onChange={e => setBulkDensity(e.target.value)} />}
            </Field>
          )}
          {!!fields.length && (
            <fieldset className="attr-fieldset">
              <legend>{t('catalog.product.characteristics')}</legend>
              {fields.map(f => (
                <AttrFormRow key={f.key} field={f} error={errors[`attr:${f.key}`]}>
                  <FieldInput
                    live
                    field={f}
                    value={attrs[f.key]}
                    invalid={!!errors[`attr:${f.key}`]}
                    onChange={v => {
                      setAttrs(s => ({ ...s, [f.key]: v }));
                      setErrors(s => ({ ...s, [`attr:${f.key}`]: '' }));
                    }}
                  />
                </AttrFormRow>
              ))}
            </fieldset>
          )}
          <button type="submit" hidden />
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AttrFormRow({ field: f, error, children }: { field: MetaField; error?: string; children: React.ReactNode }) {
  const id = React.useId();
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {f.name}
        {f.required && <span className="faint"> *</span>}
      </label>
      {React.isValidElement(children) ? React.cloneElement(children as React.ReactElement<{ id?: string }>, { id }) : children}
      {error && (
        <span className="err">
          <CircleAlert size={12} />
          {error}
        </span>
      )}
    </div>
  );
}

/** Спецификации производства, которыми выпускается товар (изделие привязано к товару каталога) */
function ProducedBy({ productId }: { productId: string }) {
  const snap = useSnapshot();
  const specs = (snap.data?.items ?? []).filter(i => i.productId === productId);
  if (!specs.length) return <span className="faint">—</span>;
  return (
    <span className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
      {specs.map(s => (
        <Link key={s.id} className="crm-link" to={`${SECTIONS.production.path}/${s.id}`}>
          {s.name}
          {s.isInvalid ? ` (${t('production.item.bomInvalid').toLowerCase()})` : ''}
        </Link>
      ))}
    </span>
  );
}
