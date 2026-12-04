/* Пооперационный учёт заказа на производство (Job Card, задача 1388): НЗП по этапам и карточка каждой операции —
   просмотр и списание материалов, фиксация выпуска полуфабриката, передача операции на сторону (переработка). */
import * as React from 'react';
import { Link } from 'react-router';
import { CircleAlert, PackageCheck, PackageMinus, Send } from 'lucide-react';
import { Button, Dialog, DialogClose, DialogContent, Field, IconButton, Input, Select, Skeleton } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { money, useSuppliers } from '../catalog/data';
import { useCanWrite } from '../meta/custom-fields';
import { useSnapshot } from './data';
import { useOperationJobs, useOperationJobsApi, type JobMaterial, type OperationJob } from './job-card-data';
import { fmtNumber, useT } from '@/i18n';

const today = () => new Date().toISOString().slice(0, 10);

/** Стоимость или пометка «скрыто» у роли без доступа к себестоимости */
function useAmount() {
  const tt = useT();
  return (v: string | null) => (v === null ? tt('production.job.hidden') : money(v));
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="panel" style={{ padding: '8px 12px', minWidth: 160 }}>
      <div className="faint" style={{ fontSize: 12 }}>
        {label}
      </div>
      <div className="num" style={{ fontSize: 15 }}>
        {value}
      </div>
    </div>
  );
}

