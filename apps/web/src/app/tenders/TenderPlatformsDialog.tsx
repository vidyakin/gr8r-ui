/* Модальный справочник тендерных площадок (ЭТП), открывается из панели раздела «Тендеры». */
import * as React from 'react';
import { ExternalLink, Plus, Trash2 } from 'lucide-react';
import { Badge, Button, Checkbox, Dialog, DialogContent, EmptyState, Field, IconButton, Input, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { errorMessage } from '../data/api';
import { useTenderApi, useTenderPlatforms, type TenderPlatform } from './data';

export function TenderPlatformsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const api = useTenderApi();
  const list = useTenderPlatforms();
  const [name, setName] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const add = async () => {
    if (!name.trim()) return;
    setBusy(true);
    try {
      await api.createPlatform({ name: name.trim(), url: url.trim(), note: note.trim(), isActive: true });
      setName('');
      setUrl('');
      setNote('');
      toast.success(t('tenders.platforms.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleActive = async (p: TenderPlatform) => {
    try {
      await api.updatePlatform(p.id, { isActive: !p.isActive });
      toast.success(t('tenders.platforms.saved'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const remove = async (id: string) => {
    try {
      await api.deletePlatform(id);
      toast.success(t('tenders.platforms.deleted'));
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const items = list.data ?? [];

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent title={t('tenders.platforms.title')} size="lg" footer={<Button variant="ghost" onClick={onClose}>{t('common.close')}</Button>}>
        <div className="col" style={{ gap: 16 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 8, alignItems: 'flex-end' }}>
            <Field label={t('tenders.platforms.name')}>
              {p => <Input {...p} value={name} onChange={e => setName(e.target.value)} placeholder="B2B-Center" />}
            </Field>
            <Field label={t('tenders.platforms.url')}>
              {p => <Input {...p} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://…" />}
            </Field>
            <Field label={t('tenders.platforms.note')}>
              {p => <Input {...p} value={note} onChange={e => setNote(e.target.value)} />}
            </Field>
            <Button variant="primary" disabled={busy || !name.trim()} onClick={() => void add()}>
              <Plus size={14} />
              {t('common.create')}
            </Button>
          </div>

          {items.length === 0 ? (
            <EmptyState icon={<Plus size={20} />} title={t('tenders.platforms.empty')} />
          ) : (
            <div className="table-wrap" style={{ width: '100%' }}>
              <table className="dtbl" style={{ width: '100%' }}>
                <thead>
                  <tr>
                    <th>{t('tenders.platforms.name')}</th>
                    <th>{t('tenders.platforms.url')}</th>
                    <th>{t('tenders.platforms.note')}</th>
                    <th style={{ width: 110 }}>{t('tenders.platforms.active')}</th>
                    <th style={{ width: 44 }} />
                  </tr>
                </thead>
                <tbody>
                  {items.map(p => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 500 }}>{p.name}</td>
                      <td>
                        {p.url ? (
                          <a href={p.url} target="_blank" rel="noreferrer" className="crm-link row" style={{ gap: 4, alignItems: 'center' }}>
                            <span>{p.url}</span>
                            <ExternalLink size={12} />
                          </a>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="muted">{p.note || '—'}</td>
                      <td>
                        <label className="row" style={{ gap: 6, cursor: 'pointer', alignItems: 'center' }}>
                          <Checkbox checked={p.isActive} onChange={() => void toggleActive(p)} />
                          <Badge tone={p.isActive ? 'green' : 'gray'}>{p.isActive ? t('tenders.platforms.active') : t('tenders.platforms.inactive')}</Badge>
                        </label>
                      </td>
                      <td>
                        <IconButton label={t('common.delete')} onClick={() => void remove(p.id)}>
                          <Trash2 size={14} />
                        </IconButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
