/* Справочник бригад (свои и внешние подрядные бригады): список с фильтром, создание, правка и архив. */
import * as React from 'react';
import { Archive, ArchiveRestore, Pencil, Plus, Users } from 'lucide-react';
import { Badge, Button, Dialog, DialogContent, EmptyState, Field, IconButton, Input, Select, Skeleton, Switch, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useCompanies } from '../catalog/data';
import { errorMessage } from '../data/api';
import { useSession } from '../data/session';
import { useWorkspace } from '../data/store';
import { useCanWrite } from '../meta/custom-fields';
import { useBrigadeApi, useBrigades, type BrigadeSaveBody, type BrigadeView } from '../objects/shifts-data';

export function BrigadesPage() {
  const tt = useT();
  const isAdmin = ['owner', 'admin'].includes(useSession().active?.role ?? '');
  const canWrite = useCanWrite();
  const [filter, setFilter] = React.useState<'all' | 'own' | 'external'>('all');
  const [showArchived, setShowArchived] = React.useState(false);
  const [editing, setEditing] = React.useState<BrigadeView | 'new' | null>(null);
  const q = useBrigades({ archived: showArchived, external: filter });
  const api = useBrigadeApi();

  const toggleArchive = async (b: BrigadeView) => {
    try {
      if (b.archivedAt) {
        await api.restore(b.id);
        toast(tt('shifts.brigades.restored'), { duration: 1500 });
      } else {
        await api.archive(b.id);
        toast(tt('shifts.brigades.archived'), { duration: 1500 });
      }
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="page">
      <div className="ph">
        <div>
          <h1>{tt('shifts.brigades.title')}</h1>
          <p>{tt('shifts.brigades.subtitle')}</p>
        </div>
        {canWrite && (
          <div className="acts">
            <Button variant="primary" onClick={() => setEditing('new')}>
              <Plus size={14} />
              {tt('shifts.brigades.add')}
            </Button>
          </div>
        )}
      </div>

      <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        {(['all', 'own', 'external'] as const).map(f => (
          <Button key={f} size="sm" variant={filter === f ? 'primary' : 'secondary'} onClick={() => setFilter(f)}>
            {tt(`shifts.brigades.${f}`)}
          </Button>
        ))}
        <span className="sp" />
        <label className="row" style={{ gap: 6, fontSize: 12 }}>
          <Switch checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
          <span>{tt('shifts.brigades.showArchived')}</span>
        </label>
      </div>

      {q.isPending ? (
        <Skeleton w="100%" h={120} />
      ) : !q.data?.length ? (
        <EmptyState icon={<Users size={20} />} title={tt('shifts.brigades.empty')} />
      ) : (
        <div className="panel panel-b">
          <table className="dtbl" aria-label={tt('shifts.brigades.title')}>
            <thead>
              <tr>
                <th>{tt('shifts.brigades.name')}</th>
                <th>{tt('shifts.brigades.counterparty')}</th>
                <th>{tt('shifts.brigades.leadMember')}</th>
                <th>{tt('shifts.brigades.inspector')}</th>
                <th>{tt('shifts.brigades.members')}</th>
                <th style={{ width: 88 }} />
              </tr>
            </thead>
            <tbody>
              {q.data.map(b => (
                <tr key={b.id} style={{ opacity: b.archivedAt ? 0.55 : 1 }}>
                  <td>
                    <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                      <strong>{b.name}</strong>
                      <Badge tone={b.isExternal ? 'amber' : 'neutral'}>
                        {b.isExternal ? tt('shifts.brigades.externalBadge') : tt('shifts.brigades.ownBadge')}
                      </Badge>
                    </div>
                  </td>
                  <td>{b.counterpartyName ?? '—'}</td>
                  <td>{b.leadMemberName || b.leadName || '—'}</td>
                  <td>{b.inspectorMemberName ?? '—'}</td>
                  <td>{tt('shifts.brigades.membersCount', { n: b.memberIds.length })}</td>
                  <td>
                    <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                      {canWrite && (
                        <IconButton size="sm" label={tt('shifts.brigades.edit')} onClick={() => setEditing(b)}>
                          <Pencil size={14} />
                        </IconButton>
                      )}
                      {isAdmin && (
                        <IconButton size="sm" label={b.archivedAt ? tt('shifts.brigades.restore') : tt('shifts.brigades.archive')} onClick={() => void toggleArchive(b)}>
                          {b.archivedAt ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                        </IconButton>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {editing && <BrigadeDialog initial={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function BrigadeDialog({ initial, onClose }: { initial: BrigadeView | null; onClose: () => void }) {
  const tt = useT();
  const api = useBrigadeApi();
  const members = useWorkspace().data.members.filter(m => m.status === 'active');
  const companies = useCompanies();
  const [name, setName] = React.useState(initial?.name ?? '');
  const [isExternal, setIsExternal] = React.useState(initial?.isExternal ?? false);
  const [counterpartyId, setCounterpartyId] = React.useState(initial?.counterpartyId ?? '');
  const [leadMemberId, setLeadMemberId] = React.useState(initial?.leadMemberId ?? '');
  const [leadName, setLeadName] = React.useState(initial?.leadName ?? '');
  const [inspectorMemberId, setInspectorMemberId] = React.useState(initial?.inspectorMemberId ?? '');
  const [memberIds, setMemberIds] = React.useState<Set<string>>(() => new Set(initial?.memberIds ?? []));
  const [note, setNote] = React.useState(initial?.note ?? '');
  const [busy, setBusy] = React.useState(false);

  const toggleMember = (id: string, checked: boolean) =>
    setMemberIds(prev => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });

  const submit = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const body: BrigadeSaveBody = {
        name: name.trim(),
        isExternal,
        counterpartyId: isExternal && counterpartyId ? counterpartyId : null,
        leadMemberId: leadMemberId || null,
        leadName: leadName.trim(),
        inspectorMemberId: inspectorMemberId || null,
        memberIds: [...memberIds],
        note: note.trim(),
      };
      if (initial) await api.update(initial.id, body);
      else await api.create(body);
      toast(tt('shifts.brigades.saved'), { duration: 1500 });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const memberOpts = [{ value: '', label: '—' }, ...members.map(m => ({ value: m.id, label: m.name }))];
  const companyOpts = [{ value: '', label: tt('shifts.brigades.noCounterparty') }, ...(companies.data ?? []).map(c => ({ value: c.id, label: c.name }))];

  return (
    <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        title={initial ? tt('shifts.brigades.edit') : tt('shifts.brigades.add')}
        footer={
          <>
            <Button variant="secondary" onClick={onClose}>{tt('shifts.action.cancel')}</Button>
            <Button variant="primary" disabled={busy || !name.trim()} onClick={() => void submit()}>{tt('shifts.brigades.save')}</Button>
          </>
        }
      >
        <div className="stack" style={{ gap: 10 }}>
          <Field label={tt('shifts.brigades.name')}>
            {p => <Input {...p} value={name} onChange={e => setName(e.target.value)} />}
          </Field>
          <label className="row" style={{ gap: 8, fontSize: 13 }}>
            <Switch checked={isExternal} onChange={e => setIsExternal(e.target.checked)} />
            <span>{tt('shifts.brigades.isExternal')}</span>
          </label>
          {isExternal && (
            <Field label={tt('shifts.brigades.counterparty')}>
              {p => <Select id={p.id} value={counterpartyId} onValueChange={setCounterpartyId} options={companyOpts} />}
            </Field>
          )}
          <Field label={tt('shifts.brigades.leadMember')}>
            {p => <Select id={p.id} value={leadMemberId} onValueChange={setLeadMemberId} options={memberOpts} />}
          </Field>
          {isExternal && (
            <Field label={tt('shifts.brigades.leadName')}>
              {p => <Input {...p} value={leadName} onChange={e => setLeadName(e.target.value)} />}
            </Field>
          )}
          <Field label={tt('shifts.brigades.inspector')}>
            {p => <Select id={p.id} value={inspectorMemberId} onValueChange={setInspectorMemberId} options={memberOpts} />}
          </Field>
          <Field label={tt('shifts.brigades.members')}>
            {() => (
              <div className="stack" style={{ gap: 4, maxHeight: 160, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, padding: 8 }}>
                {members.map(m => (
                  <label key={m.id} className="row" style={{ gap: 8, fontSize: 13 }}>
                    <input type="checkbox" className="checkbox" checked={memberIds.has(m.id)} onChange={e => toggleMember(m.id, e.target.checked)} />
                    <span>{m.name}</span>
                  </label>
                ))}
              </div>
            )}
          </Field>
          <Field label={tt('shifts.brigades.note')}>
            {p => <Input {...p} value={note} onChange={e => setNote(e.target.value)} />}
          </Field>
        </div>
      </DialogContent>
    </Dialog>
  );
}
