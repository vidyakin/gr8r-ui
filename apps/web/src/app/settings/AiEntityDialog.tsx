/* Диалог создания пользовательской сущности по описанию через ИИ. */
import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Sparkles, Trash2 } from 'lucide-react';
import { FIELD_TYPE_LABELS, type ChoiceColor, type FieldType } from '@erp/shared';
import { Badge, Button, Dialog, DialogClose, DialogContent, Field, IconButton, Input, Textarea, toast } from '@/components/ui';
import { errorMessage } from '../data/api';
import { call, metaKey, useWsId, type MetaEntity } from '../meta/data';
import { entityIcon } from '../meta/icons';
import { tEnum, useT } from '@/i18n';

interface AiDraftField {
  key: string;
  name: string;
  type: FieldType;
  required: boolean;
  unique: boolean;
  filterable: boolean;
  options: {
    choices?: { value: string; label: string; color: ChoiceColor }[];
    refEntity?: string;
    currency?: string;
  };
}

interface AiDraft {
  name: string;
  key: string;
  icon: string;
  titleFieldName: string;
  fields: AiDraftField[];
}

export function AiEntityDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => void }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const [prompt, setPrompt] = React.useState('');
  const [generating, setGenerating] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [draft, setDraft] = React.useState<AiDraft | null>(null);

  const generate = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = prompt.trim();
    if (text.length < 3) return;
    setGenerating(true);
    try {
      const res = await call<AiDraft>(ws, 'POST', '/entities/ai-draft', { prompt: text });
      setDraft(res);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setGenerating(false);
    }
  };

  const apply = async () => {
    if (!draft || !draft.name.trim()) return;
    setCreating(true);
    try {
      const created = await call<MetaEntity>(ws, 'POST', '/entities/ai-create', {
        name: draft.name.trim(),
        key: draft.key.trim() || undefined,
        icon: draft.icon,
        titleFieldName: draft.titleFieldName.trim() || 'Name',
        fields: draft.fields,
      });
      await qc.invalidateQueries({ queryKey: metaKey(ws) });
      toast.success(t('settings.dataModel.aiCreated', { name: created.name, count: created.fields.length }));
      onCreated(created.key);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setCreating(false);
    }
  };

  const Icon = entityIcon(draft?.icon);

  return (
    <Dialog open onOpenChange={v => !v && onClose()}>
      <DialogContent
        title={t('settings.dataModel.aiTitle')}
        description={t('settings.dataModel.aiLead')}
        style={{ maxWidth: 640 }}
      >
        <div className="stack" style={{ gap: 14 }}>
          <form onSubmit={generate} className="stack" style={{ gap: 8 }}>
            <Field label={t('settings.dataModel.aiPromptLabel')}>
              {ids => (
                <Textarea
                  {...ids}
                  rows={3}
                  value={prompt}
                  onChange={e => setPrompt(e.target.value)}
                  placeholder={t('settings.dataModel.aiPromptPlaceholder')}
                  maxLength={2000}
                  autoFocus
                />
              )}
            </Field>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button type="submit" variant={draft ? 'secondary' : 'primary'} loading={generating} disabled={prompt.trim().length < 3 || creating}>
                <Sparkles size={14} />
                {draft ? t('settings.dataModel.aiRegenerate') : t('settings.dataModel.aiGenerate')}
              </Button>
            </div>
          </form>

          {draft && (
            <div className="panel stack" style={{ padding: 12, gap: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon size={16} />
                <span className="label">{t('settings.dataModel.aiPreview')}</span>
                <span className="mono faint" style={{ fontSize: 12 }}>{draft.key}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <Field label={t('settings.dataModel.aiName')}>
                  {ids => <Input {...ids} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} maxLength={100} />}
                </Field>
                <Field label={t('settings.dataModel.aiTitleField')}>
                  {ids => <Input {...ids} value={draft.titleFieldName} onChange={e => setDraft({ ...draft, titleFieldName: e.target.value })} maxLength={100} />}
                </Field>
              </div>
              <div className="stack" style={{ gap: 6, maxHeight: 260, overflowY: 'auto' }}>
                <div className="faint" style={{ fontSize: 12 }}>
                  {t('settings.dataModel.aiFieldsCount', { count: draft.fields.length })}
                </div>
                {draft.fields.map((f, idx) => (
                  <div
                    key={`${f.key}-${idx}`}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '6px 8px', border: '1px solid var(--border)', borderRadius: 6 }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 500, fontSize: 13 }}>{f.name}</span>
                        <Badge tone="neutral">{tEnum('fieldType', f.type, FIELD_TYPE_LABELS[f.type])}</Badge>
                        {f.required && <Badge tone="amber">{t('settings.dataModel.aiRequired')}</Badge>}
                        {f.options.refEntity && <span className="mono faint" style={{ fontSize: 11 }}>→ {f.options.refEntity}</span>}
                      </div>
                      {!!f.options.choices?.length && (
                        <div className="faint" style={{ fontSize: 11.5, marginTop: 2 }}>
                          {f.options.choices.map(c => c.label).join(' · ')}
                        </div>
                      )}
                    </div>
                    <IconButton
                      size="xs"
                      label={t('common.delete')}
                      onClick={() => setDraft({ ...draft, fields: draft.fields.filter((_, i) => i !== idx) })}
                    >
                      <Trash2 size={13} />
                    </IconButton>
                  </div>
                ))}
              </div>
              <div className="dlg-ft" style={{ marginTop: 4 }}>
                <DialogClose asChild>
                  <Button type="button" variant="ghost">{t('common.cancel')}</Button>
                </DialogClose>
                <Button type="button" variant="primary" loading={creating} disabled={!draft.name.trim() || generating} onClick={() => void apply()}>
                  {t('settings.dataModel.aiApply')}
                </Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
