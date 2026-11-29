import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { aiAgentSettingsUpdate } from '@erp/shared';
import { Alert, Badge, Button, ConfirmDialog, Field, Input, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { agentIntegration, aiAgentKey, saveAgentIntegration, type AgentIntegration } from '../ai-agent/data';
import { errorMessage } from '../data/api';

export function AiAgentSettings({ ws }: { ws: string }) {
  const t = useT();
  const info = useQuery({ queryKey: [...aiAgentKey(ws), 'settings'], queryFn: () => agentIntegration(ws) });
  return (
    <section className="sblock">
      <div className="grid gap-2">
        <h2>{t('aiAgent.title')}</h2>
        <p className="muted">{t('aiAgent.settings.description')}</p>
        {info.isPending && <Skeleton w="100%" h={60} />}
        {info.isError && <Alert tone="danger">{errorMessage(info.error)}</Alert>}
        {info.data && <AgentSettingsForm key={JSON.stringify(info.data)} ws={ws} info={info.data} />}
      </div>
    </section>
  );
}

function AgentSettingsForm({ ws, info }: { ws: string; info: AgentIntegration }) {
  const t = useT();
  const qc = useQueryClient();
  const [url, setUrl] = React.useState(info.settings?.baseUrl ?? '');
  const [model, setModel] = React.useState(info.settings?.model ?? '');
  const [limit, setLimit] = React.useState(info.settings?.dailyTokenLimit?.toString() ?? '');
  const [key, setKey] = React.useState('');
  const [validationError, setValidationError] = React.useState(false);
  const [remove, setRemove] = React.useState(false);

  const save = useMutation({
    mutationFn: (body: Parameters<typeof saveAgentIntegration>[1]) => saveAgentIntegration(ws, body),
    onSuccess: result => {
      setKey('');
      qc.setQueryData([...aiAgentKey(ws), 'settings'], result);
      void qc.invalidateQueries({ queryKey: aiAgentKey(ws) });
      void qc.invalidateQueries({ queryKey: ['ws', ws, 'secrets'] });
      toast(t('aiAgent.settings.saved'));
    },
  });

  return (
    <>
      {!info.available && <Alert tone="warn">{t('secrets.unavailable')}</Alert>}
      {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
      {validationError && <Alert tone="danger">{t('aiAgent.settings.invalid')}</Alert>}
      <form className="grid gap-3" onSubmit={event => {
        event.preventDefault();
        const parsed = aiAgentSettingsUpdate.safeParse({
          baseUrl: url, model, dailyTokenLimit: limit === '' ? null : Number(limit), apiKey: key.trim() || undefined,
        });
        setValidationError(!parsed.success);
        if (parsed.success) save.mutate(parsed.data);
      }}>
        <Field label={t('aiAgent.settings.baseUrl')}>
          {props => <Input {...props} type="url" required maxLength={1024} value={url} onChange={e => setUrl(e.target.value)} placeholder={t('aiAgent.settings.baseUrlExample')} />}
        </Field>
        <Field label={t('aiAgent.settings.model')}>
          {props => <Input {...props} required maxLength={200} value={model} onChange={e => setModel(e.target.value)} />}
        </Field>
        <Field label={t('aiAgent.settings.dailyLimit')} hint={t('aiAgent.settings.dailyLimitHint')}>
          {props => <Input {...props} type="number" min={0} max={1_000_000_000} step={1} value={limit} onChange={e => setLimit(e.target.value)} />}
        </Field>
        <Field label={t('aiAgent.settings.apiKey')} hint={t('aiAgent.settings.keyHint')}>
          {props => <Input {...props} type="password" autoComplete="new-password" maxLength={8192} disabled={!info.available} value={key} onChange={e => setKey(e.target.value)} />}
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{info.keySet ? t('aiAgent.settings.keySet') : t('aiAgent.settings.keyMissing')}</Badge>
          <Button size="sm" type="submit" loading={save.isPending}>{t('aiAgent.settings.save')}</Button>
          {info.keySet && info.settings && (
            <Button size="sm" type="button" variant="ghost" disabled={save.isPending} onClick={() => setRemove(true)}>{t('aiAgent.settings.removeKey')}</Button>
          )}
        </div>
      </form>
      <ConfirmDialog
        open={remove}
        onOpenChange={setRemove}
        title={t('aiAgent.settings.removeKey')}
        description={t('aiAgent.settings.removeDescription')}
        confirmLabel={t('aiAgent.settings.removeKey')}
        cancelLabel={t('secrets.cancel')}
        danger
        onConfirm={() => { if (info.settings) save.mutate({ ...info.settings, apiKey: null }); }}
      />
    </>
  );
}
