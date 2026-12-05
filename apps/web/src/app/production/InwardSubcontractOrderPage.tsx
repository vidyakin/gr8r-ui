/* Карточка заказа давальца (задача 1386): строки сырья и выпуска, партии и серийные номера, резерв,
   приёмка, списание в производство, возврат неиспользованного сырья и брака, журнал движений. */
import * as React from 'react';
import { useNavigate, useParams } from 'react-router';
import { ArrowLeft, CircleAlert, PackageCheck, PackageMinus, Play, Plus, RotateCcw, SquareCheck, Trash2, X } from 'lucide-react';
import { Badge, Button, Dialog, DialogClose, DialogContent, EmptyState, Field, Input, Segmented, Skeleton, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { NumberField } from '@/components/erp/number-field';
import { useT } from '@/i18n';
import { fmtDate, parse } from '../lib/dates';
import { errorMessage } from '../data/api';
import { useCanWrite } from '../meta/custom-fields';
import { INWARD_STATUS_TONE, useInwardApi, useInwardOrder, type InwardMovement, type InwardOrderDetail, type InwardOrderLine } from './inward-data';

const qtyText = (v: string) => (v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v) || '0';
const num = (v: string) => Number(v);

export function InwardSubcontractOrderPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const t = useT();
  const canWrite = useCanWrite();
  const q = useInwardOrder(id);
  const [dialog, setDialog] = React.useState<'receipt' | 'consume' | 'return' | null>(null);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const api = useInwardApi();
  const order = q.data;

  const run = async (path: string, body: unknown, okKey: string) => {
    setBusy(true);
    try {
      await api('POST', `/inward-subcontract/orders/${id}${path}`, body);
      toast(t(okKey as never));
      setDialog(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (q.isPending) {
    return (
      <div className="page">
        <Skeleton w="100%" h={200} />
      </div>
    );
  }
  if (q.isError || !order) {
    return (
      <div className="page">
        <EmptyState icon={<CircleAlert size={20} />} error title={t('docs.inward.loadError')} action={<Button size="sm" onClick={() => q.refetch()}>{t('common.retry')}</Button>}>
          {(q.error as Error)?.message}
        </EmptyState>
      </div>
    );
  }

  const materials = order.lines.filter(l => l.kind === 'material');
  const outputs = order.lines.filter(l => l.kind === 'product');
  const can = (statuses: string[]) => canWrite && statuses.includes(order.status);
  const reserved = materials.some(l => num(l.reserved) > 0);

  return (
    <div className="page">
      <div className="ph">
        <div>
          <button type="button" className="link-back" onClick={() => navigate('/production/inward-subcontract')}>
            <ArrowLeft size={14} /> {t('docs.inward.back')}
          </button>
          <h1>
            {t('docs.inward.orderTitle', { number: order.number })}{' '}
            <Badge tone={INWARD_STATUS_TONE[order.status]}>{t(`docs.inward.status.${order.status}` as never)}</Badge>
          </h1>
          <p>{t('docs.inward.orderLead', { company: order.companyName })}</p>
        </div>
        <div className="acts">
          {can(['draft']) && (
            <Button disabled={busy} onClick={() => void run('/status', { status: 'confirmed' }, 'docs.inward.confirmed')}>
              <SquareCheck size={14} /> {t('docs.inward.confirm')}
            </Button>
          )}
          {can(['confirmed']) && (
            <Button disabled={busy} onClick={() => void run('/status', { status: 'in_progress' }, 'docs.inward.started')}>
              <Play size={14} /> {t('docs.inward.start')}
            </Button>
          )}
          {can(['confirmed', 'in_progress']) && (
            <>
              <Button disabled={busy || !materials.some(l => num(l.available) > 0)} onClick={() => void run('/reserve', {}, 'docs.inward.reserved')}>
                <PackageCheck size={14} /> {t('docs.inward.reserve')}
              </Button>
              <Button variant="ghost" disabled={busy || !reserved} onClick={() => void run('/release-reserve', {}, 'docs.inward.released')}>
                <PackageMinus size={14} /> {t('docs.inward.release')}
              </Button>
            </>
          )}
          {can(['confirmed', 'in_progress']) && (
            <Button disabled={busy} onClick={() => setDialog('receipt')}>
              <Plus size={14} /> {t('docs.inward.receive')}
            </Button>
          )}
          {can(['in_progress']) && (
            <>
              <Button disabled={busy || !materials.some(l => num(l.onHand) > 0)} onClick={() => setDialog('consume')}>
                <SquareCheck size={14} /> {t('docs.inward.consume')}
              </Button>
              <Button variant="ghost" disabled={busy || !materials.some(l => num(l.onHand) > 0)} onClick={() => setDialog('return')}>
                <RotateCcw size={14} /> {t('docs.inward.return')}
              </Button>
            </>
          )}
          {can(['in_progress']) && (
            <Button disabled={busy || reserved} onClick={() => void run('/status', { status: 'completed' }, 'docs.inward.completed')}>
              <SquareCheck size={14} /> {t('docs.inward.complete')}
            </Button>
          )}
          {can(['draft', 'confirmed', 'in_progress']) && (
            <Button variant="ghost" disabled={busy} onClick={() => void run('/status', { status: 'cancelled' }, 'docs.inward.cancelled')}>
              <X size={14} /> {t('docs.inward.cancel')}
            </Button>
          )}
          {can(['draft']) && (
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmDelete(true)} aria-label={t('docs.inward.delete')}>
              <Trash2 size={14} />
            </Button>
          )}
        </div>
      </div>

      <div className="panel" style={{ padding: 14 }}>
        <div className="grid2">
          <Info label={t('docs.inward.col.company')} value={order.companyName} />
          <Info label={t('docs.inward.col.contract')} value={order.contractNumber ?? '—'} />
          <Info label={t('docs.inward.col.warehouse')} value={order.warehouseName} />
          <Info label={t('docs.inward.col.date')} value={fmtDate(parse(order.date))} />
          <Info label={t('docs.inward.col.planned')} value={order.plannedFrom || order.plannedTo ? `${order.plannedFrom ? fmtDate(parse(order.plannedFrom)) : '—'} — ${order.plannedTo ? fmtDate(parse(order.plannedTo)) : '—'}` : '—'} />
          <Info label={t('docs.inward.comment')} value={order.comment || '—'} />
        </div>
      </div>

      <h2>{t('docs.inward.materials')}</h2>
      {materials.length ? <LinesTable lines={materials} /> : <EmptyState icon={<CircleAlert size={20} />} title={t('docs.inward.noMaterials')}>{t('docs.inward.noMaterialsHint')}</EmptyState>}

      <LotsPanel order={order} canReserve={can(['confirmed', 'in_progress'])} onReserve={async (line, batchId, serialId, qty) => {
        try {
          await api('POST', `/inward-subcontract/orders/${id}/reserve`, { portions: [{ lineId: line.id, qty, batchId, serialId }] });
          toast(t('docs.inward.reserved'));
        } catch (e) {
          toast.error(errorMessage(e));
        }
      }} />

      <h2>{t('docs.inward.outputs')}</h2>
      {outputs.length ? <LinesTable lines={outputs} /> : <p className="muted">{t('docs.inward.noOutputs')}</p>}

      <h2>{t('docs.inward.movements')}</h2>
      <MovementsTable rows={order.movements} />

      {dialog === 'receipt' && <ReceiptDialog order={order} onClose={() => setDialog(null)} onSubmit={(lines, date, comment) => void run('/receipts', { lines, date, comment }, 'docs.inward.received')} busy={busy} />}
      {dialog === 'consume' && (
        <StockDialog
          mode="consume"
          order={order}
          onClose={() => setDialog(null)}
          onSubmit={(lines, _reason, date, comment) => void run('/consume', { lines, date, comment }, 'docs.inward.consumed')}
          busy={busy}
        />
      )}
      {dialog === 'return' && (
        <StockDialog
          mode="return"
          order={order}
          onClose={() => setDialog(null)}
          onSubmit={(lines, reason, date, comment) => void run('/returns', { lines, reason, date, comment }, 'docs.inward.returned')}
          busy={busy}
        />
      )}
      {confirmDelete && (
        <Dialog open onOpenChange={o => !o && setConfirmDelete(false)}>
          <DialogContent
            size="sm"
            title={t('docs.inward.delete')}
            description={t('docs.inward.deleteHint')}
            footer={
              <>
                <span className="sp" />
                <DialogClose asChild>
                  <Button variant="ghost">{t('common.cancel')}</Button>
                </DialogClose>
                <Button
                  variant="danger"
                  onClick={async () => {
                    try {
                      await api('DELETE', `/inward-subcontract/orders/${id}`);
                      toast(t('docs.inward.deleted'));
                      navigate('/production/inward-subcontract');
                    } catch (e) {
                      toast.error(errorMessage(e));
                    }
                  }}
                >
                  {t('common.delete')}
                </Button>
              </>
            }
          />
        </Dialog>
      )}
    </div>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="faint" style={{ fontSize: 12 }}>{label}</div>
      <div style={{ fontWeight: 450 }}>{value}</div>
    </div>
  );
}

function LinesTable({ lines }: { lines: InwardOrderLine[] }) {
  const t = useT();
  return (
    <div className="table-wrap panel" style={{ padding: 0 }}>
      <table className="tbl">
        <thead>
          <tr>
            <th>{t('docs.inward.product')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.planned')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.received')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.reserved')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.consumed')}</th>
            <th style={{ width: 120, textAlign: 'right' }}>{t('docs.inward.col.returned')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.onHand')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.available')}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map(l => (
            <tr key={l.id}>
              <td>
                <div className="row" style={{ gap: 6, minWidth: 0 }}>
                  <span className="trunc" style={{ fontWeight: 450 }}>{l.name}</span>
                  {l.sku && <span className="mono faint">{l.sku}</span>}
                  {l.trackBatches && <Badge tone="gray">{t('docs.inward.batchTracked')}</Badge>}
                  {l.trackSerials && <Badge tone="gray">{t('docs.inward.serialTracked')}</Badge>}
                </div>
              </td>
              <td className="num" style={{ textAlign: 'right' }}>{qtyText(l.qty)}</td>
              <td className="num" style={{ textAlign: 'right' }}>{qtyText(l.received)}</td>
              <td className="num" style={{ textAlign: 'right' }}>{qtyText(l.reserved)}</td>
              <td className="num muted" style={{ textAlign: 'right' }}>{qtyText(l.consumed)}</td>
              <td className="num muted" style={{ textAlign: 'right' }}>{qtyText(String(Number(l.returnedUnused) + Number(l.returnedDefect)))}</td>
              <td className="num" style={{ textAlign: 'right' }}>{qtyText(l.onHand)}</td>
              <td className="num" style={{ textAlign: 'right', fontWeight: 500 }}>{qtyText(l.available)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LotsPanel({
  order,
  canReserve,
  onReserve,
}: {
  order: InwardOrderDetail;
  canReserve: boolean;
  onReserve: (line: InwardOrderLine, batchId: string | null, serialId: string | null, qty: string) => Promise<void>;
}) {
  const t = useT();
  const withLots = order.lines.filter(l => l.kind === 'material' && (l.batches.length || l.serials.length));
  if (!withLots.length) return null;
  return (
    <>
      <h2>{t('docs.inward.lots')}</h2>
      <div className="panel" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('docs.inward.product')}</th>
                <th>{t('docs.inward.lot')}</th>
                <th style={{ width: 120 }}>{t('docs.inward.expires')}</th>
                <th style={{ width: 100, textAlign: 'right' }}>{t('docs.inward.col.onHand')}</th>
                <th style={{ width: 100, textAlign: 'right' }}>{t('docs.inward.col.reserved')}</th>
                <th style={{ width: 100, textAlign: 'right' }}>{t('docs.inward.col.available')}</th>
                <th style={{ width: 120 }} />
              </tr>
            </thead>
            <tbody>
              {withLots.flatMap(line => [
                ...line.batches.map(b => (
                  <tr key={`b:${b.batchId}`}>
                    <td className="trunc">{line.name}</td>
                    <td><span className="mono">{b.number}</span></td>
                    <td className="num muted">{b.expiresAt ? fmtDate(parse(b.expiresAt)) : '—'}</td>
                    <td className="num" style={{ textAlign: 'right' }}>{qtyText(b.onHand)}</td>
                    <td className="num" style={{ textAlign: 'right' }}>{qtyText(b.reserved)}</td>
                    <td className="num" style={{ textAlign: 'right' }}>{qtyText(b.available)}</td>
                    <td>
                      {canReserve && num(b.available) > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => void onReserve(line, b.batchId, null, b.available)}>
                          {t('docs.inward.reserveLot')}
                        </Button>
                      )}
                    </td>
                  </tr>
                )),
                ...line.serials.map(s => (
                  <tr key={`s:${s.serialId}`}>
                    <td className="trunc">{line.name}</td>
                    <td>
                      <span className="mono">{s.serial}</span>
                      {s.batchNumber && <span className="faint"> · {s.batchNumber}</span>}
                    </td>
                    <td className="faint">—</td>
                    <td className="num" style={{ textAlign: 'right' }}>{qtyText(s.onHand)}</td>
                    <td className="num" style={{ textAlign: 'right' }}>{qtyText(s.reserved)}</td>
                    <td className="num" style={{ textAlign: 'right' }}>{qtyText(s.available)}</td>
                    <td>
                      {canReserve && num(s.available) > 0 && (
                        <Button size="sm" variant="ghost" onClick={() => void onReserve(line, null, s.serialId, s.available)}>
                          {t('docs.inward.reserveLot')}
                        </Button>
                      )}
                    </td>
                  </tr>
                )),
              ])}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function MovementsTable({ rows }: { rows: InwardMovement[] }) {
  const t = useT();
  return (
    <div className="table-wrap panel" style={{ padding: 0 }}>
      <table className="tbl">
        <thead>
          <tr>
            <th style={{ width: 112 }}>{t('docs.inward.col.date')}</th>
            <th style={{ width: 160 }}>{t('docs.inward.moveKindTitle')}</th>
            <th>{t('docs.inward.lot')}</th>
            <th style={{ width: 110, textAlign: 'right' }}>{t('docs.inward.col.qty')}</th>
            <th>{t('docs.inward.col.reason')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map(m => (
              <tr key={m.id}>
                <td className="num muted">{fmtDate(parse(m.movedAt))}</td>
                <td>
                  <Badge tone={m.moveKind === 'receipt' ? 'green' : m.moveKind === 'consume' ? 'amber' : m.moveKind.startsWith('return') ? 'red' : 'gray'}>
                    {t(`docs.inward.moveKind.${m.moveKind}` as never)}
                  </Badge>
                </td>
                <td className="trunc">
                  {m.batchNumber ?? m.serial ?? '—'}
                  {m.serial && m.batchNumber && <span className="faint"> · {m.serial}</span>}
                </td>
                <td className="num" style={{ textAlign: 'right' }}>{qtyText(m.qty)}</td>
                <td className="trunc muted">{m.reason || '—'}</td>
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={5} className="faint" style={{ padding: 16 }}>{t('docs.inward.noMovements')}</td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

interface ReceiptRow {
  qty: number;
  batch: string;
  expiresAt: string;
  serials: string;
}

function ReceiptDialog({
  order,
  onClose,
  onSubmit,
  busy,
}: {
  order: InwardOrderDetail;
  onClose: () => void;
  onSubmit: (lines: unknown[], date: string, comment: string) => void;
  busy: boolean;
}) {
  const t = useT();
  const materials = order.lines.filter(l => l.kind === 'material');
  const [rows, setRows] = React.useState<Record<string, ReceiptRow>>(() =>
    Object.fromEntries(
      materials.map(l => [l.id, { qty: Math.max(0, num(l.qty) - num(l.received)), batch: '', expiresAt: '', serials: '' }]),
    ),
  );
  const patch = (id: string, v: Partial<ReceiptRow>) => setRows(r => ({ ...r, [id]: { ...r[id]!, ...v } }));
  const [date, setDate] = React.useState(new Date().toISOString().slice(0, 10));
  const [comment, setComment] = React.useState('');
  const submit = () => {
    const lines = materials
      .filter(l => (rows[l.id]?.qty ?? 0) > 0)
      .map(l => {
        const r = rows[l.id]!;
        return {
          lineId: l.id,
          qty: String(r.qty),
          batchNumber: r.batch.trim() || null,
          expiresAt: r.expiresAt || null,
          serials: r.serials
            .split(/[,\n;]+/)
            .map(s => s.trim())
            .filter(Boolean),
        };
      });
    if (!lines.length) return void toast.error(t('docs.inward.noLinesToSubmit'));
    onSubmit(lines, date, comment);
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        size="lg"
        title={t('docs.inward.receive')}
        description={t('docs.inward.receiveHint')}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="ghost">{t('common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" disabled={busy} onClick={submit}>
              {t('docs.inward.receive')}
            </Button>
          </>
        }
      >
        <div className="grid2">
          <Field label={t('docs.inward.col.date')}>
            {p => <DateInput {...p} value={date} onChange={setDate} required />}
          </Field>
          <Field label={t('docs.inward.comment')}>
            {p => <Input {...p} value={comment} onChange={e => setComment(e.target.value)} />}
          </Field>
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('docs.inward.product')}</th>
                <th style={{ width: 120 }}>{t('docs.inward.col.qty')}</th>
                <th style={{ width: 160 }}>{t('docs.inward.batch')}</th>
                <th style={{ width: 150 }}>{t('docs.inward.expires')}</th>
                <th style={{ width: 220 }}>{t('docs.inward.serials')}</th>
              </tr>
            </thead>
            <tbody>
              {materials.map(l => (
                <tr key={l.id}>
                  <td>
                    <span className="trunc">{l.name}</span>
                    <div className="faint" style={{ fontSize: 11 }}>{t('docs.inward.plannedLeft', { qty: qtyText(String(Math.max(0, num(l.qty) - num(l.received)))) })}</div>
                  </td>
                  <td>
                    <NumberField decimal min={0} step={0.001} value={rows[l.id]?.qty ?? 0} onChange={v => patch(l.id, { qty: v })} aria-label={t('docs.inward.col.qty')} />
                  </td>
                  <td>
                    <Input size="sm" value={rows[l.id]?.batch ?? ''} onChange={e => patch(l.id, { batch: e.target.value })} placeholder={l.trackBatches ? t('docs.inward.batchRequired') : '—'} />
                  </td>
                  <td>
                    <DateInput value={rows[l.id]?.expiresAt ?? ''} onChange={v => patch(l.id, { expiresAt: v })} aria-label={t('docs.inward.expires')} size="sm" />
                  </td>
                  <td>
                    <Input size="sm" value={rows[l.id]?.serials ?? ''} onChange={e => patch(l.id, { serials: e.target.value })} placeholder={l.trackSerials ? t('docs.inward.serialsHint') : '—'} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function StockDialog({
  mode,
  order,
  onClose,
  onSubmit,
  busy,
}: {
  mode: 'consume' | 'return';
  order: InwardOrderDetail;
  onClose: () => void;
  onSubmit: (lines: unknown[], reason?: 'unused' | 'defect', date?: string, comment?: string) => void;
  busy: boolean;
}) {
  const t = useT();
  const materials = order.lines.filter(l => l.kind === 'material');
  const [rows, setRows] = React.useState<Record<string, number>>(() => Object.fromEntries(materials.map(l => [l.id, num(l.onHand)])));
  const [reason, setReason] = React.useState<'unused' | 'defect'>('unused');
  const [date, setDate] = React.useState(new Date().toISOString().slice(0, 10));
  const [comment, setComment] = React.useState('');
  const submit = () => {
    const lines = materials.filter(l => (rows[l.id] ?? 0) > 0).map(l => ({ lineId: l.id, qty: String(rows[l.id]) }));
    if (!lines.length) return void toast.error(t('docs.inward.noLinesToSubmit'));
    onSubmit(lines, mode === 'return' ? reason : undefined, date, comment);
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        size="lg"
        title={mode === 'consume' ? t('docs.inward.consume') : t('docs.inward.return')}
        description={mode === 'consume' ? t('docs.inward.consumeHint') : t('docs.inward.returnHint')}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="ghost">{t('common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" disabled={busy} onClick={submit}>
              {mode === 'consume' ? t('docs.inward.consume') : t('docs.inward.return')}
            </Button>
          </>
        }
      >
        <div className="grid2">
          <Field label={t('docs.inward.col.date')}>
            {p => <DateInput {...p} value={date} onChange={setDate} required />}
          </Field>
          {mode === 'return' ? (
            <Field label={t('docs.inward.returnReason')}>
              {() => (
                <Segmented
                  value={reason}
                  onValueChange={v => setReason(v)}
                  items={[
                    { value: 'unused', label: t('docs.inward.reason.unused') },
                    { value: 'defect', label: t('docs.inward.reason.defect') },
                  ]}
                />
              )}
            </Field>
          ) : (
            <Field label={t('docs.inward.comment')}>
              {p => <Input {...p} value={comment} onChange={e => setComment(e.target.value)} />}
            </Field>
          )}
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>{t('docs.inward.product')}</th>
                <th style={{ width: 130, textAlign: 'right' }}>{t('docs.inward.col.onHand')}</th>
                <th style={{ width: 130 }}>{t('docs.inward.col.qty')}</th>
              </tr>
            </thead>
            <tbody>
              {materials.map(l => (
                <tr key={l.id}>
                  <td>
                    <span className="trunc">{l.name}</span>
                    <div className="faint" style={{ fontSize: 11 }}>{t('docs.inward.reservedOf', { qty: qtyText(l.reserved) })}</div>
                  </td>
                  <td className="num" style={{ textAlign: 'right' }}>{qtyText(l.onHand)}</td>
                  <td>
                    <NumberField decimal min={0} max={num(l.onHand)} step={0.001} value={rows[l.id] ?? 0} onChange={v => setRows(r => ({ ...r, [l.id]: v }))} aria-label={t('docs.inward.col.qty')} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </DialogContent>
    </Dialog>
  );
}
