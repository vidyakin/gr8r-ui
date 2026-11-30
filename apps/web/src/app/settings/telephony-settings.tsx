import * as React from 'react';
import { Copy, PhoneCall, Plus, Trash2 } from 'lucide-react';
import { TELEPHONY_PROVIDERS, telephonyConnectionUpsertSchema, telephonyExtensionUpsertSchema, type TelephonyConnectionUpsert } from '@erp/shared';
import { DataTable, useDataTable, type Column } from '@/components/erp/data-table';
import { Alert, Badge, Button, ConfirmDialog, Dialog, DialogClose, DialogContent, EmptyState, Field, IconButton, Input, Select, Skeleton, Switch, toast } from '@/components/ui';
import { useT } from '@/i18n';
import { fmtDateTime } from '@/i18n/format';
import { useIsAdmin } from '../catalog/data';
import { telephonyWebhookUrl, useTelephonyConnections, useTelephonyExtensions, useTelephonySettingsActions, type TelephonyConnection, type TelephonyExtension } from '../crm/telephony-data';
import { errorMessage } from '../data/api';
import { useWorkspace } from '../data/store';
import { SettingsHead, SRow } from './parts';

const OPTIONS = ['enabled', 'autoCreateLead', 'autoTaskOnMissed', 'smartRouting', 'downloadRecordings', 'autoTranscribe', 'autoSummarize'] as const;
const DEFAULT_CONNECTION = telephonyConnectionUpsertSchema.parse({ provider: 'mango' });

function WebhookField({ connection }: { connection: TelephonyConnection }) {
  const t = useT();
  const url = telephonyWebhookUrl(connection);
  return (
    <Field label={t('telephony.configuration.webhook')} hint={t(`telephony.setup.${connection.provider}`)}>
      {p => (
        <div className="flex min-w-0 items-center gap-2">
          <Input {...p} className="min-w-0 flex-1" value={url} readOnly onFocus={e => e.target.select()} />
          <Button type="button" size="sm" onClick={async () => {
            try {
              await navigator.clipboard.writeText(url);
              toast(t('common.linkCopied'));
            } catch {
              toast.error(t('telephony.configuration.copyFailed'));
            }
          }}>
            <Copy size={14} />{t('telephony.configuration.copy')}
          </Button>
        </div>
      )}
    </Field>
  );
}

