/* Распределение затрат по отчёту переработчика (задача 1185): вкладка «Распределение затрат» экрана документов
   переработки и карточка документа.

   Сумма затрат (услуги переработчика, доставка, упаковка) делится по строкам выпуска отчёта — по количеству,
   стоимости строки, весу или вручную; проведение увеличивает себестоимость продукции, отмена проведения
   возвращает прежнюю. Предпросмотр распределения считается той же чистой функцией, что и на сервере
   (@erp/shared allocateLandedCost). */
import * as React from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { CircleAlert, FilePlus2 } from 'lucide-react';
import { allocateLandedCost, type LandedCostMethod } from '@erp/shared';
import { Badge, Button, ConfirmDialog, EmptyState, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { DocForm, DocHeader } from '@/components/erp/doc-form';
import { DateInput } from '@/components/erp/date-picker';
import { fmtAmount, fmtNumber, t } from '@/i18n';
import { useCanWrite } from '../meta/custom-fields';
import { STATUS_LABEL, useCostItems } from './data';
import { METHOD_LABEL } from './landed-costs-data';
import { useCostAllocation, useCostAllocationApi, useCostAllocationBases, useCostAllocations, type CostAllocationDetail, type CostAllocationJournalRow } from './cost-allocations-data';

const today = () => new Date().toISOString().slice(0, 10);
/** Начало периода выбора оснований: месяц назад — свежие отчёты, которые ещё правят */
const monthAgo = () => {
  const d = new Date();
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().slice(0, 10);
};
const METHODS: LandedCostMethod[] = ['by_qty', 'by_amount', 'by_weight', 'manual'];
const statusTone = (status: string) => (status === 'posted' ? 'green' : status === 'cancelled' ? 'neutral' : 'gray') as 'green' | 'neutral' | 'gray';
const reportLabel = (row: { processorReportNumber: string | null; processorReportDate: string | null }) => (row.processorReportNumber ? `${row.processorReportNumber} · ${row.processorReportDate ?? ''}`.trim() : (row.processorReportDate ?? '—'));

/* ---------------- вкладка «Распределение затрат» ---------------- */

export function CostAllocationsTab() {
  const canWrite = useCanWrite();
  const navigate = useNavigate();
  const api = useCostAllocationApi();
  const [q, setQ] = React.useState('');
  const [reportId, setReportId] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const list = useCostAllocations({ q: q || undefined });
  const bases = useCostAllocationBases({ from: monthAgo() }, canWrite);
  const rows = list.data?.items ?? [];

  const create = async () => {
    if (!reportId) return;
    setBusy(true);
    try {
      const created = await api.create({ date: today(), processorReportId: reportId, costItemId: null, method: 'by_qty', amount: '0', comment: '' });
      toast(t('docs.costAllocation.form.created'), { duration: 2000 });
      await navigate(`/processing-docs/allocations/${created.id}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const baseOptions = (bases.data?.items ?? []).map(b => ({ value: b.id, label: `${b.number ? `${b.number} · ` : ''}${b.date}${b.allocatedAmount ? ` · ${fmtAmount(b.allocatedAmount)}` : ''}` }));

  return (
    <>
      {canWrite && (
        <section className="panel" style={{ margin: '0 var(--gutter) 12px' }} aria-label={t('docs.costAllocation.new')}>
          <div className="row" style={{ gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label={t('docs.costAllocation.form.report')} hint={t('docs.costAllocation.form.reportHint')}>
              {p => <Select id={p.id} value={reportId} onValueChange={setReportId} options={[{ value: '', label: t('docs.costAllocation.none') }, ...baseOptions]} aria-label={t('docs.costAllocation.form.report')} />}
            </Field>
            <Button variant="primary" disabled={busy || !reportId} onClick={() => void create()}>
              <FilePlus2 size={14} />
              {t('docs.costAllocation.new')}
            </Button>
            {bases.isSuccess && !baseOptions.length && <span className="faint">{t('docs.costAllocation.form.noBases')}</span>}
          </div>
        </section>
      )}
      <div className="row" style={{ gap: 8, padding: '0 var(--gutter) 12px' }}>
        <Field label={t('docs.costAllocation.search')}>{p => <Input {...p} value={q} placeholder={t('docs.costAllocation.searchPlaceholder')} onChange={e => setQ(e.target.value)} />}</Field>
      </div>
      {list.isError ? (
        <EmptyState icon={<CircleAlert size={20} />} error title={t('docs.costAllocation.title')} action={<Button size="sm" onClick={() => list.refetch()}>{t('common.retry')}</Button>}>
          {(list.error as Error).message}
        </EmptyState>
      ) : list.isPending ? (
        <div style={{ padding: 16 }}>
          <Skeleton w="100%" h={36} />
        </div>
      ) : !rows.length ? (
        <EmptyState icon={<FilePlus2 size={20} />} title={t('docs.costAllocation.emptyTitle')}>
          {t('docs.costAllocation.emptyHint')}
        </EmptyState>
      ) : (
        <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px' }}>
          <table className="dtbl" aria-label={t('docs.costAllocation.journal')}>
            <thead>
              <tr>
                <th style={{ width: 150 }}>{t('docs.costAllocation.col.number')}</th>
                <th style={{ width: 110 }}>{t('docs.costAllocation.col.date')}</th>
                <th style={{ width: 110 }}>{t('docs.costAllocation.col.status')}</th>
                <th style={{ width: 190 }}>{t('docs.costAllocation.col.report')}</th>
                <th style={{ width: 160 }}>{t('docs.costAllocation.col.method')}</th>
                <th style={{ width: 180 }}>{t('docs.costAllocation.col.costItem')}</th>
                <th style={{ width: 90 }} className="r">
                  {t('docs.costAllocation.col.lines')}
                </th>
                <th style={{ width: 130 }} className="r">
                  {t('docs.costAllocation.col.total')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r: CostAllocationJournalRow) => (
                <tr key={r.id}>
                  <td className="mono">
                    <Link to={`/processing-docs/allocations/${r.id}`} className="crm-link">
                      {r.number ?? t('docs.costAllocation.draft')}
                    </Link>
                  </td>
                  <td className="muted">{r.date}</td>
                  <td>
                    <Badge tone={statusTone(r.status)} dot>
                      {STATUS_LABEL[r.status]}
                    </Badge>
                  </td>
                  <td className="mono trunc muted">{reportLabel(r)}</td>
                  <td className="muted">{METHOD_LABEL[r.method]}</td>
                  <td className="trunc muted">{r.costItemName ?? '—'}</td>
                  <td className="r num muted">{r.lineCount}</td>
                  <td className="r num">{r.total === null ? '—' : fmtAmount(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {list.data?.amount ? (
            <p className="faint" style={{ fontSize: 12, marginTop: 8 }}>
              {t('docs.costAllocation.totalOfAll')}: {fmtAmount(list.data.amount)}
            </p>
          ) : null}
        </div>
      )}
    </>
  );
}

/* ---------------- таблица долей по строкам выпуска ---------------- */

interface ShareRow {
  id: string;
  baseDocumentLineId: string;
  productName: string;
  sku: string;
  qty: string;
  baseAmount: string;
  weight: string;
  amount: string;
}

function LinesTable({ lines, method, editable, shares, onAmount }: { lines: ShareRow[]; method: LandedCostMethod; editable: boolean; shares: Map<string, { amount: string; sharePct: string }>; onAmount: (index: number, value: string) => void }) {
  return (
    <div className="table-wrap">
      <table className="dtbl" aria-label={t('docs.costAllocation.form.lines')}>
        <thead>
          <tr>
            <th style={{ width: 34 }}>#</th>
            <th>{t('docs.costAllocation.col.product')}</th>
            <th style={{ width: 120 }} className="r">
              {t('docs.costAllocation.col.qty')}
            </th>
            <th style={{ width: 130 }} className="r">
              {t('docs.costAllocation.col.baseAmount')}
            </th>
            <th style={{ width: 100 }} className="r">
              {t('docs.costAllocation.col.weight')}
            </th>
            <th style={{ width: 90 }} className="r">
              {t('docs.costAllocation.col.share')}
            </th>
            <th style={{ width: 140 }} className="r">
              {t('docs.costAllocation.col.amount')}
            </th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => {
            const share = shares.get(l.id);
            return (
              <tr key={l.id} data-row={i}>
                <td className="faint num">{i + 1}</td>
                <td className="trunc">
                  {l.productName}
                  {l.sku ? (
                    <span className="faint mono" style={{ marginLeft: 6 }}>
                      {l.sku}
                    </span>
                  ) : null}
                </td>
                <td className="r num">{fmtNumber(l.qty)}</td>
                <td className="r num">{fmtAmount(l.baseAmount)}</td>
                <td className="r num">{fmtNumber(l.weight)}</td>
                <td className="r num muted">{share ? `${share.sharePct}%` : '—'}</td>
                <td className="r">
                  {method === 'manual' ? (
                    <Input aria-label={t('docs.costAllocation.col.amount')} inputMode="decimal" disabled={!editable} value={l.amount} onChange={e => onAmount(i, e.target.value)} />
                  ) : (
                    <span className="num">{share ? fmtAmount(share.amount) : '—'}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------- карточка документа ---------------- */

export function CostAllocationDocumentPage() {
  const { id } = useParams();
  const canWrite = useCanWrite();
  const api = useCostAllocationApi();
  const doc = useCostAllocation(id);
  const items = useCostItems('expense');
  const navigate = useNavigate();
  const [draft, setDraft] = React.useState<{ date: string; costItemId: string | null; method: LandedCostMethod; amount: string; comment: string; lines: ShareRow[] } | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const loadedFor = React.useRef<string | null>(null);

  // шапка и строки загружаемого документа кладутся в форму один раз
  React.useEffect(() => {
    const d: CostAllocationDetail | undefined = doc.data;
    if (!d || loadedFor.current === d.id) return;
    loadedFor.current = d.id;
    setDraft({
      date: d.date,
      costItemId: d.costItemId,
      method: d.method,
      amount: d.total ?? '',
      comment: d.comment,
      lines: d.lines.map(l => ({
        id: l.id,
        baseDocumentLineId: l.baseDocumentLineId,
        productName: l.productName,
        sku: l.sku,
        qty: l.qty,
        baseAmount: l.baseAmount ?? '0',
        weight: l.weight,
        amount: l.amount ?? '0',
      })),
    });
  }, [doc.data]);

  const detail = doc.data;
  const editable = canWrite && !!detail && detail.status === 'draft';
  // предпросмотр: та же функция, что на сервере (копейки распределяются методом наибольших остатков)
  const allocation = React.useMemo(
    () =>
      draft
        ? allocateLandedCost({
            method: draft.method,
            amount: draft.amount,
            lines: draft.lines.map(l => ({ id: l.id, baseAmount: l.baseAmount, qty: l.qty, weight: l.weight, amount: draft.method === 'manual' ? l.amount : null })),
          })
        : null,
    [draft],
  );
  const shares = new Map((allocation?.rows ?? []).map(r => [r.lineId, r]));
  const total = allocation?.total ?? '0.00';

  const save = async (): Promise<boolean> => {
    if (!detail || !draft) return false;
    setBusy(true);
    try {
      await api.update(detail.id, {
        date: draft.date,
        costItemId: draft.costItemId,
        method: draft.method,
        amount: draft.method === 'manual' ? null : draft.amount,
        comment: draft.comment,
        lines: draft.lines.map(l => ({ id: l.id, baseDocumentLineId: l.baseDocumentLineId, ...(draft.method === 'manual' ? { amount: l.amount } : {}) })),
      });
      toast(t('docs.costAllocation.form.saved'), { duration: 1500 });
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const post = async () => {
    if (!detail) return;
    if (!(await save())) return;
    setBusy(true);
    try {
      await api.post(detail.id);
      toast(t('docs.costAllocation.form.posted'), { duration: 2000 });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (doc.isPending || !draft) return <DocForm header={<div className="doc-bar"><Skeleton w={260} h={24} /></div>} />;

  return (
    <DocForm
      header={
        <DocHeader
          title={detail?.number ?? t('docs.costAllocation.title')}
          subtitle={detail?.status === 'posted' ? t('docs.costAllocation.form.closedHint') : t('docs.costAllocation.form.lead')}
          actions={
            <>
              {editable && (
                <Button variant="primary" disabled={busy} onClick={() => void save()}>
                  {t('docs.costAllocation.form.save')}
                </Button>
              )}
              {editable && (
                <Button disabled={busy} onClick={() => void post()}>
                  {t('docs.costAllocation.form.post')}
                </Button>
              )}
              {detail?.status === 'posted' && canWrite && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void api
                      .unpost(detail.id)
                      .then(() => {
                        loadedFor.current = null;
                        toast(t('docs.costAllocation.form.unposted'), { duration: 1500 });
                      })
                      .catch((e: Error) => toast.error(e.message))
                  }
                >
                  {t('docs.costAllocation.form.unpost')}
                </Button>
              )}
              {editable && (
                <Button variant="ghost" onClick={() => setRemoving(true)}>
                  {t('docs.costAllocation.form.delete')}
                </Button>
              )}
            </>
          }
        />
      }
    >
      <section className="panel doc-head" aria-label={t('docs.costAllocation.form.report')}>
        <Field label={t('docs.costAllocation.form.date')}>{p => <DateInput {...p} disabled={!editable} value={draft.date} onChange={v => v && setDraft(d => (d ? { ...d, date: v } : d))} />}</Field>
        <Field label={t('docs.costAllocation.form.report')} hint={t('docs.costAllocation.form.reportHint')}>
          {p => (
            <Input
              {...p}
              readOnly
              value={detail?.processorReportId ? reportLabel({ processorReportNumber: detail.processorReportNumber, processorReportDate: detail.processorReportDate }) : t('docs.costAllocation.none')}
            />
          )}
        </Field>
        <Field label={t('docs.costAllocation.form.costItem')} hint={t('docs.costAllocation.form.costItemHint')}>
          {p => (
            <Select
              id={p.id}
              disabled={!editable}
              value={draft.costItemId ?? ''}
              onValueChange={v => setDraft(d => (d ? { ...d, costItemId: v || null } : d))}
              options={[{ value: '', label: t('docs.costAllocation.none') }, ...(items.data ?? []).map(c => ({ value: c.id, label: c.name }))]}
              aria-label={t('docs.costAllocation.form.costItem')}
            />
          )}
        </Field>
        <Field label={t('docs.costAllocation.form.method')} hint={t('docs.costAllocation.form.methodHint')}>
          {p => (
            <Select
              id={p.id}
              disabled={!editable}
              value={draft.method}
              onValueChange={v => setDraft(d => (d ? { ...d, method: v as LandedCostMethod } : d))}
              options={METHODS.map(m => ({ value: m, label: METHOD_LABEL[m] }))}
              aria-label={t('docs.costAllocation.form.method')}
            />
          )}
        </Field>
        <Field label={t('docs.costAllocation.form.amount')} hint={draft.method === 'manual' ? t('docs.costAllocation.form.manualTotal') : t('docs.costAllocation.form.amountHint')}>
          {p => (
            <Input
              {...p}
              inputMode="decimal"
              disabled={!editable || draft.method === 'manual'}
              value={draft.method === 'manual' ? total : draft.amount}
              onChange={e => setDraft(d => (d ? { ...d, amount: e.target.value } : d))}
            />
          )}
        </Field>
      </section>

      <section className="doc-lines panel" aria-label={t('docs.costAllocation.form.lines')}>
        {!draft.lines.length ? (
          <p className="faint" style={{ padding: '12px 16px', fontSize: 13 }}>
            {t('docs.costAllocation.form.linesEmpty')}
          </p>
        ) : (
          <LinesTable lines={draft.lines} method={draft.method} editable={editable} shares={shares} onAmount={(i, value) => setDraft(d => (d ? { ...d, lines: d.lines.map((x, j) => (j === i ? { ...x, amount: value } : x)) } : d))} />
        )}
        <div className="doc-totals panel" style={{ border: 0 }}>
          <div className="trow grand">
            <span>{t('docs.costAllocation.form.total')}</span>
            <span className="num">{fmtAmount(total)}</span>
          </div>
        </div>
      </section>

      <section className="doc-comment panel" aria-label={t('docs.costAllocation.form.comment')}>
        <Field label={t('docs.costAllocation.form.comment')}>
          {p => <Input {...p} disabled={!editable} value={draft.comment} onChange={e => setDraft(d => (d ? { ...d, comment: e.target.value } : d))} />}
        </Field>
      </section>

      {removing && detail && (
        <ConfirmDialog
          open
          danger
          title={t('docs.costAllocation.form.deleteTitle')}
          confirmLabel={t('docs.costAllocation.form.delete')}
          onOpenChange={open => !open && setRemoving(false)}
          onConfirm={async () => {
            setRemoving(false);
            try {
              await api.remove(detail.id);
              await navigate('/processing-docs?tab=allocations', { replace: true });
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
          description=""
        />
      )}
    </DocForm>
  );
}
