/* Заказы кодов маркировки и печать этикеток DataMatrix (п. 7–8 плана, задача 1378).

   Заказ кодов — платная операция: отправку в СУЗ подтверждает admin отдельным диалогом с количеством кодов.
   Печать этикеток и выгрузка CSV/TXT доступны участнику: они только читают реестр и переводят полученные коды
   в «Напечатан» на сервере. Печатная форма — HTML с inline-SVG от API, открывается в новом окне. */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, MoreHorizontal, Printer, RefreshCw, Send, Sliders, XCircle } from 'lucide-react';
import { MARKING_LABEL_FORMATS, type MarkingExportFormat, type MarkingLabelFormat, type MarkingOrderStatus } from '@erp/shared';
import { Alert, Badge, Button, Dialog, DialogContent, EmptyState, Field, Input, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger, Select, Skeleton, toast } from '@/components/ui';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { withPrintCsp } from '@/lib/print-csp';
import { ApiError, apiFor, errorMessage } from '../data/api';
import { call } from '../meta/data';
import { useLabelTemplates, type LabelTemplate } from '../labels/data';
import { LabelEditorDialog } from '../labels/LabelEditorDialog';
import { markingKey, type MarkingOrder, type MarkingOrderBasis, type MarkingSettings } from './data';
import { MarkingOrderSendDialog, orderErrorMessage } from './MarkingOrderSendDialog';

const PAGE_SIZE = 50;
/** Статусы, в которых заказ можно отправить или отменить (совпадает с сервером) */
const EDITABLE = ['draft', 'failed'];
const IN_FLIGHT = ['sent', 'polling'];
const TONE: Record<string, 'gray' | 'accent' | 'green' | 'amber' | 'red'> = {
  draft: 'gray', sent: 'accent', polling: 'accent', received: 'green', failed: 'red', cancelled: 'gray',
};

/** Ответ API с файлом или HTML: ошибка приходит JSON-ом, успех — телом другого типа (обёртка `ok` ждёт JSON).
    Тип ответа Hono-клиента не совпадает с Response (нет textStream), поэтому ограничиваемся нужными полями. */
interface ApiResponse { ok: boolean; status: number; statusText: string; json(): Promise<unknown> }
interface ErrorBody { error?: { code?: string; message?: string; details?: unknown } }
async function bodyOf<T extends ApiResponse>(response: T): Promise<T> {
  if (response.ok) return response;
  let body: ErrorBody | null = null;
  try {
    body = (await response.json()) as ErrorBody;
  } catch {
    /* не JSON */
  }
  throw new ApiError(response.status, body?.error?.code ?? 'error', body?.error?.message ?? response.statusText, body?.error?.details);
}

