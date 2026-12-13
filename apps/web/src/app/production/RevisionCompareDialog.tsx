/* Диалог сравнения двух ревизий спецификации: отличия в шапке и строках BOM. */
import * as React from 'react';
import { GitCompareArrows } from 'lucide-react';
import { Alert, Badge, Dialog, DialogContent, EmptyState, Select, Skeleton } from '@/components/ui';
import { errorMessage } from '@/app/data/api';
import { useT } from '@/i18n';
import { useCompareRevisions } from './plm-data';
import type { Item } from './data';

const STATUS_TONE = { added: 'green', removed: 'red', changed: 'amber' } as const;

export function RevisionCompareDialog({
  item,
  siblings,
  open,
  onOpenChange,
}: {
  item: Item;
  siblings: Item[];
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const tt = useT();
  const [otherId, setOtherId] = React.useState<string>(() => siblings[0]?.id ?? '');

  React.useEffect(() => {
    setOtherId(siblings[0]?.id ?? '');
  }, [item.id]);

  React.useEffect(() => {
    if (open && (!otherId || !siblings.some(s => s.id === otherId))) {
      setOtherId(siblings[0]?.id ?? '');
    }
  }, [open, siblings, otherId]);

  const q = useCompareRevisions(open ? otherId : undefined, open ? item.id : undefined);
  const diff = q.data;

  const formatItem = (it: Item) => {
    const rev = it.revision ? `${tt('production.plm.revision')} ${it.revision}` : `${tt('production.plm.revision')} —`;
    const status = tt(`plm.revisions.status.${it.revisionStatus ?? 'approved'}`);
    return `${it.name}${it.code ? ` (${it.code})` : ''} · ${rev} (${status})`;
  };

  const renderChanges = (fields: string[], before: Record<string, string | null> | null, after: Record<string, string | null> | null) => {
    if (before && after) {
      return fields.map(f => (
        <div key={f} style={{ fontSize: 12 }}>
          <span className="faint">{f}: </span>
          <span className="muted" style={{ textDecoration: 'line-through' }}>{before[f] ?? '—'}</span>
          {' → '}
          <span>{after[f] ?? '—'}</span>
        </div>
      ));
    }
    const vals = after ?? before ?? {};
    const parts: string[] = [];
    if (vals.qty && Number(vals.qty) > 0) parts.push(`${tt('plm.revisions.colQty')}: ${vals.qty}`);
    if (vals.hours && Number(vals.hours) > 0) parts.push(`${tt('plm.revisions.colHours')}: ${vals.hours}`);
    if (vals.setupHours && Number(vals.setupHours) > 0) parts.push(`Tпз: ${vals.setupHours}`);
    if (vals.scrapPct && Number(vals.scrapPct) > 0) parts.push(`% отх.: ${vals.scrapPct}`);
    return <span className="muted" style={{ fontSize: 12 }}>{parts.join(' · ') || '—'}</span>;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={tt('plm.revisions.compareTitle')}
        description={tt('plm.revisions.compareHint', { current: item.revision || item.name })}
        style={{ maxWidth: 820 }}
      >
        <div className="stack" style={{ gap: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="label" style={{ whiteSpace: 'nowrap' }}>{tt('plm.revisions.compareWith')}</span>
            <div style={{ flex: 1 }}>
              <Select
                value={otherId}
                onValueChange={setOtherId}
                options={siblings.map(s => ({ value: s.id, label: formatItem(s) }))}
              />
            </div>
          </div>

          {!siblings.length && <EmptyState icon={<GitCompareArrows size={20} />} size="sm" title={tt('plm.revisions.noOtherRevisions')} />}
          {q.isError && <Alert tone="danger" title={errorMessage(q.error)} />}
          {(q.isPending || q.isFetching) && !diff && !!otherId && <Skeleton h={120} />}
          {diff && (
            <>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <Badge tone="green">+{diff.summary.added} {tt('plm.revisions.added')}</Badge>
                <Badge tone="red">−{diff.summary.removed} {tt('plm.revisions.removed')}</Badge>
                <Badge tone="amber">~{diff.summary.changed} {tt('plm.revisions.changed')}</Badge>
                <Badge tone="neutral">{diff.summary.unchanged} {tt('plm.revisions.unchanged')}</Badge>
              </div>

              {diff.headerChanges.length > 0 && (
                <div className="panel" style={{ padding: 10 }}>
                  <div className="label" style={{ marginBottom: 6 }}>{tt('plm.revisions.headerChanges')}</div>
                  <div className="stack" style={{ gap: 4 }}>
                    {diff.headerChanges.map(h => (
                      <div key={h.field} style={{ fontSize: 13 }}>
                        <span className="muted">{h.field}: </span>
                        <span className="faint" style={{ textDecoration: 'line-through' }}>{h.before ?? '—'}</span>
                        {' → '}
                        <strong>{h.after ?? '—'}</strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {diff.lines.length === 0 && diff.headerChanges.length === 0 ? (
                <EmptyState icon={<GitCompareArrows size={20} />} size="sm" title={tt('plm.revisions.identical')} />
              ) : (
                diff.lines.length > 0 && (
                  <div className="table-wrap" style={{ maxHeight: 380, overflowY: 'auto' }}>
                    <table className="dtbl">
                      <thead>
                        <tr>
                          <th style={{ width: 105 }}>{tt('plm.revisions.colStatus')}</th>
                          <th>{tt('plm.revisions.colLine')}</th>
                          <th>{tt('plm.revisions.colChanges')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {diff.lines.map((l, idx) => (
                          <tr key={`${l.status}-${idx}`}>
                            <td>
                              <Badge tone={STATUS_TONE[l.status]}>
                                {tt(`plm.revisions.lineStatus.${l.status}`)}
                              </Badge>
                            </td>
                            <td>
                              <div>{l.title}</div>
                              {l.stageName && <div className="faint" style={{ fontSize: 11 }}>{l.stageName}</div>}
                            </td>
                            <td>{renderChanges(l.changedFields, l.before, l.after)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
