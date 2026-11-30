import * as React from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MARKING_ENVS, MARKING_GROUP_IDS, MARKING_GROUPS, MARKING_SECRET_FIELDS, type MarkingEnv, type MarkingGroup, type MarkingSettingsUpdate } from '@erp/shared';
import { Alert, Badge, Button, Checkbox, Field, Input, Select, Skeleton, toast } from '@/components/ui';
import { NumberField } from '@/components/erp/number-field';
import { hasKey, useT } from '@/i18n';
import { fmtDateTime, fmtNumber } from '@/i18n/format';
import { CadesBrowserSigner, FakeBrowserSigner, type BrowserSigner, type SigningCertificate } from '@/lib/cades-signer';
import { useIsAdmin, catalogKey } from '../catalog/data';
import { ApiError, apiFor, errorMessage, ok } from '../data/api';
import { useIndustry } from '../industry/data';
import { useLicense } from '../licensing/data';
import { markingKey, type MarkingChallenge, type MarkingSettings } from '../marking/data';
import { useWsId } from '../meta/data';
import { SettingsHead, SRow } from './parts';

const SECRET_FLAGS = { omsId: 'hasOmsId', omsConnection: 'hasOmsConnection', omsToken: 'hasOmsToken', apiKey: 'hasApiKey' } as const;
type PendingSignature = MarkingChallenge & { signer: BrowserSigner; certificates: SigningCertificate[] };

export function MarkingSettingsSection({ title }: { title: string }) {
  const t = useT();
  const ws = useWsId();
  const isAdmin = useIsAdmin();
  const license = useLicense().data;
  const list = useQuery({
    queryKey: [...markingKey(ws), 'settings'],
    queryFn: () => ok(apiFor(ws).marking.settings.$get()),
    enabled: isAdmin && !!license?.modules.includes('marking'),
  });
  const [organizationId, setOrganizationId] = React.useState('');
  const settings = list.data?.find(row => row.organizationId === organizationId) ?? list.data?.[0];
  return (
    <>
      <SettingsHead title={title} lead={t('marking.settingsLead')} />
      {!isAdmin ? <Alert tone="info">{t('marking.adminOnly')}</Alert> : list.isError ? (
        <Alert tone="danger">{errorMessage(list.error)}</Alert>
      ) : list.isPending ? <Skeleton w="100%" h={80} /> : !settings ? (
        <Alert tone="info">{t('marking.noOrganization')} <Link className="crm-link" to="/settings/organizations">{t('settings.nav.items.organizations')}</Link></Alert>
      ) : (
        <>
          <div className="sblock boxed">
            <Field label={t('marking.organization')}>
              {({ id }) => <Select id={id} value={settings.organizationId} onValueChange={setOrganizationId}
                options={list.data.map(row => ({ value: row.organizationId, label: row.organizationName }))} />}
            </Field>
          </div>
          <OrganizationSettings key={`${ws}:${settings.organizationId}`} settings={settings} ws={ws} readOnly={license?.states.marking.state !== 'active'} />
        </>
      )}
    </>
  );
}

