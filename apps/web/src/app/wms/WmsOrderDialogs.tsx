/* Диалоги создания складского ордера WMS вручную и на основании учётного документа. */
import * as React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  wmsOrderCreate,
  wmsOrderFromDocumentBody,
  type WmsOrderKind,
  type WmsOrderStatus,
  type WmsTaskStatus,
  type WmsWaveStatus,
} from '@erp/shared';
import { Button, Checkbox, Dialog, DialogContent, Field, IconButton, Input, Select, toast, type Tone } from '@/components/ui';
import { useT } from '@/i18n';
import { useProducts } from '../catalog/data';
import { typeLabel, useDocuments, useWarehouseBins } from '../docs/data';
import { useWmsOrdersApi } from './wms-orders-data';

export const ORDER_STATUS_TONE: Record<WmsOrderStatus, Tone> = {
  draft: 'gray',
  in_progress: 'accent',
  completed: 'green',
  cancelled: 'red',
};

export const TASK_STATUS_TONE: Record<WmsTaskStatus, Tone> = {
  pending: 'gray',
  assigned: 'violet',
  in_progress: 'accent',
  done: 'green',
  cancelled: 'red',
};

export const WAVE_STATUS_TONE: Record<WmsWaveStatus, Tone> = {
  draft: 'gray',
  released: 'violet',
  in_progress: 'accent',
  completed: 'green',
  cancelled: 'red',
};

const DOC_TYPES_FOR_ORDER = new Set(['receipt', 'supplier_order', 'stock_posting', 'opening_stock', 'customer_return', 'production', 'realization', 'customer_order', 'write_off', 'supplier_return', 'stock_transfer']);

interface LineDraft {
  productId: string;
  plannedQty: string;
  binId: string;
  batchNumber: string;
}

