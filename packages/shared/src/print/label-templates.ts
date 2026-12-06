import { z } from 'zod';

export const LABEL_TEMPLATE_KINDS = ['marking', 'product'] as const;
export type LabelTemplateKind = (typeof LABEL_TEMPLATE_KINDS)[number];

export const LABEL_PAPER_MODES = ['roll', 'a4'] as const;
export type LabelPaperMode = (typeof LABEL_PAPER_MODES)[number];

export const LABEL_ELEMENT_TYPES = [
  'datamatrix', 'ean13', 'product_name', 'sku', 'short_code',
  'batch', 'expires_at', 'price', 'text', 'line', 'rect',
] as const;
export type LabelElementType = (typeof LABEL_ELEMENT_TYPES)[number];

export const LABEL_ELEMENTS_BY_KIND: Record<LabelTemplateKind, readonly LabelElementType[]> = {
  marking: ['datamatrix', 'product_name', 'sku', 'short_code', 'batch', 'expires_at', 'text', 'line', 'rect'],
  product: ['ean13', 'product_name', 'sku', 'price', 'text', 'line', 'rect'],
};

export const labelElementSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(LABEL_ELEMENT_TYPES),
  x: z.number().min(0).max(300),
  y: z.number().min(0).max(300),
  w: z.number().min(1).max(300),
  h: z.number().min(0.2).max(300),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]).optional(),
  fontSize: z.number().min(3).max(72).optional(),
  bold: z.boolean().optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
  text: z.string().max(200).optional(),
  strokeWidth: z.number().min(0.1).max(5).optional(),
});
export type LabelElement = z.infer<typeof labelElementSchema>;

export const labelTemplateConfigSchema = z.object({
  paper: z.enum(LABEL_PAPER_MODES),
  widthMm: z.number().min(10).max(210),
  heightMm: z.number().min(10).max(297),
  cols: z.number().int().min(1).max(20).optional(),
  rows: z.number().int().min(1).max(30).optional(),
  marginTopMm: z.number().min(0).max(50).optional(),
  marginLeftMm: z.number().min(0).max(50).optional(),
  gapXMm: z.number().min(0).max(20).optional(),
  gapYMm: z.number().min(0).max(20).optional(),
  showCutLines: z.boolean().optional(),
  elements: z.array(labelElementSchema).max(60),
});
export type LabelTemplateConfig = z.infer<typeof labelTemplateConfigSchema>;

export const labelTemplateCreate = z.object({
  kind: z.enum(LABEL_TEMPLATE_KINDS),
  name: z.string().trim().min(1).max(120),
  isDefault: z.boolean().optional(),
  config: labelTemplateConfigSchema,
}).strict();
export type LabelTemplateCreate = z.infer<typeof labelTemplateCreate>;

export const labelTemplateUpdate = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  isDefault: z.boolean().optional(),
  config: labelTemplateConfigSchema.optional(),
}).strict();
export type LabelTemplateUpdate = z.infer<typeof labelTemplateUpdate>;

export const labelTemplatesQuery = z.object({
  kind: z.enum(LABEL_TEMPLATE_KINDS).optional(),
});

export interface LabelPaperPreset {
  id: string;
  label: string;
  paper: LabelPaperMode;
  widthMm: number;
  heightMm: number;
  cols?: number;
  rows?: number;
  marginTopMm?: number;
  marginLeftMm?: number;
  gapXMm?: number;
  gapYMm?: number;
}

export const LABEL_PAPER_PRESETS: readonly LabelPaperPreset[] = [
  { id: 'roll-20x20', label: '20 × 20 мм', paper: 'roll', widthMm: 20, heightMm: 20 },
  { id: 'roll-30x20', label: '30 × 20 мм', paper: 'roll', widthMm: 30, heightMm: 20 },
  { id: 'roll-43x25', label: '43 × 25 мм', paper: 'roll', widthMm: 43, heightMm: 25 },
  { id: 'roll-58x30', label: '58 × 30 мм', paper: 'roll', widthMm: 58, heightMm: 30 },
  { id: 'roll-58x40', label: '58 × 40 мм', paper: 'roll', widthMm: 58, heightMm: 40 },
  { id: 'roll-58x60', label: '58 × 60 мм', paper: 'roll', widthMm: 58, heightMm: 60 },
  { id: 'roll-75x120', label: '75 × 120 мм', paper: 'roll', widthMm: 75, heightMm: 120 },
  { id: 'a4-20x20', label: 'A4 — 20 × 20 мм (9×13)', paper: 'a4', widthMm: 20, heightMm: 20, cols: 9, rows: 13, marginTopMm: 8, marginLeftMm: 7, gapXMm: 2, gapYMm: 2 },
  { id: 'a4-30x20', label: 'A4 — 30 × 20 мм (6×13)', paper: 'a4', widthMm: 30, heightMm: 20, cols: 6, rows: 13, marginTopMm: 8, marginLeftMm: 10, gapXMm: 2, gapYMm: 2 },
  { id: 'a4-43x25', label: 'A4 — 43 × 25 мм (4×10)', paper: 'a4', widthMm: 43, heightMm: 25, cols: 4, rows: 10, marginTopMm: 11, marginLeftMm: 13, gapXMm: 4, gapYMm: 2.5 },
  { id: 'a4-62x34', label: 'A4 — 62 × 34 мм (3×8)', paper: 'a4', widthMm: 62, heightMm: 34, cols: 3, rows: 8, marginTopMm: 5, marginLeftMm: 8, gapXMm: 4, gapYMm: 2 },
  { id: 'a4-70x42', label: 'A4 — 70 × 42 мм (3×6)', paper: 'a4', widthMm: 70, heightMm: 42, cols: 3, rows: 6, marginTopMm: 15, marginLeftMm: 0, gapXMm: 0, gapYMm: 0 },
];

