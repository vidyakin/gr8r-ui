import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { Link } from 'react-router';
import { EntityDrawer } from '@/components/erp/entity-drawer';
import { Alert, Button, IconButton, Select, Skeleton, Textarea } from '@/components/ui';
import { hasKey, useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { useLocale } from '@/i18n/locale';
import { errorMessage } from '../data/api';
import { useSession } from '../data/session';
import { useSectionAccess } from '../positions/access';
import { agentSession, agentSessions, agentStatus, aiAgentKey, askAgent, confirmAgentPlan, createAgentSession } from './data';
import { AgentPlan } from './plan';
import { promptGroups } from './prompts';

const NEW_CHAT = 'new';

export function AiAgentLauncher() {
  const t = useT();
  const { active } = useSession();
  return active && <WorkspaceAgent key={active.id} ws={active.id} role={active.role} t={t} />;
}

function WorkspaceAgent({ ws, role, t }: { ws: string; role: string; t: ReturnType<typeof useT> }) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <IconButton label={t('aiAgent.title')} aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <Sparkles size={16} />
      </IconButton>
      {open && <AiAgentPanel ws={ws} role={role} close={() => setOpen(false)} />}
    </>
  );
}

function AiAgentPanel({ ws, role, close }: { ws: string; role: string; close: () => void }) {
  const t = useT();
  const locale = useLocale();
  const access = useSectionAccess();
  const qc = useQueryClient();
  const key = aiAgentKey(ws);
  const [selected, select] = React.useState<string>();
  const [draft, setDraft] = React.useState('');
  const input = React.useRef<HTMLTextAreaElement>(null);
  const end = React.useRef<HTMLDivElement>(null);
  const status = useQuery({ queryKey: [...key, 'status'], queryFn: () => agentStatus(ws) });
  const sessions = useQuery({ queryKey: [...key, 'sessions'], queryFn: () => agentSessions(ws) });
  const items = sessions.data?.items ?? [];
  const id = selected ?? items[0]?.id ?? NEW_CHAT;
  const chat = useQuery({ queryKey: [...key, 'session', id], enabled: id !== NEW_CHAT, queryFn: () => agentSession(ws, id) });
  const messages = chat.data?.messages ?? [];
  const refresh = () => qc.invalidateQueries({ queryKey: key });

  const ask = useMutation({
    mutationFn: async (content: string) => {
      const sessionId = id === NEW_CHAT ? (await createAgentSession(ws)).id : id;
      select(sessionId);
      return askAgent(ws, sessionId, { content, locale });
    },
    onSuccess: () => { setDraft(''); void refresh(); },
    onError: () => { void refresh(); },
  });
  const confirm = useMutation({
    mutationFn: (messageId: string) => confirmAgentPlan(ws, id, messageId),
    onSettled: () => { void refresh(); },
  });
  const busy = ask.isPending || confirm.isPending;
  const fetching = sessions.isPending || status.isPending || (id !== NEW_CHAT && chat.isPending);
  const lastMessageId = messages.at(-1)?.id;
  React.useEffect(() => {
    if (lastMessageId || ask.isPending) end.current?.scrollIntoView({ block: 'nearest' });
  }, [lastMessageId, ask.isPending]);

  const error = ask.error || confirm.error || status.error || sessions.error || chat.error;
  const configured = !!status.data?.configured;
  const groups = promptGroups.filter(group => access.section(group.section) && access.module(group.module));
  const clearErrors = () => { ask.reset(); confirm.reset(); };

  return (
    <EntityDrawer label={t('aiAgent.title')} title={t('aiAgent.title')} onClose={close} trackName="ai-agent">
      <div className="grid gap-3 pt-3">
        {error && <Alert tone="danger">{errorMessage(error)}</Alert>}
        {status.data && !configured && (
          <Alert action={(role === 'owner' || role === 'admin') && <Link to="/settings/integrations" onClick={close}>{t('aiAgent.openSettings')}</Link>}>
            {t('aiAgent.notConfigured')}
          </Alert>
        )}
        {status.data && configured && (
          <p className="muted text-sm">
            {t('aiAgent.usage', {
              workspace: fmtNumber(status.data.usage.workspace.promptTokens + status.data.usage.workspace.completionTokens),
              user: fmtNumber(status.data.usage.user.promptTokens + status.data.usage.user.completionTokens),
            })}
          </p>
        )}
        {status.data?.limitReached && (
          <Alert tone="warn">{t('aiAgent.limitReached', { limit: fmtNumber(status.data.dailyTokenLimit ?? 0) })}</Alert>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Select
            aria-label={t('aiAgent.history')}
            size="sm"
            disabled={busy}
            value={id}
            onValueChange={value => { select(value); setDraft(''); clearErrors(); }}
            options={[
              { value: NEW_CHAT, label: t('aiAgent.newChat') },
              ...items.map(item => ({ value: item.id, label: item.title || t('aiAgent.untitled', { date: fmtDateTime(item.updatedAt) }) })),
              ...(id !== NEW_CHAT && !items.some(item => item.id === id) ? [{ value: id, label: t('aiAgent.newChat') }] : []),
            ]}
          />
        </div>
        {configured && (
          <details>
            <summary className="cursor-pointer font-medium">{t('aiAgent.promptCatalog')}</summary>
            <div className="grid gap-3 pt-2">
              {groups.map(group => (
                <section key={group.label} className="grid gap-1">
                  <h3 className="muted text-sm font-medium">{t(`aiAgent.modules.${group.label}`)}</h3>
                  <div className="flex flex-wrap gap-1">
                    {group.prompts.map(prompt => (
                      <Button key={prompt} type="button" size="sm" variant="secondary" disabled={busy} onClick={() => { setDraft(t(`aiAgent.prompts.${prompt}.text`)); input.current?.focus(); }}>
                        {t(`aiAgent.prompts.${prompt}.label`)}
                      </Button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </details>
        )}
        {fetching && <Skeleton w="100%" h={52} />}
        <div className="grid gap-3" role="log" aria-label={t('aiAgent.messages')} aria-live="polite">
          {messages.map(message => {
            const errorKey = `errors.${message.errorCode}`;
            return (
              <article className="grid gap-2 rounded-md border border-border p-3" key={message.id}>
                <h3 className="muted text-sm font-medium">{t(message.role === 'user' ? 'aiAgent.you' : 'aiAgent.title')}</h3>
                {message.content && <p className="break-words whitespace-pre-wrap">{message.content}</p>}
                {message.errorCode && <Alert tone="danger">{hasKey(errorKey) ? t(errorKey) : t('errors.ai_agent_provider_error')}</Alert>}
                <AgentPlan message={message} disabled={busy || role === 'guest'} onConfirm={() => { ask.reset(); confirm.mutate(message.id); }} />
              </article>
            );
          })}
          {ask.isPending && (
            <article className="grid gap-2 rounded-md border border-border p-3">
              <h3 className="muted text-sm font-medium">{t('aiAgent.you')}</h3>
              <p className="break-words whitespace-pre-wrap">{ask.variables}</p>
              <p role="status">{t('aiAgent.thinking')}</p>
            </article>
          )}
          <div ref={end} />
        </div>
        {configured && (
          <form className="grid gap-2 pb-3" onSubmit={event => {
            event.preventDefault();
            if (!busy && draft.trim()) { confirm.reset(); ask.mutate(draft.trim()); }
          }}>
            <Textarea ref={input} aria-label={t('aiAgent.message')} placeholder={t('aiAgent.message')} rows={3} value={draft} maxLength={8000} disabled={busy} onChange={event => setDraft(event.target.value)} />
            <Button type="submit" disabled={busy || fetching || !draft.trim()}>{t('aiAgent.send')}</Button>
          </form>
        )}
      </div>
    </EntityDrawer>
  );
}
