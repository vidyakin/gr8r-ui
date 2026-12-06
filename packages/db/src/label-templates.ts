import { and, asc, desc, eq } from 'drizzle-orm';
import type { LabelTemplateCreate, LabelTemplateKind, LabelTemplateUpdate } from '@erp/shared';
import type { Db } from './client';
import { DomainError } from './errors';
import { labelTemplates, type LabelTemplateRow } from './schema/label-templates';

export async function listLabelTemplates(db: Db, workspaceId: string, kind?: LabelTemplateKind): Promise<LabelTemplateRow[]> {
  const cond = kind
    ? and(eq(labelTemplates.workspaceId, workspaceId), eq(labelTemplates.kind, kind))
    : eq(labelTemplates.workspaceId, workspaceId);
  return db.select().from(labelTemplates)
    .where(cond)
    .orderBy(desc(labelTemplates.isDefault), asc(labelTemplates.name));
}

export async function getLabelTemplate(db: Db, workspaceId: string, id: string): Promise<LabelTemplateRow> {
  const [row] = await db.select().from(labelTemplates)
    .where(and(eq(labelTemplates.workspaceId, workspaceId), eq(labelTemplates.id, id)));
  if (!row) throw new DomainError(404, 'not_found', 'Label template not found');
  return row;
}

export async function createLabelTemplate(db: Db, workspaceId: string, input: LabelTemplateCreate): Promise<LabelTemplateRow> {
  if (input.isDefault) {
    await db.update(labelTemplates)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(and(eq(labelTemplates.workspaceId, workspaceId), eq(labelTemplates.kind, input.kind)));
  }
  const [row] = await db.insert(labelTemplates).values({
    workspaceId,
    kind: input.kind,
    name: input.name,
    isDefault: input.isDefault ?? false,
    config: input.config,
  }).returning();
  return row!;
}

export async function updateLabelTemplate(db: Db, workspaceId: string, id: string, input: LabelTemplateUpdate): Promise<LabelTemplateRow> {
  const existing = await getLabelTemplate(db, workspaceId, id);
  if (input.isDefault) {
    await db.update(labelTemplates)
      .set({ isDefault: false, updatedAt: new Date() })
      .where(and(eq(labelTemplates.workspaceId, workspaceId), eq(labelTemplates.kind, existing.kind)));
  }
  const [row] = await db.update(labelTemplates)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
      ...(input.config !== undefined ? { config: input.config } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(labelTemplates.workspaceId, workspaceId), eq(labelTemplates.id, id)))
    .returning();
  return row!;
}

export async function deleteLabelTemplate(db: Db, workspaceId: string, id: string): Promise<{ ok: true }> {
  const [row] = await db.delete(labelTemplates)
    .where(and(eq(labelTemplates.workspaceId, workspaceId), eq(labelTemplates.id, id)))
    .returning({ id: labelTemplates.id });
  if (!row) throw new DomainError(404, 'not_found', 'Label template not found');
  return { ok: true };
}
