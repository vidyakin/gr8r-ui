/* WYSIWYG-редактор заметок на TipTap: панель инструментов, таблицы, чек-листы, ссылки и slash-меню `/` */
import * as React from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Link from '@tiptap/extension-link';
import {
  Bold,
  CheckSquare,
  Code,
  FileCode,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Strikethrough,
  Table as TableIcon,
  Undo2,
} from 'lucide-react';
import { IconButton } from '@/components/ui';
import './kb-editor.css';

export interface KbNoteEditorProps {
  initialContent: Record<string, unknown> | null;
  onChange: (payload: { content: Record<string, unknown>; plainText: string }) => void;
  editable?: boolean;
}

interface SlashItem {
  id: string;
  label: string;
  keywords: string;
  icon: React.ReactNode;
  run: (editor: Editor) => void;
}

const SLASH_ITEMS: SlashItem[] = [
  { id: 'h1', label: 'Заголовок 1', keywords: 'h1 heading заголовок', icon: <Heading1 size={15} />, run: e => e.chain().focus().toggleHeading({ level: 1 }).run() },
  { id: 'h2', label: 'Заголовок 2', keywords: 'h2 heading заголовок', icon: <Heading2 size={15} />, run: e => e.chain().focus().toggleHeading({ level: 2 }).run() },
  { id: 'h3', label: 'Заголовок 3', keywords: 'h3 heading заголовок', icon: <Heading3 size={15} />, run: e => e.chain().focus().toggleHeading({ level: 3 }).run() },
  { id: 'bullet', label: 'Маркированный список', keywords: 'ul bullet list список', icon: <List size={15} />, run: e => e.chain().focus().toggleBulletList().run() },
  { id: 'ordered', label: 'Нумерованный список', keywords: 'ol ordered list список', icon: <ListOrdered size={15} />, run: e => e.chain().focus().toggleOrderedList().run() },
  { id: 'task', label: 'Чек-лист', keywords: 'todo task check чекбокс', icon: <CheckSquare size={15} />, run: e => e.chain().focus().toggleTaskList().run() },
  { id: 'table', label: 'Таблица (3×3)', keywords: 'table таблица', icon: <TableIcon size={15} />, run: e => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: 'code', label: 'Блок кода', keywords: 'code блок кода', icon: <FileCode size={15} />, run: e => e.chain().focus().toggleCodeBlock().run() },
  { id: 'quote', label: 'Цитата', keywords: 'quote цитата', icon: <Quote size={15} />, run: e => e.chain().focus().toggleBlockquote().run() },
  { id: 'hr', label: 'Разделитель', keywords: 'hr divider разделитель', icon: <Minus size={15} />, run: e => e.chain().focus().setHorizontalRule().run() },
];

interface SlashState {
  open: boolean;
  query: string;
  from: number;
  to: number;
  top: number;
  left: number;
  index: number;
}

const CLOSED_SLASH: SlashState = { open: false, query: '', from: 0, to: 0, top: 0, left: 0, index: 0 };

function detectSlash(editor: Editor): SlashState | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if (!$from.parent.isTextblock) return null;
  const textBefore = $from.parent.textBetween(0, $from.parentOffset, undefined, '\ufffc');
  const match = textBefore.match(/^\/([^\s]*)$/);
  if (!match) return null;
  const coords = editor.view.coordsAtPos($from.pos);
  return {
    open: true,
    query: match[1].toLowerCase(),
    from: $from.pos - match[0].length,
    to: $from.pos,
    top: Math.min(coords.bottom + 6, window.innerHeight - 310),
    left: Math.min(coords.left, window.innerWidth - 250),
    index: 0,
  };
}

