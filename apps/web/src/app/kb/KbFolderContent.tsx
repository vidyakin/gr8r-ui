/* Содержимое текущей папки: сетка вложенных папок сверху, список статей/файлов с фильтром по типу, статусом индексации и drag-and-drop загрузкой */
import * as React from 'react';
import type { KbItemKind } from '@erp/shared';
import { FilePlus2, Folder, FolderPlus, Trash2, UploadCloud } from 'lucide-react';
import { Button, EmptyState, IconButton, Progress, Segmented } from '@/components/ui';
import { fmtDateTime, useT } from '@/i18n';
import { cn } from '@/lib/utils';
import { IndexStatusBadge, ItemKindIcon, VisibilityIcon } from './KbBadges';
import { formatBytes, type KbFolder, type KbItem } from './data';

export interface UploadProgressItem {
  id: string;
  name: string;
  progress: number;
}

export interface KbFolderContentProps {
  currentFolderId: string | null;
  subfolders: readonly KbFolder[];
  items: readonly KbItem[];
  uploads: readonly UploadProgressItem[];
  onOpenFolder: (folderId: string) => void;
  onOpenItem: (item: KbItem) => void;
  onCreateFolder: () => void;
  onCreateNote: () => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onDeleteItem: (item: KbItem) => void;
}

type KindFilter = 'all' | KbItemKind;

export function KbFolderContent({
  currentFolderId,
  subfolders,
  items,
  uploads,
  onOpenFolder,
  onOpenItem,
  onCreateFolder,
  onCreateNote,
  onUploadFiles,
  onDeleteItem,
}: KbFolderContentProps) {
  const t = useT();
  const [kindFilter, setKindFilter] = React.useState<KindFilter>('all');
  const [dragActive, setDragActive] = React.useState(false);

  React.useEffect(() => {
    setKindFilter('all');
  }, [currentFolderId]);

  const filteredItems = React.useMemo(
    () => (kindFilter === 'all' ? items : items.filter(it => it.kind === kindFilter)),
    [items, kindFilter],
  );

  const filterOptions: { value: KindFilter; label: string }[] = [
    { value: 'all', label: t('kb.kinds.all') },
    { value: 'note', label: t('kb.kinds.note') },
    { value: 'pdf', label: t('kb.kinds.pdf') },
    { value: 'docx', label: t('kb.kinds.docx') },
    { value: 'video', label: t('kb.kinds.video') },
  ];

  const handleDrop = (e: React.DragEvent) => {
    if (!e.dataTransfer.files?.length) return;
    e.preventDefault();
    setDragActive(false);
    onUploadFiles(e.dataTransfer.files);
  };

  return (
    <div
      className={cn('relative flex-1 overflow-y-auto p-5 space-y-6', dragActive && 'ring-2 ring-inset ring-brand bg-brand/5')}
      onDragOver={e => {
        if (e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragActive(true);
        }
      }}
      onDragLeave={e => {
        if (e.currentTarget === e.target) setDragActive(false);
      }}
      onDrop={handleDrop}
    >
      {dragActive && (
        <div className="pointer-events-none flex items-center justify-center gap-2 rounded-lg border-2 border-dashed border-brand bg-surface/90 p-6 text-sm font-medium text-brand">
          <UploadCloud size={18} />
          {t('kb.folder.dropHint')}
        </div>
      )}

      {uploads.length > 0 && (
        <div className="rounded-lg border border-border bg-surface p-3 space-y-2">
          <div className="text-xs font-medium text-[var(--text-2)]">{t('kb.folder.uploading', { count: uploads.length })}</div>
          {uploads.map(u => (
            <div key={u.id} className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="trunc">{u.name}</span>
                <span className="muted tabular-nums">{u.progress}%</span>
              </div>
              <Progress value={u.progress} />
            </div>
          ))}
        </div>
      )}

      {subfolders.length > 0 && (
        <section>
          <h2 className="sec mb-2.5">{t('kb.folder.subfolders')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
            {subfolders.map(folder => (
              <button
                key={folder.id}
                type="button"
                onClick={() => onOpenFolder(folder.id)}
                className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3 text-left transition-colors hover:border-brand/50 hover:bg-surface-2"
              >
                <span className="size-9 rounded-md bg-amber-500/10 text-amber-500 grid place-items-center shrink-0">
                  <Folder size={18} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-sm font-medium trunc text-text">{folder.name}</span>
                    <VisibilityIcon visibility={folder.visibility} size={12} />
                  </div>
                  <div className="text-xs muted">{t(`kb.visibility.${folder.visibility}`)}</div>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="sec">{t('kb.folder.items')}</h2>
          <Segmented value={kindFilter} onValueChange={setKindFilter} items={filterOptions} />
        </div>

        {filteredItems.length === 0 ? (
          subfolders.length === 0 && kindFilter === 'all' ? (
            <EmptyState
              icon={<UploadCloud size={22} />}
              title={t('kb.folder.emptyTitle')}
              action={
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="primary" onClick={onCreateNote}>
                    <FilePlus2 size={14} />
                    {t('kb.newNote')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={onCreateFolder}>
                    <FolderPlus size={14} />
                    {t('kb.newFolder')}
                  </Button>
                </div>
              }
            >
              {t('kb.folder.emptyHint')}
            </EmptyState>
          ) : (
            <EmptyState size="sm" icon={<FilePlus2 size={18} />} title={t('kb.folder.emptyFiltered')} />
          )
        ) : (
          <div className="rounded-lg border border-border bg-surface divide-y divide-border/60">
            {filteredItems.map(item => (
              <div
                key={item.id}
                onClick={() => onOpenItem(item)}
                className="group flex items-center gap-3 px-3.5 py-2.5 cursor-pointer hover:bg-surface-2 transition-colors"
              >
                <ItemKindIcon kind={item.kind} size={17} />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium text-text trunc">{item.title}</div>
                  <div className="text-xs muted flex items-center gap-2">
                    <span>{t(`kb.kinds.${item.kind}`)}</span>
                    {item.sizeBytes > 0 && <span>· {formatBytes(item.sizeBytes)}</span>}
                    <span>· {fmtDateTime(item.updatedAt)}</span>
                  </div>
                </div>
                <IndexStatusBadge status={item.indexStatus} />
                <IconButton
                  size="sm"
                  label={t('kb.tree.deleteItem')}
                  onClick={e => {
                    e.stopPropagation();
                    onDeleteItem(item);
                  }}
                >
                  <Trash2 size={14} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
