/* Диалог выпуска новой ревизии спецификации с номером ECN (извещения об изменении). */
import * as React from 'react';
import { Button, Dialog, DialogClose, DialogContent, Field, Input, Select, Textarea, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '@/app/data/api';
import { useCreateItemRevision } from './plm-data';
import type { Item } from './data';

function suggestNextRevision(current: string): string {
  const s = current.trim();
  if (!s) return 'B';
  if (/^\d+$/.test(s)) return String(Number(s) + 1);
  if (/^[A-Za-z]$/.test(s)) return String.fromCharCode(s.charCodeAt(0) + 1);
  const m = /^(.*?)(\d+)$/.exec(s);
  if (m) return `${m[1]}${Number(m[2]) + 1}`;
  return `${s}.1`;
}

export function NewRevisionDialog({
  item,
  open,
  onOpenChange,
  onCreated,
}: {
  item: Item;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  onCreated: (newId: string) => void;
}) {
  const tt = useT();
  const create = useCreateItemRevision();
  const [revision, setRevision] = React.useState(() => suggestNextRevision(item.revision));
  const [ecnNumber, setEcnNumber] = React.useState('');
  const [ecnNote, setEcnNote] = React.useState('');
  const [revisionStatus, setRevisionStatus] = React.useState<'draft' | 'review' | 'approved'>('draft');

  React.useEffect(() => {
    if (open) {
      setRevision(suggestNextRevision(item.revision));
      setEcnNumber('');
      setEcnNote('');
      setRevisionStatus('draft');
    }
  }, [open, item.revision]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const rev = revision.trim();
    if (!rev) return;
    try {
      const res = await create.mutateAsync({
        itemId: item.id,
        revision: rev,
        ecnNumber: ecnNumber.trim(),
        ecnNote: ecnNote.trim(),
        revisionStatus,
      });
      toast.success(tt('plm.revisions.created', { revision: res.item.revision, count: res.linesCopied }));
      onOpenChange(false);
      onCreated(res.item.id);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={tt('plm.revisions.newTitle')}
        description={tt('plm.revisions.newHint', { name: item.name, revision: item.revision || '—' })}
      >
        <form onSubmit={submit} className="stack" style={{ gap: 12 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <Field label={tt('plm.revisions.revisionLabel')}>
              {ids => <Input {...ids} value={revision} onChange={e => setRevision(e.target.value)} maxLength={64} required autoFocus />}
            </Field>
            <Field label={tt('plm.revisions.statusLabel')}>
              {ids => (
                <Select
                  id={ids.id}
                  value={revisionStatus}
                  onValueChange={v => setRevisionStatus(v as 'draft' | 'review' | 'approved')}
                  options={[
                    { value: 'draft', label: tt('plm.revisions.status.draft') },
                    { value: 'review', label: tt('plm.revisions.status.review') },
                    { value: 'approved', label: tt('plm.revisions.status.approved') },
                  ]}
                />
              )}
            </Field>
          </div>
          <Field label={tt('plm.revisions.ecnNumber')}>
            {ids => <Input {...ids} value={ecnNumber} onChange={e => setEcnNumber(e.target.value)} maxLength={120} placeholder="ECN-2026-001" />}
          </Field>
          <Field label={tt('plm.revisions.ecnNote')}>
            {ids => <Textarea {...ids} value={ecnNote} onChange={e => setEcnNote(e.target.value)} maxLength={2000} rows={3} />}
          </Field>
          <div className="dlg-ft">
            <DialogClose asChild>
              <Button type="button" variant="secondary">
                {tt('common.cancel')}
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" disabled={create.isPending || !revision.trim()}>
              {tt('plm.revisions.createBtn')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