function OrganizationSettings({ settings, ws, readOnly }: { settings: MarkingSettings; ws: string; readOnly: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const api = apiFor(ws).marking;
  const hasFood = useIndustry('food');
  const { organizationId } = settings;
  const [edit, setEdit] = React.useState<MarkingSettingsUpdate>({});
  const [pending, setPending] = React.useState<PendingSignature | null>(null);
  const [certificateId, setCertificateId] = React.useState('');
  const groups = edit.enabledGroups ?? settings.enabledGroups;
  const env = edit.env ?? settings.env;
  const dirty = Object.keys(edit).length > 0;
  const save = useMutation({
    gcTime: 0,
    mutationFn: (json: MarkingSettingsUpdate) => ok(api.settings[':organizationId'].$put({ param: { organizationId }, json })),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: markingKey(ws) });
      setEdit({});
      save.reset();
      setPending(null);
      toast(t('settings.common.preferenceSaved'));
    },
  });
  const prepare = useMutation({
    mutationFn: async (): Promise<PendingSignature> => {
      const challenge = await ok(api.auth.challenge.$post({ json: { organizationId } }));
      const signer = challenge.simulated ? new FakeBrowserSigner(env, challenge.simulated) : new CadesBrowserSigner();
      try {
        const certificates = await signer.listCertificates();
        return { ...challenge, signer, certificates };
      } catch {
        throw new Error(t('marking.pluginUnavailable'));
      }
    },
    onSuccess: result => {
      setPending(result);
      setCertificateId(result.certificates[0]?.id ?? '');
    },
  });
  const verify = useMutation({
    mutationFn: async ({ signer, dataBase64, challengeId }: PendingSignature) => {
      let signature: string;
      try {
        signature = await signer.signDetached(dataBase64, certificateId);
      } catch {
        throw new Error(t('marking.signFailed'));
      }
      return ok(api.auth.verify.$post({ json: { organizationId, challengeId, signature } }));
    },
    onSuccess: async result => {
      setPending(null);
      await qc.invalidateQueries({ queryKey: markingKey(ws) });
      toast(t(result.simulated ? 'marking.simulationPassed' : 'marking.connectionPassed'));
    },
  });
  const busy = save.isPending || prepare.isPending || verify.isPending;
  const err = save.error ?? prepare.error ?? verify.error;
  const chooseGroup = (group: MarkingGroup, checked: boolean) => {
    setEdit({ ...edit, enabledGroups: checked ? [...groups, group] : groups.filter(v => v !== group) });
  };
  const tokenStatus = !settings.hasTrueToken ? t('marking.noToken') : Date.parse(settings.trueTokenExpiresAt ?? '') > Date.now()
    ? t('marking.tokenUntil', { date: fmtDateTime(settings.trueTokenExpiresAt!) }) : t('marking.tokenExpired');
  const syncStatus = settings.lastSyncAt ? fmtDateTime(settings.lastSyncAt) : t('marking.noSync');
  // Итог последней синхронизации: известные поля подписываем словарём, служебные (номер прохода) — как есть
  const labelOf = (group: string, value: string) => {
    const key = `marking.${group}.${value}`;
    return hasKey(key) ? t(key) : value;
  };
  const summary = Object.entries(settings.lastSyncSummary ?? {})
    .filter((entry): entry is [string, string | number] => ['string', 'number'].includes(typeof entry[1]))
    .map(([key, value]) => {
      const labelKey = `marking.summary.${key}`;
      const label = hasKey(labelKey) ? t(labelKey) : key;
      const text = key === 'status' ? labelOf('syncStatus', String(value))
        : key === 'trigger' ? labelOf('syncTrigger', String(value))
        : key === 'finishedAt' ? fmtDateTime(value)
        : typeof value === 'number' ? fmtNumber(value) : value;
      return { label, text };
    });

  return (
    <>
      <MarkingGuide defaultOpen={!settings.configured} />
      <form className="sblock boxed grid gap-4" onSubmit={e => { e.preventDefault(); if (!busy && !readOnly && (dirty || !settings.configured)) save.mutate(edit); }}>
        <div className="grid gap-4 sm:grid-cols-2 items-start">
          <Field label={t('marking.inn')} hint={t('marking.hints.inn')}>
            {p => <Input {...p} readOnly disabled value={settings.inn || t('marking.noInn')} />}
          </Field>
          <Field label={t('marking.environment')} hint={t('marking.hints.environment')}>
            {({ id }) => <Select id={id} disabled={busy || readOnly} value={env} onValueChange={v => { setPending(null); setEdit({ ...edit, env: v as MarkingEnv }); }}
              options={MARKING_ENVS.map(value => ({ value, label: t(`marking.env.${value}`) }))} />}
          </Field>
        </div>
        {env !== settings.env && <Alert tone="warn">{t('marking.environmentChanged')}</Alert>}
        <fieldset className="grid gap-2" disabled={busy || readOnly}>
          <legend className="label">{t('marking.groupsTitle')}</legend>
          <p className="muted text-xs">{t('marking.hints.groups')}</p>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {MARKING_GROUP_IDS.map(group => (
              <label key={group} className="flex items-center gap-2">
                <Checkbox checked={groups.includes(group)} disabled={!groups.includes(group) && MARKING_GROUPS[group].requiresBatch && !hasFood}
                  onChange={e => chooseGroup(group, e.target.checked)} />
                {t(`marking.groups.${group}`)}
              </label>
            ))}
          </div>
          {!hasFood && <p className="muted">{t('marking.foodRequired')}</p>}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2 items-start">
          <Field label={t('marking.reserve')} hint={t('marking.hints.reserve')}>
            {({ id }) => <NumberField id={id} min={0} max={100} disabled={busy || readOnly} value={edit.orderReservePct ?? settings.orderReservePct}
              onChange={v => setEdit({ ...edit, orderReservePct: v })} />}
          </Field>
          <Field label={t('marking.syncHour')} hint={t('marking.hints.syncHour')}>
            {({ id }) => <NumberField id={id} min={0} max={23} disabled={busy || readOnly} value={edit.syncHour ?? settings.syncHour}
              onChange={v => setEdit({ ...edit, syncHour: v })} />}
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 items-start">
          {MARKING_SECRET_FIELDS.map(field => {
            const saved = env === settings.env && settings[SECRET_FLAGS[field]];
            return (
              <div key={field} className="grid gap-1.5">
                <Field label={<>{t(`marking.secrets.${field}`)} {saved && edit[field] === undefined && <Badge>{t('marking.secretSaved')}</Badge>}</>} hint={t(`marking.hints.${field}`)}>
                  {p => <Input {...p} type="password" autoComplete="new-password" maxLength={8192}
                    placeholder={edit[field] === null ? t('marking.secretWillClear') : undefined}
                    disabled={busy || readOnly} value={edit[field] ?? ''}
                    onChange={e => {
                      const next = { ...edit };
                      if (e.target.value.trim()) next[field] = e.target.value;
                      else delete next[field];
                      setEdit(next);
                    }} />}
                </Field>
                {saved && edit[field] !== null && <div><Button type="button" size="sm" variant="ghost" disabled={busy || readOnly} onClick={() => setEdit({ ...edit, [field]: null })}>
                  {t('marking.clearSecret')}
                </Button></div>}
              </div>
            );
          })}
        </div>
        <div><Button type="submit" variant="primary" disabled={(!dirty && settings.configured) || readOnly || busy} loading={save.isPending}>{t('common.save')}</Button></div>
      </form>

      <div className="sblock boxed grid gap-3">
        <SRow t={t('marking.tokenStatus')}>{tokenStatus}</SRow>
        <SRow t={t('marking.lastSync')}>{syncStatus}</SRow>
        {summary.length > 0 && <SRow t={t('marking.syncResult')}>{summary.map(field => <Badge key={field.label}>{field.label} · {field.text}</Badge>)}</SRow>}
        {/* Ошибка последнего прохода: показываем понятный текст по статусу, техническое сообщение — в подсказке */}
        {settings.lastError && (
          <Alert tone="warn">
            <span title={settings.lastError}>{String(settings.lastSyncSummary?.status ?? '') === 'token_expired' ? t('marking.syncTokenExpired') : t('marking.syncFailed')}</span>
          </Alert>
        )}
        {err && <Alert tone="danger">
          {err instanceof ApiError && err.code === 'marking_group_has_active_codes'
            ? t('errors.marking_group_has_active_codes', { count: (err.details as { count: number }).count })
            : errorMessage(err)}
        </Alert>}
        {!pending?.certificates.length && (
          <div><Button disabled={readOnly || busy || dirty || !settings.configured || !settings.inn} loading={prepare.isPending} onClick={() => { verify.reset(); prepare.mutate(); }}>
            {t('marking.checkConnection')}
          </Button></div>
        )}
        {pending && !pending.certificates.length && <Alert tone="warn">{t('marking.noCertificates')}</Alert>}
        {pending && pending.certificates.length > 0 && (
          <>
            {pending.simulated && <Alert tone="info">{t('marking.simulation')}</Alert>}
            <Field label={t('marking.certificate')}>
              {({ id }) => <Select id={id} disabled={busy || dirty || readOnly} value={certificateId} onValueChange={setCertificateId}
                options={pending.certificates.map(cert => ({ value: cert.id, label: cert.validTo ? `${cert.subject} · ${fmtDateTime(cert.validTo)}` : t('marking.demoCertificate') }))} />}
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button variant="primary" disabled={!certificateId || busy || dirty || readOnly} loading={verify.isPending} onClick={() => verify.mutate(pending)}>{t('marking.signAndCheck')}</Button>
              <Button variant="ghost" disabled={busy} onClick={() => { setPending(null); verify.reset(); }}>{t('common.cancel')}</Button>
            </div>
          </>
        )}
      </div>
      <GtinImport ws={ws} readOnly={readOnly} />
    </>
  );
}

