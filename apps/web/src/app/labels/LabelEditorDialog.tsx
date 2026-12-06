import * as React from 'react';
import { Copy, Plus, Save, Star, Trash2 } from 'lucide-react';
import {
  defaultLabelTemplateConfig, renderCustomLabels,
  type LabelElement, type LabelElementType, type LabelTemplateConfig, type LabelTemplateKind,
} from '@erp/shared';
import { Badge, Button, Dialog, DialogContent, Input, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { withPrintCsp } from '@/lib/print-csp';
import { errorMessage } from '../data/api';
import {
  useCreateLabelTemplate, useDeleteLabelTemplate, useLabelTemplates, useUpdateLabelTemplate,
  type LabelTemplate,
} from './data';
import { LabelCanvas } from './LabelCanvas';
import { LabelElementProps } from './LabelElementProps';
import { LabelPaperPanel } from './LabelPaperPanel';

interface Props {
  kind: LabelTemplateKind;
  initialTemplateId?: string | null;
  onClose: () => void;
  onSaved?: (tpl: LabelTemplate) => void;
}

const SAMPLE_ITEMS = [
  { name: 'Молоко 3,2% 1 л', sku: 'MLK-001', price: '129,00 ₽', barcode: '4607001234562', shortCode: '0104607001234562215abcDEF', batchNumber: 'П-042', expiresAt: '2026-12-31' },
  { name: 'Кефир 2,5% 0,9 л', sku: 'KFR-002', price: '105,00 ₽', barcode: '4607001234562', shortCode: '0104607001234562215xyzGHI', batchNumber: 'П-043', expiresAt: '2026-12-28' },
];

export function LabelEditorDialog({ kind, initialTemplateId, onClose, onSaved }: Props) {
  const t = useT();
  const list = useLabelTemplates(kind);
  const create = useCreateLabelTemplate(kind);
  const update = useUpdateLabelTemplate(kind);
  const remove = useDeleteLabelTemplate(kind);

  const [editingId, setEditingId] = React.useState<string | null>(initialTemplateId ?? null);
  const [name, setName] = React.useState<string>(t('labels.defaultName'));
  const [isDefault, setIsDefault] = React.useState(false);
  const [config, setConfig] = React.useState<LabelTemplateConfig>(() => defaultLabelTemplateConfig(kind, 'roll-58x40'));
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [view, setView] = React.useState<'edit' | 'preview'>('edit');
  const [inited, setInited] = React.useState(false);

  const loadTemplate = React.useCallback((tpl: LabelTemplate) => {
    setEditingId(tpl.id);
    setName(tpl.name);
    setIsDefault(tpl.isDefault);
    setConfig(tpl.config);
    setSelectedId(tpl.config.elements[0]?.id ?? null);
  }, []);

  React.useEffect(() => {
    if (inited || !list.data) return;
    setInited(true);
    const target = (initialTemplateId ? list.data.find(x => x.id === initialTemplateId) : null)
      ?? list.data.find(x => x.isDefault) ?? list.data[0];
    if (target) loadTemplate(target);
  }, [inited, list.data, initialTemplateId, loadTemplate]);

  const startNew = (presetId = 'roll-58x40') => {
    setEditingId(null);
    setName(t('labels.defaultName'));
    setIsDefault((list.data?.length ?? 0) === 0);
    const cfg = defaultLabelTemplateConfig(kind, presetId);
    setConfig(cfg);
    setSelectedId(cfg.elements[0]?.id ?? null);
  };

  const updateElement = React.useCallback((id: string, patch: Partial<LabelElement>) => {
    setConfig(c => ({ ...c, elements: c.elements.map(e => (e.id === id ? { ...e, ...patch } : e)) }));
  }, []);

  const addElement = (type: LabelElementType) => {
    const id = `${type}_${Date.now().toString(36).slice(-4)}`;
    const isSq = type === 'datamatrix';
    const el: LabelElement = {
      id, type,
      x: 2, y: 2,
      w: isSq ? Math.min(14, config.widthMm - 4) : Math.min(28, config.widthMm - 4),
      h: isSq ? Math.min(14, config.heightMm - 4) : type === 'line' ? 1 : type === 'ean13' ? 10 : 6,
      ...(type === 'text' ? { text: 'Текст', fontSize: 8 } : {}),
      ...(type !== 'datamatrix' && type !== 'ean13' && type !== 'line' && type !== 'rect' ? { fontSize: 8, align: 'left' } : {}),
      ...(type === 'line' || type === 'rect' ? { strokeWidth: 0.3 } : {}),
    };
    setConfig(c => ({ ...c, elements: [...c.elements, el] }));
    setSelectedId(id);
  };

  const removeElement = (id: string) => {
    setConfig(c => ({ ...c, elements: c.elements.filter(e => e.id !== id) }));
    if (selectedId === id) setSelectedId(null);
  };

  const handleSave = async () => {
    const trimmed = name.trim() || t('labels.defaultName');
    try {
      const saved = editingId
        ? await update.mutateAsync({ id: editingId, name: trimmed, isDefault, config })
        : await create.mutateAsync({ kind, name: trimmed, isDefault, config });
      setEditingId(saved.id);
      toast(t('labels.saved'));
      onSaved?.(saved);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await remove.mutateAsync(id);
      toast(t('labels.deleted'));
      if (editingId === id) startNew();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const previewHtml = React.useMemo(() => {
    if (view !== 'preview') return '';
    const items = config.paper === 'a4'
      ? Array.from({ length: Math.min(12, (config.cols ?? 3) * (config.rows ?? 8)) }, (_, i) => SAMPLE_ITEMS[i % 2]!)
      : [SAMPLE_ITEMS[0]!];
    return withPrintCsp(renderCustomLabels(items, config, { title: name }));
  }, [view, config, name]);

  const selectedEl = config.elements.find(e => e.id === selectedId) ?? null;
  const busy = create.isPending || update.isPending;

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent
        size="lg"
        style={{ maxWidth: 1120, width: '95vw' }}
        title={t('labels.editorTitle')}
        footer={<>
          <Button onClick={onClose}>{t('common.close')}</Button>
          <Button variant="primary" loading={busy} onClick={() => void handleSave()}>
            <Save size={14} /> {t('labels.save')}
          </Button>
        </>}
      >
        <div style={{ display: 'grid', gridTemplateColumns: '210px 1fr 270px', gap: 14, minHeight: 460 }}>
          {/* Левая колонка: список шаблонов */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderRight: '1px solid var(--border, #e2e5ea)', paddingRight: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span style={{ fontSize: 12, fontWeight: 600 }}>{t('labels.templates')}</span>
              <Button size="sm" variant="ghost" onClick={() => startNew()}><Plus size={13} /> {t('labels.newTemplate')}</Button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, overflow: 'auto', maxHeight: 420 }}>
              {(list.data ?? []).map(tpl => (
                <div
                  key={tpl.id}
                  onClick={() => loadTemplate(tpl)}
                  style={{
                    padding: '6px 8px', borderRadius: 6, cursor: 'pointer', fontSize: 12,
                    border: tpl.id === editingId ? '1px solid var(--accent, #2563eb)' : '1px solid transparent',
                    background: tpl.id === editingId ? 'var(--bg-subtle, #eff6ff)' : 'transparent',
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4,
                  }}
                >
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tpl.name}</div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {tpl.config.widthMm}×{tpl.config.heightMm} {tpl.config.paper === 'a4' ? 'A4' : 'мм'}
                    </div>
                  </div>
                  {tpl.isDefault && <Badge tone="green">{t('labels.defaultBadge')}</Badge>}
                  <Button size="sm" variant="ghost" aria-label={t('common.delete')} onClick={e => { e.stopPropagation(); void handleDelete(tpl.id); }}>
                    <Trash2 size={12} />
                  </Button>
                </div>
              ))}
              {list.data?.length === 0 && <p className="muted" style={{ fontSize: 12 }}>{t('labels.noTemplates')}</p>}
            </div>
          </div>

          {/* Центр: название + холст / предпросмотр */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder={t('labels.templateName')} style={{ flex: 1, minWidth: 160 }} />
              <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12 }}>
                <input type="checkbox" checked={isDefault} onChange={e => setIsDefault(e.target.checked)} />
                <Star size={12} /> {t('labels.setDefault')}
              </label>
              {editingId && (
                <Button size="sm" variant="ghost" onClick={() => { setEditingId(null); setName(`${name} (копия)`); setIsDefault(false); }}>
                  <Copy size={13} /> {t('labels.duplicate')}
                </Button>
              )}
            </div>

            <div style={{ display: 'flex', gap: 6 }}>
              <Button size="sm" variant={view === 'edit' ? 'primary' : 'ghost'} onClick={() => setView('edit')}>{t('labels.tabEdit')}</Button>
              <Button size="sm" variant={view === 'preview' ? 'primary' : 'ghost'} onClick={() => setView('preview')}>{t('labels.tabPreview')}</Button>
            </div>

            {view === 'edit' ? (
              <LabelCanvas config={config} selectedId={selectedId} onSelect={setSelectedId} onChangeElement={updateElement} />
            ) : (
              <iframe title={t('labels.tabPreview')} srcDoc={previewHtml} style={{ width: '100%', height: 340, border: '1px solid #cbd5e1', borderRadius: 8, background: '#fff' }} />
            )}
          </div>

          {/* Правая колонка: бумага + элементы */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, borderLeft: '1px solid var(--border, #e2e5ea)', paddingLeft: 10, overflow: 'auto', maxHeight: 460 }}>
            <LabelPaperPanel kind={kind} config={config} onChange={setConfig} />
            <div style={{ borderTop: '1px solid var(--border, #e2e5ea)', paddingTop: 10 }}>
              <LabelElementProps kind={kind} element={selectedEl} onAdd={addElement} onChange={updateElement} onRemove={removeElement} />
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
