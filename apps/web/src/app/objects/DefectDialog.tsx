/* Адаптивная мобильная форма создания замечания технадзора с камерой (модуль development, задача 1539). */
import * as React from 'react';
import { Camera, X } from 'lucide-react';
import { DEFECT_SEVERITIES, type DefectSeverity } from '@erp/shared';
import { Button, Dialog, DialogContent, Field, Input, Select, Textarea, toast } from '@/components/ui';
import { DateInput } from '@/components/erp/date-picker';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useAttachmentActions } from '../data/attachments';
import { useCompanies } from '../catalog/data';
import { useBrigades } from './shifts-data';
import { useFinishStages } from './templates-data';
import { useObjectUnits } from './units-data';
import { useUnitDefectApi } from './defects-data';

interface Props {
  objectId: string;
  initialUnitId?: string;
  initialStageId?: string;
  onClose: () => void;
}

const ROOM_KEYS = ['bathroom', 'kitchen', 'living', 'hallway', 'balcony'] as const;

export function DefectDialog({ objectId, initialUnitId, initialStageId, onClose }: Props) {
  const tt = useT();
  const units = useObjectUnits(objectId);
  const stages = useFinishStages();
  const brigades = useBrigades();
  const companies = useCompanies();
  const api = useUnitDefectApi(objectId);
  const attach = useAttachmentActions();
  const cameraRef = React.useRef<HTMLInputElement>(null);

  const [unitId, setUnitId] = React.useState(initialUnitId ?? '');
  const [stageId, setStageId] = React.useState(initialStageId ?? '');
  const [roomLabel, setRoomLabel] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [severity, setSeverity] = React.useState<DefectSeverity>('major');
  const [brigadeId, setBrigadeId] = React.useState('');
  const [subId, setSubId] = React.useState('');
  const [dueDate, setDueDate] = React.useState('');
  const [files, setFiles] = React.useState<File[]>([]);
  const [busy, setBusy] = React.useState(false);

  const unitList = units.data?.items ?? [];

  React.useEffect(() => {
    if (!unitId && unitList.length === 1) setUnitId(unitList[0]!.id);
  }, [unitId, unitList]);

  const addFiles = (list: FileList | null) => {
    if (!list?.length) return;
    setFiles(prev => [...prev, ...Array.from(list)]);
  };

  const submit = async () => {
    if (!unitId || !title.trim()) {
      toast.error(tt('objects.dev.defNeedTitle'));
      return;
    }
    setBusy(true);
    try {
      const created = await api.create({
        objectId,
        unitId,
        stageId: stageId || null,
        roomLabel: roomLabel.trim(),
        title: title.trim(),
        description: description.trim(),
        severity,
        assignedBrigadeId: brigadeId || null,
        assignedSubcontractorId: subId || null,
        dueDate: dueDate || null,
      });
      for (const f of files) {
        try {
          await attach.upload('unit_defect', created.id, f);
        } catch (err) {
          toast.error(errorMessage(err));
        }
      }
      if (files.length) api.invalidate();
      toast.success(tt('objects.dev.defCreated'));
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
        size="md"
        title={tt('objects.dev.defAdd')}
        footer={
          <>
            <Button variant="ghost" onClick={onClose}>{tt('common.cancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={() => void submit()}>{tt('objects.common.save')}</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 10 }}>
          <Field label={tt('objects.dev.defUnit')}>
            {p => (
              <Select
                {...p}
                value={unitId}
                onValueChange={setUnitId}
                options={[
                  { value: '', label: tt('objects.dev.defUnit') },
                  ...unitList.map(u => ({ value: u.id, label: `№${u.number}${u.entrance ? ` (${u.entrance})` : ''}` })),
                ]}
              />
            )}
          </Field>
          <Field label={tt('objects.dev.defStage')}>
            {p => (
              <Select
                {...p}
                value={stageId}
                onValueChange={setStageId}
                options={[{ value: '', label: tt('objects.field.none') }, ...(stages.data ?? []).map(s => ({ value: s.id, label: s.name }))]}
              />
            )}
          </Field>
          <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 6 }}>
            <Field label={tt('objects.dev.defRoom')}>
              {p => <Input {...p} placeholder={tt('objects.dev.defRoomPlaceholder')} value={roomLabel} onChange={e => setRoomLabel(e.target.value)} />}
            </Field>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              {ROOM_KEYS.map(rk => {
                const label = tt(`objects.dev.defRooms.${rk}`);
                return (
                  <Button key={rk} type="button" size="sm" variant={roomLabel === label ? 'primary' : 'secondary'} onClick={() => setRoomLabel(label)}>
                    {label}
                  </Button>
                );
              })}
            </div>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label={tt('objects.dev.defTitle')}>
              {p => <Input {...p} value={title} onChange={e => setTitle(e.target.value)} />}
            </Field>
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <Field label={tt('objects.dev.defDesc')}>
              {p => <Textarea {...p} rows={2} value={description} onChange={e => setDescription(e.target.value)} />}
            </Field>
          </div>
          <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 6 }}>
            <span className="label">{tt('objects.dev.defPhotos')}</span>
            <input ref={cameraRef} type="file" accept="image/*" capture="environment" multiple hidden onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
            <Button type="button" variant="secondary" onClick={() => cameraRef.current?.click()}>
              <Camera size={15} />
              {tt('objects.dev.defTakePhoto')}
            </Button>
            {files.length > 0 && (
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                {files.map((f, idx) => (
                  <span key={`${f.name}-${idx}`} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {f.name}
                    <button type="button" onClick={() => setFiles(prev => prev.filter((_, i) => i !== idx))} aria-label={tt('common.delete')} style={{ background: 'none', border: 0, cursor: 'pointer', padding: 0, display: 'inline-flex' }}>
                      <X size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
          <Field label={tt('objects.dev.defSeverityLabel')}>
            {p => (
              <Select
                {...p}
                value={severity}
                onValueChange={v => setSeverity(v as DefectSeverity)}
                options={DEFECT_SEVERITIES.map(s => ({ value: s, label: tt(`objects.dev.defSeverity.${s}`) }))}
              />
            )}
          </Field>
          <Field label={tt('objects.dev.defDueDate')}>
            {p => <DateInput {...p} value={dueDate} onChange={setDueDate} placeholder={tt('objects.dev.defDueDate')} />}
          </Field>
          <Field label={tt('objects.dev.defBrigade')}>
            {p => (
              <Select
                {...p}
                value={brigadeId}
                onValueChange={setBrigadeId}
                options={[{ value: '', label: tt('objects.field.none') }, ...(brigades.data ?? []).map(b => ({ value: b.id, label: b.name }))]}
              />
            )}
          </Field>
          <Field label={tt('objects.dev.defSubcontractor')}>
            {p => (
              <Select
                {...p}
                value={subId}
                onValueChange={setSubId}
                options={[{ value: '', label: tt('objects.field.none') }, ...(companies.data ?? []).map(c => ({ value: c.id, label: c.name }))]}
              />
            )}
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
