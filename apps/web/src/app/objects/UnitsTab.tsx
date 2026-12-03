/* Вкладка «Квартиры / Помещения» в карточке объекта (модуль development, задача 1535):
   реестр object_units с фильтрами, итогами площадей, созданием/правкой и импортом из XLSX. */
import * as React from 'react';
import { Building2, Pencil, Plus, Trash2, Upload } from 'lucide-react';
import { UNIT_KINDS, UNIT_STATUSES, type UnitKind, type UnitStatus } from '@erp/shared';
import { Badge, Button, ConfirmDialog, EmptyState, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useObjectUnitApi, useObjectUnits, type ObjectUnit } from './units-data';
import { UnitDialog } from './UnitDialog';
import { UnitImportDialog } from './UnitImportDialog';

const unitStatusTone = (s: UnitStatus) => (s === 'accepted' || s === 'handed_over' ? 'green' : s === 'inspection' ? 'amber' : s === 'in_progress' ? 'neutral' : 'gray');

export function UnitsTab({ objectId, canWrite }: { objectId: string; canWrite: boolean }) {
  const tt = useT();
  const [q, setQ] = React.useState('');
  const [entrance, setEntrance] = React.useState('');
  const [unitKind, setUnitKind] = React.useState<UnitKind | ''>('');
  const [status, setStatus] = React.useState<UnitStatus | ''>('');
  const [editing, setEditing] = React.useState<ObjectUnit | 'new' | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [deleting, setDeleting] = React.useState<ObjectUnit | null>(null);

  const list = useObjectUnits(objectId, {
    q: q || undefined,
    entrance: entrance || undefined,
    unitKind: unitKind || undefined,
    status: status || undefined,
  });
  const api = useObjectUnitApi(objectId);
  const rows = list.data?.items ?? [];
  const summary = list.data?.summary;
  const entrances = (summary?.entrances ?? []).filter(Boolean);

  return (
    <div className="col" style={{ gap: 12, paddingTop: 12 }}>
      <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Field label={tt('objects.list.search')}>
          {p => <Input {...p} value={q} onChange={e => setQ(e.target.value)} placeholder={tt('objects.dev.unitNumber')} style={{ width: 170 }} />}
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
        <Field label={tt('objects.dev.unitKind')}>
          {p => (
            <Select
              {...p}
              value={unitKind || 'all'}
              onValueChange={v => setUnitKind(v === 'all' ? '' : (v as UnitKind))}
              options={[{ value: 'all', label: tt('objects.dev.allKinds') }, ...UNIT_KINDS.map(k => ({ value: k, label: tt(`objects.dev.unitKindLabel.${k}`) }))]}
            />
          )}
        </Field>
        <Field label={tt('objects.dev.unitStatus')}>
          {p => (
            <Select
              {...p}
              value={status || 'all'}
              onValueChange={v => setStatus(v === 'all' ? '' : (v as UnitStatus))}
              options={[{ value: 'all', label: tt('objects.list.allStatuses') }, ...UNIT_STATUSES.map(s => ({ value: s, label: tt(`objects.dev.unitStatusLabel.${s}`) }))]}
            />
          )}
        </Field>
        <span style={{ flex: 1 }} />
        {canWrite && (
          <div className="row" style={{ gap: 8 }}>
            <Button variant="secondary" onClick={() => setImporting(true)}>
              <Upload size={14} />
              {tt('objects.dev.unitImport')}
            </Button>
            <Button variant="primary" onClick={() => setEditing('new')}>
              <Plus size={14} />
              {tt('objects.dev.unitNew')}
            </Button>
          </div>
        )}
      </div>

      {summary && list.data && list.data.total > 0 && (
        <div className="row faint" style={{ gap: 16, fontSize: 12, flexWrap: 'wrap' }}>
          <span>{tt('objects.dev.unitsCol')}: <strong style={{ color: 'var(--text)' }}>{list.data.total}</strong></span>
          <span>{tt('objects.dev.unitTotalArea')}: <strong style={{ color: 'var(--text)' }}>{summary.totalArea}</strong></span>
          <span>{tt('objects.dev.unitFloorArea')}: <strong style={{ color: 'var(--text)' }}>{summary.floorArea}</strong></span>
          <span>{tt('objects.dev.unitWallArea')}: <strong style={{ color: 'var(--text)' }}>{summary.wallArea}</strong></span>
          <span>{tt('objects.dev.unitCeilingArea')}: <strong style={{ color: 'var(--text)' }}>{summary.ceilingArea}</strong></span>
          <span>{tt('objects.dev.unitWetArea')}: <strong style={{ color: 'var(--text)' }}>{summary.wetZoneArea}</strong></span>
        </div>
      )}

      {list.isPending ? (
        <Skeleton w="100%" h={40} />
      ) : !rows.length ? (
        <EmptyState icon={<Building2 size={20} />} title={tt('objects.dev.unitEmpty')}>
          {tt('objects.dev.unitEmptyHint')}
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="dtbl">
            <thead>
              <tr>
                <th>{tt('objects.dev.unitEntrance')}</th>
                <th className="num">{tt('objects.dev.unitFloor')}</th>
                <th>{tt('objects.dev.unitNumber')}</th>
                <th>{tt('objects.dev.unitKind')}</th>
                <th>{tt('objects.dev.unitLayout')}</th>
                <th className="num">{tt('objects.dev.unitRooms')}</th>
                <th className="num">{tt('objects.dev.unitTotalArea')}</th>
                <th className="num">{tt('objects.dev.unitWallArea')}</th>
                <th className="num">{tt('objects.dev.unitWetArea')}</th>
                <th>{tt('objects.dev.unitStatus')}</th>
                {canWrite && <th style={{ width: 72 }} />}
              </tr>
            </thead>
            <tbody>
              {rows.map(u => (
                <tr key={u.id}>
                  <td className="muted">{u.entrance || '—'}</td>
                  <td className="num">{u.floor}</td>
                  <td className="mono" style={{ fontWeight: 500 }}>{u.number}</td>
                  <td className="muted">{tt(`objects.dev.unitKindLabel.${u.unitKind}`)}</td>
                  <td className="mono muted">{u.layoutCode || '—'}</td>
                  <td className="num">{u.roomsCount}</td>
                  <td className="num">{u.totalArea}</td>
                  <td className="num muted">{u.wallArea}</td>
                  <td className="num muted">{u.wetZoneArea}</td>
                  <td>
                    <Badge tone={unitStatusTone(u.status)} dot>
                      {tt(`objects.dev.unitStatusLabel.${u.status}`)}
                    </Badge>
                  </td>
                  {canWrite && (
                    <td>
                      <div className="row" style={{ gap: 2 }}>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(u)} aria-label={tt('common.edit')}>
                          <Pencil size={13} />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setDeleting(u)} aria-label={tt('objects.dev.unitDelete')}>
                          <Trash2 size={13} />
                        </Button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <UnitDialog
          unit={editing === 'new' ? null : editing}
          onSave={body => (editing === 'new' ? api.create(body) : api.update(editing.id, body))}
          onClose={() => setEditing(null)}
        />
      )}
      {importing && (
        <UnitImportDialog
          onPreview={api.importPreview}
          onImport={api.importUnits}
          onClose={() => setImporting(false)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          open
          title={tt('objects.dev.unitDelete')}
          description={tt('objects.dev.unitDeleteConfirm', { number: deleting.number })}
          confirmLabel={tt('objects.dev.unitDelete')}
          danger
          onOpenChange={v => !v && setDeleting(null)}
          onConfirm={async () => {
            try {
              await api.remove(deleting.id);
              setDeleting(null);
            } catch (e) {
              toast.error(errorMessage(e));
            }
          }}
        />
      )}
    </div>
  );
}
