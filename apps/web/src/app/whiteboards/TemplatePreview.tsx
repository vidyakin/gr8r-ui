/* Компактное SVG-превью структуры шаблона доски по его секциям, стикерам и связям */
import * as React from 'react';
import { elementBounds } from './canvas/geometry';
import type { WbElement } from './canvas/types';

interface TemplatePreviewProps {
  elements: WbElement[];
  height?: number;
}

const VIEW_W = 240;
const VIEW_H = 116;
const PAD = 12;

export function TemplatePreview({ elements, height = 112 }: TemplatePreviewProps) {
  const markerId = React.useId();

  const layout = React.useMemo(() => {
    if (!elements.length) return null;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of elements) {
      const b = elementBounds(el);
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    }
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const scale = Math.min((VIEW_W - PAD * 2) / contentW, (VIEW_H - PAD * 2) / contentH);
    const offsetX = (VIEW_W - contentW * scale) / 2 - minX * scale;
    const offsetY = (VIEW_H - contentH * scale) / 2 - minY * scale;
    const tx = (x: number) => x * scale + offsetX;
    const ty = (y: number) => y * scale + offsetY;
    const ts = (v: number) => Math.max(2, v * scale);
    return { scale, tx, ty, ts };
  }, [elements]);

  const sorted = React.useMemo(
    () => [...elements].sort((a, b) => (a.z ?? 0) - (b.z ?? 0)),
    [elements],
  );

  return (
    <div
      style={{
        width: '100%',
        height,
        borderRadius: 10,
        border: '1px solid var(--border)',
        background: 'var(--bg-2, #f7f6f2)',
        backgroundImage: 'radial-gradient(color-mix(in srgb, var(--text, #1d1c1a) 11%, transparent) 1px, transparent 1px)',
        backgroundSize: '12px 12px',
        overflow: 'hidden',
      }}
    >
      <svg
        viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        width="100%"
        height="100%"
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <defs>
          <marker id={markerId} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M 0 1 L 7 4 L 0 7 z" fill="#64748B" />
          </marker>
        </defs>
        {layout &&
          sorted.map(el => {
            if (el.type === 'section') {
              const x = layout.tx(el.x);
              const y = layout.ty(el.y);
              const w = layout.ts(el.w);
              const h = layout.ts(el.h);
              return (
                <g key={el.id}>
                  <rect
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    rx={4}
                    fill={`${el.color}18`}
                    stroke={el.color}
                    strokeWidth={1}
                    strokeDasharray="3 2"
                  />
                  <rect x={x + 3} y={y + 3} width={Math.min(w - 6, Math.max(16, w * 0.48))} height={5} rx={2} fill={el.color} />
                </g>
              );
            }
            if (el.type === 'sticky') {
              const x = layout.tx(el.x);
              const y = layout.ty(el.y);
              const w = layout.ts(el.w);
              const h = layout.ts(el.h);
              return (
                <g key={el.id}>
                  <rect x={x} y={y} width={w} height={h} rx={2.5} fill={el.color} stroke="rgba(15,23,42,0.12)" strokeWidth={0.75} />
                  {w > 12 && h > 10 && (
                    <>
                      <rect x={x + 3} y={y + 3.5} width={Math.max(4, w * 0.65)} height={1.8} rx={0.9} fill="rgba(15,23,42,0.28)" />
                      <rect x={x + 3} y={y + 7} width={Math.max(3, w * 0.45)} height={1.8} rx={0.9} fill="rgba(15,23,42,0.18)" />
                    </>
                  )}
                </g>
              );
            }
            if (el.type === 'shape') {
              const x = layout.tx(el.x);
              const y = layout.ty(el.y);
              const w = layout.ts(el.w);
              const h = layout.ts(el.h);
              if (el.kind === 'ellipse') {
                return (
                  <ellipse
                    key={el.id}
                    cx={x + w / 2}
                    cy={y + h / 2}
                    rx={w / 2}
                    ry={h / 2}
                    fill={el.fill}
                    stroke={el.stroke ?? '#94a3b8'}
                    strokeWidth={0.9}
                  />
                );
              }
              return (
                <rect
                  key={el.id}
                  x={x}
                  y={y}
                  width={w}
                  height={h}
                  rx={3}
                  fill={el.fill}
                  stroke={el.stroke ?? '#94a3b8'}
                  strokeWidth={0.9}
                />
              );
            }
            if (el.type === 'erp_card') {
              const x = layout.tx(el.x);
              const y = layout.ty(el.y);
              const w = layout.ts(el.w);
              const h = layout.ts(el.h);
              return (
                <g key={el.id}>
                  <rect x={x} y={y} width={w} height={h} rx={3} fill="#ffffff" stroke="#4B5BD6" strokeWidth={0.9} />
                  <rect x={x + 3} y={y + 3} width={Math.max(4, w * 0.55)} height={2} rx={1} fill="#4B5BD6" />
                </g>
              );
            }
            if (el.type === 'text') {
              const x = layout.tx(el.x);
              const y = layout.ty(el.y);
              const w = Math.min(layout.ts(el.w), 92);
              return <rect key={el.id} x={x} y={y + 1} width={w} height={3.5} rx={1.5} fill="rgba(30,41,59,0.45)" />;
            }
            if (el.type === 'arrow') {
              return (
                <line
                  key={el.id}
                  x1={layout.tx(el.x1)}
                  y1={layout.ty(el.y1)}
                  x2={layout.tx(el.x2)}
                  y2={layout.ty(el.y2)}
                  stroke={el.color ?? '#64748B'}
                  strokeWidth={1.3}
                  markerEnd={`url(#${markerId})`}
                />
              );
            }
            return null;
          })}
      </svg>
    </div>
  );
}
