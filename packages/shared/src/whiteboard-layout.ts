/* Чистая функция непересекающейся сетчатой раскладки доски, сгенерированной ИИ, и ERP-карточек. */
import { z } from 'zod';
import type { WhiteboardElement } from './schemas/whiteboards';

export const aiGeneratedSectionSchema = z.object({
  title: z.string().trim().min(1).max(120),
  color: z.string().trim().max(32).optional(),
  items: z.array(z.string().trim().min(1).max(300)).max(16).default([]),
});

export const aiGeneratedLinkSchema = z.object({
  from: z.union([z.number().int().min(0), z.string().trim().min(1)]),
  to: z.union([z.number().int().min(0), z.string().trim().min(1)]),
  label: z.string().trim().max(80).optional(),
});

export const aiGeneratedBoardPlanSchema = z.object({
  title: z.string().trim().max(200).optional(),
  sections: z.array(aiGeneratedSectionSchema).min(1).max(12),
  links: z.array(aiGeneratedLinkSchema).max(24).optional(),
});

export type AiGeneratedSection = z.infer<typeof aiGeneratedSectionSchema>;
export type AiGeneratedLink = z.infer<typeof aiGeneratedLinkSchema>;
export type AiGeneratedBoardPlan = z.infer<typeof aiGeneratedBoardPlanSchema>;

export interface AiGeneratedErpCardInput {
  entityType: 'task' | 'deal' | 'company' | 'contact' | 'lead';
  entityId: string;
  title: string;
  subtitle?: string;
  status?: string;
  done?: boolean;
}

export interface LayoutAiBoardOptions {
  erpSectionTitle?: string;
}

const SECTION_PALETTE = ['#3B82F6', '#10B981', '#F59E0B', '#8B5CF6', '#EF4444', '#64748B'] as const;
const STICKY_BY_SECTION: Record<string, string> = {
  '#3B82F6': '#BFDBFE',
  '#10B981': '#BBF7D0',
  '#F59E0B': '#FEF08A',
  '#8B5CF6': '#DDD6FE',
  '#EF4444': '#FECDD3',
  '#64748B': '#E2E8F0',
};
const COLOR_NAME_MAP: Record<string, string> = {
  blue: '#3B82F6',
  green: '#10B981',
  emerald: '#10B981',
  amber: '#F59E0B',
  yellow: '#F59E0B',
  orange: '#F59E0B',
  purple: '#8B5CF6',
  violet: '#8B5CF6',
  red: '#EF4444',
  rose: '#EF4444',
  slate: '#64748B',
  gray: '#64748B',
};

function normalizeSectionColor(raw: string | undefined, index: number): string {
  if (raw) {
    const trimmed = raw.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
    const named = COLOR_NAME_MAP[trimmed.toLowerCase()];
    if (named) return named;
  }
  return SECTION_PALETTE[index % SECTION_PALETTE.length]!;
}

function stickyColorFor(sectionColor: string, index: number): string {
  const exact = STICKY_BY_SECTION[sectionColor.toUpperCase()];
  if (exact) return exact;
  const fallback = SECTION_PALETTE[index % SECTION_PALETTE.length]!;
  return STICKY_BY_SECTION[fallback] ?? '#FEF08A';
}

interface PlacedSection {
  id: string;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

function anchorOnBorder(box: { x: number; y: number; w: number; h: number }, target: { x: number; y: number }) {
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = target.x - cx;
  const dy = target.y - cy;
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) return { x: cx, y: cy };
  const hw = box.w / 2;
  const hh = box.h / 2;
  const scale = Math.min(dx !== 0 ? hw / Math.abs(dx) : Infinity, dy !== 0 ? hh / Math.abs(dy) : Infinity);
  return { x: Math.round(cx + dx * scale), y: Math.round(cy + dy * scale) };
}