/** Предпросмотр готовых этикеток в текущем окне с печатью / сохранением в PDF */
function MarkingPrintPreviewDialog({ html, count, onClose }: { html: string; count: number; onClose: () => void }) {
  const t = useT();
  const frame = React.useRef<HTMLIFrameElement>(null);
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        title={t('catalog.labels.preview')}
        description={t('marking.printDone', { count: fmtNumber(count) })}
        className="max-w-3xl"
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" onClick={() => frame.current?.contentWindow?.print()}>
              <Printer size={14} /> {t('catalog.labels.print')} / PDF
            </Button>
          </>
        }
      >
        <iframe
          ref={frame}
          title={t('catalog.labels.preview')}
          srcDoc={html}
          sandbox="allow-same-origin allow-modals"
          style={{ width: '100%', height: 480, border: '1px solid var(--border)', borderRadius: 8, background: '#fff' }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** Статус заказа одной меткой: подпись берётся по коду статуса, цвет — по смыслу (ошибка красная, получено зелёное) */
export function OrderStatusBadge({ status }: { status: MarkingOrderStatus }) {
  const t = useT();
  return <Badge tone={TONE[status] ?? 'neutral'} dot>{t(`marking.orderStatus.${status}` as 'marking.orderStatus.draft')}</Badge>;
}

export function MarkingOrdersTab({ ws, isAdmin }: { ws: string; isAdmin: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const api = apiFor(ws);
  const [offset, setOffset] = React.useState(0);
  const [creating, setCreating] = React.useState(false);
  const [sending, setSending] = React.useState<MarkingOrder | null>(null);
  const [editorOpen, setEditorOpen] = React.useState(false);
  const [printDialogOrder, setPrintDialogOrder] = React.useState<MarkingOrder | null>(null);
  const [printPreview, setPrintPreview] = React.useState<{ html: string; count: number; truncated: boolean } | null>(null);
  const templates = useLabelTemplates('marking');
  const orders = useQuery({
    queryKey: [...markingKey(ws), 'orders', { offset }],
    queryFn: () => api.marking.orders.$get({ query: { limit: String(PAGE_SIZE), offset: String(offset) } }).then(bodyOf).then(r => r.json() as Promise<{ items: MarkingOrder[]; total: number }>),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: markingKey(ws) });
  const submit = useMutation({
    mutationFn: ({ id, body, signature }: { id: string; body: string; signature: string }) =>
      call(ws, 'POST', `/marking/orders/${id}/submit`, { body, signature }),
    onSuccess: async () => { setSending(null); await refresh(); toast(t('marking.orderSent')); },
  });
  const poll = useMutation({
    mutationFn: (id: string) => api.marking.orders[':id'].poll.$post({ param: { id } }).then(bodyOf).then(r => r.json() as Promise<{ status: string; receivedCount: number; inserted: number }>),
    onSuccess: async result => {
      await refresh();
      toast(t('marking.pollResult', { count: fmtNumber(result.receivedCount) }));
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api.marking.orders[':id'].cancel.$post({ param: { id } }).then(bodyOf).then(r => r.json()),
    onSuccess: async () => { await refresh(); toast(t('marking.orderCancelled')); },
  });
  const print = useMutation({
    mutationFn: async ({ orderId, format, templateId, startCell }: { orderId: string; format?: MarkingLabelFormat; templateId?: string; startCell?: number }) => {
      const res = await bodyOf(await api.marking.codes.print.$post({
        json: {
          orderId,
          format: format ?? '58x40',
          ...(templateId ? { templateId } : {}),
          ...(startCell ? { startCell } : {}),
        },
      }));
      return {
        html: await res.text(),
        count: Number(res.headers.get('X-Marking-Count') ?? 0),
        // заказ больше одного листа: следующее нажатие напечатает оставшиеся коды
        truncated: res.headers.get('X-Marking-Truncated') === '1',
      };
    },
    onSuccess: async ({ html, count, truncated }) => {
      setPrintPreview({ html: withPrintCsp(html), count, truncated });
      await refresh();
      toast(t(truncated ? 'marking.printPartial' : 'marking.printDone', { count: fmtNumber(count) }));
    },
    onError: e => { toast.error(errorMessage(e)); },
  });
  const exportCodes = useMutation({
    mutationFn: async ({ orderId, format }: { orderId: string; format: MarkingExportFormat }) => {
      const res = await bodyOf(await api.marking.codes.export.$post({ json: { orderId, format } }));
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? `marking-codes.${format}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },
    onSuccess: async () => { await refresh(); toast(t('marking.exportDone')); },
    onError: e => toast.error(errorMessage(e)),
  });

  const columns: Column<MarkingOrder>[] = [
    { id: 'createdAt', header: t('marking.orderCreated'), width: 170, value: row => row.createdAt, cell: row => fmtDateTime(row.createdAt) },
    {
      id: 'product', header: t('marking.orderProduct'), width: 320, grow: true, value: row => row.productName,
      cell: row => {
        const editable = EDITABLE.includes(row.status);
        const inFlight = IN_FLIGHT.includes(row.status);
        const printable = row.receivedCount > 0;
        return (
          <div className="flex items-center gap-2 min-w-0">
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" variant="ghost" aria-label={t('marking.orderActions')}><MoreHorizontal size={14} /></Button>
              </MenuTrigger>
              <MenuContent align="start">
                {isAdmin && editable && <MenuItem icon={<Send size={13} />} onSelect={() => setSending(row)}>{t('marking.send')}</MenuItem>}
                {isAdmin && inFlight && <MenuItem icon={<RefreshCw size={13} />} onSelect={() => poll.mutate(row.id)}>{t('marking.poll')}</MenuItem>}
                {isAdmin && editable && <MenuItem danger icon={<XCircle size={13} />} onSelect={() => cancel.mutate(row.id)}>{t('marking.cancelOrder')}</MenuItem>}
                <MenuSeparator />
                {MARKING_LABEL_FORMATS.map(format => (
                  <MenuItem key={format} disabled={!printable} icon={<Printer size={13} />} onSelect={() => print.mutate({ orderId: row.id, format })}>
                    {t(`marking.printFormat.${format}` as 'marking.printFormat.a4')}
                  </MenuItem>
                ))}
                {(templates.data ?? []).map(tpl => (
                  <MenuItem key={tpl.id} disabled={!printable} icon={<Printer size={13} />} onSelect={() => print.mutate({ orderId: row.id, templateId: tpl.id })}>
                    {tpl.name} ({tpl.config.widthMm}×{tpl.config.heightMm})
                  </MenuItem>
                ))}
                <MenuItem disabled={!printable} icon={<Sliders size={13} />} onSelect={() => setPrintDialogOrder(row)}>
                  {t('labels.printByTemplate')}
                </MenuItem>
                <MenuSeparator />
                <MenuItem disabled={!printable} icon={<Download size={13} />} onSelect={() => exportCodes.mutate({ orderId: row.id, format: 'csv' })}>{t('marking.exportCsv')}</MenuItem>
                <MenuItem disabled={!printable} icon={<Download size={13} />} onSelect={() => exportCodes.mutate({ orderId: row.id, format: 'txt' })}>{t('marking.exportTxt')}</MenuItem>
              </MenuContent>
            </Menu>
            <span className="truncate"><b>{row.productName}</b> <span className="muted">{row.productSku}</span></span>
          </div>
        );
      },
    },
    { id: 'quantity', header: t('marking.quantity'), width: 110, align: 'right', value: row => row.quantity, cell: row => fmtNumber(row.quantity) },
    {
      id: 'received', header: t('marking.received'), width: 110, align: 'right', value: row => row.receivedCount,
      cell: row => `${fmtNumber(row.receivedCount)} / ${fmtNumber(row.quantity)}`,
    },
    { id: 'status', header: t('common.status'), width: 150, value: row => row.status, cell: row => <OrderStatusBadge status={row.status as MarkingOrderStatus} /> },
    {
      id: 'basis', header: t('marking.productionOrder'), width: 170, value: row => row.productionOrderNumber,
      cell: row => row.productionOrderNumber ?? '—',
    },
  ];
  const table = useDataTable(columns);
  const error = orders.error ?? submit.error ?? poll.error ?? cancel.error;

  return (
    <div className="pbody grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="muted">{t('marking.ordersLead')}</p>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => setEditorOpen(true)}><Sliders size={14} />{t('labels.openEditor')}</Button>
          {isAdmin && <Button variant="primary" onClick={() => setCreating(true)}><Send size={14} />{t('marking.newOrder')}</Button>}
        </div>
      </div>
      {error && <Alert tone="danger">{orderErrorMessage(error)}</Alert>}
      {orders.isPending ? <Skeleton w="100%" h={120} /> : (
        <DataTable columns={columns} rows={orders.data?.items ?? []} table={table} getId={row => row.id} showTotals={false}
          aria-label={t('marking.tabs.orders')} empty={<EmptyState icon={<Send size={20} />} title={t('marking.noOrders')} />}
          footer={((orders.data?.total ?? 0) > PAGE_SIZE) && <div className="flex items-center gap-3">
            <Button size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>{t('marking.previous')}</Button>
            <span>{fmtNumber(orders.data?.total ?? 0)}</span>
            <Button size="sm" disabled={offset + PAGE_SIZE >= (orders.data?.total ?? 0)} onClick={() => setOffset(offset + PAGE_SIZE)}>{t('marking.next')}</Button>
          </div>} />
      )}
      {creating && <NewOrderDialog ws={ws} onClose={() => setCreating(false)} onCreated={async order => {
        setCreating(false);
        await refresh();
        // сразу предлагаем отправить созданный заказ: количество кодов уже посчитано сервером
        setSending(order);
      }} />}
      {sending && (
        <MarkingOrderSendDialog
          ws={ws}
          order={sending}
          busy={submit.isPending}
          submitError={submit.error}
          onClose={() => { submit.reset(); setSending(null); }}
          onConfirm={({ body, signature }) => submit.mutate({ id: sending.id, body, signature })}
        />
      )}
      {editorOpen && <LabelEditorDialog kind="marking" onClose={() => setEditorOpen(false)} />}
      {printDialogOrder && (
        <MarkingPrintTemplateDialog
          order={printDialogOrder}
          templates={templates.data ?? []}
          onClose={() => setPrintDialogOrder(null)}
          onOpenEditor={() => { setPrintDialogOrder(null); setEditorOpen(true); }}
          onPrint={opts => { setPrintDialogOrder(null); print.mutate({ orderId: printDialogOrder.id, ...opts }); }}
        />
      )}
      {printPreview && (
        <MarkingPrintPreviewDialog
          html={printPreview.html}
          count={printPreview.count}
          onClose={() => setPrintPreview(null)}
        />
      )}
    </div>
  );
}

function MarkingPrintTemplateDialog({ order, templates, onClose, onOpenEditor, onPrint }: {
  order: MarkingOrder;
  templates: LabelTemplate[];
  onClose: () => void;
  onOpenEditor: () => void;
  onPrint: (opts: { format?: MarkingLabelFormat; templateId?: string; startCell?: number }) => void;
}) {
  const t = useT();
  const defTpl = templates.find(x => x.isDefault) ?? templates[0];
  const [choice, setChoice] = React.useState<string>(defTpl ? `tpl:${defTpl.id}` : 'fmt:58x40');
  const [startCell, setStartCell] = React.useState(1);
  const activeTpl = choice.startsWith('tpl:') ? templates.find(x => x.id === choice.slice(4)) : null;
  const isA4 = activeTpl ? activeTpl.config.paper === 'a4' : choice === 'fmt:a4';

  const submit = () => {
    if (activeTpl) onPrint({ templateId: activeTpl.id, startCell: isA4 ? startCell : 1 });
    else onPrint({ format: choice.slice(4) as MarkingLabelFormat });
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent title={t('labels.printByTemplate')} description={order.productName} footer={<>
        <Button variant="ghost" onClick={onOpenEditor}><Sliders size={13} /> {t('labels.openEditor')}</Button>
        <Button onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" onClick={submit}><Printer size={13} /> {t('catalog.labels.print')}</Button>
      </>}>
        <div className="grid gap-3">
          <Field label={t('labels.templateLabel')}>
            {ids => (
              <select
                id={ids.id}
                value={choice}
                onChange={e => setChoice(e.target.value)}
                style={{ width: '100%', height: 34, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'var(--bg, #fff)' }}
              >
                {templates.length > 0 && (
                  <optgroup label={t('labels.templates')}>
                    {templates.map(tpl => (
                      <option key={tpl.id} value={`tpl:${tpl.id}`}>
                        {tpl.name} ({tpl.config.widthMm}×{tpl.config.heightMm} {tpl.config.paper === 'a4' ? 'A4' : 'мм'})
                      </option>
                    ))}
                  </optgroup>
                )}
                <optgroup label={t('labels.builtinFormat')}>
                  {MARKING_LABEL_FORMATS.map(fmt => (
                    <option key={fmt} value={`fmt:${fmt}`}>{t(`marking.printFormat.${fmt}` as 'marking.printFormat.a4')}</option>
                  ))}
                </optgroup>
              </select>
            )}
          </Field>
          {isA4 && activeTpl && (
            <Field label={t('labels.startCell')}>
              {ids => (
                <Input id={ids.id} type="number" min={1} max={(activeTpl.config.cols ?? 3) * (activeTpl.config.rows ?? 8)}
                  value={startCell} onChange={e => setStartCell(Math.max(1, Math.floor(Number(e.target.value) || 1)))} />
              )}
            </Field>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Создание заказа: организация → маркируемый товар → количество (или выпуск по заказу на производство плюс запас) */
function NewOrderDialog({ ws, onClose, onCreated }: { ws: string; onClose: () => void; onCreated: (order: MarkingOrder) => void }) {
  const t = useT();
  const api = apiFor(ws);
  const [organizationId, setOrganizationId] = React.useState('');
  const [productId, setProductId] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [productionOrderId, setProductionOrderId] = React.useState('');
  const [quantity, setQuantity] = React.useState('100');
  const settings = useQuery({
    queryKey: [...markingKey(ws), 'settings'],
    queryFn: () => api.marking.settings.$get().then(bodyOf).then(r => r.json() as Promise<MarkingSettings[]>),
  });
  const orgs = (settings.data ?? []).filter(row => row.enabledGroups.length > 0);
  const org = orgs.find(row => row.organizationId === organizationId) ?? orgs[0];
  // товары показываем только включённых в организации групп: остальные всё равно отклонит сервер
  const groups = org?.enabledGroups ?? [];
  const products = useQuery({
    queryKey: [...markingKey(ws), 'order-products', org?.organizationId, groups.join(','), search],
    enabled: !!org && groups.length > 0,
    queryFn: () => call<{ items: { id: string; name: string; sku: string; markingGroup: string | null }[] }>(ws, 'GET',
      `/products?markingEnabled=true&limit=50&q=${encodeURIComponent(search)}${groups.length === 1 ? `&markingGroup=${groups[0]}` : ''}`),
    select: data => data.items.filter(item => item.markingGroup && groups.includes(item.markingGroup as never)),
  });
  const orders = useQuery({
    queryKey: [...markingKey(ws), 'production-orders', org?.organizationId],
    enabled: !!org,
    queryFn: () => call<{ items: { id: string; number: string; date: string; organizationId: string }[] }>(ws, 'GET', '/production-orders?limit=100'),
    select: data => data.items.filter(row => row.organizationId === org?.organizationId),
  });
  // количество кодов по заказу на производство считает сервер (выпуск плюс запас): одинаковое правило с созданием
  const basis = useQuery({
    queryKey: [...markingKey(ws), 'basis', org?.organizationId, productId, productionOrderId],
    enabled: !!org && !!productId && !!productionOrderId,
    queryFn: () => call<MarkingOrderBasis>(ws, 'GET',
      `/marking/orders/basis?organizationId=${org!.organizationId}&productId=${productId}&productionOrderId=${productionOrderId}`),
  });
  const create = useMutation({
    mutationFn: () => api.marking.orders.$post({ json: {
      organizationId: org!.organizationId,
      productId,
      productionOrderId: productionOrderId || null,
      quantity: productionOrderId ? undefined : Number(quantity),
    } }).then(bodyOf).then(r => r.json() as Promise<MarkingOrder>),
    onSuccess: order => onCreated(order),
  });
  const value = productionOrderId ? basis.data?.quantity : Number(quantity);
  const valid = !!org && !!productId && !!value && Number.isInteger(value) && value > 0 && !create.isPending;
  const err = create.error ?? basis.error;

  React.useEffect(() => { setProductId(''); setProductionOrderId(''); }, [org?.organizationId]);
  React.useEffect(() => { setProductionOrderId(''); }, [productId]);

  return (
    <Dialog open onOpenChange={open => { if (!open && !create.isPending) onClose(); }}>
      <DialogContent title={t('marking.createTitle')} description={t('marking.createLead')} size="lg" footer={<>
        <Button disabled={create.isPending} onClick={onClose}>{t('common.cancel')}</Button>
        <Button variant="primary" loading={create.isPending} disabled={!valid} onClick={() => create.mutate()}>{t('marking.createOrder')}</Button>
      </>}>
        {orgs.length === 0 ? <Alert tone="info">{t('marking.orderNoGroups')}</Alert> : <>
          <Field label={t('marking.organization')}>
            {({ id }) => <Select id={id} value={org!.organizationId} onValueChange={setOrganizationId} disabled={create.isPending}
              options={orgs.map(row => ({ value: row.organizationId, label: `${row.organizationName} · ${row.inn}` }))} />}
          </Field>
          <Field label={t('marking.productSearch')}>
            {p => <Input {...p} value={search} maxLength={200} placeholder={t('marking.productSearch')} disabled={create.isPending}
              onChange={e => setSearch(e.target.value)} />}
          </Field>
          <Field label={t('marking.orderProduct')}>
            {({ id }) => (products.isPending ? <Skeleton w="100%" h={32} /> : <Select id={id} value={productId} onValueChange={setProductId}
              disabled={create.isPending || (products.data ?? []).length === 0}
              options={[{ value: '', label: t('marking.pickProduct') },
                ...(products.data ?? []).map(row => ({ value: row.id, label: `${row.name} · ${row.sku}` }))]} />)}
          </Field>
          <Field label={t('marking.productionOrder')} hint={t('marking.basisHint')}>
            {({ id }) => <Select id={id} value={productionOrderId} onValueChange={setProductionOrderId}
              disabled={create.isPending || !productId || (orders.data ?? []).length === 0}
              options={[{ value: '', label: t('marking.noBasisOrder') },
                ...(orders.data ?? []).map(row => ({ value: row.id, label: `${row.number} · ${row.date}` }))]} />}
          </Field>
          {productionOrderId ? (
            basis.isPending ? <Skeleton w="100%" h={32} /> : <Alert tone="info">
              {t('marking.basisQuantity', { count: fmtNumber(basis.data?.quantity ?? 0), base: fmtNumber(basis.data?.baseQty ?? 0), pct: fmtNumber(basis.data?.reservePct ?? 0) })}
            </Alert>
          ) : (
            <Field label={t('marking.quantity')} hint={t('marking.quantityHint', { pct: fmtNumber(org?.orderReservePct ?? 0) })}>
              {p => <Input {...p} type="number" min={1} max={1_000_000} step={1} value={quantity} disabled={create.isPending}
                onChange={e => setQuantity(e.target.value)} />}
            </Field>
          )}
          {value ? <Alert tone="warn">{t('marking.paidWarning', { count: fmtNumber(value) })}</Alert> : null}
          {err && <Alert tone="danger">{errorMessage(err)}</Alert>}
        </>}
      </DialogContent>
    </Dialog>
  );
}
