/* Просмотрщик и редактор документа раздела «Документы»: note (TipTap), pdf, video (HTTP Range), docx/file */
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { KbIndexStatus, KbItemKind } from '@erp/shared';
import { Check, CircleAlert, Download, File, Film, FolderOpen, Loader2, RotateCw, Trash2 } from 'lucide-react';
import { Badge, Button, ConfirmDialog, EmptyState, IconButton, Skeleton, Textarea, toast, type Tone } from '@/components/ui';
import { API_BASE, errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { KbNoteEditor } from './KbNoteEditor';
import { KbPdfViewer } from './KbPdfViewer';
import { KbDocxViewer } from './KbDocxViewer';
import { KbXlsxViewer } from './KbXlsxViewer';
import './kb-editor.css';

export interface KbItemViewerProps {
  itemId: string;
  onSelectFolder: (folderId: string | null) => void;
  onDeleted: () => void;
}

export interface KbItemDetail {
  id: string;
  folderId: string | null;
  title: string;
  kind: KbItemKind;
  description: string;
  mimeType: string;
  sizeBytes: number;
  indexStatus: KbIndexStatus;
  indexError?: string | null;
  plainText: string;
  content?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

const KIND_META: Record<KbItemKind, { label: string; tone: Tone }> = {
  note: { label: 'Заметка', tone: 'accent' },
  pdf: { label: 'PDF', tone: 'red' },
  docx: { label: 'DOCX', tone: 'violet' },
  video: { label: 'Видео', tone: 'amber' },
  file: { label: 'Файл', tone: 'neutral' },
};

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 Б';
  const units = ['Б', 'КБ', 'МБ', 'ГБ'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function IndexStatusBadge({ status, error, onRetry, retrying }: { status: KbIndexStatus; error?: string | null; onRetry?: () => void; retrying?: boolean }) {
  if (status === 'ready') return <Badge tone="green">✓ Проиндексирован</Badge>;
  if (status === 'pending') return <Badge tone="amber">Индексация...</Badge>;
  return (
    <span className="inline-flex items-center gap-1">
      <Badge tone="red" title={error || ''}>
        Ошибка
      </Badge>
      {onRetry && (
        <IconButton size="xs" label="Повторить индексацию" disabled={retrying} onClick={onRetry}>
          <RotateCw size={12} className={retrying ? 'animate-spin' : undefined} />
        </IconButton>
      )}
    </span>
  );
}

export function KbItemViewer({ itemId, onSelectFolder, onDeleted }: KbItemViewerProps) {
  const ws = useWsId();
  const query = useQuery({
    queryKey: ['ws', ws, 'kb', 'item', itemId],
    queryFn: () => call<KbItemDetail>(ws, 'GET', `/kb/items/${itemId}`),
    refetchInterval: q => (q.state.data?.indexStatus === 'pending' ? 3000 : false),
  });

  if (query.isError) {
    return (
      <div className="kb-viewer-body">
        <EmptyState
          icon={<CircleAlert size={20} />}
          error
          title="Не удалось загрузить документ"
          action={
            <Button size="sm" onClick={() => query.refetch()}>
              Повторить
            </Button>
          }
        >
          {errorMessage(query.error)}
        </EmptyState>
      </div>
    );
  }

  if (query.isPending || !query.data) {
    return (
      <div className="kb-viewer-body">
        <Skeleton w="100%" h={52} style={{ marginBottom: 16 }} />
        <Skeleton w="100%" h={420} />
      </div>
    );
  }

  return <KbItemViewerInner key={query.data.id} item={query.data} onSelectFolder={onSelectFolder} onDeleted={onDeleted} />;
}

interface PatchPayload {
  title?: string;
  description?: string;
  content?: Record<string, unknown>;
  plainText?: string;
}

function KbItemViewerInner({ item, onSelectFolder, onDeleted }: { item: KbItemDetail; onSelectFolder: (folderId: string | null) => void; onDeleted: () => void }) {
  const ws = useWsId();
  const qc = useQueryClient();

  const [title, setTitle] = React.useState(item.title);
  const [description, setDescription] = React.useState(item.description ?? '');
  const [saveState, setSaveState] = React.useState<'saved' | 'saving' | 'error'>('saved');
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [deleting, setDeleting] = React.useState(false);
  const [retryingIndex, setRetryingIndex] = React.useState(false);

  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingRef = React.useRef<PatchPayload | null>(null);
  const mountedRef = React.useRef(true);

  const commitPatch = React.useCallback(
    async (payload: PatchPayload) => {
      try {
        await call(ws, 'PATCH', `/kb/items/${item.id}`, payload);
        if (mountedRef.current && !pendingRef.current) setSaveState('saved');
        void qc.invalidateQueries({ queryKey: ['ws', ws, 'kb'] });
      } catch (err) {
        if (mountedRef.current) {
          setSaveState('error');
          toast.error(errorMessage(err));
        }
      }
    },
    [item.id, qc, ws],
  );

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      if (pendingRef.current) {
        const snap = pendingRef.current;
        pendingRef.current = null;
        void call(ws, 'PATCH', `/kb/items/${item.id}`, snap);
      }
    };
  }, [item.id, ws]);

  const scheduleSave = React.useCallback(
    (patch: PatchPayload) => {
      pendingRef.current = { ...(pendingRef.current ?? {}), ...patch };
      setSaveState('saving');
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        const snap = pendingRef.current;
        pendingRef.current = null;
        if (snap) void commitPatch(snap);
      }, 1200);
    },
    [commitPatch],
  );

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    const trimmed = nextTitle.trim();
    if (trimmed) scheduleSave({ title: trimmed });
  };

  const handleDescriptionChange = (nextDesc: string) => {
    setDescription(nextDesc);
    scheduleSave({ description: nextDesc });
  };

  const handleNoteChange = React.useCallback(
    ({ content, plainText }: { content: Record<string, unknown>; plainText: string }) => {
      const trimmed = title.trim() || item.title;
      scheduleSave({ title: trimmed, content, plainText });
    },
    [item.title, scheduleSave, title],
  );

  const handleDelete = async () => {
    setDeleting(true);
    try {
      if (timerRef.current) clearTimeout(timerRef.current);
      pendingRef.current = null;
      await call(ws, 'DELETE', `/kb/items/${item.id}`);
      void qc.invalidateQueries({ queryKey: ['ws', ws, 'kb'] });
      toast.success('Документ удалён');
      onDeleted();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      if (mountedRef.current) setDeleting(false);
    }
  };

  const handleRetryIndex = async () => {
    setRetryingIndex(true);
    try {
      await call(ws, 'PATCH', `/kb/items/${item.id}`, { title: item.title });
      void qc.invalidateQueries({ queryKey: ['ws', ws, 'kb'] });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      if (mountedRef.current) setRetryingIndex(false);
    }
  };

  const kindInfo = KIND_META[item.kind] ?? KIND_META.file;
  const fileUrl = `${API_BASE()}/kb/items/${item.id}/file?workspace=${encodeURIComponent(ws)}`;
  const downloadUrl = `${fileUrl}&download=1`;
  const isSpreadsheet =
    item.kind === 'file' &&
    (item.mimeType.includes('spreadsheet') ||
      item.mimeType.includes('excel') ||
      item.mimeType.includes('text/csv') ||
      /\.(xlsx|xls|csv)$/i.test(item.title));
  const isFullBleed = item.kind === 'pdf' || item.kind === 'docx' || isSpreadsheet;

  return (
    <div className="kb-viewer">
      <div className="kb-viewer-header">
        <input
          type="text"
          className="kb-title-input"
          value={title}
          onChange={e => handleTitleChange(e.target.value)}
          aria-label="Название документа"
          placeholder="Без названия"
        />

        <div className="kb-viewer-meta">
          <Badge tone={kindInfo.tone}>{kindInfo.label}</Badge>
          {item.sizeBytes > 0 && <span>{formatBytes(item.sizeBytes)}</span>}
          <IndexStatusBadge status={item.indexStatus} error={item.indexError} onRetry={() => void handleRetryIndex()} retrying={retryingIndex} />

          <span className="kb-save-state" aria-live="polite">
            {saveState === 'saving' && (
              <>
                <Loader2 size={12} className="animate-spin" />
                Сохранение...
              </>
            )}
            {saveState === 'saved' && (
              <>
                <Check size={12} />
                Сохранено
              </>
            )}
            {saveState === 'error' && <span style={{ color: 'var(--red)' }}>Ошибка сохранения</span>}
          </span>
        </div>

        <div className="row" style={{ gap: 6 }}>
          {item.folderId && (
            <Button variant="ghost" size="sm" onClick={() => onSelectFolder(item.folderId)} title="Перейти к папке">
              <FolderOpen size={14} />
              Папка
            </Button>
          )}
          {item.kind !== 'note' && (
            <Button asChild variant="secondary" size="sm">
              <a href={downloadUrl} download>
                <Download size={14} />
                Скачать
              </a>
            </Button>
          )}
          <Button variant="danger-ghost" size="sm" loading={deleting} onClick={() => setConfirmOpen(true)}>
            <Trash2 size={14} />
            Удалить
          </Button>
        </div>
      </div>

      <div className={isFullBleed ? 'kb-viewer-body kb-viewer-body--pdf' : 'kb-viewer-body'}>
        {item.kind === 'note' && <KbNoteEditor initialContent={item.content ?? null} onChange={handleNoteChange} />}

        {item.kind === 'pdf' && <KbPdfViewer fileUrl={fileUrl} downloadUrl={downloadUrl} title={title || item.title} />}

        {item.kind === 'docx' && <KbDocxViewer fileUrl={fileUrl} downloadUrl={downloadUrl} plainText={item.plainText} />}

        {isSpreadsheet && <KbXlsxViewer fileUrl={fileUrl} downloadUrl={downloadUrl} />}

        {item.kind === 'video' && (
          <div className="kb-viewer-stack">
            <video controls preload="metadata" src={fileUrl} className="kb-video-player" />
            <div>
              <div className="kb-section-label">Описание / заметки к видео</div>
              <Textarea
                rows={4}
                value={description}
                onChange={e => handleDescriptionChange(e.target.value)}
                placeholder="Добавьте описание, таймкоды или ключевые тезисы для поиска и AI..."
              />
            </div>
          </div>
        )}

        {item.kind === 'file' && !isSpreadsheet && (
          <div className="kb-viewer-stack">
            <div className="kb-file-card">
              <div className="kb-file-card-main">
                <div className="kb-file-icon">
                  {item.mimeType.startsWith('video/') ? <Film size={22} /> : <File size={22} />}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 'var(--fs-md)' }}>{title || item.title}</div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--text-3)' }}>
                    {[item.mimeType || kindInfo.label, item.sizeBytes > 0 ? formatBytes(item.sizeBytes) : null].filter(Boolean).join(' · ')}
                  </div>
                </div>
              </div>
              <Button asChild variant="primary" size="sm">
                <a href={downloadUrl} download>
                  <Download size={14} />
                  Скачать
                </a>
              </Button>
            </div>

            <div>
              <div className="kb-section-label">Описание</div>
              <Textarea
                rows={3}
                value={description}
                onChange={e => handleDescriptionChange(e.target.value)}
                placeholder="Добавьте описание файла..."
              />
            </div>

            <div>
              <div className="kb-section-label">Извлечённый текст документа</div>
              {item.plainText ? (
                <div className="kb-extracted-text">{item.plainText}</div>
              ) : (
                <div className="kb-extracted-text" style={{ color: 'var(--text-4)' }}>
                  {item.indexStatus === 'pending' ? 'Идёт извлечение текста и индексация...' : 'Текст документа не извлечён.'}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Удалить документ?"
        description={`Документ «${title || item.title}» будет удалён без возможности восстановления.`}
        confirmLabel="Удалить"
        danger
        onConfirm={() => {
          void handleDelete();
        }}
      />
    </div>
  );
}
