/* Раздел «Документы» (/documents): левое дерево папок и статей, просмотр папки, загрузчик файлов, FTS/AI RAG поиск и просмотрщик документа */
import * as React from 'react';
import { useSearchParams } from 'react-router';
import { ChevronRight, FilePlus2, FolderPlus, Home, Search, Sparkles, Upload } from 'lucide-react';
import { Button, ConfirmDialog, Input, Segmented, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { KbFolderContent, type UploadProgressItem } from './KbFolderContent';
import { KbFolderDialog } from './KbFolderDialog';
import { KbItemViewer } from './KbItemViewer';
import { KbSearchPanel, type KbSearchMode } from './KbSearchPanel';
import { KbSidebarTree } from './KbSidebarTree';
import { getFolderPath, useKbApi, useKbTree, type KbFolder, type KbItem } from './data';

export function KbPage() {
  const t = useT();
  const api = useKbApi();
  const treeQuery = useKbTree();
  const [searchParams, setSearchParams] = useSearchParams();

  const selectedFolderId = searchParams.get('folder') || null;
  const selectedItemId = searchParams.get('item') || null;

  const [searchMode, setSearchMode] = React.useState<KbSearchMode>('fts');
  const [searchText, setSearchText] = React.useState('');
  const [searchActive, setSearchActive] = React.useState(false);

  const [folderDialog, setFolderDialog] = React.useState<{
    open: boolean;
    editing: KbFolder | null;
    defaultParentId: string | null;
  }>({ open: false, editing: null, defaultParentId: null });

  const [confirmDeleteFolder, setConfirmDeleteFolder] = React.useState<KbFolder | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = React.useState<KbItem | null>(null);
  const [uploads, setUploads] = React.useState<UploadProgressItem[]>([]);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const folders = treeQuery.data?.folders ?? [];
  const items = treeQuery.data?.items ?? [];

  const selectFolder = React.useCallback(
    (folderId: string | null) => {
      setSearchActive(false);
      setSearchParams(prev => {
        const next = new URLSearchParams(prev);
        next.delete('item');
        if (folderId) next.set('folder', folderId);
        else next.delete('folder');
        return next;
      });
    },
    [setSearchParams],
  );

  const selectItem = React.useCallback(
    (itemId: string, folderId?: string | null) => {
      setSearchActive(false);
      setSearchParams(prev => {
        const next = new URLSearchParams(prev);
        next.set('item', itemId);
        if (folderId !== undefined) {
          if (folderId) next.set('folder', folderId);
          else next.delete('folder');
        }
        return next;
      });
    },
    [setSearchParams],
  );

  const currentFolder = React.useMemo(
    () => (selectedFolderId ? folders.find(f => f.id === selectedFolderId) ?? null : null),
    [folders, selectedFolderId],
  );
  const selectedItem = React.useMemo(
    () => (selectedItemId ? items.find(it => it.id === selectedItemId) ?? null : null),
    [items, selectedItemId],
  );

  const effectiveFolderId = selectedItem ? selectedItem.folderId : selectedFolderId;
  const breadcrumbs = React.useMemo(() => getFolderPath(folders, effectiveFolderId), [folders, effectiveFolderId]);

  const currentSubfolders = React.useMemo(
    () => folders.filter(f => f.parentId === selectedFolderId),
    [folders, selectedFolderId],
  );
  const currentItems = React.useMemo(
    () => items.filter(it => it.folderId === selectedFolderId),
    [items, selectedFolderId],
  );

  const handleCreateNote = async (folderId: string | null) => {
    const created = await api.createNote({ folderId, title: t('kb.untitledNote') });
    toast.success(t('kb.toast.noteCreated'));
    selectItem(created.id, created.folderId);
  };

  const handleUploadFiles = async (fileList: FileList | File[]) => {
    const list = Array.from(fileList);
    if (list.length === 0) return;
    await Promise.all(
      list.map(async file => {
        const uid = `${file.name}-${Date.now()}-${Math.random()}`;
        setUploads(prev => [...prev, { id: uid, name: file.name, progress: 0 }]);
        try {
          await api.uploadFile(file, { folderId: selectedFolderId }, pct => {
            setUploads(prev => prev.map(u => (u.id === uid ? { ...u, progress: pct } : u)));
          });
          toast.success(t('kb.toast.uploaded', { name: file.name }));
        } finally {
          setUploads(prev => prev.filter(u => u.id !== uid));
        }
      }),
    );
  };

  const handleMoveFolder = async (folderId: string, targetParentId: string | null) => {
    await api.updateFolder(folderId, { parentId: targetParentId });
    toast.success(t('kb.toast.itemMoved'));
  };

  const handleMoveItem = async (itemId: string, targetFolderId: string | null) => {
    await api.updateItem(itemId, { folderId: targetFolderId });
    toast.success(t('kb.toast.itemMoved'));
  };

  return (
    <div className="flex flex-col h-full min-h-0 overflow-hidden bg-bg">
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-border bg-surface shrink-0">
        <nav className="flex items-center gap-1 text-sm min-w-0">
          <button
            type="button"
            onClick={() => selectFolder(null)}
            className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded hover:bg-surface-2 text-[var(--text-2)] hover:text-text transition-colors shrink-0"
          >
            <Home size={14} />
            <span>{t('kb.root')}</span>
          </button>
          {breadcrumbs.map(folder => (
            <React.Fragment key={folder.id}>
              <ChevronRight size={14} className="text-[var(--text-3)] shrink-0" />
              <button
                type="button"
                onClick={() => selectFolder(folder.id)}
                className="px-1.5 py-1 rounded hover:bg-surface-2 text-[var(--text-2)] hover:text-text transition-colors trunc max-w-[160px]"
              >
                {folder.name}
              </button>
            </React.Fragment>
          ))}
          {selectedItem && (
            <>
              <ChevronRight size={14} className="text-[var(--text-3)] shrink-0" />
              <span className="px-1.5 py-1 font-medium text-text trunc max-w-[220px]">{selectedItem.title}</span>
            </>
          )}
        </nav>

        <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-0">
          <div className="flex items-center gap-1.5 flex-1 min-w-[320px] max-w-[620px]">
            <Input
              size="sm"
              className="flex-1 min-w-[220px]"
              icon={searchMode === 'fts' ? <Search size={14} /> : <Sparkles size={14} />}
              placeholder={searchMode === 'fts' ? t('kb.searchPlaceholder') : t('kb.search.ragPlaceholder')}
              value={searchText}
              onChange={e => {
                const v = e.target.value;
                setSearchText(v);
                if (v.trim() && searchMode === 'fts') setSearchActive(true);
                else if (!v.trim()) setSearchActive(false);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && searchText.trim()) setSearchActive(true);
                if (e.key === 'Escape') {
                  setSearchText('');
                  setSearchActive(false);
                }
              }}
            />
            <Segmented
              className="shrink-0 whitespace-nowrap [&>button]:whitespace-nowrap"
              value={searchMode}
              onValueChange={mode => {
                setSearchMode(mode);
                if (searchText.trim()) setSearchActive(true);
              }}
              items={[
                { value: 'fts', label: t('kb.modes.fts') },
                { value: 'rag', label: t('kb.modes.rag') },
              ]}
            />
          </div>

          <Button
            size="sm"
            variant="secondary"
            onClick={() => setFolderDialog({ open: true, editing: null, defaultParentId: selectedFolderId })}
          >
            <FolderPlus size={14} />
            {t('kb.newFolder')}
          </Button>
          <Button size="sm" variant="primary" onClick={() => void handleCreateNote(selectedFolderId)}>
            <FilePlus2 size={14} />
            {t('kb.newNote')}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => fileInputRef.current?.click()}>
            <Upload size={14} />
            {t('kb.upload')}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={e => {
              if (e.target.files?.length) void handleUploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </header>

      <div className="flex flex-1 min-h-0 overflow-hidden">
        {treeQuery.isPending ? (
          <div className="w-[280px] shrink-0 border-r border-border p-3 space-y-2">
            <Skeleton w="100%" h={28} />
            <Skeleton w="85%" h={24} />
            <Skeleton w="75%" h={24} />
            <Skeleton w="90%" h={24} />
          </div>
        ) : (
          <KbSidebarTree
            folders={folders}
            items={items}
            selectedFolderId={selectedFolderId}
            selectedItemId={selectedItemId}
            onSelectFolder={selectFolder}
            onSelectItem={item => selectItem(item.id, item.folderId)}
            onCreateFolder={parentId => setFolderDialog({ open: true, editing: null, defaultParentId: parentId })}
            onEditFolder={folder => setFolderDialog({ open: true, editing: folder, defaultParentId: folder.parentId })}
            onDeleteFolder={setConfirmDeleteFolder}
            onCreateNote={folderId => void handleCreateNote(folderId)}
            onMoveFolder={(folderId, targetParentId) => void handleMoveFolder(folderId, targetParentId)}
            onMoveItem={(itemId, targetFolderId) => void handleMoveItem(itemId, targetFolderId)}
            onDeleteItem={setConfirmDeleteItem}
          />
        )}

        {searchActive && searchText.trim() ? (
          <KbSearchPanel
            mode={searchMode}
            query={searchText}
            currentFolderId={selectedFolderId}
            currentFolderName={currentFolder?.name ?? null}
            onSelectItem={itemId => {
              const found = items.find(it => it.id === itemId);
              selectItem(itemId, found?.folderId);
            }}
            onClose={() => {
              setSearchActive(false);
              setSearchText('');
            }}
          />
        ) : selectedItemId ? (
          <KbItemViewer
            itemId={selectedItemId}
            onSelectFolder={selectFolder}
            onDeleted={() => selectFolder(selectedFolderId)}
          />
        ) : (
          <KbFolderContent
            currentFolderId={selectedFolderId}
            subfolders={currentSubfolders}
            items={currentItems}
            uploads={uploads}
            onOpenFolder={selectFolder}
            onOpenItem={item => selectItem(item.id, item.folderId)}
            onCreateFolder={() => setFolderDialog({ open: true, editing: null, defaultParentId: selectedFolderId })}
            onCreateNote={() => void handleCreateNote(selectedFolderId)}
            onUploadFiles={files => void handleUploadFiles(files)}
            onDeleteItem={setConfirmDeleteItem}
          />
        )}
      </div>

      <KbFolderDialog
        open={folderDialog.open}
        onOpenChange={open => setFolderDialog(prev => ({ ...prev, open }))}
        folders={folders}
        editing={folderDialog.editing}
        defaultParentId={folderDialog.defaultParentId}
      />

      <ConfirmDialog
        open={!!confirmDeleteFolder}
        onOpenChange={open => !open && setConfirmDeleteFolder(null)}
        title={t('kb.confirm.deleteFolderTitle')}
        description={
          confirmDeleteFolder ? t('kb.confirm.deleteFolderDesc', { name: confirmDeleteFolder.name }) : undefined
        }
        confirmLabel={t('kb.confirm.delete')}
        cancelLabel={t('kb.confirm.cancel')}
        danger
        onConfirm={() => {
          if (!confirmDeleteFolder) return;
          const id = confirmDeleteFolder.id;
          void api.deleteFolder(id).then(() => {
            toast.success(t('kb.toast.folderDeleted'));
            if (selectedFolderId === id) selectFolder(confirmDeleteFolder.parentId);
          });
        }}
      />

      <ConfirmDialog
        open={!!confirmDeleteItem}
        onOpenChange={open => !open && setConfirmDeleteItem(null)}
        title={t('kb.confirm.deleteItemTitle')}
        description={confirmDeleteItem ? t('kb.confirm.deleteItemDesc', { name: confirmDeleteItem.title }) : undefined}
        confirmLabel={t('kb.confirm.delete')}
        cancelLabel={t('kb.confirm.cancel')}
        danger
        onConfirm={() => {
          if (!confirmDeleteItem) return;
          const id = confirmDeleteItem.id;
          void api.deleteItem(id).then(() => {
            toast.success(t('kb.toast.itemDeleted'));
            if (selectedItemId === id) selectFolder(selectedFolderId);
          });
        }}
      />
    </div>
  );
}
