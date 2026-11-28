/* Общие иконки типов документов, прав доступа и бейдж статуса индексации */
import type { KbIndexStatus, KbItemKind, KbVisibility } from '@erp/shared';
import {
  Building2,
  CheckCircle2,
  File,
  FileSpreadsheet,
  FileText,
  FileType2,
  Globe,
  Loader2,
  Lock,
  TriangleAlert,
  Video,
} from 'lucide-react';
import { Badge } from '@/components/ui';
import { useT } from '@/i18n';

export function VisibilityIcon({ visibility, size = 13 }: { visibility: KbVisibility; size?: number }) {
  if (visibility === 'departments') return <Building2 size={size} className="shrink-0 text-amber-500" />;
  if (visibility === 'private') return <Lock size={size} className="shrink-0 text-rose-500" />;
  return <Globe size={size} className="shrink-0 text-[var(--text-3)]" />;
}

export function ItemKindIcon({ kind, size = 15 }: { kind: KbItemKind; size?: number }) {
  switch (kind) {
    case 'note':
      return <FileText size={size} className="shrink-0 text-blue-500" />;
    case 'pdf':
      return <FileType2 size={size} className="shrink-0 text-red-500" />;
    case 'docx':
      return <FileSpreadsheet size={size} className="shrink-0 text-indigo-500" />;
    case 'video':
      return <Video size={size} className="shrink-0 text-purple-500" />;
    default:
      return <File size={size} className="shrink-0 text-[var(--text-3)]" />;
  }
}

export function IndexStatusBadge({ status }: { status: KbIndexStatus }) {
  const t = useT();
  if (status === 'ready') {
    return (
      <Badge tone="green" className="inline-flex items-center gap-1">
        <CheckCircle2 size={11} />
        {t('kb.indexStatus.ready')}
      </Badge>
    );
  }
  if (status === 'failed') {
    return (
      <Badge tone="red" className="inline-flex items-center gap-1">
        <TriangleAlert size={11} />
        {t('kb.indexStatus.failed')}
      </Badge>
    );
  }
  return (
    <Badge tone="amber" className="inline-flex items-center gap-1">
      <Loader2 size={11} className="animate-spin" />
      {t('kb.indexStatus.pending')}
    </Badge>
  );
}
