/* Выгрузка и загрузка изолированного архива данных воркспейса (.erp.jsonl.gz) для бэкапа и переноса на свой сервер. */
import * as React from 'react';
import { useNavigate } from 'react-router';
import { Download, Upload } from 'lucide-react';
import { Alert, Button, Dialog, DialogClose, DialogContent, Field, Input, Radio, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { API_BASE, ApiError, errorMessage } from '../data/api';
import { useSession } from '../data/session';
import { SRow } from './parts';

export function WorkspaceBackupBlock({ workspaceId, workspaceSlug }: { workspaceId: string; workspaceSlug: string }) {
  const t = useT();
  const session = useSession();
  const navigate = useNavigate();
  const [exporting, setExporting] = React.useState(false);
  const [importOpen, setImportOpen] = React.useState(false);
  const [file, setFile] = React.useState<File | null>(null);
  const [mode, setMode] = React.useState<'new' | 'replace'>('new');
  const [confirmSlug, setConfirmSlug] = React.useState('');
  const [importing, setImporting] = React.useState(false);
  const fileRef = React.useRef<HTMLInputElement>(null);

  const downloadBackup = async () => {
    setExporting(true);
    try {
      const res = await fetch(`${API_BASE()}/workspaces/${workspaceId}/export`, { credentials: 'include' });
      if (!res.ok) {
        let code = 'error';
        let message = res.statusText;
        try {
          const body = (await res.json()) as { error?: { code?: string; message?: string } };
          code = body.error?.code ?? code;
          message = body.error?.message ?? message;
        } catch {
          /* ignore */
        }
        throw new ApiError(res.status, code, message);
      }
      const disp = res.headers.get('content-disposition') ?? '';
      const m = /filename="([^"]+)"/.exec(disp);
      const filename = m?.[1] ?? `futureerp-${workspaceSlug}.erp.jsonl.gz`;
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast.success(t('settings.workspace.backupExported'));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setExporting(false);
    }
  };

  const runImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setImporting(true);
    try {
      const form = new FormData();
      form.set('file', file);
      form.set('mode', mode);
      if (mode === 'replace') form.set('confirmSlug', confirmSlug.trim());
      const res = await fetch(`${API_BASE()}/workspaces/${workspaceId}/import`, {
        method: 'POST',
        credentials: 'include',
        body: form,
      });
      const body = (await res.json().catch(() => null)) as
        | { workspaceId?: string; name?: string; slug?: string; error?: { code?: string; message?: string } }
        | null;
      if (!res.ok) {
        throw new ApiError(res.status, body?.error?.code ?? 'error', body?.error?.message ?? res.statusText);
      }
      await session.refreshWorkspaces();
      if (body?.workspaceId) session.switchWorkspace(body.workspaceId);
      toast.success(t('settings.workspace.backupImported', { name: body?.name ?? body?.slug ?? '' }));
      setImportOpen(false);
      setFile(null);
      setConfirmSlug('');
      navigate('/');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setImporting(false);
    }
  };

  const canSubmitImport = !!file && (mode === 'new' || confirmSlug.trim().toLowerCase() === workspaceSlug.toLowerCase());

  return (
    <div className="sblock">
      <h2>{t('settings.workspace.backupTitle')}</h2>
      <SRow t={t('settings.workspace.backupExportTitle')} d={t('settings.workspace.backupExportHint')}>
        <Button variant="secondary" loading={exporting} onClick={() => void downloadBackup()}>
          <Download size={14} />
          {t('settings.workspace.backupExportBtn')}
        </Button>
      </SRow>
      <SRow t={t('settings.workspace.backupImportTitle')} d={t('settings.workspace.backupImportHint')}>
        <Button
          variant="secondary"
          onClick={() => {
            setFile(null);
            setMode('new');
            setConfirmSlug('');
            setImportOpen(true);
          }}
        >
          <Upload size={14} />
          {t('settings.workspace.backupImportBtn')}
        </Button>
      </SRow>

      <Dialog open={importOpen} onOpenChange={v => !importing && setImportOpen(v)}>
        <DialogContent
          title={t('settings.workspace.backupImportDialogTitle')}
          description={t('settings.workspace.backupImportDialogLead')}
          style={{ maxWidth: 520 }}
        >
          <form onSubmit={runImport} className="stack" style={{ gap: 14 }}>
            <Field label={t('settings.workspace.backupFileLabel')}>
              {() => (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".jsonl,.gz,.erp.jsonl,.erp.jsonl.gz"
                    style={{ display: 'none' }}
                    onChange={e => setFile(e.target.files?.[0] ?? null)}
                  />
                  <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()}>
                    <Upload size={14} />
                    {t('settings.workspace.backupPickFile')}
                  </Button>
                  <span className="muted trunc" style={{ fontSize: 13 }}>
                    {file ? file.name : t('settings.workspace.backupNoFile')}
                  </span>
                </div>
              )}
            </Field>

            <div className="stack" style={{ gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <Radio name="backup-mode" checked={mode === 'new'} onChange={() => setMode('new')} />
                <div>
                  <div style={{ fontWeight: 500 }}>{t('settings.workspace.backupModeNew')}</div>
                  <div className="faint" style={{ fontSize: 12 }}>{t('settings.workspace.backupModeNewHint')}</div>
                </div>
              </label>
              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 13 }}>
                <Radio name="backup-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
                <div>
                  <div style={{ fontWeight: 500 }}>{t('settings.workspace.backupModeReplace')}</div>
                  <div className="faint" style={{ fontSize: 12 }}>{t('settings.workspace.backupModeReplaceHint')}</div>
                </div>
              </label>
            </div>

            {mode === 'replace' && (
              <>
                <Alert tone="danger">{t('settings.workspace.backupReplaceWarn', { slug: workspaceSlug })}</Alert>
                <Field label={t('settings.workspace.backupConfirmSlug', { slug: workspaceSlug })}>
                  {ids => <Input {...ids} value={confirmSlug} onChange={e => setConfirmSlug(e.target.value)} placeholder={workspaceSlug} />}
                </Field>
              </>
            )}

            <div className="dlg-ft">
              <DialogClose asChild>
                <Button type="button" variant="ghost" disabled={importing}>{t('common.cancel')}</Button>
              </DialogClose>
              <Button type="submit" variant={mode === 'replace' ? 'danger' : 'primary'} loading={importing} disabled={!canSubmitImport}>
                {t('settings.workspace.backupImportConfirm')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