function ConnectionDialog({ connection, onClose }: { connection: TelephonyConnection | null; onClose: () => void }) {
  const t = useT();
  const formId = React.useId();
  const { saveConnection } = useTelephonySettingsActions();
  const [draft, setDraft] = React.useState<TelephonyConnectionUpsert>(connection ?? DEFAULT_CONNECTION);
  const [invalid, setInvalid] = React.useState(false);
  function set<K extends keyof TelephonyConnectionUpsert>(key: K, value: TelephonyConnectionUpsert[K]) {
    setDraft(d => ({ ...d, [key]: value }));
  }
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (saveConnection.isPending) return;
    const parsed = telephonyConnectionUpsertSchema.safeParse({
      ...draft,
      apiUrl: draft.apiUrl?.trim() || null,
      sttBaseUrl: draft.sttBaseUrl?.trim() || null,
      sttModel: draft.sttModel?.trim() || null,
      sttLanguage: draft.sttLanguage?.trim() || null,
      apiKey: draft.provider !== 'generic' ? draft.apiKey?.trim() || undefined : undefined,
      apiSalt: draft.provider === 'mango' ? draft.apiSalt?.trim() || undefined : undefined,
      sttApiKey: draft.sttApiKey?.trim() || undefined,
    });
    setInvalid(!parsed.success);
    if (parsed.success) saveConnection.mutate(parsed.data, { onSuccess: () => {
      toast(t('telephony.configuration.saved'));
      onClose();
    } });
  };
  return (
    <Dialog open onOpenChange={open => !open && !saveConnection.isPending && onClose()}>
      <DialogContent title={t(connection ? 'telephony.configuration.edit' : 'telephony.configuration.add')} footer={
        <>
          <DialogClose asChild><Button variant="ghost" disabled={saveConnection.isPending}>{t('common.cancel')}</Button></DialogClose>
          <Button type="submit" form={formId} variant="primary" loading={saveConnection.isPending}>{t('common.save')}</Button>
        </>
      }>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <Field label={t('telephony.configuration.provider')}>{p => (
            <Select {...p} value={draft.provider} onValueChange={value => {
              const provider = TELEPHONY_PROVIDERS.find(item => item === value);
              if (provider) set('provider', provider);
            }} options={TELEPHONY_PROVIDERS.map(value => ({ value, label: t(`telephony.provider.${value}`) }))} disabled={!!connection} />
          )}</Field>
          <Field label={t('common.name')}>{p => <Input {...p} maxLength={120} value={draft.name} onChange={e => set('name', e.target.value)} />}</Field>
          {draft.provider !== 'generic' && (
            <>
              <Field label={t('telephony.configuration.apiUrl')}>{p => <Input {...p} type="url" maxLength={500} value={draft.apiUrl ?? ''} onChange={e => set('apiUrl', e.target.value)} />}</Field>
              <Field label={t('telephony.configuration.apiKey')} hint={connection?.hasApiKey ? t('telephony.configuration.savedSecret') : undefined}>
                {p => <Input {...p} type="password" autoComplete="new-password" maxLength={500} value={draft.apiKey ?? ''} onChange={e => set('apiKey', e.target.value)} />}
              </Field>
              {draft.provider === 'mango' && (
                <Field label={t('telephony.configuration.apiSalt')} hint={connection?.hasApiSalt ? t('telephony.configuration.savedSecret') : undefined}>
                  {p => <Input {...p} type="password" autoComplete="new-password" maxLength={500} value={draft.apiSalt ?? ''} onChange={e => set('apiSalt', e.target.value)} />}
                </Field>
              )}
            </>
          )}
          {!connection && <p className="muted">{t('telephony.configuration.webhookAfterSave')}</p>}
          <div>
            {OPTIONS.map(key => (
              <SRow key={key} t={t(`telephony.configuration.${key}`)}><Switch aria-label={t(`telephony.configuration.${key}`)} checked={draft[key]} onChange={e => set(key, e.target.checked)} /></SRow>
            ))}
          </div>
          <fieldset className="grid gap-3">
            <legend className="mb-2 font-semibold">{t('telephony.stt.title')}</legend>
            <Field label={t('telephony.stt.baseUrl')} hint={t('telephony.stt.urlHint')}>
              {p => <Input {...p} type="url" maxLength={500} value={draft.sttBaseUrl ?? ''} onChange={e => set('sttBaseUrl', e.target.value)} />}
            </Field>
            <Field label={t('telephony.stt.model')} hint={t('telephony.stt.modelHint')}>
              {p => <Input {...p} maxLength={200} value={draft.sttModel ?? ''} onChange={e => set('sttModel', e.target.value)} />}
            </Field>
            <Field label={t('telephony.stt.language')} hint={t('telephony.stt.languageHint')}>
              {p => <Input {...p} maxLength={16} value={draft.sttLanguage ?? ''} onChange={e => set('sttLanguage', e.target.value)} />}
            </Field>
            <Field label={t('telephony.stt.apiKey')} hint={connection?.hasSttApiKey ? t('telephony.configuration.savedSecret') : undefined}>
              {p => <Input {...p} type="password" autoComplete="new-password" maxLength={500} value={draft.sttApiKey ?? ''} onChange={e => set('sttApiKey', e.target.value)} />}
            </Field>
          </fieldset>
          {invalid && <Alert tone="danger">{t('telephony.configuration.invalid')}</Alert>}
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ExtensionDialog({ connections, onClose }: { connections: TelephonyConnection[]; onClose: () => void }) {
  const t = useT();
  const formId = React.useId();
  const { saveExtension } = useTelephonySettingsActions();
  const { data: ws } = useWorkspace();
  const [connectionId, setConnectionId] = React.useState(connections[0]?.id ?? '');
  const [memberId, setMemberId] = React.useState('');
  const [extension, setExtension] = React.useState('');
  const [sipLogin, setSipLogin] = React.useState('');
  const [invalid, setInvalid] = React.useState(false);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (saveExtension.isPending) return;
    const parsed = telephonyExtensionUpsertSchema.safeParse({ connectionId, memberId, extension, sipLogin: sipLogin.trim() || null });
    setInvalid(!parsed.success);
    if (parsed.success) saveExtension.mutate(parsed.data, { onSuccess: () => {
      toast(t('telephony.extensions.saved'));
      onClose();
    } });
  };
  return (
    <Dialog open onOpenChange={open => !open && !saveExtension.isPending && onClose()}>
      <DialogContent title={t('telephony.extensions.add')} footer={
        <>
          <DialogClose asChild><Button variant="ghost" disabled={saveExtension.isPending}>{t('common.cancel')}</Button></DialogClose>
          <Button type="submit" form={formId} variant="primary" loading={saveExtension.isPending} disabled={!connectionId || !memberId || !extension.trim()}>{t('common.save')}</Button>
        </>
      }>
        <form id={formId} onSubmit={submit} className="grid gap-3">
          <Field label={t('telephony.extensions.connection')}>{p => (
            <Select {...p} value={connectionId} onValueChange={setConnectionId} options={connections.map(c => ({ value: c.id, label: c.name || t(`telephony.provider.${c.provider}`) }))} />
          )}</Field>
          <Field label={t('telephony.extensions.member')}>{p => (
            <Select {...p} value={memberId} onValueChange={setMemberId} placeholder={t('common.choose')} options={ws.members.filter(m => m.status === 'active').map(m => ({ value: m.id, label: m.name }))} />
          )}</Field>
          <Field label={t('telephony.extensions.number')}>{p => <Input {...p} required maxLength={64} value={extension} onChange={e => setExtension(e.target.value)} />}</Field>
          <Field label={t('telephony.extensions.sip')}>{p => <Input {...p} maxLength={120} value={sipLogin} onChange={e => setSipLogin(e.target.value)} />}</Field>
          {invalid && <Alert tone="danger">{t('telephony.extensions.invalid')}</Alert>}
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TelephonySettings() {
  const t = useT();
  const connections = useTelephonyConnections();
  const extensions = useTelephonyExtensions();
  const { deleteConnection, deleteExtension } = useTelephonySettingsActions();
  const [edit, setEdit] = React.useState<TelephonyConnection | 'new' | null>(null);
  const [removeConnection, setRemoveConnection] = React.useState<TelephonyConnection | null>(null);
  const [removeExtension, setRemoveExtension] = React.useState<TelephonyExtension | null>(null);
  const [addExtension, setAddExtension] = React.useState(false);

  const items = connections.data?.items ?? [];
  const connectionName = (c: TelephonyConnection) => c.name || t(`telephony.provider.${c.provider}`);
  const columns: Column<TelephonyExtension>[] = [
    { id: 'member', header: t('telephony.extensions.member'), width: 170, grow: true, value: e => e.memberName },
    { id: 'connection', header: t('telephony.extensions.connection'), width: 150, value: e => {
      const c = items.find(item => item.id === e.connectionId);
      return c ? connectionName(c) : '';
    } },
    { id: 'extension', header: t('telephony.extensions.number'), width: 125, value: e => e.extension },
    { id: 'sip', header: t('telephony.extensions.sip'), width: 110, value: e => e.sipLogin },
    { id: 'actions', header: '', width: 48, hideable: false, resizable: false, cell: e => (
      <IconButton size="sm" label={t('telephony.extensions.delete')} disabled={deleteExtension.isPending} onClick={() => setRemoveExtension(e)}><Trash2 size={14} /></IconButton>
    ) },
  ];
  const table = useDataTable(columns);
  return (
    <>
      <section className="sblock">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2>{t('telephony.configuration.connections')}</h2>
          <Button size="sm" variant="primary" onClick={() => setEdit('new')}><Plus size={14} />{t('telephony.configuration.add')}</Button>
        </div>
        {connections.isPending ? <Skeleton w="100%" h={60} /> : connections.isError ? (
          <Alert tone="danger" action={<Button size="sm" onClick={() => void connections.refetch()}>{t('common.retry')}</Button>}>{errorMessage(connections.error)}</Alert>
        ) : !items.length ? (
          <EmptyState size="sm" icon={<PhoneCall />} title={t('telephony.configuration.empty')} />
        ) : (
          <div className="grid gap-3">
            {items.map(c => (
              <div key={c.id} className="sblock boxed">
                <SRow t={<span className="flex flex-wrap items-center gap-2">
                  <span>{connectionName(c)}</span>
                  <Badge tone={c.enabled ? 'green' : 'gray'}>{t(c.enabled ? 'telephony.configuration.enabledBadge' : 'telephony.configuration.disabledBadge')}</Badge>
                </span>} d={[
                  c.name && t(`telephony.provider.${c.provider}`),
                  c.lastEventAt && t('telephony.configuration.lastEvent', { date: fmtDateTime(c.lastEventAt) }),
                ].filter(Boolean).join(' · ')}>
                  <Button size="sm" variant="ghost" onClick={() => setEdit(c)}>{t('common.edit')}</Button>
                  <IconButton size="sm" label={t('telephony.configuration.delete')} disabled={deleteConnection.isPending} onClick={() => setRemoveConnection(c)}><Trash2 size={14} /></IconButton>
                </SRow>
                {c.lastError && <Alert tone="warn" className="mb-2" title={t('telephony.configuration.lastError')}>{c.lastError}</Alert>}
                <WebhookField connection={c} />
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="sblock">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2>{t('telephony.extensions.title')}</h2>
          <Button size="sm" disabled={!items.length} onClick={() => setAddExtension(true)}><Plus size={14} />{t('telephony.extensions.add')}</Button>
        </div>
        {extensions.isPending ? <Skeleton w="100%" h={60} /> : extensions.isError ? (
          <Alert tone="danger" action={<Button size="sm" onClick={() => void extensions.refetch()}>{t('common.retry')}</Button>}>{errorMessage(extensions.error)}</Alert>
        ) : (
          <DataTable aria-label={t('telephony.extensions.title')} columns={columns} rows={extensions.data.items} getId={e => e.id} table={table} empty={<EmptyState size="sm" icon={<PhoneCall />} title={t('telephony.extensions.empty')} />} />
        )}
      </section>
      {edit && <ConnectionDialog connection={edit === 'new' ? null : edit} onClose={() => setEdit(null)} />}
      {addExtension && <ExtensionDialog connections={items} onClose={() => setAddExtension(false)} />}
      <ConfirmDialog open={!!removeConnection} onOpenChange={open => !open && setRemoveConnection(null)}
        title={t('telephony.configuration.delete')}
        description={removeConnection && t('telephony.configuration.deleteConfirm', { name: connectionName(removeConnection) })}
        cancelLabel={t('common.cancel')} confirmLabel={t('common.delete')} danger
        onConfirm={() => removeConnection && deleteConnection.mutate(removeConnection.id, { onSuccess: () => { toast(t('telephony.configuration.deleted')); } })} />
      <ConfirmDialog open={!!removeExtension} onOpenChange={open => !open && setRemoveExtension(null)}
        title={t('telephony.extensions.delete')}
        description={removeExtension && t('telephony.extensions.deleteConfirm', { extension: removeExtension.extension })}
        cancelLabel={t('common.cancel')} confirmLabel={t('common.delete')} danger
        onConfirm={() => removeExtension && deleteExtension.mutate(removeExtension.id, { onSuccess: () => { toast(t('telephony.extensions.deleted')); } })} />
    </>
  );
}

export function TelephonySettingsSection({ title }: { title: string }) {
  const t = useT();
  const isAdmin = useIsAdmin();
  return (
    <>
      <SettingsHead title={title} lead={t('telephony.configuration.intro')} />
      {isAdmin ? <TelephonySettings /> : <Alert tone="info">{t('telephony.configuration.adminOnly')}</Alert>}
    </>
  );
}
