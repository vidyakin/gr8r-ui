import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AI_ADAPTER_PROVIDERS, AI_PROVIDER_DEFAULT_URL, aiAdapterInput, aiModelProfileInput } from '@erp/shared';
import { Alert, Button, ConfirmDialog, Field, Input, Select, Skeleton, Switch, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { aiKey, useAiProviders, type AiAdapter, type AiModelProfile } from '../ai-employees/data';
import { useIsAdmin } from '../catalog/data';
import { errorMessage } from '../data/api';
import { call } from '../meta/data';
import { useLicense } from '../licensing/data';
import { SettingsHead, SRow } from './parts';

type Change = { method: string; path: string; body?: unknown };

function AdapterForm({ item, busy, cancel, save }: {
  item: AiAdapter | null; busy: boolean; cancel: () => void; save: (change: Change) => void;
}) {
  const t = useT();
  const [name, setName] = useState(item?.name ?? '');
  const [provider, setProvider] = useState(item?.provider ?? 'openai');
  const [baseUrl, setBaseUrl] = useState(item?.baseUrl ?? AI_PROVIDER_DEFAULT_URL.openai);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [isActive, setIsActive] = useState(item?.isActive ?? true);
  const input = aiAdapterInput.safeParse({ name, provider, baseUrl, apiKey: clearKey ? null : apiKey || undefined, isActive });
  return (
    <form className="grid gap-3 mb-3" onSubmit={e => {
      e.preventDefault();
      if (input.success) save({ method: item ? 'PUT' : 'POST', path: item ? '/ai-adapters/' + item.id : '/ai-adapters', body: input.data });
    }}>
      <Field label={t('aiEmployees.name')}>{p => <Input {...p} required value={name} onChange={e => setName(e.target.value)} />}</Field>
      <Field label={t('aiEmployees.provider')}>{p => (
        <Select {...p} value={provider} options={AI_ADAPTER_PROVIDERS.map(value => ({ value, label: value }))}
          onValueChange={value => {
            const next = AI_ADAPTER_PROVIDERS.find(entry => entry === value);
            if (next) { setProvider(next); setBaseUrl(AI_PROVIDER_DEFAULT_URL[next]); }
          }} />
      )}</Field>
      <Field label={t('aiEmployees.baseUrl')} hint={t('aiEmployees.baseUrlHint')}>{p => (
        <Input {...p} required type="url" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} />
      )}</Field>
      <Field label={t('aiEmployees.apiKey')} hint={item?.hasApiKey ? t('aiEmployees.keyStored') : undefined}>{p => (
        <Input {...p} type="password" autoComplete="new-password" disabled={clearKey} value={apiKey} onChange={e => setApiKey(e.target.value)} />
      )}</Field>
      {item?.hasApiKey && <SRow t={t('aiEmployees.clearKey')}><Switch aria-label={t('aiEmployees.clearKey')} checked={clearKey} onChange={e => setClearKey(e.target.checked)} /></SRow>}
      <SRow t={t('aiEmployees.active')}><Switch aria-label={t('aiEmployees.active')} checked={isActive} onChange={e => setIsActive(e.target.checked)} /></SRow>
      <div className="flex gap-2">
        <Button type="submit" disabled={!input.success || busy}>{t('common.save')}</Button>
        <Button type="button" variant="ghost" onClick={cancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

function ModelForm({ item, adapters, busy, cancel, save }: {
  item: AiModelProfile | null; adapters: AiAdapter[]; busy: boolean; cancel: () => void; save: (change: Change) => void;
}) {
  const t = useT();
  const [form, setForm] = useState(() => ({
    name: item?.name ?? '',
    adapterId: item?.adapterId ?? adapters[0]?.id ?? '',
    modelId: item?.modelId ?? '',
    inputPricePer1m: item?.inputPricePer1m ?? '0',
    outputPricePer1m: item?.outputPricePer1m ?? '0',
    maxTokens: String(item?.maxTokens ?? 2048),
    temperature: item?.temperature ?? '0.2',
    monthlyBudgetLimit: item?.monthlyBudgetLimit ?? '',
  }));
  const set = (key: keyof typeof form, value: string) => setForm(prev => ({ ...prev, [key]: value }));
  const input = aiModelProfileInput.safeParse({ ...form, maxTokens: Number(form.maxTokens), monthlyBudgetLimit: form.monthlyBudgetLimit || null });
  const editable = adapters.some(adapter => adapter.id === form.adapterId);
  const fields = ['name', 'modelId', 'inputPricePer1m', 'outputPricePer1m', 'maxTokens', 'temperature', 'monthlyBudgetLimit'] as const;
  return (
    <form className="grid gap-3 mb-3" onSubmit={e => {
      e.preventDefault();
      if (input.success && editable) save({ method: item ? 'PUT' : 'POST', path: item ? '/ai-model-profiles/' + item.id : '/ai-model-profiles', body: input.data });
    }}>
      <Field label={t('aiEmployees.provider')}>{p => (
        <Select {...p} value={editable ? form.adapterId : ''} placeholder={t('aiEmployees.chooseAdapter')}
          options={adapters.map(adapter => ({ value: adapter.id, label: adapter.name }))} onValueChange={value => set('adapterId', value)} />
      )}</Field>
      {fields.map(key => (
        <Field key={key} label={t(`aiEmployees.${key}`)}>{p => (
          <Input {...p} required={key !== 'monthlyBudgetLimit'} value={form[key]} onChange={e => set(key, e.target.value)}
            inputMode={key === 'name' || key === 'modelId' ? undefined : 'decimal'} />
        )}</Field>
      ))}
      <div className="flex gap-2">
        <Button type="submit" disabled={!input.success || !editable || busy}>{t('common.save')}</Button>
        <Button type="button" variant="ghost" onClick={cancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

export function AiProvidersSection({ title, embedded = false }: { title: string; embedded?: boolean }) {
  const t = useT();
  const isAdmin = useIsAdmin();
  const { ws, ready, adapters, models } = useAiProviders(isAdmin);
  const writable = useLicense().data?.states.ai_employees.state === 'active';
  const qc = useQueryClient();
  const [adapter, setAdapter] = useState<AiAdapter | null>();
  const [model, setModel] = useState<AiModelProfile | null>();
  const [deletion, setDeletion] = useState<Change>();
  const change = useMutation({
    mutationFn: ({ method, path, body }: Change) => call(ws, method, path, body),
    onSuccess: (_, { path }) => {
      if (path.endsWith('/check')) {
        toast(t('aiEmployees.connected'));
        return;
      }
      setAdapter(undefined);
      setModel(undefined);
      setDeletion(undefined);
      void qc.invalidateQueries({ queryKey: aiKey(ws) });
    },
    onError: error => toast.error(errorMessage(error)),
  });
  return (
    <>
      {embedded ? <p className="muted" style={{ margin: '0 0 12px' }}>{t('aiEmployees.providersLead')}</p> : <SettingsHead title={title} lead={t('aiEmployees.providersLead')} />}
      {!isAdmin ? <Alert tone="info">{t('secrets.onlyAdmins')}</Alert> : ready && (
        <>
          {(adapters.isError || models.isError) && <Alert tone="warn">{errorMessage(adapters.error ?? models.error)}</Alert>}
          {(adapters.isPending || models.isPending) ? <Skeleton w="100%" h={60} /> : (
            <>
              <section className="sblock">
                <SRow t={t('aiEmployees.adapters')}>
                  {writable && <Button size="sm" onClick={() => setAdapter(null)}>{t('aiEmployees.addAdapter')}</Button>}
                </SRow>
                {writable && adapter !== undefined && <AdapterForm key={adapter?.id ?? 'new'} item={adapter} busy={change.isPending} cancel={() => setAdapter(undefined)} save={change.mutate} />}
                {adapters.data?.map(item => (
                  <SRow key={item.id} t={item.name} d={item.baseUrl}>
                    {writable && <>
                      <Button size="sm" variant="ghost" disabled={!item.isActive || change.isPending} onClick={() => change.mutate({ method: 'POST', path: '/ai-adapters/' + item.id + '/check' })}>{t('aiEmployees.check')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setAdapter(item)}>{t('common.edit')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeletion({ method: 'DELETE', path: '/ai-adapters/' + item.id })}>{t('aiEmployees.archive')}</Button>
                    </>}
                  </SRow>
                ))}
              </section>
              <section className="sblock">
                <SRow t={t('aiEmployees.models')}>
                  {writable && <Button size="sm" disabled={!adapters.data?.length} onClick={() => setModel(null)}>{t('aiEmployees.addModel')}</Button>}
                </SRow>
                {writable && model !== undefined && <ModelForm key={model?.id ?? 'new'} item={model} adapters={adapters.data ?? []} busy={change.isPending} cancel={() => setModel(undefined)} save={change.mutate} />}
                {models.data?.map(item => (
                  <SRow key={item.id} t={item.name} d={item.modelId}>
                    {writable && <>
                      <Button size="sm" variant="ghost" onClick={() => setModel(item)}>{t('common.edit')}</Button>
                      <Button size="sm" variant="ghost" onClick={() => setDeletion({ method: 'DELETE', path: '/ai-model-profiles/' + item.id })}>{t('aiEmployees.archive')}</Button>
                    </>}
                  </SRow>
                ))}
              </section>
            </>
          )}
        </>
      )}
      <ConfirmDialog open={!!deletion} onOpenChange={open => { if (!open) setDeletion(undefined); }}
        title={t('aiEmployees.archive')} description={t('aiEmployees.archiveConfirm')}
        confirmLabel={t('aiEmployees.archive')} cancelLabel={t('common.cancel')} danger
        onConfirm={async () => { if (deletion) await change.mutateAsync(deletion).catch(() => undefined); }} />
    </>
  );
}
