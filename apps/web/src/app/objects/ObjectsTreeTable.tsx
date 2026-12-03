/* Древовидная таблица объектов (модуль development, задача 1535): ЖК → Корпуса → Секции со сводными итогами. */
import * as React from 'react';
import { Link, useNavigate } from 'react-router';
import { ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { Badge, Button, Progress } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import type { ObjectTreeNode } from './data';
import { statusTone } from './ObjectsPage';

interface FlatRow {
  node: ObjectTreeNode;
  depth: number;
}

export function ObjectsTreeTable({ nodes, canWrite }: { nodes: ObjectTreeNode[]; canWrite: boolean }) {
  const tt = useT();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = React.useState<Set<string>>(() => new Set());

  const toggle = (id: string) =>
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const flat = React.useMemo<FlatRow[]>(() => {
    const out: FlatRow[] = [];
    const walk = (list: ObjectTreeNode[], depth: number) => {
      for (const n of list) {
        out.push({ node: n, depth });
        if (n.children.length && !collapsed.has(n.id)) walk(n.children, depth + 1);
      }
    };
    walk(nodes, 0);
    return out;
  }, [nodes, collapsed]);

  return (
    <div className="table-wrap" style={{ padding: '0 var(--gutter) 24px' }}>
      <table className="dtbl" aria-label={tt('objects.list.table')}>
        <thead>
          <tr>
            <th>{tt('objects.field.number')}</th>
            <th>{tt('objects.field.name')}</th>
            <th className="num">{tt('objects.dev.unitsCol')}</th>
            <th className="num">{tt('objects.dev.areaCol')}</th>
            <th style={{ width: 150 }}>{tt('objects.dev.progressCol')}</th>
            <th className="num">{tt('objects.dev.planFactCol')}</th>
            <th>{tt('objects.field.status')}</th>
            {canWrite && <th style={{ width: 40 }} />}
          </tr>
        </thead>
        <tbody>
          {flat.map(({ node: r, depth }) => {
            const hasChildren = r.children.length > 0;
            const isCollapsed = collapsed.has(r.id);
            return (
              <tr key={r.id}>
                <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                  <div className="row" style={{ gap: 4, alignItems: 'center', paddingLeft: depth * 20 }}>
                    {hasChildren ? (
                      <button
                        type="button"
                        className="icon-btn"
                        style={{ width: 20, height: 20 }}
                        onClick={() => toggle(r.id)}
                        aria-label={r.name}
                      >
                        {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                      </button>
                    ) : (
                      <span style={{ display: 'inline-block', width: 20 }} />
                    )}
                    <Link to={`/objects/${r.id}`} className="crm-link">
                      {r.number}
                    </Link>
                  </div>
                </td>
                <td>
                  <div className="row" style={{ gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                    <Link to={`/objects/${r.id}`} className="crm-link" style={{ fontWeight: depth === 0 ? 600 : 500 }}>
                      {r.name}
                    </Link>
                    {r.objectKind !== 'standard' && (
                      <Badge tone="neutral">{tt(`objects.dev.kind.${r.objectKind}`)}</Badge>
                    )}
                  </div>
                  {r.customerName && <div className="faint" style={{ fontSize: 12 }}>{r.customerName}</div>}
                </td>
                <td className="num">{r.totals.totalUnits || '—'}</td>
                <td className="num">{Number(r.totals.totalArea) > 0 ? r.totals.totalArea : '—'}</td>
                <td>
                  <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                    <Progress value={r.totals.progressPct} tone={r.totals.progressPct >= 100 ? 'green' : undefined} />
                    <span className="num" style={{ fontSize: 12, minWidth: 32 }}>{r.totals.progressPct}%</span>
                  </div>
                </td>
                <td className="num" style={{ whiteSpace: 'nowrap', fontSize: 12 }}>
                  {r.totals.estimateTotal != null ? (
                    <>
                      <div>{fmtAmount(r.totals.estimateTotal)}</div>
                      <div className="faint">{fmtAmount(r.totals.factTotal ?? '0')}</div>
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td>
                  <Badge tone={statusTone(r.status)} dot>
                    {tt(`objects.status.${r.status}`)}
                  </Badge>
                </td>
                {canWrite && (
                  <td>
                    <Button
                      size="sm"
                      variant="ghost"
                      title={tt('objects.dev.addChild')}
                      onClick={() => void navigate(`/objects/new?parentId=${r.id}`)}
                    >
                      <Plus size={14} />
                    </Button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
