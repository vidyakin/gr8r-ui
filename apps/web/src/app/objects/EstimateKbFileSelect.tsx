/* Выбор файла для импорта сметы из Базы знаний (PDF, DOCX, XLSX, CSV) */
import * as React from 'react';
import { Loader2 } from 'lucide-react';
import { Field, Select } from '@/components/ui';
import { useT } from '@/i18n';
import { API_BASE } from '../data/api';
import { useWsId } from '../meta/data';
import { getFolderPath, useKbTree, type KbItem } from '../kb/data';

const EXT_RE = /\.(xlsx|csv|docx|pdf)$/i;

function resolveExt(item: KbItem): string | null {
  const m = item.title.match(EXT_RE);
  if (m) return m[0].toLowerCase();
  const mime = (item.mimeType || '').toLowerCase();
  if (item.kind === 'pdf' || mime === 'application/pdf') return '.pdf';
  if (item.kind === 'docx' || mime.includes('wordprocessingml')) return '.docx';
  if (mime.includes('spreadsheetml')) return '.xlsx';
  if (mime.includes('csv')) return '.csv';
  return null;
}

export function EstimateKbFileSelect({
  disabled,
  onPick,
  onError,
}: {
  disabled: boolean;
  onPick: (file: File) => void;
  onError: (msg: string) => void;
}) {
  const tt = useT();
  const ws = useWsId();
  const kb = useKbTree();
  const [selectedId, setSelectedId] = React.useState('');
  const [loading, setLoading] = React.useState(false);

  const items = React.useMemo(() => {
    const folders = kb.data?.folders ?? [];
    return (kb.data?.items ?? [])
      .filter(it => it.kind !== 'note' && it.kind !== 'video' && resolveExt(it) !== null)
      .map(it => {
        const path = getFolderPath(folders, it.folderId).map(f => f.name).join(' / ');
        return { item: it, label: path ? `${path} / ${it.title}` : it.title };
      });
  }, [kb.data]);

  const handleSelect = async (id: string) => {
    setSelectedId(id);
    const hit = items.find(x => x.item.id === id);
    if (!hit) return;
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE()}/kb/items/${hit.item.id}/file?workspace=${encodeURIComponent(ws)}`, {
        credentials: 'include',
        headers: { 'X-Workspace-Id': ws },
      });
      if (!res.ok) throw new Error(tt('estimates.importKbLoadError'));
      const blob = await res.blob();
      const ext = resolveExt(hit.item) ?? '';
      const name = EXT_RE.test(hit.item.title) ? hit.item.title : `${hit.item.title}${ext}`;
      const file = new File([blob], name, { type: hit.item.mimeType || blob.type || undefined });
      onPick(file);
    } catch (e) {
      onError(e instanceof Error ? e.message : tt('estimates.importKbLoadError'));
      setSelectedId('');
    } finally {
      setLoading(false);
    }
  };

  if (kb.isError) return null;

  return (
    <Field label={tt('estimates.importKbLabel')}>
      {f => (
        <>
          <Select
            id={f.id}
            value={selectedId}
            onValueChange={v => void handleSelect(v)}
            disabled={disabled || loading || kb.isPending || !items.length}
            placeholder={
              kb.isPending
                ? tt('estimates.importKbLoading')
                : items.length
                  ? tt('estimates.importKbPlaceholder')
                  : tt('estimates.importKbEmpty')
            }
            options={items.map(x => ({ value: x.item.id, label: x.label }))}
          />
          {loading && (
            <div role="status" className="row faint" style={{ gap: 8, marginTop: 6 }}>
              <Loader2 size={14} className="animate-spin" aria-hidden />
              <span>{tt('estimates.importFileLoading')}</span>
            </div>
          )}
        </>
      )}
    </Field>
  );
}