async function csvText(file: File) {
  const buffer = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1251').decode(buffer);
  }
}

function GtinImport({ ws, readOnly }: { ws: string; readOnly: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const [file, setFile] = React.useState<File | null>(null);
  const upload = useMutation({
    mutationFn: async (file: File) => {
      if (file.size > 1_000_000) throw new Error(t('marking.csvTooLarge'));
      return ok(apiFor(ws).marking.products['import-gtin'].$post({ json: { csv: await csvText(file) } }));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: catalogKey(ws) }),
  });
  return (
    <div className="sblock boxed grid gap-3">
      <h2>{t('marking.importTitle')}</h2>
      <Field label={t('marking.csvFile')} hint={t('marking.csvHint')}>
        {p => <Input {...p} type="file" accept=".csv,text/csv" disabled={readOnly || upload.isPending} onChange={e => { upload.reset(); setFile(e.target.files?.[0] ?? null); }} />}
      </Field>
      <div><Button disabled={!file || readOnly} loading={upload.isPending} onClick={() => file && upload.mutate(file)}>{t('marking.importTitle')}</Button></div>
      {upload.error && <Alert tone="danger">{errorMessage(upload.error)}</Alert>}
      {upload.data && <Alert tone={upload.data.errors.length > 0 ? 'warn' : 'info'}>
        {t('marking.importResult', { count: fmtNumber(upload.data.updated) })}
        {upload.data.errors.length > 0 && <details>
          <summary>{t('marking.importErrors', { count: fmtNumber(upload.data.errors.length) })}</summary>
          <ul className="list-disc pl-4">{upload.data.errors.map(error =>
            <li key={error.row}>{t('marking.csvRow', { row: error.row, sku: error.sku, error: t(`marking.csvError.${error.code}`) })}</li>)}</ul>
        </details>}
      </Alert>}
    </div>
  );
}

