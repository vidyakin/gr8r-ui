/* Панель поиска по «Документам»: FTS-результаты с подсветкой сниппетов и AI RAG-ответ с кликабельными сносками [1], [2] */
import * as React from 'react';
import { Bot, ExternalLink, Search, SearchX, Sparkles, X } from 'lucide-react';
import { Badge, Button, Checkbox, EmptyState, Skeleton } from '@/components/ui';
import { fmtDateTime, useT } from '@/i18n';
import { ItemKindIcon } from './KbBadges';
import { useKbApi, useKbSearch, type KbRagCitation, type KbRagResponse } from './data';

export type KbSearchMode = 'fts' | 'rag';

export interface KbSearchPanelProps {
  mode: KbSearchMode;
  query: string;
  currentFolderId: string | null;
  currentFolderName: string | null;
  onSelectItem: (itemId: string) => void;
  onClose: () => void;
}

function HighlightSnippet({ snippet }: { snippet: string }) {
  const parts = snippet.split(/(<b>.*?<\/b>)/gi);
  return (
    <p className="text-xs muted m-0 line-clamp-2">
      {parts.map((part, idx) =>
        part.toLowerCase().startsWith('<b>') && part.toLowerCase().endsWith('</b>') ? (
          <mark key={idx} className="bg-amber-300/40 text-text rounded px-0.5 font-medium">
            {part.slice(3, -4)}
          </mark>
        ) : (
          <React.Fragment key={idx}>{part}</React.Fragment>
        ),
      )}
    </p>
  );
}

function RagAnswerText({
  text,
  citations,
  onSelectItem,
}: {
  text: string;
  citations: readonly KbRagCitation[];
  onSelectItem: (itemId: string) => void;
}) {
  const byIndex = React.useMemo(() => new Map(citations.map(c => [c.index, c])), [citations]);
  const parts = text.split(/(\[\d+\])/g);
  return (
    <div className="text-sm leading-relaxed text-text whitespace-pre-wrap">
      {parts.map((part, idx) => {
        const m = /^\[(\d+)\]$/.exec(part);
        if (m) {
          const num = Number(m[1]);
          const cite = byIndex.get(num);
          if (cite) {
            return (
              <button
                key={idx}
                type="button"
                onClick={() => onSelectItem(cite.itemId)}
                title={cite.itemTitle}
                className="inline-flex items-center justify-center mx-0.5 px-1.5 py-0.5 text-[11px] font-semibold rounded bg-brand/15 text-brand hover:bg-brand/25 transition-colors align-baseline"
              >
                [{num}]
              </button>
            );
          }
        }
        return <React.Fragment key={idx}>{part}</React.Fragment>;
      })}
    </div>
  );
}

