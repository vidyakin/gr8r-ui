import * as React from 'react';
import { ean13Svg, sampleDatamatrixSvg, type LabelElement, type LabelTemplateConfig } from '@erp/shared';

const SAMPLE_DM_URL = `data:image/svg+xml;utf8,${encodeURIComponent(sampleDatamatrixSvg())}`;
const SAMPLE_EAN_URL = `data:image/svg+xml;utf8,${encodeURIComponent(ean13Svg('4607001234562'))}`;

const SAMPLE_TEXT: Partial<Record<LabelElement['type'], string>> = {
  product_name: 'Молоко 3,2% 1 л',
  sku: 'MLK-001',
  short_code: '0104607001234562215abcDEF',
  batch: 'Партия П-042',
  expires_at: 'Годен до 31.12.2026',
  price: '129,00 ₽',
};

const snap = (v: number) => Math.round(v * 2) / 2;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

interface Props {
  config: LabelTemplateConfig;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onChangeElement: (id: string, patch: Partial<LabelElement>) => void;
}

export function LabelCanvas({ config, selectedId, onSelect, onChangeElement }: Props) {
  // Авто-масштаб: 1 мм -> px так, чтобы наклейка 20x20 и 75x120 одинаково удобно помещались в область ~340x280px
  const pxPerMm = Math.min(12, Math.max(3, Math.min(360 / config.widthMm, 260 / config.heightMm)));
  const dragRef = React.useRef<{
    id: string; mode: 'move' | 'resize'; startX: number; startY: number; orig: LabelElement;
  } | null>(null);

  React.useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = (e.clientX - d.startX) / pxPerMm;
      const dy = (e.clientY - d.startY) / pxPerMm;
      if (d.mode === 'move') {
        const x = snap(clamp(d.orig.x + dx, 0, Math.max(0, config.widthMm - d.orig.w)));
        const y = snap(clamp(d.orig.y + dy, 0, Math.max(0, config.heightMm - d.orig.h)));
        onChangeElement(d.id, { x, y });
      } else {
        const w = snap(clamp(d.orig.w + dx, 2, config.widthMm - d.orig.x));
        const h = snap(clamp(d.orig.h + dy, d.orig.type === 'line' ? 0.5 : 2, config.heightMm - d.orig.y));
        onChangeElement(d.id, { w, h });
      }
    };
    const onUp = () => { dragRef.current = null; };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); };
  }, [pxPerMm, config.widthMm, config.heightMm, onChangeElement]);

  const startDrag = (e: React.PointerEvent, el: LabelElement, mode: 'move' | 'resize') => {
    e.stopPropagation();
    onSelect(el.id);
    dragRef.current = { id: el.id, mode, startX: e.clientX, startY: e.clientY, orig: el };
  };

  return (
    <div
      onPointerDown={() => onSelect(null)}
      style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        minHeight: 300, padding: 16, borderRadius: 8, background: 'var(--bg-subtle, #f4f5f7)',
        border: '1px solid var(--border, #e2e5ea)', overflow: 'auto', userSelect: 'none',
      }}
    >
      <div style={{ fontSize: 11, color: 'var(--muted, #667)', marginBottom: 8 }}>
        {config.widthMm} × {config.heightMm} мм ({config.paper === 'a4' ? `A4 ${config.cols ?? 3}×${config.rows ?? 8}` : 'рулон'})
      </div>
      <div
        style={{
          position: 'relative',
          width: config.widthMm * pxPerMm,
          height: config.heightMm * pxPerMm,
          background: '#fff',
          boxShadow: '0 2px 10px rgba(0,0,0,0.12)',
          border: '1px solid #cbd5e1',
          backgroundImage: `linear-gradient(to right, rgba(0,0,0,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(0,0,0,0.04) 1px, transparent 1px)`,
          backgroundSize: `${5 * pxPerMm}px ${5 * pxPerMm}px`,
          overflow: 'hidden',
        }}
      >
        {config.elements.map(el => {
          const active = el.id === selectedId;
          const ptToPx = (pt: number) => pt * 0.3528 * pxPerMm;
          return (
            <div
              key={el.id}
              onPointerDown={e => startDrag(e, el, 'move')}
              style={{
                position: 'absolute',
                left: el.x * pxPerMm,
                top: el.y * pxPerMm,
                width: el.w * pxPerMm,
                height: el.h * pxPerMm,
                transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
                outline: active ? '1.5px solid #2563eb' : '1px dashed rgba(100,116,139,0.45)',
                cursor: 'move',
                overflow: 'hidden',
                display: 'flex',
                alignItems: el.type === 'line' || el.type === 'datamatrix' || el.type === 'ean13' ? 'center' : 'flex-start',
                justifyContent: el.align === 'center' ? 'center' : el.align === 'right' ? 'flex-end' : 'flex-start',
                color: '#000',
                fontFamily: el.type === 'short_code' ? '"Courier New", monospace' : 'Arial, sans-serif',
                fontSize: ptToPx(el.fontSize ?? 8),
                fontWeight: el.bold ? 700 : 400,
                textAlign: el.align ?? 'left',
                lineHeight: 1.15,
                wordBreak: el.type === 'short_code' ? 'break-all' : 'break-word',
              }}
            >
              {el.type === 'datamatrix' && <img src={SAMPLE_DM_URL} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
              {el.type === 'ean13' && <img src={SAMPLE_EAN_URL} alt="" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain' }} />}
              {el.type === 'line' && <div style={{ width: '100%', height: Math.max(1, (el.strokeWidth ?? 0.3) * pxPerMm), background: '#000' }} />}
              {el.type === 'rect' && <div style={{ width: '100%', height: '100%', border: `${Math.max(1, (el.strokeWidth ?? 0.3) * pxPerMm)}px solid #000`, boxSizing: 'border-box' }} />}
              {el.type !== 'datamatrix' && el.type !== 'ean13' && el.type !== 'line' && el.type !== 'rect' && (
                <span>{el.type === 'text' ? (el.text || 'Текст') : (SAMPLE_TEXT[el.type] ?? el.type)}</span>
              )}
              {active && (
                <div
                  onPointerDown={e => startDrag(e, el, 'resize')}
                  style={{
                    position: 'absolute', right: 0, bottom: 0, width: 9, height: 9,
                    background: '#2563eb', cursor: 'nwse-resize', borderTopLeftRadius: 2,
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