export function CreateWmsOrderDialog({
  warehouseId,
  initialKind,
  onClose,
}: {
  warehouseId: string;
  initialKind: WmsOrderKind;
  onClose: () => void;
}) {
  const t = useT();
  const api = useWmsOrdersApi();
  const products = useProducts({ kind: 'goods', active: true });
  const bins = useWarehouseBins(warehouseId);
  const formId = React.useId();

  const [kind, setKind] = React.useState<WmsOrderKind>(initialKind);
  const [number, setNumber] = React.useState('');
  const [priority, setPriority] = React.useState('100');
  const [note, setNote] = React.useState('');
  const [lines, setLines] = React.useState<LineDraft[]>([{ productId: '', plannedQty: '1', binId: '', batchNumber: '' }]);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (products.data?.length && !lines[0]?.productId) {
      setLines(prev => prev.map((l, i) => (i === 0 ? { ...l, productId: products.data![0]!.id } : l)));
    }
  }, [products.data, lines]);

  const submit = async () => {
    if (busy) return;
    const payload = {
      warehouseId,
      kind,
      ...(number.trim() ? { number: number.trim() } : {}),
      priority: Number(priority) || 100,
      note: note.trim(),
      lines: lines
        .filter(l => l.productId)
        .map(l => ({
          productId: l.productId,
          plannedQty: l.plannedQty,
          binId: l.binId || null,
          batchNumber: l.batchNumber.trim() || null,
        })),
    };
    const parsed = wmsOrderCreate.safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api('POST', '/wms/orders', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={t('wms.orders.newOrder')}
        size="lg"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy}>{t('common.create')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('wms.orders.fields.kind')}>
              {() => (
                <Select
                  value={kind}
                  onValueChange={v => setKind(v as WmsOrderKind)}
                  options={[
                    { value: 'inbound', label: t('wms.orders.kinds.inbound') },
                    { value: 'outbound', label: t('wms.orders.kinds.outbound') },
                  ]}
                />
              )}
            </Field>
            <Field label={t('wms.orders.fields.number')}>
              {p => <Input {...p} placeholder={t('wms.orders.autoNumberHint')} value={number} onChange={e => setNumber(e.target.value)} />}
            </Field>
            <Field label={t('wms.structure.fields.priority')}>
              {p => <Input {...p} type="number" min={0} max={10000} value={priority} onChange={e => setPriority(e.target.value)} />}
            </Field>
          </div>
          <Field label={t('wms.orders.fields.note')}>
            {p => <Input {...p} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} />}
          </Field>

          <div className="grid gap-2">
            <div className="row justify-between items-center">
              <span className="text-sm font-medium">{t('wms.orders.linesTitle')}</span>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={() => setLines(prev => [...prev, { productId: products.data?.[0]?.id ?? '', plannedQty: '1', binId: '', batchNumber: '' }])}
              >
                <Plus size={12} /> {t('wms.orders.addLine')}
              </Button>
            </div>
            {lines.map((line, idx) => (
              <div key={idx} className="grid gap-2 sm:grid-cols-12 items-center">
                <div className="sm:col-span-5">
                  <Select
                    size="sm"
                    value={line.productId}
                    onValueChange={v => setLines(prev => prev.map((r, i) => (i === idx ? { ...r, productId: v } : r)))}
                    options={(products.data ?? []).map(p => ({ value: p.id, label: p.sku ? `${p.sku} · ${p.name}` : p.name }))}
                  />
                </div>
                <div className="sm:col-span-2">
                  <Input
                    size="sm"
                    value={line.plannedQty}
                    onChange={e => setLines(prev => prev.map((r, i) => (i === idx ? { ...r, plannedQty: e.target.value } : r)))}
                    placeholder={t('wms.orders.fields.plannedQty')}
                  />
                </div>
                <div className="sm:col-span-3">
                  <Select
                    size="sm"
                    value={line.binId || 'auto'}
                    onValueChange={v => setLines(prev => prev.map((r, i) => (i === idx ? { ...r, binId: v === 'auto' ? '' : v } : r)))}
                    options={[{ value: 'auto', label: t('wms.orders.autoBin') }, ...(bins.data ?? []).filter(b => b.active).map(b => ({ value: b.id, label: b.code }))]}
                  />
                </div>
                <div className="sm:col-span-2 row gap-1">
                  <Input
                    size="sm"
                    value={line.batchNumber}
                    onChange={e => setLines(prev => prev.map((r, i) => (i === idx ? { ...r, batchNumber: e.target.value } : r)))}
                    placeholder={t('wms.orders.fields.batch')}
                  />
                  {lines.length > 1 && (
                    <IconButton size="xs" label={t('common.delete')} onClick={() => setLines(prev => prev.filter((_, i) => i !== idx))}>
                      <Trash2 size={13} />
                    </IconButton>
                  )}
                </div>
              </div>
            ))}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function CreateFromDocumentDialog({
  warehouseId,
  onClose,
}: {
  warehouseId: string;
  onClose: () => void;
}) {
  const t = useT();
  const api = useWmsOrdersApi();
  const docs = useDocuments({ sort: '-date' });
  const formId = React.useId();

  const eligibleDocs = React.useMemo(
    () => (docs.data?.items ?? []).filter(d => DOC_TYPES_FOR_ORDER.has(d.type)),
    [docs.data?.items],
  );

  const [documentId, setDocumentId] = React.useState('');
  const [kind, setKind] = React.useState<'auto' | WmsOrderKind>('auto');
  const [autoGenerateTasks, setAutoGenerateTasks] = React.useState(true);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!documentId && eligibleDocs.length) setDocumentId(eligibleDocs[0]!.id);
  }, [documentId, eligibleDocs]);

  const submit = async () => {
    if (busy || !documentId) return;
    const payload = {
      documentId,
      warehouseId,
      ...(kind !== 'auto' ? { kind } : {}),
      autoGenerateTasks,
    };
    const parsed = wmsOrderFromDocumentBody.safeParse(payload);
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? 'Invalid input');
    setBusy(true);
    const res = await api('POST', '/wms/orders/from-document', parsed.data);
    setBusy(false);
    if (res) onClose();
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent
        title={t('wms.orders.fromDocumentTitle')}
        size="md"
        footer={<>
          <Button variant="secondary" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} disabled={busy || !documentId}>{t('common.create')}</Button>
        </>}
      >
        <form id={formId} className="grid gap-3" onSubmit={e => { e.preventDefault(); void submit(); }}>
          <Field label={t('wms.orders.fields.document')}>
            {() => (
              <Select
                value={documentId}
                onValueChange={setDocumentId}
                options={eligibleDocs.map(d => ({
                  value: d.id,
                  label: `${typeLabel(d.type)} ${d.number ?? d.id.slice(0, 8)} (${d.date})`,
                }))}
              />
            )}
          </Field>
          <Field label={t('wms.orders.fields.kind')}>
            {() => (
              <Select
                value={kind}
                onValueChange={v => setKind(v as 'auto' | WmsOrderKind)}
                options={[
                  { value: 'auto', label: t('wms.orders.kindAuto') },
                  { value: 'inbound', label: t('wms.orders.kinds.inbound') },
                  { value: 'outbound', label: t('wms.orders.kinds.outbound') },
                ]}
              />
            )}
          </Field>
          <label className="row items-center gap-2 text-sm">
            <Checkbox checked={autoGenerateTasks} onChange={e => setAutoGenerateTasks(e.target.checked)} />
            <span>{t('wms.orders.autoGenerateTasks')}</span>
          </label>
        </form>
      </DialogContent>
    </Dialog>
  );
}
