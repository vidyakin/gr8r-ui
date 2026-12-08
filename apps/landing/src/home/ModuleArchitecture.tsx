/* Интерактивная архитектурная схема связей модулей FutureERP на главной странице. */
import * as React from 'react';
import type { Locale } from '../i18n';
import { ARCH_DATA, type ArchNode } from './module-architecture-data';

export default function ModuleArchitecture({ locale = 'ru' }: { locale?: Locale }) {
  const copy = ARCH_DATA[locale];
  const [hovered, setHovered] = React.useState<string | null>(null);
  const [pinned, setPinned] = React.useState<string | null>(null);
  const activeId = hovered ?? pinned;

  const connectedNodes = React.useMemo(() => {
    if (!activeId) return null;
    const set = new Set<string>([activeId]);
    for (const e of copy.edges) {
      if (e.from === activeId) set.add(e.to);
      if (e.to === activeId) set.add(e.from);
    }
    return set;
  }, [activeId, copy.edges]);

  const activeNode = activeId ? copy.nodes.find(n => n.id === activeId) ?? null : null;

  const isEdgeActive = (from: string, to: string) => !activeId || from === activeId || to === activeId;
  const isNodeDim = (id: string) => !!connectedNodes && !connectedNodes.has(id);

  const renderNodeLines = (n: ArchNode) => {
    const lines = n.sub.split('\n');
    const titleY = n.layer === 'core' ? n.y + 38 : n.y + 34;
    return (
      <>
        <text x={n.x + 16} y={titleY} fontSize={n.layer === 'core' ? 15 : 14} fontWeight={700} fill="#14161b">
          {n.title}
        </text>
        {lines.map((line, i) => (
          <text
            key={i}
            x={n.x + 16}
            y={titleY + 23 + i * 18}
            fontSize={11.5}
            fill="#4a505c"
          >
            {line}
          </text>
        ))}
      </>
    );
  };

  const layers: { key: 'top' | 'core' | 'bottom'; title: string }[] = [
    { key: 'top', title: copy.layerTop },
    { key: 'core', title: copy.layerCore },
    { key: 'bottom', title: copy.layerBottom },
  ];

  return (
    <div className="h-arch-card">
      <div className="h-arch-svg-wrap">
        <svg
          viewBox="0 0 1120 676"
          width="100%"
          role="img"
          aria-label={copy.title}
          className="h-arch-svg"
        >
          <defs>
            <pattern id="h-arch-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1" fill="#d7dce6" />
            </pattern>
            <marker id="h-arr-idle" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M0 1.5 L8.5 5 L0 8.5 z" fill="#9aa3b8" />
            </marker>
            <marker id="h-arr-on" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
              <path d="M0 1.5 L8.5 5 L0 8.5 z" fill="#4a56e2" />
            </marker>
          </defs>

          {/* Инженерная подложка и 3 просторных контура */}
          <rect x="0" y="0" width="1120" height="676" rx="16" fill="url(#h-arch-grid)" opacity="0.55" />
          <rect x="16" y="16" width="1088" height="124" rx="14" fill="#f8f7ff" fillOpacity="0.9" stroke="#e5e1fb" strokeWidth="1" />
          <text x="32" y="36" fontSize="11" fontWeight="700" letterSpacing="1.1" fill="#6d28d9">{copy.layerTop}</text>

          <rect x="16" y="194" width="1088" height="238" rx="14" fill="#ffffff" fillOpacity="0.94" stroke="#dce2f0" strokeWidth="1.2" />
          <text x="32" y="216" fontSize="11" fontWeight="700" letterSpacing="1.1" fill="#374151">{copy.layerCore}</text>

          <rect x="16" y="510" width="1088" height="152" rx="14" fill="#f8fafc" fillOpacity="0.94" stroke="#e2e8f0" strokeWidth="1" />
          <text x="32" y="532" fontSize="11" fontWeight="700" letterSpacing="1.1" fill="#475569">{copy.layerBottom}</text>

          {/* Связи (потоки данных) — рисуются ДО капсулы шины, чтобы не перечёркивать её текст */}
          <g>
            {copy.edges.map(e => {
              const on = isEdgeActive(e.from, e.to);
              const hi = !!activeId && on;
              return (
                <g key={e.id} style={{ transition: 'opacity .18s ease', opacity: on ? 1 : 0.14 }}>
                  <path
                    d={e.d}
                    fill="none"
                    stroke={hi ? '#4a56e2' : '#9aa3b8'}
                    strokeWidth={hi ? 2.4 : 1.5}
                    strokeDasharray={hi ? '6 4' : undefined}
                    markerEnd={hi ? 'url(#h-arr-on)' : 'url(#h-arr-idle)'}
                    markerStart={e.bidirectional ? (hi ? 'url(#h-arr-on)' : 'url(#h-arr-idle)') : undefined}
                    className={hi ? 'h-arch-edge-flow' : undefined}
                  />
                  {e.label && e.lx && e.ly && (
                    <g>
                      <rect
                        x={e.lx - 112}
                        y={e.ly - 11}
                        width={224}
                        height={22}
                        rx={11}
                        fill={hi ? '#ecefff' : '#ffffff'}
                        stroke={hi ? '#4a56e2' : '#dce2f0'}
                        strokeWidth={1}
                      />
                      <text x={e.lx} y={e.ly + 4} textAnchor="middle" fontSize="11" fontWeight="600" fill={hi ? '#312e81' : '#4a505c'}>
                        {e.label}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </g>

          {/* Единая шина данных — поверх линий, поэтому текст всегда абсолютно чистый */}
          <rect x="32" y="454" width="1056" height="32" rx="16" fill="#14161b" />
          <text x="560" y="474" textAnchor="middle" fontSize="12" fontWeight="600" letterSpacing="0.3" fill="#e5e9ff">
            {copy.busLabel}
          </text>

          {/* Узлы (модули) */}
          <g>
            {copy.nodes.map(n => {
              const isSelected = activeId === n.id;
              const dim = isNodeDim(n.id);
              return (
                <g
                  key={n.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={pinned === n.id}
                  style={{ cursor: 'pointer', transition: 'opacity .18s ease', opacity: dim ? 0.35 : 1 }}
                  onMouseEnter={() => setHovered(n.id)}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => setHovered(n.id)}
                  onBlur={() => setHovered(null)}
                  onClick={() => setPinned(p => (p === n.id ? null : n.id))}
                  onKeyDown={ev => {
                    if (ev.key === 'Enter' || ev.key === ' ') {
                      ev.preventDefault();
                      setPinned(p => (p === n.id ? null : n.id));
                    }
                  }}
                >
                  <rect
                    x={n.x}
                    y={n.y}
                    width={n.w}
                    height={n.h}
                    rx={12}
                    fill="#ffffff"
                    stroke={isSelected ? n.accent : '#d6dce8'}
                    strokeWidth={isSelected ? 2.2 : 1.2}
                    filter={isSelected ? 'drop-shadow(0 6px 18px rgba(74,86,226,0.16))' : 'drop-shadow(0 2px 6px rgba(20,22,27,0.04))'}
                  />
                  {/* Цветная акцентная полоса сверху */}
                  <rect x={n.x + 12} y={n.y + 8} width={36} height={4} rx={2} fill={n.accent} />
                  {renderNodeLines(n)}
                </g>
              );
            })}
          </g>
        </svg>
      </div>

      {/* Мобильная слоистая версия (для узких экранов < 760px) */}
      <div className="h-arch-mobile">
        {layers.map(layer => (
          <div key={layer.key} className="h-arch-m-layer">
            <div className="h-arch-m-head">{layer.title}</div>
            <div className="h-arch-m-grid">
              {copy.nodes.filter(n => n.layer === layer.key).map(n => {
                const on = pinned === n.id;
                return (
                  <button
                    key={n.id}
                    type="button"
                    className={`h-arch-m-card${on ? ' is-on' : ''}`}
                    style={{ borderTopColor: n.accent }}
                    onClick={() => setPinned(p => (p === n.id ? null : n.id))}
                  >
                    <strong>{n.title}</strong>
                    <span>{n.sub.replace(/\n/g, ' · ')}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Нижняя панель деталей выбранного модуля */}
      <div className="h-arch-bar" aria-live="polite">
        {activeNode ? (
          <>
            <div className="h-arch-bar-title">
              <span className="h-arch-bar-dot" style={{ background: activeNode.accent }} />
              <strong>{activeNode.title}</strong>
            </div>
            <div className="h-arch-bar-flows">
              <span><b>{copy.sendsLabel}:</b> {activeNode.sends}</span>
              <span><b>{copy.receivesLabel}:</b> {activeNode.receives}</span>
            </div>
            {pinned && (
              <button type="button" className="h-arch-reset" onClick={() => setPinned(null)}>
                {copy.resetLabel}
              </button>
            )}
          </>
        ) : (
          <span className="h-arch-hint">{copy.hint}</span>
        )}
      </div>
    </div>
  );
}