export function defaultLabelElements(kind: LabelTemplateKind, w: number, h: number): LabelElement[] {
  const pad = Math.min(2, Math.max(1, Math.min(w, h) * 0.06));
  if (kind === 'marking') {
    if (w <= 24 && h <= 24) {
      const dm = Number(Math.max(10, Math.min(w, h) - pad * 2 - 3).toFixed(1));
      return [
        { id: 'dm', type: 'datamatrix', x: Number(((w - dm) / 2).toFixed(1)), y: pad, w: dm, h: dm },
        { id: 'sc', type: 'short_code', x: pad, y: Number((h - 3.5).toFixed(1)), w: Number((w - pad * 2).toFixed(1)), h: 3, fontSize: 4, align: 'center' },
      ];
    }
    const dm = Number(Math.min(h - pad * 2, w * 0.42).toFixed(1));
    const tx = Number((pad + dm + 1.5).toFixed(1));
    const tw = Number(Math.max(8, w - tx - pad).toFixed(1));
    const compact = h <= 26;
    return [
      { id: 'dm', type: 'datamatrix', x: pad, y: Number(((h - dm) / 2).toFixed(1)), w: dm, h: dm },
      { id: 'name', type: 'product_name', x: tx, y: pad, w: tw, h: Number((h * 0.44).toFixed(1)), fontSize: compact ? 6 : 8, bold: true, align: 'left' },
      { id: 'batch', type: 'batch', x: tx, y: Number((h * 0.5).toFixed(1)), w: tw, h: Number((h * 0.22).toFixed(1)), fontSize: compact ? 5 : 6.5, align: 'left' },
      { id: 'sc', type: 'short_code', x: tx, y: Number((h * 0.74).toFixed(1)), w: tw, h: Number((h * 0.22).toFixed(1)), fontSize: compact ? 4.5 : 6, align: 'left' },
    ];
  }
  const compact = h <= 26;
  return [
    { id: 'name', type: 'product_name', x: pad, y: pad, w: Number((w - pad * 2).toFixed(1)), h: Number((h * 0.26).toFixed(1)), fontSize: compact ? 7 : 10, bold: true, align: 'center' },
    { id: 'sku', type: 'sku', x: pad, y: Number((h * 0.28).toFixed(1)), w: Number((w - pad * 2).toFixed(1)), h: Number((h * 0.14).toFixed(1)), fontSize: compact ? 5.5 : 7, align: 'center' },
    { id: 'ean', type: 'ean13', x: Number((w * 0.1).toFixed(1)), y: Number((h * 0.43).toFixed(1)), w: Number((w * 0.8).toFixed(1)), h: Number((h * 0.34).toFixed(1)) },
    { id: 'price', type: 'price', x: pad, y: Number((h * 0.79).toFixed(1)), w: Number((w - pad * 2).toFixed(1)), h: Number((h * 0.18).toFixed(1)), fontSize: compact ? 9 : 12, bold: true, align: 'center' },
  ];
}

export function defaultLabelTemplateConfig(kind: LabelTemplateKind, presetId = 'roll-58x40'): LabelTemplateConfig {
  const p = LABEL_PAPER_PRESETS.find(x => x.id === presetId) ?? LABEL_PAPER_PRESETS[4]!;
  return {
    paper: p.paper,
    widthMm: p.widthMm,
    heightMm: p.heightMm,
    ...(p.paper === 'a4' ? {
      cols: p.cols ?? 3,
      rows: p.rows ?? 8,
      marginTopMm: p.marginTopMm ?? 5,
      marginLeftMm: p.marginLeftMm ?? 8,
      gapXMm: p.gapXMm ?? 2,
      gapYMm: p.gapYMm ?? 2,
      showCutLines: true,
    } : {}),
    elements: defaultLabelElements(kind, p.widthMm, p.heightMm),
  };
}