const GUIDE_LINKS = [
  { key: 'linkCabinet', href: 'https://markirovka.crpt.ru/' },
  { key: 'linkSandbox', href: 'https://markirovka.sandbox.crptech.ru/' },
  { key: 'linkDocs', href: 'https://xn--80ajghhoc2aj1c8b.xn--p1ai/business/instructions/' },
  { key: 'linkPlugin', href: 'https://www.cryptopro.ru/products/cades/plugin' },
] as const;

const GUIDE_STEPS = ['step1', 'step2', 'step3', 'step4', 'step5', 'step6'] as const;

function MarkingGuide({ defaultOpen }: { defaultOpen: boolean }) {
  const t = useT();
  return (
    <details className="sblock boxed" open={defaultOpen}>
      <summary className="cursor-pointer font-medium">{t('marking.guide.title')}</summary>
      <div className="grid gap-4 mt-3 text-sm">
        <div className="grid gap-1.5">
          <div className="font-medium">{t('marking.guide.stepsTitle')}</div>
          <ol className="list-decimal pl-5 grid gap-1.5 muted">
            {GUIDE_STEPS.map(step => <li key={step}>{t(`marking.guide.${step}`)}</li>)}
          </ol>
        </div>
        <div className="grid gap-1.5">
          <div className="font-medium">{t('marking.guide.linksTitle')}</div>
          <ul className="list-disc pl-5 grid gap-1">
            {GUIDE_LINKS.map(link => (
              <li key={link.key}>
                <a className="crm-link" href={link.href} target="_blank" rel="noopener noreferrer">{t(`marking.guide.${link.key}`)}</a>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </details>
  );
}
