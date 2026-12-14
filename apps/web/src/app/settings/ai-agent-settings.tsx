import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { aiAgentSettingsUpdate } from '@erp/shared';
import { Alert, Badge, Button, ConfirmDialog, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { agentIntegration, aiAgentKey, saveAgentIntegration, type AgentIntegration } from '../ai-agent/data';
import { useAiProviders, type AiModelProfile } from '../ai-employees/data';
import { errorMessage } from '../data/api';

const MANUAL_PROFILE = '__manual__';

export function AiAgentSettings({ ws }: { ws: string }) {
  const t = useT();
  const info = useQuery({ queryKey: [...aiAgentKey(ws), 'settings'], queryFn: () => agentIntegration(ws) });
  const { models } = useAiProviders(true);
  const profiles = models.data ?? [];
  return (
    <section className="sblock">
      <div className="grid gap-2">
        <h2>{t('aiAgent.title')}</h2>
        <p className="muted">{t('aiAgent.settings.description')}</p>
        {info.isPending && <Skeleton w="100%" h={60} />}
        {info.isError && <Alert tone="danger">{errorMessage(info.error)}</Alert>}
        {info.data && <AgentSettingsForm key={`${JSON.stringify(info.data)}:${profiles.length}`} ws={ws} info={info.data} profiles={profiles} />}
      </div>
    </section>
  );
}

function AgentSettingsForm({ ws, info, profiles }: { ws: string; info: AgentIntegration; profiles: AiModelProfile[] }) {
  const t = useT();
  const qc = useQueryClient();
  const [profileId, setProfileId] = React.useState(() => {
    const saved = info.settings?.modelProfileId;
    if (saved && profiles.some(p => p.id === saved)) return saved;
    if (!info.settings?.baseUrl && profiles.length > 0) return profiles[0]!.id;
    return MANUAL_PROFILE;
  });
  const [url, setUrl] = React.useState(info.settings?.baseUrl ?? '');
  const [model, setModel] = React.useState(info.settings?.model ?? '');
  const [limit, setLimit] = React.useState(info.settings?.dailyTokenLimit?.toString() ?? '');
  const [key, setKey] = React.useState('');
  const [validationError, setValidationError] = React.useState(false);
  const [remove, setRemove] = React.useState(false);
  const usingProfile = profileId !== MANUAL_PROFILE;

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
        const dailyTokenLimit = limit === '' ? null : Number(limit);
        const parsed = aiAgentSettingsUpdate.safeParse(
          usingProfile
            ? { modelProfileId: profileId, dailyTokenLimit }
            : { modelProfileId: null, baseUrl: url, model, dailyTokenLimit, apiKey: key.trim() || undefined },
        );
        setValidationError(!parsed.success);
        if (parsed.success) save.mutate(parsed.data);
      }}>
        {profiles.length > 0 && (
          <Field label={t('aiAgent.settings.modelProfile')}>
            {props => (
              <Select
                id={props.id}
                value={profileId}
                onValueChange={setProfileId}
                options={[
                  ...profiles.map(p => ({ value: p.id, label: `${p.name} (${p.modelId})` })),
                  { value: MANUAL_PROFILE, label: t('aiAgent.settings.manualProvider') },
                ]}
              />
            )}
          </Field>
        )}
        {!usingProfile && (
          <>
            <Field label={t('aiAgent.settings.baseUrl')}>
              {props => <Input {...props} type="url" required maxLength={1024} value={url} onChange={e => setUrl(e.target.value)} placeholder={t('aiAgent.settings.baseUrlExample')} />}
            </Field>
            <Field label={t('aiAgent.settings.model')}>
              {props => <Input {...props} required maxLength={200} value={model} onChange={e => setModel(e.target.value)} />}
            </Field>
          </>
        )}
        <Field label={t('aiAgent.settings.dailyLimit')} hint={t('aiAgent.settings.dailyLimitHint')}>
          {props => <Input {...props} type="number" min={0} max={1_000_000_000} step={1} value={limit} onChange={e => setLimit(e.target.value)} />}
        </Field>
        {!usingProfile && (
          <Field label={t('aiAgent.settings.apiKey')} hint={t('aiAgent.settings.keyHint')}>
            {props => <Input {...props} type="password" autoComplete="new-password" maxLength={8192} disabled={!info.available} value={key} onChange={e => setKey(e.target.value)} />}
          </Field>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{info.keySet ? t('aiAgent.settings.keySet') : t('aiAgent.settings.keyMissing')}</Badge>
          <Button size="sm" type="submit" loading={save.isPending}>{t('aiAgent.settings.save')}</Button>
          {!usingProfile && info.keySet && info.settings && (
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
        onConfirm={() => { if (info.settings) save.mutate({ ...info.settings, modelProfileId: null, apiKey: null }); }}
      />
    </>
  );
}
