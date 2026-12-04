/* Блок настроек интеграций с транспортными компаниями (задача 1215):
   подключение API-ключей и настроек отправителя по каждому провайдеру. Значения ключей на клиент не возвращаются. */
import * as React from 'react';
import { Badge, Button, Field, Input, Skeleton, Switch, toast } from '@/components/ui';
import { hasKey, useT, type TKey } from '@/i18n';
import { useDocsApi } from '../docs/data';
import { useCarrierProviders, type CarrierProviderView } from '../docs/delivery-data';

function CarrierProviderCard({ provider, readOnly }: { provider: CarrierProviderView; readOnly: boolean }) {
  const t = useT();
  const api = useDocsApi();
  const [open, setOpen] = React.useState(false);
  const [enabled, setEnabled] = React.useState(provider.settings.enabled);
  const [sandbox, setSandbox] = React.useState(provider.settings.sandbox);
  const [senderCity, setSenderCity] = React.useState(provider.settings.senderCity);
  const [senderAddress, setSenderAddress] = React.useState(provider.settings.senderAddress);
  const [senderName, setSenderName] = React.useState(provider.settings.senderName);
  const [senderPhone, setSenderPhone] = React.useState(provider.settings.senderPhone);
  const [defaultTariff, setDefaultTariff] = React.useState(provider.settings.defaultTariff);
  const [creds, setCreds] = React.useState<Record<string, string>>({});
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    setEnabled(provider.settings.enabled);
    setSandbox(provider.settings.sandbox);
    setSenderCity(provider.settings.senderCity);
    setSenderAddress(provider.settings.senderAddress);
    setSenderName(provider.settings.senderName);
    setSenderPhone(provider.settings.senderPhone);
    setDefaultTariff(provider.settings.defaultTariff);
  }, [provider]);

  const save = async () => {
    if (readOnly) return;
    const credentials: Record<string, string> = {};
    for (const [k, v] of Object.entries(creds)) {
      if (v.trim()) credentials[k] = v.trim();
    }
    setBusy(true);
    const r = await api('PUT', `/deliveries/carriers/${provider.id}/settings`, {
      enabled,
      sandbox,
      senderCity,
      senderAddress,
      senderName,
      senderPhone,
      defaultTariff,
      ...(Object.keys(credentials).length ? { credentials } : {}),
    });
    setBusy(false);
    if (!r) return;
    setCreds({});
    toast(t('delivery.carrier.saved'));
  };

  return (
    <div className="panel" style={{ padding: 12 }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <strong>{provider.name}</strong>
        {provider.supportsFreight && <Badge tone="neutral">{t('delivery.carrier.freightSupported')}</Badge>}
        <Badge tone={provider.configured ? 'green' : 'neutral'}>
          {provider.configured ? t('delivery.carrier.configured') : t('delivery.carrier.notConfigured')}
        </Badge>
        {provider.settings.enabled && <Badge tone="accent">{t('delivery.carrier.enabled')}</Badge>}
        {provider.settings.sandbox && <Badge tone="amber">{t('delivery.carrier.sandbox')}</Badge>}
        <span className="sp" />
        <Button size="sm" variant="ghost" onClick={() => setOpen(v => !v)}>
          {open ? t('delivery.mine.cancel') : t('delivery.settings.edit', { name: provider.name })}
        </Button>
      </div>
      {open && (
        <div className="stack" style={{ gap: 10, marginTop: 12 }}>
          <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 6, fontSize: 13 }}>
              <Switch checked={enabled} disabled={readOnly} aria-label={t('delivery.carrier.enabled')} onChange={e => setEnabled(e.target.checked)} />
              {t('delivery.carrier.enabled')}
            </label>
            {provider.supportsSandbox && (
              <label className="row" style={{ gap: 6, fontSize: 13 }}>
                <Switch checked={sandbox} disabled={readOnly} aria-label={t('delivery.carrier.sandbox')} onChange={e => setSandbox(e.target.checked)} />
                {t('delivery.carrier.sandbox')}
              </label>
            )}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 10 }}>
            {provider.secretFields.map(f => {
              const labelKey = `delivery.carrier.secretField.${f.key}`;
              const label = hasKey(labelKey) ? t(labelKey as TKey) : f.key;
              return (
                <Field key={f.key} label={`${label}${f.required ? ' *' : ''}`}>
                  {p => (
                    <Input
                      {...p}
                      type="password"
                      autoComplete="new-password"
                      disabled={readOnly}
                      placeholder={f.configured ? t('delivery.carrier.secretPlaceholder') : t('delivery.carrier.secretEmpty')}
                      value={creds[f.key] ?? ''}
                      onChange={e => setCreds(prev => ({ ...prev, [f.key]: e.target.value }))}
                    />
                  )}
                </Field>
              );
            })}
            <Field label={t('delivery.carrier.senderCity')}>{p => <Input {...p} disabled={readOnly} value={senderCity} onChange={e => setSenderCity(e.target.value)} />}</Field>
            <Field label={t('delivery.carrier.senderAddress')}>{p => <Input {...p} disabled={readOnly} value={senderAddress} onChange={e => setSenderAddress(e.target.value)} />}</Field>
            <Field label={t('delivery.carrier.senderName')}>{p => <Input {...p} disabled={readOnly} value={senderName} onChange={e => setSenderName(e.target.value)} />}</Field>
            <Field label={t('delivery.carrier.senderPhone')}>{p => <Input {...p} disabled={readOnly} value={senderPhone} onChange={e => setSenderPhone(e.target.value)} />}</Field>
            <Field label={t('delivery.carrier.defaultTariff')}>{p => <Input {...p} disabled={readOnly} value={defaultTariff} onChange={e => setDefaultTariff(e.target.value)} />}</Field>
          </div>
          {!readOnly && (
            <div className="row" style={{ gap: 8 }}>
              <Button size="sm" variant="primary" disabled={busy} onClick={() => void save()}>
                {t('delivery.settings.save')}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function DeliveryCarriersBlock({ readOnly }: { readOnly: boolean }) {
  const t = useT();
  const providers = useCarrierProviders();
  return (
    <div className="sblock">
      <h2>{t('delivery.carrier.title')}</h2>
      <p className="faint" style={{ fontSize: 12 }}>{t('delivery.carrier.lead')}</p>
      {providers.isPending ? (
        <Skeleton w="100%" h={56} />
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {(providers.data ?? []).map(p => (
            <CarrierProviderCard key={p.id} provider={p} readOnly={readOnly} />
          ))}
        </div>
      )}
    </div>
  );
}
