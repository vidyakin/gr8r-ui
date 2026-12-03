/* Вкладка «ЛЗК» (Лимитно-заборные карты) в карточке объекта (модуль development, задача 1538):
   таблица лимитов с прогресс-барами «выдано / лимит», подсветкой перерасходов, фильтрами, пересчётом и согласованием доп. лимита. */
import * as React from 'react';
import { ClipboardCheck, PackageCheck, RefreshCw } from 'lucide-react';
import { Badge, Button, Checkbox, Dialog, DialogContent, EmptyState, Field, Input, Progress, Select, Skeleton, toast } from '@/components/ui';
import { fmtNumber, useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useBrigades } from './shifts-data';
import { useObjectUnits } from './units-data';
import { useObjectLzk, useObjectLzkApi, type LzkLimitItem } from './lzk-data';

const trimQty = (s: string) => (s.includes('.') ? s.replace(/\.?0+$/, '') : s);

export function LzkTab({ objectId, canWrite, canApprove }: { objectId: string; canWrite: boolean; canApprove: boolean }) {
  const tt = useT();
  const [q, setQ] = React.useState('');
  const [entrance, setEntrance] = React.useState('');
  const [floor, setFloor] = React.useState<string>('');
  const [unitId, setUnitId] = React.useState('');
  const [brigadeId, setBrigadeId] = React.useState('');
  const [overOnly, setOverOnly] = React.useState(false);
  const [approving, setApproving] = React.useState<LzkLimitItem | null>(null);

  const lzk = useObjectLzk(objectId, {
    q: q || undefined,
    entrance: entrance || undefined,
    floor: floor !== '' ? Number(floor) : undefined,
    unitId: unitId || undefined,
    brigadeId: brigadeId || undefined,
    overOnly: overOnly || undefined,
  });
  const api = useObjectLzkApi(objectId);
  const unitsQuery = useObjectUnits(objectId);
  const brigadesQuery = useBrigades();

  const data = lzk.data;
  const rows = data?.items ?? [];
  const entrances = data?.filters.entrances ?? [];
  const floors = data?.filters.floors ?? [];
  const units = unitsQuery.data?.items ?? [];
  const brigades = brigadesQuery.data ?? [];

  const handleRecalc = async () => {
    try {
      const res = await api.recalculate();
      toast.success(tt('objects.dev.lzkRecalculated', { created: fmtNumber(res.created), updated: fmtNumber(res.updated) }));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="col" style={{ gap: 12, paddingTop: 12 }}>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Field label={tt('objects.list.search')}>
          {p => <Input {...p} value={q} onChange={e => setQ(e.target.value)} placeholder={tt('objects.dev.lzkColMaterial')} style={{ width: 170 }} />}
        </Field>
        {entrances.length > 0 && (
          <Field label={tt('objects.dev.unitEntrance')}>
            {p => (
              <Select
                {...p}
                value={entrance || 'all'}
                onValueChange={v => setEntrance(v === 'all' ? '' : v)}
                options={[{ value: 'all', label: tt('objects.dev.allEntrances') }, ...entrances.map(e => ({ value: e, label: e }))]}
              />
            )}
          </Field>
        )}
        {floors.length > 0 && (
          <Field label={tt('objects.dev.unitFloor')}>
            {p => (
              <Select
                {...p}
                value={floor === '' ? 'all' : floor}
                onValueChange={v => setFloor(v === 'all' ? '' : v)}
                options={[{ value: 'all', label: tt('objects.list.allStatuses') }, ...floors.map(f => ({ value: String(f), label: String(f) }))]}
              />
            )}
          </Field>
        )}
        {units.length > 0 && (
          <Field label={tt('objects.dev.lzkUnit')}>
            {p => (
              <Select
                {...p}
                value={unitId || 'all'}
                onValueChange={v => setUnitId(v === 'all' ? '' : v)}
                options={[
                  { value: 'all', label: tt('objects.dev.lzkAllUnits') },
                  ...units.map(u => ({
                    value: u.id,
                    label: `${u.entrance ? `${u.entrance} · ` : ''}№${u.number}`,
                  })),
                ]}
              />
            )}
          </Field>
        )}
        {brigades.length > 0 && (
          <Field label={tt('objects.dev.gridBrigade')}>
            {p => (
              <Select
                {...p}
                value={brigadeId || 'all'}
                onValueChange={v => setBrigadeId(v === 'all' ? '' : v)}
                options={[{ value: 'all', label: tt('objects.field.none') }, ...brigades.map(b => ({ value: b.id, label: b.name }))]}
              />
            )}
          </Field>
        )}
        <label className="row" style={{ gap: 6, height: 34, alignItems: 'center', fontSize: 13, cursor: 'pointer' }}>
          <Checkbox checked={overOnly} onChange={e => setOverOnly(e.target.checked)} />
          <span>{tt('objects.dev.lzkOverOnly')}</span>
        </label>
        <span style={{ flex: 1 }} />
        {canWrite && (
          <Button variant="secondary" disabled={api.busy} onClick={() => void handleRecalc()}>
            <RefreshCw size={14} />
            {tt('objects.dev.lzkRecalculate')}
          </Button>
        )}
      </div>

      {data && data.summary.rowCount > 0 && (
        <div className="row faint" style={{ gap: 16, fontSize: 12, flexWrap: 'wrap' }}>
          <span>{tt('objects.dev.lzkSummaryTotal')}: <strong style={{ color: 'var(--text)' }}>{trimQty(data.summary.totalLimitQty)}</strong></span>
          <span>{tt('objects.dev.lzkSummaryExtra')}: <strong style={{ color: 'var(--text)' }}>{trimQty(data.summary.totalExtraQty)}</strong></span>
          <span>{tt('objects.dev.lzkSummaryIssued')}: <strong style={{ color: 'var(--text)' }}>{trimQty(data.summary.totalIssuedQty)}</strong></span>
          <span>
            {tt('objects.dev.lzkSummaryOver')}:{' '}
            <strong style={{ color: data.summary.overCount > 0 ? 'var(--red)' : 'var(--text)' }}>{fmtNumber(data.summary.overCount)}</strong>
          </span>
        </div>
      )}

      {lzk.isPending ? (
        <Skeleton w="100%" h={140} />
      ) : !rows.length ? (
        <EmptyState icon={<PackageCheck size={20} />} title={tt('objects.dev.lzkEmpty')}>
          {tt('objects.dev.lzkEmptyHint')}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="dtbl">
            <thead>
              <tr>
                <th>{tt('objects.dev.lzkColMaterial')}</th>
                <th style={{ width: 150 }}>{tt('objects.dev.lzkColUnit')}</th>
                <th className="r" style={{ width: 100 }}>{tt('objects.dev.lzkColLimit')}</th>
                <th className="r" style={{ width: 100 }}>{tt('objects.dev.lzkColExtra')}</th>
                <th style={{ width: 200 }}>{tt('objects.dev.lzkColIssued')}</th>
                <th className="r" style={{ width: 100 }}>{tt('objects.dev.lzkColRemaining')}</th>
                <th style={{ width: 150 }}>{tt('objects.dev.lzkColStatus')}</th>
                {canApprove && <th style={{ width: 120 }} />}
              </tr>
            </thead>
            <tbody>
              {rows.map(r => {
                const tone = r.isOver ? 'red' : r.usagePct >= 85 ? 'amber' : 'green';
                return (
                  <tr key={r.id} style={r.isOver ? { background: 'rgba(239,68,68,0.06)' } : undefined}>
                    <td>
                      <div>{r.productName}</div>
                      {r.productSku && <div className="mono faint" style={{ fontSize: 11 }}>{r.productSku}</div>}
                    </td>
                    <td className="muted">
                      {r.unitNumber
                        ? `${r.entrance ? `${r.entrance} · ` : ''}${r.floor !== null ? `${r.floor} эт. · ` : ''}№${r.unitNumber}`
                        : tt('objects.field.object')}
                    </td>
                    <td className="r mono">{trimQty(r.limitQty)} {r.unitSymbol}</td>
                    <td className="r mono">
                      {Number(r.extraApprovedQty) > 0 ? `+${trimQty(r.extraApprovedQty)} ${r.unitSymbol}` : '—'}
                      {r.extraReason && (
                        <div className="faint" style={{ fontSize: 11, textAlign: 'right' }}>{r.extraReason}</div>
                      )}
                    </td>
                    <td>
                      <div className="col" style={{ gap: 4 }}>
                        <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                          <span className="mono">{trimQty(r.issuedQty)} / {trimQty(r.totalLimitQty)} {r.unitSymbol}</span>
                          <span className="mono faint">{r.usagePct}%</span>
                        </div>
                        <Progress value={r.usagePct} tone={tone} />
                      </div>
                    </td>
                    <td className="r mono" style={{ color: r.isOver ? 'var(--red)' : undefined }}>
                      {trimQty(r.remainingQty)} {r.unitSymbol}
                    </td>
                    <td>
                      <Badge tone={r.isOver ? 'red' : r.usagePct >= 85 ? 'amber' : 'green'}>
                        {r.isOver
                          ? tt('objects.dev.lzkStatusOver', { qty: `${trimQty(r.overQty)} ${r.unitSymbol}` })
                          : r.usagePct >= 85
                            ? tt('objects.dev.lzkStatusWarn')
                            : tt('objects.dev.lzkStatusOk')}
                      </Badge>
                    </td>
                    {canApprove && (
                      <td className="r">
                        <Button size="sm" variant="ghost" onClick={() => setApproving(r)}>
                          <ClipboardCheck size={13} />
                          {tt('objects.dev.lzkApproveExtra')}
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {approving && (
        <ApproveExtraDialog
          item={approving}
          onSave={(qty, reason) => api.approveExtra(approving.id, qty, reason)}
          onClose={() => setApproving(null)}
        />
      )}
    </div>
  );
}

function ApproveExtraDialog({
  item,
  onSave,
  onClose,
}: {
  item: LzkLimitItem;
  onSave: (qty: string, reason: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const tt = useT();
  const initialQty = Number(item.extraApprovedQty) > 0 ? trimQty(item.extraApprovedQty) : Number(item.overQty) > 0 ? trimQty(item.overQty) : '';
  const [extraQty, setExtraQty] = React.useState(initialQty);
  const [reason, setReason] = React.useState(item.extraReason ?? '');
  const [busy, setBusy] = React.useState(false);

  const submit = async () => {
    const num = Number(extraQty.trim().replace(',', '.'));
    if (!Number.isFinite(num) || num < 0) {
      toast.error(tt('errors.invalid_qty'));
      return;
    }
    if (!reason.trim()) {
      toast.error(tt('errors.lzk_reason_required'));
      return;
    }
    setBusy(true);
    try {
      await onSave(String(num), reason.trim());
      toast.success(tt('objects.dev.lzkApprovedDone'));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent
        title={tt('objects.dev.lzkApproveTitle')}
        size="sm"
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{tt('common.cancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>{tt('objects.common.save')}</Button>
          </>
        }
      >
        <div className="col" style={{ gap: 10 }}>
          <div style={{ fontSize: 13 }}>
            <strong>{item.productName}</strong>
            {item.unitNumber && <span className="muted"> · №{item.unitNumber}</span>}
          </div>
          <div className="row faint" style={{ gap: 12, fontSize: 12 }}>
            <span>{tt('objects.dev.lzkColLimit')}: {trimQty(item.limitQty)} {item.unitSymbol}</span>
            <span>{tt('objects.dev.lzkSummaryIssued')}: {trimQty(item.issuedQty)} {item.unitSymbol}</span>
          </div>
          <Field label={tt('objects.dev.lzkApproveQty', { unit: item.unitSymbol })}>
            {p => <Input {...p} inputMode="decimal" value={extraQty} onChange={e => setExtraQty(e.target.value)} />}
          </Field>
          <Field label={tt('objects.dev.lzkApproveReason')} hint={tt('objects.dev.lzkApproveReasonHint')}>
            {p => <Input {...p} value={reason} onChange={e => setReason(e.target.value)} />}
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