export function KbNoteEditor({ initialContent, onChange, editable = true }: KbNoteEditorProps) {
  const [slash, setSlash] = React.useState<SlashState>(CLOSED_SLASH);
  const slashRef = React.useRef(slash);
  slashRef.current = slash;

  const onChangeRef = React.useRef(onChange);
  onChangeRef.current = onChange;

  const filteredItems = React.useMemo(() => {
    if (!slash.open) return [];
    const q = slash.query;
    if (!q) return SLASH_ITEMS;
    return SLASH_ITEMS.filter(item => item.label.toLowerCase().includes(q) || item.keywords.includes(q));
  }, [slash.open, slash.query]);

  const filteredRef = React.useRef(filteredItems);
  filteredRef.current = filteredItems;

  const applySlashItem = React.useCallback((ed: Editor, item: SlashItem, state: SlashState) => {
    ed.chain().focus().deleteRange({ from: state.from, to: state.to }).run();
    item.run(ed);
    setSlash(CLOSED_SLASH);
  }, []);

  const editor = useEditor({
    editable,
    immediatelyRender: false,
    content: initialContent ?? { type: 'doc', content: [{ type: 'paragraph' }] },
    extensions: [
      StarterKit.configure({ link: false, heading: { levels: [1, 2, 3] } }),
      Placeholder.configure({ placeholder: 'Начните писать или введите / для команд...' }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({ openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' } }),
    ],
    editorProps: {
      handleKeyDown: (_view, event) => {
        const s = slashRef.current;
        const items = filteredRef.current;
        if (!s.open) return false;
        if (event.key === 'Escape') {
          event.preventDefault();
          setSlash(CLOSED_SLASH);
          return true;
        }
        if (event.key === 'ArrowDown' && items.length > 0) {
          event.preventDefault();
          setSlash(prev => ({ ...prev, index: (prev.index + 1) % items.length }));
          return true;
        }
        if (event.key === 'ArrowUp' && items.length > 0) {
          event.preventDefault();
          setSlash(prev => ({ ...prev, index: (prev.index - 1 + items.length) % items.length }));
          return true;
        }
        if (event.key === 'Enter' && items.length > 0) {
          event.preventDefault();
          const chosen = items[s.index] ?? items[0];
          if (chosen && editor) applySlashItem(editor, chosen, s);
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      onChangeRef.current({
        content: ed.getJSON() as Record<string, unknown>,
        plainText: ed.getText(),
      });
      const nextSlash = detectSlash(ed);
      setSlash(nextSlash ?? CLOSED_SLASH);
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const nextSlash = detectSlash(ed);
      if (!nextSlash) setSlash(CLOSED_SLASH);
    },
  });

  const handleLink = () => {
    if (!editor) return;
    if (editor.isActive('link')) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const url = window.prompt('URL ссылки:', 'https://');
    if (url && url.trim()) {
      editor.chain().focus().setLink({ href: url.trim() }).run();
    }
  };

  if (!editor) return null;

  return (
    <div className="kb-note-wrap">
      {editable && (
        <div className="kb-toolbar" role="toolbar" aria-label="Форматирование текста">
          <IconButton size="sm" label="Отменить" shortcut="⌘Z" disabled={!editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>
            <Undo2 size={15} />
          </IconButton>
          <IconButton size="sm" label="Повторить" shortcut="⌘⇧Z" disabled={!editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>
            <Redo2 size={15} />
          </IconButton>
          <span className="kb-toolbar-sep" />
          <IconButton size="sm" label="Жирный" shortcut="⌘B" active={editor.isActive('bold')} onClick={() => editor.chain().focus().toggleBold().run()}>
            <Bold size={15} />
          </IconButton>
          <IconButton size="sm" label="Курсив" shortcut="⌘I" active={editor.isActive('italic')} onClick={() => editor.chain().focus().toggleItalic().run()}>
            <Italic size={15} />
          </IconButton>
          <IconButton size="sm" label="Зачёркнутый" active={editor.isActive('strike')} onClick={() => editor.chain().focus().toggleStrike().run()}>
            <Strikethrough size={15} />
          </IconButton>
          <IconButton size="sm" label="Встроенный код" active={editor.isActive('code')} onClick={() => editor.chain().focus().toggleCode().run()}>
            <Code size={15} />
          </IconButton>
          <span className="kb-toolbar-sep" />
          <IconButton size="sm" label="Заголовок 1" active={editor.isActive('heading', { level: 1 })} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}>
            <Heading1 size={15} />
          </IconButton>
          <IconButton size="sm" label="Заголовок 2" active={editor.isActive('heading', { level: 2 })} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
            <Heading2 size={15} />
          </IconButton>
          <IconButton size="sm" label="Заголовок 3" active={editor.isActive('heading', { level: 3 })} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}>
            <Heading3 size={15} />
          </IconButton>
          <span className="kb-toolbar-sep" />
          <IconButton size="sm" label="Маркированный список" active={editor.isActive('bulletList')} onClick={() => editor.chain().focus().toggleBulletList().run()}>
            <List size={15} />
          </IconButton>
          <IconButton size="sm" label="Нумерованный список" active={editor.isActive('orderedList')} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
            <ListOrdered size={15} />
          </IconButton>
          <IconButton size="sm" label="Чек-лист" active={editor.isActive('taskList')} onClick={() => editor.chain().focus().toggleTaskList().run()}>
            <CheckSquare size={15} />
          </IconButton>
          <span className="kb-toolbar-sep" />
          <IconButton size="sm" label="Цитата" active={editor.isActive('blockquote')} onClick={() => editor.chain().focus().toggleBlockquote().run()}>
            <Quote size={15} />
          </IconButton>
          <IconButton size="sm" label="Блок кода" active={editor.isActive('codeBlock')} onClick={() => editor.chain().focus().toggleCodeBlock().run()}>
            <FileCode size={15} />
          </IconButton>
          <IconButton size="sm" label="Вставить таблицу" active={editor.isActive('table')} onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}>
            <TableIcon size={15} />
          </IconButton>
          <IconButton size="sm" label="Ссылка" active={editor.isActive('link')} onClick={handleLink}>
            <LinkIcon size={15} />
          </IconButton>
          <IconButton size="sm" label="Разделитель" onClick={() => editor.chain().focus().setHorizontalRule().run()}>
            <Minus size={15} />
          </IconButton>
        </div>
      )}

      <EditorContent editor={editor} className="kb-editor-content" />

      {slash.open && filteredItems.length > 0 && (
        <div className="kb-slash-menu" style={{ top: slash.top, left: slash.left }} role="listbox" aria-label="Команды вставки">
          {filteredItems.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              role="option"
              aria-selected={idx === slash.index}
              className={`kb-slash-item${idx === slash.index ? ' is-active' : ''}`}
              onMouseDown={e => {
                e.preventDefault();
                applySlashItem(editor, item, slash);
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
