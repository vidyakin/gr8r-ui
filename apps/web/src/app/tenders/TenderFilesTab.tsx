/* Вкладка «Файлы» карточки тендера: загрузка/просмотр/удаление файлов в скрытой папке tenders/<номер> модуля «Документы». */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileText, Trash2, Upload } from 'lucide-react';
import { Button, EmptyState, IconButton, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { API_BASE, errorMessage } from '../data/api';
import { fmtDate } from '../lib/dates';
import { call, useWsId } from '../meta/data';
import { tendersKey } from './data';

interface TenderKbFile {
  id: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
}

function fmtSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function TenderFilesTab({ tenderId, canWrite }: { tenderId: string; canWrite: boolean }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [busy, setBusy] = React.useState(false);

  const qKey = [...tendersKey(ws), 'files', tenderId] as const;
  const q = useQuery({
    queryKey: qKey,
    enabled: !!ws && !!tenderId,
    queryFn: () => call<{ folderId: string | null; items: TenderKbFile[] }>(ws!, 'GET', `/tenders/${tenderId}/files`),
  });

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList?.length || !ws) return;
    setBusy(true);
    try {
      const { folderId } = await call<{ folderId: string }>(ws, 'POST', `/tenders/${tenderId}/files-folder`);
      for (const file of Array.from(fileList)) {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('folderId', folderId);
        fd.append('visibility', 'workspace');
        const res = await fetch(`${API_BASE()}/kb/items/upload`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'X-Workspace-Id': ws },
          body: fd,
        });
        if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      }
      toast.success(t('tenders.files.uploaded'));
      void qc.invalidateQueries({ queryKey: qKey });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const remove = async (id: string) => {
    if (!ws) return;
    try {
      await call<{ ok: true }>(ws, 'DELETE', `/kb/items/${id}`);
      toast.success(t('tenders.files.deleted'));
      void qc.invalidateQueries({ queryKey: qKey });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const items = q.data?.items ?? [];

  return (
    <div className="col" style={{ gap: 12 }}>
      {canWrite && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <input ref={inputRef} type="file" multiple hidden onChange={e => void handleFiles(e.target.files)} />
          <Button variant="primary" disabled={busy} onClick={() => inputRef.current?.click()}>
            <Upload size={14} />
            {busy ? t('tenders.files.uploading') : t('tenders.files.upload')}
          </Button>
        </div>
      )}

      {q.isLoading ? (
        <Skeleton style={{ height: 120, display: 'block', width: '100%' }} />
      ) : items.length === 0 ? (
        <EmptyState
          icon={<FileText size={20} />}
          title={t('tenders.files.empty')}
          action={
            canWrite ? (
              <Button variant="primary" disabled={busy} onClick={() => inputRef.current?.click()}>
                <Upload size={14} />
                {t('tenders.files.upload')}
              </Button>
            ) : undefined
          }
        >
          {t('tenders.files.emptyHint')}
        </EmptyState>
      ) : (
        <div className="table-wrap" style={{ width: '100%' }}>
          <table className="dtbl" style={{ width: '100%' }}>
            <thead>
              <tr>
                <th>{t('tenders.files.colName')}</th>
                <th style={{ width: 120, textAlign: 'right' }}>{t('tenders.files.colSize')}</th>
                <th style={{ width: 140 }}>{t('tenders.files.colDate')}</th>
                <th style={{ width: 88 }} />
              </tr>
            </thead>
            <tbody>
              {items.map(f => (
                <tr key={f.id}>
                  <td>
                    <a
                      href={`${API_BASE()}/kb/items/${f.id}/file?ws=${encodeURIComponent(ws ?? '')}`}
                      target="_blank"
                      rel="noreferrer"
                      className="crm-link row"
                      style={{ gap: 6, alignItems: 'center' }}
                    >
                      <FileText size={14} />
                      <span>{f.title}</span>
                    </a>
                  </td>
                  <td className="muted" style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{fmtSize(f.sizeBytes)}</td>
                  <td className="muted" style={{ whiteSpace: 'nowrap' }}>{fmtDate(f.createdAt.slice(0, 10))}</td>
                  <td>
                    <div className="row" style={{ gap: 4, justifyContent: 'flex-end' }}>
                      <a href={`${API_BASE()}/kb/items/${f.id}/file?ws=${encodeURIComponent(ws ?? '')}`} target="_blank" rel="noreferrer" title={t('tenders.files.download')}>
                        <Download size={14} />
                      </a>
                      {canWrite && (
                        <IconButton label={t('common.delete')} onClick={() => void remove(f.id)}>
                          <Trash2 size={14} />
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
    </div>
  );
}
