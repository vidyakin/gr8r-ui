/* zod-схемы раздела «Документы» (Knowledge & Files Hub): папки, документы, поиск и RAG. */
import { z } from 'zod';

export const KB_VISIBILITIES = ['workspace', 'departments', 'private'] as const;
export const KB_ITEM_KINDS = ['note', 'pdf', 'docx', 'video', 'file'] as const;
export const KB_INDEX_STATUSES = ['pending', 'ready', 'failed'] as const;

export const kbVisibilitySchema = z.enum(KB_VISIBILITIES);
export const kbItemKindSchema = z.enum(KB_ITEM_KINDS);
export const kbIndexStatusSchema = z.enum(KB_INDEX_STATUSES);

export const kbFolderCreateBody = z.object({
  name: z.string().trim().min(1).max(200),
  parentId: z.string().uuid().nullable().optional(),
  visibility: kbVisibilitySchema.optional(),
  departmentIds: z.array(z.string().uuid()).max(100).optional(),
  position: z.number().int().min(0).optional(),
});

export const kbFolderPatchBody = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  parentId: z.string().uuid().nullable().optional(),
  visibility: kbVisibilitySchema.optional(),
  departmentIds: z.array(z.string().uuid()).max(100).optional(),
  position: z.number().int().min(0).optional(),
  archived: z.boolean().optional(),
});

export const kbItemCreateBody = z.object({
  folderId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(300),
  kind: kbItemKindSchema,
  description: z.string().max(5000).optional(),
  plainText: z.string().max(500_000).optional(),
  mimeType: z.string().max(200).optional(),
  sizeBytes: z.number().int().min(0).optional(),
  visibility: kbVisibilitySchema.optional(),
  departmentIds: z.array(z.string().uuid()).max(100).optional(),
});

export const kbItemPatchBody = z.object({
  folderId: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(5000).optional(),
  plainText: z.string().max(500_000).optional(),
  visibility: kbVisibilitySchema.optional(),
  departmentIds: z.array(z.string().uuid()).max(100).optional(),
  archived: z.boolean().optional(),
});

export const kbSearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(500),
  folderId: z.string().uuid().optional(),
  kind: kbItemKindSchema.optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export const kbRagAskBody = z.object({
  question: z.string().trim().min(1).max(2000),
  folderId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(30).optional(),
});

export type KbVisibility = z.infer<typeof kbVisibilitySchema>;
export type KbItemKind = z.infer<typeof kbItemKindSchema>;
export type KbIndexStatus = z.infer<typeof kbIndexStatusSchema>;
export type KbFolderCreateBody = z.infer<typeof kbFolderCreateBody>;
export type KbFolderPatchBody = z.infer<typeof kbFolderPatchBody>;
export type KbItemCreateBody = z.infer<typeof kbItemCreateBody>;
export type KbItemPatchBody = z.infer<typeof kbItemPatchBody>;
export type KbSearchQuery = z.infer<typeof kbSearchQuerySchema>;
export type KbRagAskBody = z.infer<typeof kbRagAskBody>;
