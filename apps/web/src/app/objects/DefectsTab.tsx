/* Вкладка «Дефектовка» в карточке объекта (модуль development, задача 1539):
   реестр замечаний технадзора, фильтры, быстрая смена статуса, фото «до/после» и мобильная форма создания. */
import * as React from 'react';
import { Camera, Plus, ShieldAlert, Trash2 } from 'lucide-react';
import { DEFECT_SEVERITIES, DEFECT_STATUSES, type DefectSeverity, type DefectStatus } from '@erp/shared';
import { Badge, Button, Checkbox, ConfirmDialog, Dialog, DialogContent, EmptyState, Input, Select, Skeleton, toast } from '@/components/ui';
import { AttachmentsPanel } from '@/components/erp/attachments-panel';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { fmtDate } from '../lib/dates';
import { useObjectUnits } from './units-data';
import { useUnitDefectApi, useUnitDefects, type UnitDefect } from './defects-data';
import { DefectDialog } from './DefectDialog';

const severityTone = (s: DefectSeverity) => (s === 'critical' ? 'red' : s === 'major' ? 'amber' : 'neutral');
const isOpenStatus = (s: DefectStatus) => s === 'open' || s === 'in_work' || s === 'fixed';

export function DefectsTab({ objectId, canWrite }: { objectId: string; canWrite: boolean }) {
  const tt = useT();
  const [status, setStatus] = React.useState<DefectStatus | ''>('');
  const [severity, setSeverity] = React.useState<DefectSeverity | ''>('');
  const [unitId, setUnitId] = React.useState('');
  const [overdue, setOverdue] = React.useState(false);
  const [q, setQ] = React.useState('');
  const [creating, setCreating] = React.useState(false);
  const [photoDefect, setPhotoDefect] = React.useState<UnitDefect | null>(null);
  const [deleting, setDeleting] = React.useState<UnitDefect | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const units = useObjectUnits(objectId);
  const list = useUnitDefects({
    objectId,
    ...(status ? { status } : {}),
    ...(severity ? { severity } : {}),
    ...(unitId ? { unitId } : {}),
    ...(overdue ? { overdue: true } : {}),
    ...(q.trim() ? { q: q.trim() } : {}),
  });
  const api = useUnitDefectApi(objectId);
  const today = new Date().toISOString().slice(0, 10);

  const changeStatus = async (d: UnitDefect, next: DefectStatus) => {
    setBusyId(d.id);
    try {
      await api.update(d.id, { status: next });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusyId(null);
    }
  };

  const remove = async () => {
    if (!deleting) return;
    try {
      await api.remove(deleting.id);
      setDeleting(null);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const items = list.data?.items ?? [];

  return (
    <div className="col" style={{ gap: 12, paddingTop: 12 }}>
      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Input style={{ minWidth: 160, maxWidth: 220 }} placeholder={tt('objects.list.search')} value={q} onChange={e => setQ(e.target.value)} />
        <Select
          value={status}
          onValueChange={v => setStatus(v as DefectStatus | '')}
          options={[{ value: '', label: tt('objects.dev.defAllStatuses') }, ...DEFECT_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.defStatus.${s}`) }))]}
        />
        <Select
          value={severity}
          onValueChange={v => setSeverity(v as DefectSeverity | '')}
          options={[{ value: '', label: tt('objects.dev.defAllSeverities') }, ...DEFECT_SEVERITIES.map(s => ({ value: s, label: tt(`objects.dev.defSeverity.${s}`) }))]}
        />
        <Select
          value={unitId}
          onValueChange={setUnitId}
          options={[{ value: '', label: tt('objects.dev.defAllUnits') }, ...(units.data?.items ?? []).map(u => ({ value: u.id, label: `№${u.number}` }))]}
        />
        <label className="row" style={{ gap: 6, fontSize: 13, cursor: 'pointer' }}>
          <Checkbox checked={overdue} onChange={e => setOverdue(e.target.checked)} />
          <span>{tt('objects.dev.defOverdueOnly')}</span>
        </label>
        <span style={{ flex: 1 }} />
        {canWrite && (
          <Button variant="primary" size="sm" onClick={() => setCreating(true)}>
            <Plus size={14} />
            {tt('objects.dev.defAdd')}
          </Button>
        )}
      </div>

      {list.isPending ? (
        <Skeleton w="100%" h={120} />
      ) : !items.length ? (
        <EmptyState icon={<ShieldAlert size={20} />} title={tt('objects.dev.defEmpty')}>
          {tt('objects.dev.defEmptyHint')}
        </EmptyState>
      ) : (
        <div className="col" style={{ gap: 8 }}>
          {items.map(d => {
            const isOverdue = !!d.dueDate && d.dueDate < today && isOpenStatus(d.status);
            return (
              <div
                key={d.id}
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 12,
                  display: 'grid',
                  gap: 8,
                }}
              >
                <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong className="mono" style={{ fontSize: 13 }}>№{d.unitNumber}</strong>
                  {d.roomLabel && <Badge tone="gray">{d.roomLabel}</Badge>}
                  {d.stageName && <span className="faint" style={{ fontSize: 12 }}>{d.stageName}</span>}
                  <Badge tone={severityTone(d.severity)} dot>{tt(`objects.dev.defSeverity.${d.severity}`)}</Badge>
                  {isOverdue && <Badge tone="red">{tt('objects.dev.defOverdueBadge')}</Badge>}
                  <span style={{ flex: 1 }} />
                  <Select
                    size="sm"
                    disabled={!canWrite || busyId === d.id}
                    value={d.status}
                    onValueChange={v => void changeStatus(d, v as DefectStatus)}
                    options={DEFECT_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.defStatus.${s}`) }))}
                  />
                  <Button size="sm" variant="secondary" onClick={() => setPhotoDefect(d)}>
                    <Camera size={13} />
                    {d.photoCount > 0 ? d.photoCount : tt('objects.dev.defPhotos')}
                  </Button>
                  {canWrite && (
                    <Button size="sm" variant="ghost" onClick={() => setDeleting(d)} aria-label={tt('common.delete')}>
                      <Trash2 size={13} />
                    </Button>
                  )}
                </div>
                <div style={{ fontWeight: 500, fontSize: 14 }}>{d.title}</div>
                {d.description && <div className="muted" style={{ fontSize: 13 }}>{d.description}</div>}
                <div className="row faint" style={{ gap: 12, fontSize: 12, flexWrap: 'wrap' }}>
                  {d.brigadeName && <span>{tt('objects.dev.defBrigade')}: {d.brigadeName}</span>}
                  {d.subcontractorName && <span>{tt('objects.dev.defSubcontractor')}: {d.subcontractorName}</span>}
                  {d.dueDate && <span>{tt('objects.dev.defDueDate')}: {fmtDate(d.dueDate)}</span>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {creating && <DefectDialog objectId={objectId} initialUnitId={unitId || undefined} onClose={() => setCreating(false)} />}

      {photoDefect && (
        <Dialog open onOpenChange={v => !v && (setPhotoDefect(null), api.invalidate())}>
          <DialogContent
            size="lg"
            title={`№${photoDefect.unitNumber} · ${photoDefect.title}`}
            footer={<Button variant="ghost" onClick={() => { setPhotoDefect(null); api.invalidate(); }}>{tt('common.close')}</Button>}
          >
            <AttachmentsPanel entityType="unit_defect" entityId={photoDefect.id} readOnly={!canWrite} />
          </DialogContent>
        </Dialog>
      )}

      {deleting && (
        <ConfirmDialog
          open
          danger
          title={tt('common.delete')}
          description={tt('objects.dev.defDeleteConfirm', { title: deleting.title })}
          confirmLabel={tt('common.delete')}
          onOpenChange={v => !v && setDeleting(null)}
          onConfirm={() => void remove()}
        />
      )}
    </div>
  );
}
