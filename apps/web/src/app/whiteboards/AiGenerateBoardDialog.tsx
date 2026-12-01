/* Диалог ИИ-генерации доски по проекту, клиенту, сделке или свободной теме */
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Building2, Check, FolderKanban, Handshake, Loader2, Search, Sparkles } from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  EmptyState,
  Field,
  Input,
  Skeleton,
  Tab,
  Tabs,
  TabsList,
  Textarea,
  toast,
} from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { call, useWsId } from '../meta/data';
import { useWhiteboardsApi, type WhiteboardEntityType } from './data';

type SourceKind = 'prompt' | WhiteboardEntityType;

interface SourceOption {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
}

interface ProjectRow {
  id: string;
  key: string;
  name: string;
  status?: string;
}

interface CompanyRow {
  id: string;
  name: string;
  industry?: string;
  city?: string;
}

interface DealRow {
  id: string;
  name: string;
  amount: string | number;
  currency?: string;
}

export function AiGenerateBoardDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (boardId: string) => void;
}) {
  const t = useT();
  const ws = useWsId();
  const api = useWhiteboardsApi();

  const [source, setSource] = React.useState<SourceKind>('project');
  const [search, setSearch] = React.useState('');
  const [selectedId, setSelectedId] = React.useState<string>('');
  const [title, setTitle] = React.useState('');
  const [prompt, setPrompt] = React.useState('');
  const [generating, setGenerating] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setSearch('');
      setSelectedId('');
      setTitle('');
      setPrompt('');
    }
  }, [open]);

  const handleSourceChange = (next: SourceKind) => {
    setSource(next);
    setSearch('');
    setSelectedId('');
  };

  const trimmedSearch = search.trim();

  const recordsQuery = useQuery({
    queryKey: ['ws', ws, 'whiteboards', 'ai-source', source, trimmedSearch],
    enabled: open && source !== 'prompt',
    queryFn: async (): Promise<SourceOption[]> => {
      const sp = new URLSearchParams({ limit: '30' });
      if (trimmedSearch) sp.set('q', trimmedSearch);
      const qs = sp.toString();

      if (source === 'project') {
        const res = await call<{ items: ProjectRow[] }>(ws, 'GET', `/projects?${qs}`);
        return res.items.map(p => ({ id: p.id, title: p.name, subtitle: p.key, badge: p.status }));
      }
      if (source === 'company') {
        const res = await call<{ items: CompanyRow[] }>(ws, 'GET', `/companies?${qs}`);
        return res.items.map(c => ({
          id: c.id,
          title: c.name,
          subtitle: [c.industry, c.city].filter(Boolean).join(' · ') || undefined,
        }));
      }
      const res = await call<{ items: DealRow[] }>(ws, 'GET', `/deals?${qs}`);
      return res.items.map(d => ({
        id: d.id,
        title: d.name,
        subtitle: `${fmtAmount(d.amount)}${d.currency ? ` ${d.currency}` : ''}`,
      }));
    },
  });

  const canSubmit = source === 'prompt' ? prompt.trim().length > 0 : Boolean(selectedId);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || generating) return;
    setGenerating(true);
    try {
      const created = await api.aiGenerate({
        ...(source !== 'prompt' ? { entityType: source, entityId: selectedId } : {}),
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        ...(title.trim() ? { title: title.trim() } : {}),
      });
      toast.success(t('whiteboards.ai.generated'));
      onOpenChange(false);
      onCreated(created.id);
    } catch {
      // Ошибку API (в том числе ai_agent_not_configured) уже показывает useWhiteboardsApi
    } finally {
      setGenerating(false);
    }
  };

  const records = recordsQuery.data ?? [];

  return (
    <Dialog open={open} onOpenChange={v => !generating && onOpenChange(v)}>
      <DialogContent
        title={t('whiteboards.ai.title')}
        description={t('whiteboards.ai.description')}
        size="md"
        footer={
          <>
            <span className="sp" />
            <DialogClose asChild>
              <Button variant="ghost" disabled={generating}>
                {t('whiteboards.cancel')}
              </Button>
            </DialogClose>
            <Button type="submit" form="wb-ai-generate-form" variant="primary" disabled={!canSubmit || generating}>
              {generating ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              {generating ? t('whiteboards.ai.generating') : t('whiteboards.ai.submit')}
            </Button>
          </>
        }
      >
        <form id="wb-ai-generate-form" onSubmit={e => void handleSubmit(e)} className="col" style={{ gap: 14 }}>
          <div className="field">
            <span className="label">{t('whiteboards.ai.sourceLabel')}</span>
            <Tabs value={source} onValueChange={v => handleSourceChange(v as SourceKind)}>
              <TabsList>
                <Tab value="project">
                  <FolderKanban size={14} />
                  {t('whiteboards.ai.sources.project')}
                </Tab>
                <Tab value="company">
                  <Building2 size={14} />
                  {t('whiteboards.ai.sources.company')}
                </Tab>
                <Tab value="deal">
                  <Handshake size={14} />
                  {t('whiteboards.ai.sources.deal')}
                </Tab>
                <Tab value="prompt">
                  <Sparkles size={14} />
                  {t('whiteboards.ai.sources.prompt')}
                </Tab>
              </TabsList>
            </Tabs>
          </div>

          {source !== 'prompt' && (
            <div className="col" style={{ gap: 8 }}>
              <Input
                size="sm"
                icon={<Search size={14} />}
                placeholder={t('whiteboards.ai.searchRecord', { source: t(`whiteboards.ai.sources.${source}`) })}
                aria-label={t('whiteboards.ai.searchRecord', { source: t(`whiteboards.ai.sources.${source}`) })}
                value={search}
                onChange={e => setSearch(e.target.value)}
                autoFocus
              />

              <div
                style={{
                  maxHeight: 200,
                  overflowY: 'auto',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                }}
              >
                {recordsQuery.isPending ? (
                  <>
                    <Skeleton w="100%" h={42} />
                    <Skeleton w="100%" h={42} />
                    <Skeleton w="100%" h={42} />
                  </>
                ) : records.length === 0 ? (
                  <EmptyState size="sm" icon={<Search size={16} />} title={t('whiteboards.ai.noRecords')} />
                ) : (
                  records.map(item => {
                    const active = item.id === selectedId;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className="panel row"
                        onClick={() => setSelectedId(item.id)}
                        style={{
                          padding: '9px 12px',
                          gap: 10,
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          textAlign: 'left',
                          cursor: 'pointer',
                          borderColor: active ? 'var(--accent, #4b5bd6)' : undefined,
                          background: active ? 'var(--accent-soft, rgba(75, 91, 214, 0.08))' : undefined,
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="trunc" style={{ fontWeight: 500, fontSize: 13.5 }}>
                            {item.title}
                          </div>
                          {item.subtitle && (
                            <div className="trunc muted" style={{ fontSize: 12 }}>
                              {item.subtitle}
                            </div>
                          )}
                        </div>
                        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                          {item.badge && <Badge tone="neutral">{item.badge}</Badge>}
                          {active && <Check size={15} style={{ color: 'var(--accent, #4b5bd6)' }} />}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
              {!selectedId && (
                <span className="hint">{t('whiteboards.ai.selectRecordHint')}</span>
              )}
            </div>
          )}

          <Field
            label={source === 'prompt' ? t('whiteboards.ai.promptLabel') : t('whiteboards.ai.focusLabel')}
            hint={source === 'prompt' && !prompt.trim() ? t('whiteboards.ai.enterPromptHint') : undefined}
          >
            {ids => (
              <Textarea
                {...ids}
                rows={3}
                value={prompt}
                onChange={e => setPrompt(e.target.value)}
                placeholder={source === 'prompt' ? t('whiteboards.ai.promptPlaceholder') : t('whiteboards.ai.focusPlaceholder')}
                autoFocus={source === 'prompt'}
              />
            )}
          </Field>

          <Field label={t('whiteboards.ai.boardTitleLabel')}>
            {ids => (
              <Input
                {...ids}
                size="sm"
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={t('whiteboards.ai.boardTitlePlaceholder')}
                maxLength={200}
              />
            )}
          </Field>
        </form>
      </DialogContent>
    </Dialog>
  );
}
