/* Левое раскрываемое дерево папок И статей/файлов (в стиле Notion/Confluence) с контекстным меню и drag-and-drop */
import * as React from 'react';
import {
  ChevronDown,
  ChevronRight,
  Edit3,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Home,
  Trash2,
} from 'lucide-react';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui';
import { useT } from '@/i18n';
import { cn } from '@/lib/utils';
import { ItemKindIcon, VisibilityIcon } from './KbBadges';
import { isDescendantFolder, type KbFolder, type KbItem } from './data';

type DragPayload = { type: 'folder' | 'item'; id: string };

export interface KbSidebarTreeProps {
  folders: readonly KbFolder[];
  items: readonly KbItem[];
  selectedFolderId: string | null;
  selectedItemId: string | null;
  onSelectFolder: (folderId: string | null) => void;
  onSelectItem: (item: KbItem) => void;
  onCreateFolder: (parentId: string | null) => void;
  onEditFolder: (folder: KbFolder) => void;
  onDeleteFolder: (folder: KbFolder) => void;
  onCreateNote: (folderId: string | null) => void;
  onMoveFolder: (folderId: string, targetParentId: string | null) => void;
  onMoveItem: (itemId: string, targetFolderId: string | null) => void;
  onDeleteItem: (item: KbItem) => void;
}

