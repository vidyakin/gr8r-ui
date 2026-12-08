/* Полоса чертежей и документов ревизий изделий в производственном заказе (для мастера в цехе). */
import * as React from 'react';
import { useQueries } from '@tanstack/react-query';
import { Download, FileText } from 'lucide-react';
import { Badge, Button, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { API_BASE, errorMessage, ok } from '@/app/data/api';
import { attachmentsKey, useAttachmentActions, type AttachmentRow } from '@/app/data/attachments';
import { useWsId } from '@/app/meta/data';
import type { Item } from './data';

export function OrderDrawingsBar({ itemIds, items }: { itemIds: string[]; items: Item[] }) {
  const ws = useWsId();
  const tt = useT();
  const act = useAttachmentActions();
  const uniqueIds = React.useMemo(() => [...new Set(itemIds.filter(Boolean))], [itemIds]);

  const queries = useQueries({
    queries: uniqueIds.map(id => ({
      queryKey: attachmentsKey(ws, 'list', 'manufactured_item', id, false),
      queryFn: async () =>
        (
          await ok<{ items: AttachmentRow[] }>(
            fetch(`${API_BASE()}/attachments?entityType=manufactured_item&entityId=${id}`, {
              credentials: 'include',
              headers: { 'X-Workspace-Id': ws },
            }),
          )
        ).items,
    })),
  });

  const entries = React.useMemo(() => {
    const out: { item: Item | undefined; itemId: string; file: AttachmentRow }[] = [];
    uniqueIds.forEach((id, idx) => {
      const files = queries[idx]?.data ?? [];
      if (!files.length) return;
      const item = items.find(i => i.id === id);
      for (const file of files) out.push({ item, itemId: id, file });
    });
    return out;
  }, [uniqueIds, queries, items]);

  if (!entries.length) return null;

  return (
    <div className="panel" style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <FileText size={14} className="muted" />
        <span className="label">{tt('plm.revisions.orderDrawingsTitle')}</span>
        <Badge tone="neutral">{entries.length}</Badge>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {entries.map(({ item, file }) => (
          <Button
            key={file.id}
            size="sm"
            variant="secondary"
            onClick={() => act.download(file.id, file.name).catch(e => toast.error(errorMessage(e)))}
          >
            <Download size={13} />
            <span>{file.name}</span>
            {item?.revision && (
              <span className="mono faint" style={{ fontSize: 11 }}>
                {item.revision}
              </span>
            )}
          </Button>
        ))}
      </div>
    </div>
  );
}
