import {
  defaultLabelElements, LABEL_PAPER_PRESETS,
  type LabelPaperMode, type LabelTemplateConfig, type LabelTemplateKind,
} from '@erp/shared';
import { Button, Input } from '@/components/ui';
import { useT } from '@/i18n';

interface Props {
  kind: LabelTemplateKind;
  config: LabelTemplateConfig;
  onChange: (next: LabelTemplateConfig) => void;
}

const num = (v: string, fallback: number, min: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

export function LabelPaperPanel({ kind, config, onChange }: Props) {
  const t = useT();
  const patch = (p: Partial<LabelTemplateConfig>) => onChange({ ...config, ...p });

  const applyPreset = (presetId: string) => {
    const p = LABEL_PAPER_PRESETS.find(x => x.id === presetId);
    if (!p) return;
    onChange({
      ...config,
      paper: p.paper,
      widthMm: p.widthMm,
      heightMm: p.heightMm,
      ...(p.paper === 'a4' ? {
        cols: p.cols ?? 3, rows: p.rows ?? 8,
        marginTopMm: p.marginTopMm ?? 5, marginLeftMm: p.marginLeftMm ?? 8,
        gapXMm: p.gapXMm ?? 2, gapYMm: p.gapYMm ?? 2,
        showCutLines: config.showCutLines ?? true,
      } : {}),
      elements: defaultLabelElements(kind, p.widthMm, p.heightMm),
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ fontSize: 12, fontWeight: 600 }}>{t('labels.paper')}</div>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
        <span className="muted">{t('labels.preset')}</span>
        <select
          value=""
          onChange={e => { if (e.target.value) applyPreset(e.target.value); }}
          style={{ height: 30, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'var(--bg, #fff)', fontSize: 12 }}
        >
          <option value="">— {t('labels.preset')} —</option>
          {LABEL_PAPER_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>

      <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
        <span className="muted">{t('labels.mode')}</span>
        <select
          value={config.paper}
          onChange={e => {
            const paper = e.target.value as LabelPaperMode;
            patch(paper === 'a4'
              ? { paper, cols: config.cols ?? 3, rows: config.rows ?? 8, marginTopMm: config.marginTopMm ?? 5, marginLeftMm: config.marginLeftMm ?? 8, gapXMm: config.gapXMm ?? 2, gapYMm: config.gapYMm ?? 2, showCutLines: true }
              : { paper });
          }}
          style={{ height: 30, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border, #d0d5dd)', background: 'var(--bg, #fff)', fontSize: 12 }}
        >
          <option value="roll">{t('labels.modeRoll')}</option>
          <option value="a4">{t('labels.modeA4')}</option>
        </select>
      </label>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
        <label style={{ fontSize: 11 }}>
          <span className="muted">{t('labels.widthMm')}</span>
          <Input type="number" step={1} min={10} max={210} value={config.widthMm}
            onChange={e => patch({ widthMm: num(e.target.value, config.widthMm, 10, 210) })} />
        </label>
        <label style={{ fontSize: 11 }}>
          <span className="muted">{t('labels.heightMm')}</span>
          <Input type="number" step={1} min={10} max={297} value={config.heightMm}
            onChange={e => patch({ heightMm: num(e.target.value, config.heightMm, 10, 297) })} />
        </label>
      </div>

      {config.paper === 'a4' && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.cols')}</span>
              <Input type="number" min={1} max={20} value={config.cols ?? 3}
                onChange={e => patch({ cols: Math.round(num(e.target.value, 3, 1, 20)) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.rows')}</span>
              <Input type="number" min={1} max={30} value={config.rows ?? 8}
                onChange={e => patch({ rows: Math.round(num(e.target.value, 8, 1, 30)) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.marginTop')}</span>
              <Input type="number" step={0.5} min={0} max={50} value={config.marginTopMm ?? 5}
                onChange={e => patch({ marginTopMm: num(e.target.value, 5, 0, 50) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.marginLeft')}</span>
              <Input type="number" step={0.5} min={0} max={50} value={config.marginLeftMm ?? 8}
                onChange={e => patch({ marginLeftMm: num(e.target.value, 8, 0, 50) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.gapX')}</span>
              <Input type="number" step={0.5} min={0} max={20} value={config.gapXMm ?? 2}
                onChange={e => patch({ gapXMm: num(e.target.value, 2, 0, 20) })} />
            </label>
            <label style={{ fontSize: 11 }}>
              <span className="muted">{t('labels.gapY')}</span>
              <Input type="number" step={0.5} min={0} max={20} value={config.gapYMm ?? 2}
                onChange={e => patch({ gapYMm: num(e.target.value, 2, 0, 20) })} />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
            <input type="checkbox" checked={config.showCutLines !== false}
              onChange={e => patch({ showCutLines: e.target.checked })} />
            {t('labels.cutLines')}
          </label>
        </>
      )}

      <Button size="sm" variant="ghost" onClick={() => patch({ elements: defaultLabelElements(kind, config.widthMm, config.heightMm) })}>
        {t('labels.resetLayout')}
      </Button>
    </div>
  );
}
