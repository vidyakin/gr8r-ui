/* Панель интеграции с ТК во вкладке «Доставка» документа (задача 1215):
   расчёт тарифов, подбор ПВЗ, создание отправления в ТК, этикетка, трек-номер и история трекинга. */
import * as React from 'react';
import { MapPin, Package, Printer, RefreshCw, Search } from 'lucide-react';
import { CARRIER_PROVIDERS, type CarrierProviderId } from '@erp/shared';
import { Badge, Button, Field, Input, Select, toast } from '@/components/ui';
import { fmtAmount, useT } from '@/i18n';
import { fmtDateTime } from '@/i18n/format';
import { errorMessage } from '../data/api';
import { useWsId } from '../meta/data';
import { buildCarrierCargoPayload, CarrierFreightFields, emptyCarrierCargo } from './CarrierFreightFields';
import { useDocsApi } from './data';
import { openCarrierLabel, useCarrierProviders, type CarrierPickupPoint, type CarrierQuoteOption, type DeliveryItem } from './delivery-data';

const NONE = 'none';

export function DeliveryCarrierPanel({ item, canWrite, onPickQuote }: { item: DeliveryItem; canWrite: boolean; onPickQuote?: (q: CarrierQuoteOption) => void }) {
  const t = useT();
  const ws = useWsId();
  const api = useDocsApi();
  const providers = useCarrierProviders();
  const providerList = providers.data ?? [];
  const defaultProv = item.shipment?.provider ?? item.methodCarrierProvider ?? providerList.find(p => p.configured)?.id ?? providerList[0]?.id ?? NONE;

  const [provider, setProvider] = React.useState<string>(defaultProv);
  const [tariffCode, setTariffCode] = React.useState<string>(item.methodCarrierTariffCode ?? '');
  const [mode, setMode] = React.useState<'door' | 'pickup'>('door');
  const [pickup, setPickup] = React.useState<CarrierPickupPoint | null>(null);
  const [city, setCity] = React.useState('');
  const [query, setQuery] = React.useState('');
  const [quotes, setQuotes] = React.useState<CarrierQuoteOption[]>([]);
  const [points, setPoints] = React.useState<CarrierPickupPoint[]>([]);
  const [cargo, setCargo] = React.useState(emptyCarrierCargo);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (item.shipment?.provider) setProvider(item.shipment.provider);
    else if (item.methodCarrierProvider) setProvider(item.methodCarrierProvider);
    else if (provider === NONE && providerList.length) setProvider((providerList.find(p => p.configured) ?? providerList[0])!.id);
  }, [item.shipment?.provider, item.methodCarrierProvider, providerList, provider]);

  const activeProvider = provider !== NONE ? (provider as CarrierProviderId) : null;
  const activeMeta = activeProvider ? (providerList.find(p => p.id === activeProvider) ?? CARRIER_PROVIDERS[activeProvider]) : null;
  const supportsFreight = activeMeta?.supportsFreight ?? false;

  const fetchQuotes = async () => {
    if (!activeProvider) return;
    setBusy(true);
    const r = (await api('POST', `/deliveries/carriers/${activeProvider}/quote`, {
      deliveryId: item.id,
      toCity: city.trim() || undefined,
      toAddress: pickup?.address || item.address || '—',
      pickupPointCode: pickup?.code,
      weightKg: Number(item.weightKg) > 0 ? item.weightKg : '1',
      mode: pickup ? 'pickup' : mode,
      ...buildCarrierCargoPayload(cargo, supportsFreight),
    })) as { items?: CarrierQuoteOption[] } | null;
    setBusy(false);
    if (r?.items) {
      setQuotes(r.items);
      if (!r.items.length) toast(t('delivery.carrier.quotesEmpty'));
    }
  };

  const searchPickupPoints = async () => {
    if (!activeProvider) return;
    setBusy(true);
    const r = (await api('POST', `/deliveries/carriers/${activeProvider}/pickup-points`, {
      city: city.trim() || undefined,
      query: query.trim() || undefined,
      limit: 20,
    })) as { items?: CarrierPickupPoint[] } | null;
    setBusy(false);
    if (r?.items) {
      setPoints(r.items);
      if (!r.items.length) toast(t('delivery.carrier.pickupEmpty'));
    }
  };

  const createShipment = async () => {
    if (!activeProvider) return;
    setBusy(true);
    const r = await api('POST', `/deliveries/${item.id}/carrier/shipment`, {
      provider: activeProvider,
      tariffCode: tariffCode.trim() || undefined,
      mode: pickup ? 'pickup' : mode,
      pickupPointCode: pickup?.code,
      pickupPointAddress: pickup?.address,
      updateOurCost: true,
      ...buildCarrierCargoPayload(cargo, supportsFreight),
    });
    setBusy(false);
    if (r) toast(t('delivery.carrier.shipmentCreated'));
  };

  const refreshTracking = async () => {
    setBusy(true);
    const r = await api('POST', `/deliveries/${item.id}/carrier/track`, {});
    setBusy(false);
    if (r) toast(t('delivery.carrier.trackingUpdated'));
  };

  const s = item.shipment;

  return (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
      <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
        <strong style={{ fontSize: 13 }}>{t('delivery.carrier.title')}</strong>
        {s && (
          <>
            <Badge tone="accent">{CARRIER_PROVIDERS[s.provider]?.name ?? s.provider}</Badge>
            <Badge tone="neutral">{s.carrierStatus || '—'}</Badge>
            <span className="num" style={{ fontSize: 12 }}>{t('delivery.carrier.trackingNumber')}: <strong>{s.trackingNumber || s.externalId}</strong></span>
            {s.lastSyncedAt && <span className="faint" style={{ fontSize: 12 }}>{t('delivery.carrier.lastSynced')}: {fmtDateTime(s.lastSyncedAt)}</span>}
          </>
        )}
        <span className="sp" />
        {s && (
          <>
            <Button size="sm" variant="ghost" onClick={() => openCarrierLabel(ws, item.id).catch(e => toast.error(errorMessage(e)))}>
              <Printer size={13} />
              {t('delivery.carrier.label')}
            </Button>
            {canWrite && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void refreshTracking()}>
                <RefreshCw size={13} />
                {t('delivery.carrier.refreshTracking')}
              </Button>
            )}
          </>
        )}
      </div>

      {s ? (
        <div className="stack" style={{ gap: 6 }}>
          {s.pickupPointCode && (
            <div className="faint" style={{ fontSize: 12 }}>
              {t('delivery.carrier.pickupSelected', { code: s.pickupPointCode, address: s.pickupPointAddress ?? '' })}
            </div>
          )}
          {s.trackingHistory.length > 0 && (
            <div>
              <div className="faint" style={{ fontSize: 12, fontWeight: 500, marginBottom: 4 }}>{t('delivery.carrier.history')}</div>
              <div className="stack" style={{ gap: 4 }}>
                {s.trackingHistory.slice(0, 8).map((ev, i) => (
                  <div key={`${ev.at}-${i}`} className="row" style={{ gap: 8, fontSize: 12, padding: '4px 8px', borderRadius: 'var(--r)', background: 'var(--surface-2)', flexWrap: 'wrap' }}>
                    <span className="faint num">{fmtDateTime(ev.at)}</span>
                    <Badge tone="neutral">{ev.code}</Badge>
                    <span>{ev.description}</span>
                    {ev.location && <span className="muted">· {ev.location}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : canWrite ? (
        <div className="stack" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label={t('delivery.carrier.provider')}>
              {p => (
                <Select
                  id={p.id}
                  value={provider}
                  onValueChange={v => {
                    setProvider(v);
                    setQuotes([]);
                    setPoints([]);
                  }}
                  aria-label={t('delivery.carrier.provider')}
                  options={[{ value: NONE, label: t('delivery.carrier.noProvider') }, ...providerList.map(x => ({ value: x.id, label: `${x.name}${x.configured ? '' : ` (${t('delivery.carrier.notConfigured')})`}` }))]}
                />
              )}
            </Field>
            <Field label={t('delivery.carrier.mode')}>
              {p => (
                <Select
                  id={p.id}
                  value={pickup ? 'pickup' : mode}
                  onValueChange={v => {
                    const next = v as 'door' | 'pickup';
                    setMode(next);
                    if (next === 'door') setPickup(null);
                  }}
                  aria-label={t('delivery.carrier.mode')}
                  options={[
                    { value: 'door', label: t('delivery.carrier.modeDoor') },
                    { value: 'pickup', label: t('delivery.carrier.modePickup') },
                  ]}
                />
              )}
            </Field>
            <Field label={t('delivery.carrier.defaultTariff')}>
              {p => <Input {...p} value={tariffCode} onChange={e => setTariffCode(e.target.value)} />}
            </Field>
            <Button size="sm" variant="secondary" disabled={busy || !activeProvider} onClick={() => void fetchQuotes()}>
              {t('delivery.carrier.quote')}
            </Button>
            <Button size="sm" variant="primary" disabled={busy || !activeProvider} onClick={() => void createShipment()}>
              <Package size={13} />
              {t('delivery.carrier.createShipment')}
            </Button>
          </div>

          {activeProvider && <CarrierFreightFields value={cargo} onChange={setCargo} supportsFreight={supportsFreight} />}

          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label={t('delivery.carrier.pickupCity')}>{p => <Input {...p} value={city} onChange={e => setCity(e.target.value)} />}</Field>
            <Field label={t('delivery.carrier.pickupQuery')}>{p => <Input {...p} value={query} onChange={e => setQuery(e.target.value)} />}</Field>
            <Button size="sm" variant="ghost" disabled={busy || !activeProvider} onClick={() => void searchPickupPoints()}>
              <Search size={13} />
              {t('delivery.carrier.pickupSearch')}
            </Button>
            {pickup && (
              <span className="row" style={{ gap: 4, fontSize: 12 }}>
                <MapPin size={13} />
                {t('delivery.carrier.pickupSelected', { code: pickup.code, address: pickup.address })}
                <Button size="sm" variant="ghost" onClick={() => { setPickup(null); setMode('door'); }}>×</Button>
              </span>
            )}
          </div>

          {quotes.length > 0 && (
            <div className="stack" style={{ gap: 4 }}>
              {quotes.map(q => (
                <div key={`${q.tariffCode}-${q.mode}`} className="row" style={{ gap: 8, fontSize: 12, padding: '6px 8px', borderRadius: 'var(--r)', background: 'var(--surface-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>{q.tariffName}</strong>
                  <Badge tone="neutral">{q.mode === 'pickup' ? t('delivery.carrier.modePickup') : t('delivery.carrier.modeDoor')}</Badge>
                  <span className="num">{fmtAmount(q.price)}</span>
                  {q.minDays !== null && <span className="faint">{t('delivery.carrier.days', { min: q.minDays, max: q.maxDays ?? q.minDays })}</span>}
                  <span className="sp" />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setTariffCode(q.tariffCode);
                      setMode(q.mode);
                      onPickQuote?.(q);
                    }}
                  >
                    {t('delivery.carrier.pickTariff')}
                  </Button>
                </div>
              ))}
            </div>
          )}

          {points.length > 0 && (
            <div className="stack" style={{ gap: 4, maxHeight: 180, overflowY: 'auto' }}>
              {points.map(pt => (
                <div key={pt.code} className="row" style={{ gap: 8, fontSize: 12, padding: '6px 8px', borderRadius: 'var(--r)', background: 'var(--surface-2)', alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>{pt.name}</strong>
                  <span className="muted">{pt.address}</span>
                  {pt.workSchedule && <span className="faint">· {pt.workSchedule}</span>}
                  <span className="sp" />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setPickup(pt);
                      setMode('pickup');
                    }}
                  >
                    {t('delivery.carrier.pickTariff')}
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
