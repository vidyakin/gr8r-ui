import { Plus, Trash2 } from 'lucide-react';
import { LABEL_ELEMENTS_BY_KIND, type LabelElement, type LabelElementType, type LabelTemplateKind } from '@erp/shared';
import { Button, Input } from '@/components/ui';
import { useT } from '@/i18n';

interface Props {
  kind: LabelTemplateKind;
  element: LabelElement | null;
  onAdd: (type: LabelElementType) => void;
  onChange: (id: string, patch: Partial<LabelElement>) => void;
  onRemove: (id: string) => void;
}

const isTextEl = (type: LabelElementType) =>
  type !== 'datamatrix' && type !== 'ean13' && type !== 'line' && type !== 'rect';

export function LabelElementProps({ kind, element, onAdd, onChange, onRemove }: Props) {
  const t = useT();
  const allowed = LABEL_ELEMENTS_BY_KIND[kind];
  const elLabel = (type: LabelElementType) => t(`labels.el.${type}` as 'labels.el.text');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>{t('labels.addElement')}</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {allowed.map(type => (
            <Button key={type} size="sm" variant="ghost" onClick={() => onAdd(type)}>
              <Plus size={12} /> {elLabel(type)}
            </Button>
          ))}
        </div>
      </div>

      <div style={{ borderTop: '1px solid var(--border, #e2e5ea)', paddingTop: 10 }}>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
          {element ? `${t('labels.properties')}: ${elLabel(element.type)}` : t('labels.properties')}
        </div>
        {!element ? (
          <p className="muted" style={{ fontSize: 12 }}>{t('labels.selectHint')}</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
              <label style={{ fontSize: 11 }}>
                <span className="muted">{t('labels.xMm')}</span>
                <Input type="number" step={0.5} min={0} max={300} value={element.x}
                  onChange={e => onChange(element.id, { x: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
              <label style={{ fontSize: 11 }}>
                <span className="muted">{t('labels.yMm')}</span>
                <Input type="number" step={0.5} min={0} max={300} value={element.y}
                  onChange={e => onChange(element.id, { y: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
              <label style={{ fontSize: 11 }}>
                <span className="muted">{t('labels.widthMm')}</span>
                <Input type="number" step={0.5} min={1} max={300} value={element.w}
                  onChange={e => onChange(element.id, { w: Math.max(1, Number(e.target.value) || 1) })} />
              </label>
              <label style={{ fontSize: 11 }}>
                <span className="muted">{t('labels.heightMm')}</span>
                <Input type="number" step={0.5} min={0.5} max={300} value={element.h}
                  onChange={e => onChange(element.id, { h: Math.max(0.5, Number(e.target.value) || 1) })} />
              </label>
            </div>

            {isTextEl(element.type) && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                  <label style={{ fontSize: 11 }}>
                    <span className="muted">{t('labels.fontSize')}</span>
                    <Input type="number" step={0.5} min={3} max={72} value={element.fontSize ?? 8}
                      onChange={e => onChange(element.id, { fontSize: Math.min(72, Math.max(3, Number(e.target.value) || 8)) })} />
                  </label>
                  <label style={{ fontSize: 11 }}>
                    <span className="muted">{t('labels.align')}</span>
                    <select
                      value={element.align ?? 'left'}
                      onChange={e => onChange(element.id, { align: e.target.value as 'left' | 'center' | 'right' })}
                      style={{ width: '100%', height: 30, padding: '0 6px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'var(--bg, #fff)', fontSize: 12 }}
                    >
                      <option value="left">{t('labels.alignLeft')}</option>
                      <option value="center">{t('labels.alignCenter')}</option>
                      <option value="right">{t('labels.alignRight')}</option>
                    </select>
                  </label>
                </div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                  <input type="checkbox" checked={!!element.bold}
                    onChange={e => onChange(element.id, { bold: e.target.checked })} />
                  {t('labels.bold')}
                </label>
                {element.type === 'text' && (
                  <label style={{ fontSize: 11 }}>
                    <span className="muted">{t('labels.textValue')}</span>
                    <Input value={element.text ?? ''} onChange={e => onChange(element.id, { text: e.target.value })} />
                  </label>
                )}
              </>
            )}

            {(element.type === 'line' || element.type === 'rect') && (
              <label style={{ fontSize: 11 }}>
                <span className="muted">{t('labels.strokeWidth')}</span>
                <Input type="number" step={0.1} min={0.1} max={5} value={element.strokeWidth ?? 0.3}
                  onChange={e => onChange(element.id, { strokeWidth: Math.min(5, Math.max(0.1, Number(e.target.value) || 0.3)) })} />
              </label>
            )}

            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.rotation')}</span>
              <select
                value={element.rotation ?? 0}
                onChange={e => onChange(element.id, { rotation: Number(e.target.value) as 0 | 90 | 180 | 270 })}
                style={{ width: '100%', height: 30, padding: '0 6px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'var(--bg, #fff)', fontSize: 12 }}
              >
                <option value={0}>0°</option>
                <option value={90}>90°</option>
                <option value={180}>180°</option>
                <option value={270}>270°</option>
              </select>
            </label>

            <Button size="sm" variant="ghost" onClick={() => onRemove(element.id)}>
              <Trash2 size={13} /> {t('labels.removeElement')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