/** Раскладывает сгенерированные ИИ секции, стикеры, связи и ERP-карточки в непересекающуюся сетку. */
export function layoutAiGeneratedBoard(
  plan: AiGeneratedBoardPlan,
  erpCards: AiGeneratedErpCardInput[] = [],
  options: LayoutAiBoardOptions = {},
): WhiteboardElement[] {
  const elements: WhiteboardElement[] = [];
  const startX = 60;
  let cursorY = 24;

  const boardTitle = plan.title?.trim();
  if (boardTitle) {
    elements.push({
      id: 'ai-title',
      type: 'text',
      x: startX,
      y: cursorY,
      w: 720,
      h: 40,
      text: boardTitle.slice(0, 200),
      fontSize: 22,
      color: '#1E293B',
      zIndex: 1,
    });
    cursorY += 64;
  }

  const sections = plan.sections.slice(0, 12);
  const colsPerRow = sections.length === 4 ? 2 : Math.min(3, Math.max(1, sections.length));
  const sectionPadX = 20;
  const sectionHeaderH = 54;
  const sectionPadBottom = 20;
  const stickyGapX = 14;
  const stickyGapY = 14;
  const stickyH = 98;
  const sectionGapX = 44;
  const sectionGapY = 44;

  const prepared = sections.map((sec, idx) => {
    const items = sec.items.slice(0, 12);
    const innerCols = items.length > 4 ? 2 : 1;
    const stickyW = innerCols === 2 ? 190 : 240;
    const innerRows = Math.max(1, Math.ceil(items.length / innerCols));
    const w = sectionPadX * 2 + innerCols * stickyW + (innerCols - 1) * stickyGapX;
    const h = sectionHeaderH + innerRows * stickyH + Math.max(0, innerRows - 1) * stickyGapY + sectionPadBottom;
    const color = normalizeSectionColor(sec.color, idx);
    return { idx, title: sec.title.slice(0, 120), color, items, innerCols, stickyW, w, h };
  });

  const placedSections: PlacedSection[] = [];

  for (let rowStart = 0; rowStart < prepared.length; rowStart += colsPerRow) {
    const rowSlice = prepared.slice(rowStart, rowStart + colsPerRow);
    const rowHeight = Math.max(...rowSlice.map(s => s.h));
    let cursorX = startX;

    for (const sec of rowSlice) {
      const secId = `ai-sec-${sec.idx}`;
      const placed: PlacedSection = {
        id: secId,
        title: sec.title,
        x: cursorX,
        y: cursorY,
        w: sec.w,
        h: rowHeight,
      };
      placedSections.push(placed);

      elements.push({
        id: secId,
        type: 'section',
        x: placed.x,
        y: placed.y,
        w: placed.w,
        h: placed.h,
        title: sec.title,
        color: sec.color,
        zIndex: 0,
      });

      const sColor = stickyColorFor(sec.color, sec.idx);
      sec.items.forEach((text, itemIdx) => {
        const col = itemIdx % sec.innerCols;
        const row = Math.floor(itemIdx / sec.innerCols);
        elements.push({
          id: `ai-stk-${sec.idx}-${itemIdx}`,
          type: 'sticky',
          x: placed.x + sectionPadX + col * (sec.stickyW + stickyGapX),
          y: placed.y + sectionHeaderH + row * (stickyH + stickyGapY),
          w: sec.stickyW,
          h: stickyH,
          text,
          color: sColor,
          zIndex: 2,
        });
      });

      cursorX += sec.w + sectionGapX;
    }

    cursorY += rowHeight + sectionGapY;
  }

  // Реальные карточки ERP/CRM раскладываются отдельной непересекающейся секцией ниже
  const uniqueErpCards: AiGeneratedErpCardInput[] = [];
  const seenCards = new Set<string>();
  for (const card of erpCards) {
    const key = `${card.entityType}:${card.entityId}`;
    if (seenCards.has(key)) continue;
    seenCards.add(key);
    uniqueErpCards.push(card);
    if (uniqueErpCards.length >= 24) break;
  }

  if (uniqueErpCards.length > 0) {
    const cardCols = Math.min(3, uniqueErpCards.length);
    const cardW = 240;
    const cardH = 108;
    const cardGap = 16;
    const cardRows = Math.ceil(uniqueErpCards.length / cardCols);
    const erpSecW = sectionPadX * 2 + cardCols * cardW + (cardCols - 1) * cardGap;
    const erpSecH = sectionHeaderH + cardRows * cardH + (cardRows - 1) * cardGap + sectionPadBottom;

    elements.push({
      id: 'ai-erp-sec',
      type: 'section',
      x: startX,
      y: cursorY,
      w: erpSecW,
      h: erpSecH,
      title: (options.erpSectionTitle ?? 'Связанные карточки ERP/CRM').slice(0, 120),
      color: '#4B5BD6',
      zIndex: 0,
    });

    uniqueErpCards.forEach((card, i) => {
      const col = i % cardCols;
      const row = Math.floor(i / cardCols);
      elements.push({
        id: `ai-erp-${i}`,
        type: 'erp_card',
        x: startX + sectionPadX + col * (cardW + cardGap),
        y: cursorY + sectionHeaderH + row * (cardH + cardGap),
        w: cardW,
        h: cardH,
        entityType: card.entityType,
        entityId: card.entityId,
        title: card.title.slice(0, 240),
        ...(card.subtitle ? { subtitle: card.subtitle.slice(0, 240) } : {}),
        ...(card.status ? { status: card.status.slice(0, 80) } : {}),
        ...(card.done !== undefined ? { done: card.done } : {}),
        zIndex: 2,
      });
    });
  }

  // Связи между секциями
  const resolveSection = (ref: number | string): PlacedSection | undefined => {
    if (typeof ref === 'number') return placedSections[ref];
    const needle = ref.trim().toLowerCase();
    return placedSections.find(s => s.title.trim().toLowerCase() === needle);
  };

  const links = (plan.links ?? []).slice(0, 24);
  links.forEach((link, idx) => {
    const from = resolveSection(link.from);
    const to = resolveSection(link.to);
    if (!from || !to || from.id === to.id) return;
    const fromCenter = { x: from.x + from.w / 2, y: from.y + from.h / 2 };
    const toCenter = { x: to.x + to.w / 2, y: to.y + to.h / 2 };
    const p1 = anchorOnBorder(from, toCenter);
    const p2 = anchorOnBorder(to, fromCenter);
    elements.push({
      id: `ai-arr-${idx}`,
      type: 'arrow',
      fromId: from.id,
      toId: to.id,
      x1: p1.x,
      y1: p1.y,
      x2: p2.x,
      y2: p2.y,
      label: (link.label ?? '').slice(0, 80),
      color: '#64748B',
      zIndex: 3,
    });
  });

  return elements.slice(0, 500);
}