export function OperationJobsTab({ orderId }: { orderId: string }) {
  const tt = useT();
  const canWrite = useCanWrite();
  const q = useOperationJobs(orderId);
  const api = useOperationJobsApi(orderId);
  const amount = useAmount();
  const [issue, setIssue] = React.useState<OperationJob | null>(null);
  const [output, setOutput] = React.useState<OperationJob | null>(null);
  const [subcontract, setSubcontract] = React.useState<OperationJob | null>(null);

  if (q.isPending)
    return (
      <div className="stack" style={{ gap: 8 }}>
        <Skeleton h={18} />
        <Skeleton h={18} />
      </div>
    );
  if (q.isError || !q.data) return <p className="faint">{tt('production.job.loadFailed')}</p>;
  const data = q.data;

  if (!data.operations.length)
    return (
      <p className="faint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <CircleAlert size={15} />
        {tt('production.job.noOperations')}
      </p>
    );

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Stat label={tt('production.job.totalIssued')} value={amount(data.total.issuedCost)} />
        <Stat label={tt('production.job.totalOutput')} value={`${fmtNumber(data.total.outputQty)} · ${amount(data.total.outputCost)}`} />
        <Stat label={tt('production.job.totalWip')} value={amount(data.total.wipCost)} />
      </div>

      <section aria-label={tt('production.job.wipByStage')}>
        <h3 style={{ margin: '0 0 6px', fontSize: 13.5 }}>{tt('production.job.wipByStage')}</h3>
        <table className="dtbl" aria-label={tt('production.job.wipByStage')}>
          <thead>
            <tr>
              <th>{tt('production.job.stage')}</th>
              <th className="r" style={{ width: 130 }}>
                {tt('production.job.issued')}
              </th>
              <th className="r" style={{ width: 100 }}>
                {tt('production.job.outputQty')}
              </th>
              <th className="r" style={{ width: 130 }}>
                {tt('production.job.outputCost')}
              </th>
              <th className="r" style={{ width: 130 }}>
                {tt('production.job.wip')}
              </th>
            </tr>
          </thead>
          <tbody>
            {data.stages.map(s => (
              <tr key={s.stageId ?? 'final'}>
                <td className="trunc">{s.stageName}</td>
                <td className="r num">{amount(s.issuedCost)}</td>
                <td className="r num">{fmtNumber(s.outputQty)}</td>
                <td className="r num">{amount(s.outputCost)}</td>
                <td className="r num">{amount(s.wipCost)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="faint" style={{ margin: '4px 0 0', fontSize: 12 }}>
          {tt('production.job.wipHint')}
        </p>
      </section>

      <section aria-label={tt('production.job.operations')}>
        <h3 style={{ margin: '0 0 6px', fontSize: 13.5 }}>{tt('production.job.operations')}</h3>
        <table className="dtbl" aria-label={tt('production.job.operations')}>
          <thead>
            <tr>
              <th>{tt('production.field.operation')}</th>
              <th>{tt('production.job.stage')}</th>
              <th>{tt('production.field.executor')}</th>
              <th className="r" style={{ width: 90 }}>
                {tt('production.field.planned')}
              </th>
              <th className="r" style={{ width: 90 }}>
                {tt('production.field.done')}
              </th>
              <th className="r" style={{ width: 120 }}>
                {tt('production.job.issued')}
              </th>
              <th className="r" style={{ width: 110 }}>
                {tt('production.job.outputQty')}
              </th>
              <th className="r" style={{ width: 120 }}>
                {tt('production.job.wip')}
              </th>
              <th style={{ width: 130 }} />
            </tr>
          </thead>
          <tbody>
            {data.operations.map(op => (
              <tr key={op.operationId}>
                <td className="trunc">
                  {op.operationName || tt('production.field.work')}
                  {op.outputs.length > 0 && (
                    <div className="faint" style={{ fontSize: 11.5 }}>
                      {op.outputs.map(o => `${o.itemName}: ${fmtNumber(o.qty)}`).join('; ')}
                    </div>
                  )}
                </td>
                <td className="trunc">{op.stageName}</td>
                <td className="trunc">{op.memberName}</td>
                <td className="r num">{fmtNumber(op.plannedQty)}</td>
                <td className="r num">{fmtNumber(op.doneQty)}</td>
                <td className="r num">{amount(op.issuedCost)}</td>
                <td className="r num">{fmtNumber(op.outputQty)}</td>
                <td className="r num">{amount(op.wipCost)}</td>
                <td className="r">
                  {op.subcontractOrderId ? (
                    <Link className="crm-link" to={`/documents/${op.subcontractOrderId}`}>
                      {tt('production.job.subcontractDoc', { number: op.subcontractNumber ?? '—' })}
                    </Link>
                  ) : (
                    canWrite && (
                      <div className="row" style={{ gap: 2, justifyContent: 'flex-end' }}>
                        <IconButton size="xs" label={tt('production.job.issueMaterials')} onClick={() => setIssue(op)}>
                          <PackageMinus size={14} />
                        </IconButton>
                        <IconButton size="xs" label={tt('production.job.output')} onClick={() => setOutput(op)}>
                          <PackageCheck size={14} />
                        </IconButton>
                        <IconButton size="xs" label={tt('production.job.subcontract')} onClick={() => setSubcontract(op)}>
                          <Send size={14} />
                        </IconButton>
                      </div>
                    )
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {issue && (
        <IssueDialog
          job={issue}
          onClose={() => setIssue(null)}
          onSubmit={v => {
            api.issue.mutate(v);
            setIssue(null);
          }}
        />
      )}
      {output && (
        <OutputDialog
          job={output}
          onClose={() => setOutput(null)}
          onSubmit={v => {
            api.output.mutate(v);
            setOutput(null);
          }}
        />
      )}
      {subcontract && (
        <SubcontractDialog
          job={subcontract}
          onClose={() => setSubcontract(null)}
          onSubmit={v => {
            api.subcontract.mutate(v);
            setSubcontract(null);
          }}
        />
      )}
    </div>
  );
}

/** Списание материалов операции: осталось списать по каждой строке состава этапа */
function IssueDialog({ job, onClose, onSubmit }: { job: OperationJob; onClose: () => void; onSubmit: (v: { operationId: string; date?: string; lines: { componentId: string; qty: string }[] }) => void }) {
  const tt = useT();
  const rows = job.materials.filter(m => Number(m.leftQty) > 0);
  const [date, setDate] = React.useState(today());
  const [qty, setQty] = React.useState<Record<string, string>>(() => Object.fromEntries(rows.map(m => [m.componentId, m.leftQty])));
  const submit = () => {
    const lines = rows.filter(m => Number(qty[m.componentId] ?? 0) > 0).map(m => ({ componentId: m.componentId, qty: (qty[m.componentId] ?? '0').replace(',', '.') }));
    if (!lines.length) return;
    onSubmit({ operationId: job.operationId, date, lines });
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        title={tt('production.job.issueTitle', { name: job.operationName || tt('production.field.work') })}
        description={tt('production.job.issueHint')}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="secondary">{tt('production.common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" disabled={!rows.length} onClick={submit}>
              {tt('production.job.issueMaterials')}
            </Button>
          </>
        }
      >
        <Field label={tt('production.job.date')}>
          {p => <DateInput {...p} value={date} onChange={setDate} />}
        </Field>
        {!rows.length ? (
          <p className="faint">{tt('production.job.nothingToIssue')}</p>
        ) : (
          <table className="dtbl" aria-label={tt('production.job.issueTitle', { name: job.operationName || tt('production.field.work') })}>
            <thead>
              <tr>
                <th>{tt('production.job.material')}</th>
                <th className="r">{tt('production.job.norm')}</th>
                <th className="r">{tt('production.job.issuedQty')}</th>
                <th className="r" style={{ width: 120 }}>
                  {tt('production.job.toIssue')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m: JobMaterial) => (
                <tr key={m.componentId}>
                  <td className="trunc">{m.productName}</td>
                  <td className="r num">{fmtNumber(m.plannedQty)}</td>
                  <td className="r num">{fmtNumber(m.issuedQty)}</td>
                  <td className="r">
                    <Input aria-label={m.productName} inputMode="decimal" value={qty[m.componentId] ?? ''} onChange={e => setQty(prev => ({ ...prev, [m.componentId]: e.target.value }))} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Выпуск полуфабриката (или продукции заказа) на операции */
function OutputDialog({ job, onClose, onSubmit }: { job: OperationJob; onClose: () => void; onSubmit: (v: { operationId: string; itemId: string; qty: string; date?: string }) => void }) {
  const tt = useT();
  const snap = useSnapshot();
  const [itemId, setItemId] = React.useState(job.itemId);
  const [qty, setQty] = React.useState(job.plannedQty);
  const [date, setDate] = React.useState(today());
  const nameOf = (id: string) => snap.data?.items.find(i => i.id === id)?.name ?? job.itemName;
  const options = [{ value: job.itemId, label: nameOf(job.itemId) }, ...(snap.data?.items ?? []).filter(i => i.kind === 'semi' && i.id !== job.itemId).map(i => ({ value: i.id, label: i.name }))];
  const submit = () => {
    if (!itemId || Number(qty) <= 0) return;
    onSubmit({ operationId: job.operationId, itemId, qty: qty.replace(',', '.'), date });
  };
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        title={tt('production.job.outputTitle', { name: job.operationName || tt('production.field.work') })}
        description={tt('production.job.outputHint', { qty: fmtNumber(job.plannedQty) })}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="secondary">{tt('production.common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" onClick={submit}>
              {tt('production.job.output')}
            </Button>
          </>
        }
      >
        <Field label={tt('production.field.product')}>
          {p => <Select {...p} value={itemId} onValueChange={setItemId} options={options} />}
        </Field>
        <Field label={tt('production.field.quantity')}>
          {p => <Input {...p} inputMode="decimal" value={qty} onChange={e => setQty(e.target.value)} />}
        </Field>
        <Field label={tt('production.job.date')}>
          {p => <DateInput {...p} value={date} onChange={setDate} />}
        </Field>
      </DialogContent>
    </Dialog>
  );
}

/** Передача операции на сторону: заказ переработчику на материалы операции и её работу */
function SubcontractDialog({ job, onClose, onSubmit }: { job: OperationJob; onClose: () => void; onSubmit: (v: { operationId: string; supplierId?: string | null; date?: string; comment?: string }) => void }) {
  const tt = useT();
  const suppliers = useSuppliers();
  const [supplierId, setSupplierId] = React.useState('');
  const [date, setDate] = React.useState(today());
  const [comment, setComment] = React.useState('');
  const submit = () => onSubmit({ operationId: job.operationId, supplierId: supplierId || null, date, comment });
  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        title={tt('production.job.subcontractTitle', { name: job.operationName || tt('production.field.work') })}
        description={tt('production.job.subcontractHint')}
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="secondary">{tt('production.common.cancel')}</Button>
            </DialogClose>
            <Button variant="primary" onClick={submit}>
              {tt('production.job.subcontract')}
            </Button>
          </>
        }
      >
        <Field label={tt('production.field.supplier')}>
          {p => <Select {...p} value={supplierId} onValueChange={setSupplierId} options={(suppliers.data ?? []).map(s => ({ value: s.id, label: s.name }))} placeholder={tt('production.job.chooseSupplier')} />}
        </Field>
        <Field label={tt('production.job.date')}>{p => <DateInput {...p} value={date} onChange={setDate} />}</Field>
        <Field label={tt('docs.comment')}>{p => <Input {...p} value={comment} onChange={e => setComment(e.target.value)} />}</Field>
      </DialogContent>
    </Dialog>
  );
}