export function KbSearchPanel({
  mode,
  query,
  currentFolderId,
  currentFolderName,
  onSelectItem,
  onClose,
}: KbSearchPanelProps) {
  const t = useT();
  const api = useKbApi();
  const [inFolder, setInFolder] = React.useState(false);
  const [ragLoading, setRagLoading] = React.useState(false);
  const [ragResult, setRagResult] = React.useState<KbRagResponse | null>(null);
  const [lastAsked, setLastAsked] = React.useState('');

  const scopeFolderId = inFolder ? currentFolderId : null;
  const fts = useKbSearch({ q: query, folderId: scopeFolderId, enabled: mode === 'fts' });

  const runRag = React.useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q) return;
      setRagLoading(true);
      setLastAsked(q);
      try {
        const res = await api.askRag({ question: q, folderId: scopeFolderId });
        setRagResult(res);
      } finally {
        setRagLoading(false);
      }
    },
    [api, scopeFolderId],
  );

  React.useEffect(() => {
    if (mode === 'rag' && query.trim() && query.trim() !== lastAsked) {
      const id = window.setTimeout(() => void runRag(query), 350);
      return () => window.clearTimeout(id);
    }
  }, [mode, query, lastAsked, runRag]);

  return (
    <div className="flex-1 overflow-y-auto p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
        <div className="flex items-center gap-3">
          {mode === 'fts' ? <Search size={16} className="text-[var(--text-2)]" /> : <Sparkles size={16} className="text-brand" />}
          <span className="text-sm font-medium text-text">
            {mode === 'fts' ? t('kb.modes.fts') : t('kb.modes.rag')}
          </span>
          {mode === 'fts' && fts.data && (
            <Badge tone="neutral">{t('kb.search.ftsCount', { count: fts.data.length })}</Badge>
          )}
        </div>
        <div className="flex items-center gap-3">
          {currentFolderId && (
            <label className="flex items-center gap-1.5 text-xs text-[var(--text-2)] cursor-pointer">
              <Checkbox checked={inFolder} onChange={() => setInFolder(v => !v)} />
              <span>
                {t('kb.search.inCurrentFolder')}
                {currentFolderName ? ` (${currentFolderName})` : ''}
              </span>
            </label>
          )}
          <Button size="sm" variant="ghost" onClick={onClose}>
            <X size={14} />
            {t('kb.search.close')}
          </Button>
        </div>
      </div>

      {mode === 'fts' ? (
        fts.isFetching ? (
          <div className="space-y-2.5">
            <Skeleton w="100%" h={64} />
            <Skeleton w="100%" h={64} />
            <Skeleton w="100%" h={64} />
          </div>
        ) : !fts.data || fts.data.length === 0 ? (
          <EmptyState icon={<SearchX size={20} />} title={t('kb.search.ftsEmpty')}>
            {t('kb.search.ftsHint')}
          </EmptyState>
        ) : (
          <div className="space-y-2">
            {fts.data.map(hit => (
              <button
                key={hit.itemId}
                type="button"
                onClick={() => onSelectItem(hit.itemId)}
                className="w-full text-left rounded-lg border border-border bg-surface p-3.5 hover:border-brand/50 hover:bg-surface-2 transition-colors space-y-1.5"
              >
                <div className="flex items-center gap-2">
                  <ItemKindIcon kind={hit.kind} size={15} />
                  <span className="text-sm font-medium text-text trunc flex-1">{hit.title}</span>
                  <span className="text-[11px] faint">{fmtDateTime(hit.updatedAt)}</span>
                </div>
                {hit.snippet && <HighlightSnippet snippet={hit.snippet} />}
              </button>
            ))}
          </div>
        )
      ) : ragLoading ? (
        <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs text-[var(--text-2)]">
            <Bot size={15} className="text-brand animate-pulse" />
            <span>{t('kb.search.ragThinking')}</span>
          </div>
          <Skeleton w="90%" h={14} />
          <Skeleton w="75%" h={14} />
          <Skeleton w="60%" h={14} />
        </div>
      ) : !ragResult ? (
        <EmptyState icon={<Sparkles size={20} />} title={t('kb.search.ragEmptyTitle')}>
          {t('kb.search.ragEmptyHint')}
        </EmptyState>
      ) : (
        <div className="space-y-4">
          <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-medium text-brand">
              <Bot size={15} />
              <span>AI RAG</span>
            </div>
            <RagAnswerText text={ragResult.answer} citations={ragResult.citations} onSelectItem={onSelectItem} />
          </div>

          <div className="space-y-2">
            <h3 className="sec">{t('kb.search.sources')}</h3>
            {ragResult.citations.length === 0 ? (
              <p className="text-xs muted">{t('kb.search.noSources')}</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {ragResult.citations.map(cite => (
                  <button
                    key={`${cite.chunkId}-${cite.index}`}
                    type="button"
                    onClick={() => onSelectItem(cite.itemId)}
                    className="text-left rounded-lg border border-border bg-surface p-3 hover:border-brand/50 hover:bg-surface-2 transition-colors space-y-1.5"
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone="accent">[{cite.index}]</Badge>
                      <ItemKindIcon kind={cite.itemKind} size={14} />
                      <span className="text-xs font-medium text-text trunc flex-1">{cite.itemTitle}</span>
                      <ExternalLink size={12} className="text-[var(--text-3)] shrink-0" />
                    </div>
                    <p className="text-xs muted m-0 line-clamp-3">{cite.excerpt}</p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
