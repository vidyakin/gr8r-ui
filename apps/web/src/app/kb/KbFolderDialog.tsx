/* Модальное окно создания/редактирования папки и настройки прав доступа (workspace / departments / private) */
import * as React from 'react';
import type { KbVisibility } from '@erp/shared';
import { Building2, Globe, Lock } from 'lucide-react';
import { Alert, Button, Checkbox, Dialog, DialogContent, Field, Input, Select, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useDepartments } from '../departments/data';
import { isDescendantFolder, useKbApi, type KbFolder } from './data';

export interface KbFolderDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  folders: readonly KbFolder[];
  editing: KbFolder | null;
  defaultParentId: string | null;
  onSaved?: (folder: KbFolder) => void;
}

const ROOT_VALUE = '__root__';

export function KbFolderDialog({ open, onOpenChange, folders, editing, defaultParentId, onSaved }: KbFolderDialogProps) {
  const t = useT();
  const api = useKbApi();
  const departmentsQuery = useDepartments();
  const departments = departmentsQuery.data ?? [];

  const [name, setName] = React.useState('');
  const [parentId, setParentId] = React.useState<string | null>(null);
  const [visibility, setVisibility] = React.useState<KbVisibility>('workspace');
  const [departmentIds, setDepartmentIds] = React.useState<string[]>([]);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    if (!open) return;
    if (editing) {
      setName(editing.name);
      setParentId(editing.parentId);
      setVisibility(editing.visibility);
      setDepartmentIds(editing.departmentIds ?? []);
    } else {
      setName('');
      setParentId(defaultParentId);
      setVisibility('workspace');
      setDepartmentIds([]);
    }
  }, [open, editing, defaultParentId]);

  const parentOptions = React.useMemo(() => {
    const blocked = new Set<string>();
    if (editing) {
      blocked.add(editing.id);
      for (const f of folders) {
        if (isDescendantFolder(folders, f.id, editing.id)) blocked.add(f.id);
      }
    }
    return [
      { value: ROOT_VALUE, label: t('kb.folderDialog.parentRoot') },
      ...folders.filter(f => !blocked.has(f.id)).map(f => ({ value: f.id, label: f.name })),
    ];
  }, [editing, folders, t]);

  const toggleDept = (id: string) => {
    setDepartmentIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    setSaving(true);
    try {
      const payload = {
        name: trimmed,
        parentId,
        visibility,
        departmentIds: visibility === 'departments' ? departmentIds : [],
      };
      const saved = editing ? await api.updateFolder(editing.id, payload) : await api.createFolder(payload);
      toast.success(t(editing ? 'kb.toast.folderUpdated' : 'kb.toast.folderCreated'));
      onSaved?.(saved);
      onOpenChange(false);
    } finally {
      setSaving(false);
    }
  };

  const visOptions: { id: KbVisibility; icon: React.ReactNode; label: string }[] = [
    { id: 'workspace', icon: <Globe size={14} />, label: t('kb.visibility.workspace') },
    { id: 'departments', icon: <Building2 size={14} />, label: t('kb.visibility.departments') },
    { id: 'private', icon: <Lock size={14} />, label: t('kb.visibility.private') },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        title={editing ? t('kb.folderDialog.editTitle') : t('kb.folderDialog.createTitle')}
        footer={
          <>
            <span className="sp" />
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {t('kb.folderDialog.cancel')}
            </Button>
            <Button type="submit" form="kb-folder-form" variant="primary" disabled={!name.trim() || saving}>
              {editing ? t('kb.folderDialog.save') : t('kb.folderDialog.create')}
            </Button>
          </>
        }
      >
        <form id="kb-folder-form" onSubmit={e => void handleSubmit(e)} className="flex flex-col gap-3.5">
          <Field label={t('kb.folderDialog.nameLabel')}>
            {p => (
              <Input
                {...p}
                autoFocus
                maxLength={200}
                placeholder={t('kb.folderDialog.namePlaceholder')}
                value={name}
                onChange={e => setName(e.target.value)}
              />
            )}
          </Field>

          <Field label={t('kb.folderDialog.parentLabel')}>
            {p => (
              <Select
                {...p}
                options={parentOptions}
                value={parentId ?? ROOT_VALUE}
                onValueChange={v => setParentId(v === ROOT_VALUE ? null : v)}
              />
            )}
          </Field>

          <div>
            <div className="label mb-1.5">{t('kb.folderDialog.visibilityLabel')}</div>
            <div className="grid grid-cols-3 gap-2">
              {visOptions.map(opt => {
                const active = visibility === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setVisibility(opt.id)}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded-md border text-xs font-medium text-left transition-colors ${
                      active ? 'border-brand bg-brand/10 text-text' : 'border-border bg-surface hover:bg-surface-2 text-[var(--text-2)]'
                    }`}
                  >
                    {opt.icon}
                    <span className="trunc">{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {visibility === 'departments' && (
            <div>
              <div className="label mb-1.5">{t('kb.folderDialog.departmentsLabel')}</div>
              {departments.length === 0 ? (
                <p className="text-xs muted m-0">{t('kb.folderDialog.noDepartments')}</p>
              ) : (
                <div className="max-h-40 overflow-y-auto border border-border rounded-md p-2 flex flex-col gap-1.5">
                  {departments.map(dept => (
                    <label key={dept.id} className="flex items-center gap-2 text-sm cursor-pointer px-1 py-0.5 rounded hover:bg-surface-2">
                      <Checkbox checked={departmentIds.includes(dept.id)} onChange={() => toggleDept(dept.id)} />
                      <span className="trunc">{dept.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}

          <Alert tone="info">{t('kb.folderDialog.adminHint')}</Alert>
        </form>
      </DialogContent>
    </Dialog>
  );
}