export function KbSidebarTree({
  folders,
  items,
  selectedFolderId,
  selectedItemId,
  onSelectFolder,
  onSelectItem,
  onCreateFolder,
  onEditFolder,
  onDeleteFolder,
  onCreateNote,
  onMoveFolder,
  onMoveItem,
  onDeleteItem,
}: KbSidebarTreeProps) {
  const t = useT();
  const [expanded, setExpanded] = React.useState<Set<string>>(() => new Set());
  const [dragOverId, setDragOverId] = React.useState<string | null>(null);

  const foldersByParent = React.useMemo(() => {
    const map = new Map<string | null, KbFolder[]>();
    for (const f of folders) {
      const list = map.get(f.parentId) ?? [];
      list.push(f);
      map.set(f.parentId, list);
    }
    return map;
  }, [folders]);

  const itemsByFolder = React.useMemo(() => {
    const map = new Map<string | null, KbItem[]>();
    for (const it of items) {
      const list = map.get(it.folderId) ?? [];
      list.push(it);
      map.set(it.folderId, list);
    }
    return map;
  }, [items]);

  const toggle = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const readDrag = (e: React.DragEvent): DragPayload | null => {
    try {
      const raw = e.dataTransfer.getData('application/x-kb-node');
      return raw ? (JSON.parse(raw) as DragPayload) : null;
    } catch {
      return null;
    }
  };

  const handleDropOnFolder = (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverId(null);
    const payload = readDrag(e);
    if (!payload) return;
    if (payload.type === 'item') {
      onMoveItem(payload.id, targetFolderId);
    } else if (payload.type === 'folder') {
      if (payload.id === targetFolderId) return;
      if (targetFolderId && isDescendantFolder(folders, targetFolderId, payload.id)) return;
      onMoveFolder(payload.id, targetFolderId);
    }
    if (targetFolderId) {
      setExpanded(prev => new Set(prev).add(targetFolderId));
    }
  };

  const renderBranch = (parentId: string | null, depth: number): React.ReactNode => {
    const childFolders = foldersByParent.get(parentId) ?? [];
    const childItems = itemsByFolder.get(parentId) ?? [];

    return (
      <>
        {childFolders.map(folder => {
          const isOpen = expanded.has(folder.id);
          const isSelected = selectedItemId === null && selectedFolderId === folder.id;
          const isDropTarget = dragOverId === folder.id;
          const hasChildren =
            (foldersByParent.get(folder.id)?.length ?? 0) > 0 || (itemsByFolder.get(folder.id)?.length ?? 0) > 0;

          return (
            <div key={folder.id}>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div
                    draggable
                    onDragStart={e => {
                      e.dataTransfer.setData('application/x-kb-node', JSON.stringify({ type: 'folder', id: folder.id }));
                      e.dataTransfer.effectAllowed = 'move';
                    }}
                    onDragOver={e => {
                      if (e.dataTransfer.types.includes('application/x-kb-node')) {
                        e.preventDefault();
                        setDragOverId(folder.id);
                      }
                    }}
                    onDragLeave={() => setDragOverId(prev => (prev === folder.id ? null : prev))}
                    onDrop={e => handleDropOnFolder(e, folder.id)}
                    onClick={() => {
                      onSelectFolder(folder.id);
                      if (!isOpen && hasChildren) toggle(folder.id);
                    }}
                    style={{ paddingLeft: 8 + depth * 14 }}
                    className={cn(
                      'group flex items-center gap-1.5 pr-2 py-1.5 rounded-md text-[13px] cursor-pointer select-none transition-colors',
                      isSelected ? 'bg-brand/12 text-text font-medium' : 'text-text/90 hover:bg-surface-2',
                      isDropTarget && 'ring-1 ring-brand bg-brand/10',
                    )}
                  >
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation();
                        toggle(folder.id);
                      }}
                      className="size-4 grid place-items-center text-[var(--text-3)] hover:text-text shrink-0"
                      aria-label={folder.name}
                    >
                      {hasChildren ? (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : <span className="w-3" />}
                    </button>
                    {isOpen ? <FolderOpen size={15} className="shrink-0 text-amber-500" /> : <Folder size={15} className="shrink-0 text-amber-500" />}
                    <span className="trunc flex-1">{folder.name}</span>
                    <VisibilityIcon visibility={folder.visibility} size={12} />
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem icon={<FolderPlus size={14} />} onSelect={() => onCreateFolder(folder.id)}>
                    {t('kb.tree.newSubfolder')}
                  </ContextMenuItem>
                  <ContextMenuItem icon={<FilePlus2 size={14} />} onSelect={() => onCreateNote(folder.id)}>
                    {t('kb.tree.newNoteHere')}
                  </ContextMenuItem>
                  <ContextMenuItem icon={<Edit3 size={14} />} onSelect={() => onEditFolder(folder)}>
                    {t('kb.tree.editAccess')}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                  <ContextMenuItem danger icon={<Trash2 size={14} />} onSelect={() => onDeleteFolder(folder)}>
                    {t('kb.tree.deleteFolder')}
                  </ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
              {isOpen && renderBranch(folder.id, depth + 1)}
            </div>
          );
        })}

        {childItems.map(item => {
          const active = selectedItemId === item.id;
          return (
            <ContextMenu key={item.id}>
              <ContextMenuTrigger asChild>
                <div
                  draggable
                  onDragStart={e => {
                    e.dataTransfer.setData('application/x-kb-node', JSON.stringify({ type: 'item', id: item.id }));
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onClick={() => onSelectItem(item)}
                  style={{ paddingLeft: 26 + depth * 14 }}
                  className={cn(
                    'flex items-center gap-2 pr-2 py-1.5 rounded-md text-[13px] cursor-pointer select-none transition-colors',
                    active ? 'bg-brand/12 text-text font-medium' : 'text-[var(--text-2)] hover:text-text hover:bg-surface-2',
                  )}
                >
                  <ItemKindIcon kind={item.kind} size={14} />
                  <span className="trunc flex-1">{item.title}</span>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent>
                {item.folderId && (
                  <ContextMenuItem onSelect={() => onMoveItem(item.id, null)}>
                    {t('kb.tree.moveToRoot')}
                  </ContextMenuItem>
                )}
                <ContextMenuItem danger icon={<Trash2 size={14} />} onSelect={() => onDeleteItem(item)}>
                  {t('kb.tree.deleteItem')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          );
        })}
      </>
    );
  };

  return (
    <aside className="w-[280px] shrink-0 border-r border-border bg-surface flex flex-col min-h-0">
      <div
        onDragOver={e => {
          if (e.dataTransfer.types.includes('application/x-kb-node')) {
            e.preventDefault();
            setDragOverId('__root__');
          }
        }}
        onDragLeave={() => setDragOverId(prev => (prev === '__root__' ? null : prev))}
        onDrop={e => handleDropOnFolder(e, null)}
        className="p-2 border-b border-border/60"
      >
        <button
          type="button"
          onClick={() => onSelectFolder(null)}
          className={cn(
            'w-full flex items-center gap-2 px-2.5 py-1.5 rounded-md text-[13px] font-medium transition-colors',
            selectedItemId === null && selectedFolderId === null
              ? 'bg-brand/12 text-text'
              : 'text-[var(--text-2)] hover:text-text hover:bg-surface-2',
            dragOverId === '__root__' && 'ring-1 ring-brand bg-brand/10',
          )}
        >
          <Home size={14} />
          <span className="trunc">{t('kb.root')}</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
        {folders.length === 0 && items.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs muted">{t('kb.tree.empty')}</div>
        ) : (
          renderBranch(null, 0)
        )}
      </div>
    </aside>
  );
}
