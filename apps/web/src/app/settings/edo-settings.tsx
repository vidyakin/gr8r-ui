/* Настройки подключений ЭДО по организациям (/settings/edo; задача #1529). */
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EDO_ENVS, EDO_PROVIDERS, type EdoEnv, type EdoProvider } from '@erp/shared';
import { Alert, Badge, Button, Checkbox, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { useIsAdmin } from '../catalog/data';
import { apiFor, errorMessage, ok } from '../data/api';
import { useWsId } from '../meta/data';
import { SettingsHead } from './parts';

const edoKey = (ws: string) => ['ws', ws, 'edo'] as const;

export function EdoSettingsSection({ title }: { title: string }) {
  const t = useT();
  const ws = useWsId();
  const isAdmin = useIsAdmin();
  const qc = useQueryClient();

  const orgs = useQuery({
    queryKey: ['ws', ws, 'organizations'],
    enabled: isAdmin,
    queryFn: () => ok(apiFor(ws).organizations.$get({ query: {} })),
  });

  const conns = useQuery({
    queryKey: [...edoKey(ws), 'connections'],
    enabled: isAdmin,
    queryFn: () => ok(apiFor(ws).edo.connections.$get()),
  });

  const [organizationId, setOrganizationId] = React.useState('');
  const [provider, setProvider] = React.useState<EdoProvider>('diadoc');
  const [env, setEnv] = React.useState<EdoEnv>('sandbox');
  const [enabled, setEnabled] = React.useState(true);
  const [syncEnabled, setSyncEnabled] = React.useState(true);
  const [syncIntervalMin, setSyncIntervalMin] = React.useState('5');
  const [boxId, setBoxId] = React.useState('');
  const [mchdDefaultGuid, setMchdDefaultGuid] = React.useState('');
  const [login, setLogin] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');

  const orgItems = orgs.data?.items ?? [];

  React.useEffect(() => {
    if (!organizationId && orgItems[0]?.id) setOrganizationId(orgItems[0].id);
  }, [organizationId, orgItems]);

  const current = conns.data?.find(c => c.organizationId === organizationId && c.provider === provider) ?? null;

  React.useEffect(() => {
    if (!current) return;
    setEnv(current.env as EdoEnv);
    setEnabled(current.enabled);
    setSyncEnabled(current.syncEnabled);
    setSyncIntervalMin(String(current.syncIntervalMin));
    setBoxId(current.boxId ?? '');
    setMchdDefaultGuid(current.mchdDefaultGuid ?? '');
    setLogin('');
    setPassword('');
    setApiKey('');
  }, [current?.id]);

  const save = useMutation({
    mutationFn: () =>
      ok(
        apiFor(ws).edo.connections.$put({
          json: {
            organizationId,
            provider,
            env,
            enabled,
            syncEnabled,
            syncIntervalMin: Math.max(1, Math.min(1440, Number(syncIntervalMin) || 5)),
            boxId: boxId.trim() || null,
            mchdDefaultGuid: mchdDefaultGuid.trim() || null,
            ...(login.trim() ? { login: login.trim() } : {}),
            ...(password.trim() ? { password: password.trim() } : {}),
            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          },
        }),
      ),
    onSuccess: () => {
      toast.success(t('docs.edo.settings.saved'));
      setLogin('');
      setPassword('');
      setApiKey('');
      void qc.invalidateQueries({ queryKey: edoKey(ws) });
    },
    onError: err => toast.error(errorMessage(err)),
  });

  const testConn = useMutation({
    mutationFn: (id: string) => ok(apiFor(ws).edo.connections[':id'].test.$post({ param: { id } })),
    onSuccess: res => {
      if (res.ok) toast.success(t('docs.edo.settings.testOk', { boxes: String(res.boxes.length) }));
      else toast.error(res.error || t('docs.edo.settings.testFail'));
      void qc.invalidateQueries({ queryKey: edoKey(ws) });
    },
    onError: err => toast.error(errorMessage(err)),
  });

  return (
    <>
      <SettingsHead title={title} lead={t('docs.edo.settings.lead')} />
      {!isAdmin ? (
        <Alert tone="info">{t('docs.edo.settings.adminOnly')}</Alert>
      ) : orgs.isPending || conns.isPending ? (
        <Skeleton w="100%" h={120} />
      ) : !orgItems.length ? (
        <Alert tone="info">{t('docs.edo.settings.noOrg')}</Alert>
      ) : (
        <div className="sblock boxed space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <Field label={t('docs.edo.settings.org')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={organizationId}
                  onValueChange={setOrganizationId}
                  options={orgItems.map(o => ({ value: o.id, label: o.name }))}
                />
              )}
            </Field>
            <Field label={t('docs.edo.providerLabel')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={provider}
                  onValueChange={v => setProvider(v as EdoProvider)}
                  options={EDO_PROVIDERS.map(p => ({ value: p, label: p }))}
                />
              )}
            </Field>
            <Field label={t('docs.edo.settings.env')}>
              {({ id }) => (
                <Select
                  id={id}
                  value={env}
                  onValueChange={v => setEnv(v as EdoEnv)}
                  options={EDO_ENVS.map(e => ({ value: e, label: e }))}
                />
              )}
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <Field label="Box ID">
              {({ id }) => <Input id={id} value={boxId} onChange={e => setBoxId(e.target.value)} placeholder="auto" />}
            </Field>
            <Field label={t('docs.edo.mchdLabel')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={mchdDefaultGuid}
                  onChange={e => setMchdDefaultGuid(e.target.value)}
                  placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                />
              )}
            </Field>
            <Field label={t('docs.edo.settings.login')}>
              {({ id }) => (
                <Input
                  id={id}
                  value={login}
                  onChange={e => setLogin(e.target.value)}
                  placeholder={current?.hasLogin ? '••••••••' : 'user@company.ru'}
                />
              )}
            </Field>
            <Field label={t('docs.edo.settings.password')}>
              {({ id }) => (
                <Input
                  id={id}
                  type="password"
                  value={password}
                  onChange={e => setPassword(e.target.value)}
                  placeholder={current?.hasPassword ? '••••••••' : ''}
                />
              )}
            </Field>
            <Field label="API Key">
              {({ id }) => (
                <Input
                  id={id}
                  type="password"
                  value={apiKey}
                  onChange={e => setApiKey(e.target.value)}
                  placeholder={current?.hasApiKey ? '••••••••' : ''}
                />
              )}
            </Field>
            <Field label={t('docs.edo.settings.interval')}>
              {({ id }) => (
                <Input
                  id={id}
                  type="number"
                  min={1}
                  max={1440}
                  value={syncIntervalMin}
                  onChange={e => setSyncIntervalMin(e.target.value)}
                />
              )}
            </Field>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={enabled} onChange={e => setEnabled(e.target.checked)} />
              {t('docs.edo.settings.enabled')}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={syncEnabled} onChange={e => setSyncEnabled(e.target.checked)} />
              {t('docs.edo.settings.syncEnabled')}
            </label>
            {current?.hasToken && <Badge tone="green">Token active</Badge>}
          </div>

          {current?.lastError && <Alert tone="danger">{current.lastError}</Alert>}

          <div className="flex gap-2">
            <Button variant="primary" disabled={!organizationId || save.isPending} onClick={() => save.mutate()}>
              {t('common.save')}
            </Button>
            {current && (
              <Button disabled={testConn.isPending} onClick={() => testConn.mutate(current.id)}>
                {t('docs.edo.settings.testBtn')}
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
