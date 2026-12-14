/* Settings → Integrations (задача 1174а, docs/architecture/secrets.md): хранилище секретов воркспейса.
   Значение вводится один раз и больше не показывается; список — имя, дата, замена и удаление. Только admin и owner. */
import * as React from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Plus } from 'lucide-react';
import { SECRET_KEY_RE, TELEGRAM_TOKEN_SECRET } from '@erp/shared';
import { Alert, Badge, Button, ConfirmDialog, EmptyState, Field, Input, Skeleton, Tab, Tabs, TabsContent, TabsList, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { call, useWsId } from '../meta/data';
import { useIsAdmin } from '../catalog/data';
import { Import1c } from './import-1c';
import { Reconcile1c } from './reconcile-1c';
import { Export1c } from './export-1c';
import { Sync1c } from './sync-1c';
import { Links1c } from './links-1c';
import { BankConnections } from './bank-connections';
import { SettingsHead, SRow } from './parts';
import { TelegramSettings } from './telegram-settings';
import { WebhooksSettings } from './webhooks-settings';
import { useLicense } from '../licensing/data';
import { AiAgentSettings } from './ai-agent-settings';
import { AiProvidersSection } from './ai-providers';
import { AgentAccessSection } from './agent-access';

interface SecretItem {
  key: string;
  updatedAt: string;
}

export function IntegrationsSection({ title }: { title: string }) {
  const t = useT();
  const ws = useWsId();
  const qc = useQueryClient();
  const isAdmin = useIsAdmin();
  const licenseModules = useLicense().data?.modules;
  const hasIntegrations = licenseModules?.includes('integrations');
  const hasAiEmployees = licenseModules?.includes('ai_employees') ?? true;
  const queryKey = ['ws', ws, 'secrets'] as const;
  const list = useQuery({ queryKey, enabled: isAdmin && !!hasIntegrations, staleTime: Infinity, queryFn: () => call<{ available: boolean; items: SecretItem[] }>(ws, 'GET', '/secrets') });
  const [searchParams, setSearchParams] = useSearchParams();
  const [editing, setEditing] = React.useState<string | null>(null);
  const [adding, setAdding] = React.useState(false);
  const [name, setName] = React.useState('');
  const [value, setValue] = React.useState('');
  const [del, setDel] = React.useState<SecretItem | null>(null);
  const defaultTab = isAdmin ? 'ai-agent' : 'agent-access';
  const tab = searchParams.get('tab') || defaultTab;
  const setTab = (next: string) => setSearchParams(next === defaultTab ? {} : { tab: next }, { replace: true });

  const run = async (method: string, path: string, body?: unknown) => {
    try {
      await call(ws, method, path, body);
      void qc.invalidateQueries({ queryKey });
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    }
  };
  const close = () => {
    setEditing(null);
    setAdding(false);
    setName('');
    setValue('');
  };
  const items = list.data?.items ?? [];
  const available = list.data?.available ?? true;

  const form = (key: string | null) => (
    <div className="row" style={{ gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 8 }}>
      {key === null && (
        <Field label={t('secrets.name')} hint={t('secrets.nameHint')}>
          {p => <Input {...p} maxLength={64} value={name} onChange={e => setName(e.target.value.toLowerCase())} />}
        </Field>
      )}
      <Field label={t('secrets.value')}>{p => <Input {...p} type="password" autoComplete="new-password" maxLength={8192} value={value} onChange={e => setValue(e.target.value)} />}</Field>
      <Button
        size="sm"
        disabled={!value || !available || (key === null && !SECRET_KEY_RE.test(name))}
        onClick={async () => {
          if (await run('PUT', `/secrets/${key ?? name}`, { value })) {
            toast(t('secrets.saved'));
            close();
          }
        }}
      >
        {t('secrets.save')}
      </Button>
      <Button size="sm" variant="ghost" onClick={close}>{t('secrets.cancel')}</Button>
    </div>
  );

  return (
    <>
      <SettingsHead title={title} lead={t('secrets.lead')} />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList style={{ marginBottom: 16 }}>
          {isAdmin && <Tab value="ai-agent">{t('secrets.tabs.aiAgent')}</Tab>}
          <Tab value="agent-access">{t('settings.nav.items.agentAccess')}</Tab>
          {isAdmin && hasIntegrations && (
            <>
              <Tab value="banks">{t('secrets.tabs.banks')}</Tab>
              <Tab value="messengers">{t('secrets.tabs.messengers')}</Tab>
              <Tab value="webhooks">{t('secrets.tabs.webhooks')}</Tab>
              <Tab value="1c">{t('secrets.tabs.oneC')}</Tab>
              <Tab value="secrets">{t('secrets.tabs.secrets')}</Tab>
            </>
          )}
        </TabsList>
        {isAdmin && (
          <TabsContent value="ai-agent">
            <AiAgentSettings key={ws} ws={ws} />
            {hasAiEmployees && <AiProvidersSection title={t('secrets.tabs.aiProviders')} embedded />}
          </TabsContent>
        )}
        <TabsContent value="agent-access">
          <AgentAccessSection title={t('settings.nav.items.agentAccess')} embedded />
        </TabsContent>
        {isAdmin && hasIntegrations && (
          <>
            <TabsContent value="banks">
              <BankConnections secretsAvailable={available} />
            </TabsContent>
            <TabsContent value="messengers">
              <TelegramSettings isSet={items.some(s => s.key === TELEGRAM_TOKEN_SECRET)} available={available} />
            </TabsContent>
            <TabsContent value="webhooks">
              <WebhooksSettings />
            </TabsContent>
            <TabsContent value="1c">
              <Sync1c secretsAvailable={available} />
              <Export1c />
              <Import1c />
              <Reconcile1c />
              <Links1c />
            </TabsContent>
            <TabsContent value="secrets">
              <div className="sblock">
                {!available && <Alert tone="warn" className="mb-3">{t('secrets.unavailable')}</Alert>}
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                  <h2 style={{ margin: 0 }}>{t('secrets.tabs.secrets')}</h2>
                  <Button size="sm" variant="ghost" disabled={!available} onClick={() => { close(); setAdding(true); }}>
                    <Plus size={13} />
                    {t('secrets.add')}
                  </Button>
                </div>
                {list.isPending ? (
                  <Skeleton w="100%" h={60} />
                ) : !items.length && !adding ? (
                  <EmptyState icon={<KeyRound size={20} />} title={t('secrets.empty')}>{t('secrets.emptyHint')}</EmptyState>
                ) : (
                  <div className="stack" style={{ gap: 8 }}>
                    {adding && <div className="srow" style={{ display: 'block' }}>{form(null)}</div>}
                    {items.map(s => (
                      <div key={s.key} className="srow" style={{ display: 'block' }}>
                        <SRow t={<>{s.key} <Badge>{t('secrets.set')}</Badge></>} d={t('secrets.updated', { date: fmtDateTime(s.updatedAt) })}>
                          <Button size="sm" variant="ghost" onClick={() => { const open = editing === s.key; close(); if (!open) setEditing(s.key); }}>{t('secrets.replace')}</Button>
                          <Button size="sm" variant="ghost" onClick={() => setDel(s)}>{t('secrets.delete')}</Button>
                        </SRow>
                        {editing === s.key && form(s.key)}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </TabsContent>
          </>
        )}
      </Tabs>
      <ConfirmDialog
        open={!!del}
        onOpenChange={o => !o && setDel(null)}
        title={t('secrets.delete')}
        description={del ? t('secrets.confirmDelete', { key: del.key }) : ''}
        confirmLabel={t('secrets.delete')}
        cancelLabel={t('secrets.cancel')}
        danger
        onConfirm={async () => {
          if (del && (await run('DELETE', `/secrets/${del.key}`))) toast(t('secrets.deleted'));
          setDel(null);
        }}
      />
    </>
  );
}
