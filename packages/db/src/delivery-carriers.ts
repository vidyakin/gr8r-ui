/* Сервис интеграции транспортных компаний и служб доставки (задача 1215, docs/architecture/delivery.md):
   хранение настроек и секретов (carrier.<provider>.<field>), защищённый SSRF-безопасный fetch, расчёт тарифов,
   поиск ПВЗ, создание отправлений, кэширование этикеток, трекинг и сверка счетов ТК. */
import { lookup } from 'node:dns/promises';
import { and, desc, eq, inArray, isNull, lt, or, sql as dsql } from 'drizzle-orm';
import {
  CARRIER_PROVIDER_IDS,
  CARRIER_PROVIDERS,
  CARRIER_SECRET_PREFIX,
  CARRIER_SETTING_KEY,
  CarrierApiError,
  carrierMoney,
  carrierSecretKey,
  createCarrierAdapter,
  dec,
  defaultCarrierSettings,
  fmt,
  isForbiddenHostname,
  isIpLiteral,
  isPrivateAddress,
  type CarrierCreateShipmentRequest,
  type CarrierInvoiceLine,
  type CarrierLabelResult,
  type CarrierPickupPoint,
  type CarrierPickupPointsRequest,
  type CarrierProviderId,
  type CarrierProviderSettings,
  type CarrierQuoteOption,
  type CarrierQuoteRequest,
  type CarrierReconcileStatus,
  type DeliveryCarrierAdapter,
  type DeliveryStatus,
  type Fetcher,
  type HttpCall,
  type HttpReply,
} from '@erp/shared';
import type { Db } from './client';
import { changeDeliveryStatus, courierScope } from './delivery';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import {
  deliveries,
  deliveryCarrierReconciliations,
  deliveryMethods,
  deliveryShipments,
  documentLines,
  documents,
  organizations,
  products,
  workspaces,
  workspaceSecrets,
} from './schema';
import { deleteSecret, listSecrets, readSecret, setSecret } from './secrets';

type Env = Record<string, string | undefined>;

/** Окружение и сеть для ТК; тесты подменяют `fetch` или передают параметр `fetcher` */
export const carrierRuntime: { env: Env; fetch: Fetcher | null; sleep?: (ms: number) => Promise<void> } = {
  env: process.env,
  fetch: null,
};

export interface CarrierSecretFieldStatus {
  key: string;
  required: boolean;
  configured: boolean;
}

export interface CarrierProviderView {
  id: CarrierProviderId;
  name: string;
  modes: readonly ('door' | 'pickup')[];
  supportsSandbox: boolean;
  supportsFreight: boolean;
  configured: boolean;
  settings: CarrierProviderSettings;
  secretFields: CarrierSecretFieldStatus[];
}

export interface CarrierSettingsInput {
  enabled?: boolean;
  sandbox?: boolean;
  senderCity?: string;
  senderAddress?: string;
  senderName?: string;
  senderPhone?: string;
  defaultTariff?: string;
  credentials?: Record<string, string>;
}

/** SSRF-безопасный исходящий fetch для API ТК: только разрешённые хосты из CARRIER_PROVIDERS и https (кроме тестов с CARRIER_ALLOW_PRIVATE=1) */
export function carrierFetcher(allowedHosts: Set<string>, env: Env = carrierRuntime.env): Fetcher {
  const allowPrivate = env.CARRIER_ALLOW_PRIVATE === '1';
  const timeoutMs = Number(env.CARRIER_HTTP_TIMEOUT_MS ?? 20_000);
  return async (call: HttpCall): Promise<HttpReply & { bytes?: Uint8Array }> => {
    let url: URL;
    try {
      url = new URL(call.url);
    } catch {
      throw new CarrierApiError('permanent', 'Invalid carrier URL');
    }
    if (!allowedHosts.has(url.host) && !allowPrivate) {
      throw new CarrierApiError('permanent', `The host ${url.host} is not allowed for carrier API`);
    }
    if (url.protocol !== 'https:' && !(allowPrivate && url.protocol === 'http:')) {
      throw new CarrierApiError('permanent', 'Only https is allowed for carrier API');
    }
    if (url.username || url.password) {
      throw new CarrierApiError('permanent', 'Credentials in the URL are not allowed');
    }
    if (!allowPrivate) {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (isIpLiteral(host)) {
        if (isPrivateAddress(host)) throw new CarrierApiError('permanent', 'Requests to private or local addresses are blocked');
      } else {
        if (isForbiddenHostname(host)) throw new CarrierApiError('permanent', 'Requests to private or local addresses are blocked');
        let addrs: string[];
        try {
          addrs = (await lookup(host, { all: true })).map(a => a.address);
        } catch {
          throw new CarrierApiError('transient', `DNS lookup failed for ${host}`);
        }
        if (!addrs.length || addrs.some(isPrivateAddress)) {
          throw new CarrierApiError('permanent', 'Requests to private or local addresses are blocked');
        }
      }
    }
    let res: Response;
    try {
      res = await fetch(url, {
        method: call.method,
        headers: call.headers,
        body: call.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const name = (e as Error).name;
      throw new CarrierApiError('transient', name === 'TimeoutError' || name === 'AbortError' ? 'Carrier request timed out' : `Network error: ${(e as Error).message}`);
    }
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      throw new CarrierApiError('permanent', 'Redirects are not followed');
    }
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 20 * 1024 * 1024) throw new CarrierApiError('permanent', 'Carrier response is too large');
    const bytes = new Uint8Array(buf);
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    const isBinary = ct.includes('pdf') || ct.includes('octet-stream');
    const text = isBinary ? '' : new TextDecoder().decode(bytes);
    let json: unknown = null;
    if (!isBinary && text) {
      try {
        json = JSON.parse(text);
      } catch {
        /* не JSON */
      }
    }
    return { status: res.status, json, text, ...(isBinary ? { bytes } : {}) };
  };
}

function allowedHostsForProvider(provider: CarrierProviderId): Set<string> {
  const meta = CARRIER_PROVIDERS[provider];
  const hosts = new Set<string>();
  for (const raw of [meta.baseUrl, meta.sandboxUrl]) {
    if (!raw) continue;
    try {
      hosts.add(new URL(raw).host);
    } catch {
      /* ignore */
    }
  }
  return hosts;
}

function mapCarrierError(e: unknown): never {
  if (e instanceof DomainError) throw e;
  if (e instanceof CarrierApiError) {
    if (e.kind === 'auth') throw new DomainError(422, 'carrier_auth_failed', e.message);
    if (e.kind === 'transient') throw new DomainError(502, 'carrier_unavailable', e.message);
    throw new DomainError(422, 'carrier_request_failed', e.message);
  }
  throw e;
}

async function loadAllCarrierSettings(db: Db, workspaceId: string): Promise<Record<string, Partial<CarrierProviderSettings>>> {
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  const raw = (ws?.settings as Record<string, unknown> | undefined)?.[CARRIER_SETTING_KEY];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, Partial<CarrierProviderSettings>>) : {};
}

function buildProviderView(provider: CarrierProviderId, allSettings: Record<string, Partial<CarrierProviderSettings>>, secretKeys: Set<string>): CarrierProviderView {
  const meta = CARRIER_PROVIDERS[provider];
  const secretFields: CarrierSecretFieldStatus[] = [
    ...meta.secrets.required.map(key => ({ key, required: true, configured: secretKeys.has(carrierSecretKey(provider, key)) })),
    ...meta.secrets.optional.map(key => ({ key, required: false, configured: secretKeys.has(carrierSecretKey(provider, key)) })),
  ];
  const configured = meta.secrets.required.every(k => secretKeys.has(carrierSecretKey(provider, k)));
  return {
    id: meta.id,
    name: meta.name,
    modes: meta.modes,
    supportsSandbox: meta.supportsSandbox,
    supportsFreight: meta.supportsFreight,
    configured,
    settings: defaultCarrierSettings(allSettings[provider]),
    secretFields,
  };
}

export async function listCarrierProviders(db: Db, workspaceId: string): Promise<CarrierProviderView[]> {
  const allSettings = await loadAllCarrierSettings(db, workspaceId);
  const secrets = await listSecrets(db);
  const keys = new Set(secrets.filter(s => s.key.startsWith(CARRIER_SECRET_PREFIX)).map(s => s.key));
  return CARRIER_PROVIDER_IDS.map(id => buildProviderView(id, allSettings, keys));
}

export async function saveCarrierSettings(db: Db, ctx: DocCtx, provider: CarrierProviderId, input: CarrierSettingsInput): Promise<CarrierProviderView> {
  const meta = CARRIER_PROVIDERS[provider];
  const allowedFields = new Set([...meta.secrets.required, ...meta.secrets.optional]);
  if (input.credentials) {
    for (const [field, val] of Object.entries(input.credentials)) {
      if (!allowedFields.has(field)) throw new DomainError(400, 'invalid_secret_key', `Unknown credential field "${field}" for ${provider}`);
      const key = carrierSecretKey(provider, field);
      if (val.trim()) await setSecret(db, ctx, key, val.trim());
      else {
        const existing = await db.select({ key: workspaceSecrets.key }).from(workspaceSecrets).where(and(eq(workspaceSecrets.workspaceId, ctx.workspaceId), eq(workspaceSecrets.key, key))).limit(1);
        if (existing.length) await deleteSecret(db, ctx, key);
      }
    }
  }
  const allSettings = await loadAllCarrierSettings(db, ctx.workspaceId);
  const cur = defaultCarrierSettings(allSettings[provider]);
  const next: CarrierProviderSettings = {
    enabled: input.enabled ?? cur.enabled,
    sandbox: input.sandbox ?? cur.sandbox,
    senderCity: input.senderCity !== undefined ? input.senderCity : cur.senderCity,
    senderAddress: input.senderAddress !== undefined ? input.senderAddress : cur.senderAddress,
    senderName: input.senderName !== undefined ? input.senderName : cur.senderName,
    senderPhone: input.senderPhone !== undefined ? input.senderPhone : cur.senderPhone,
    defaultTariff: input.defaultTariff !== undefined ? input.defaultTariff : cur.defaultTariff,
  };
  const merged = { ...allSettings, [provider]: next };
  await db
    .update(workspaces)
    .set({ settings: dsql`${workspaces.settings} || ${JSON.stringify({ [CARRIER_SETTING_KEY]: merged })}::jsonb`, updatedAt: new Date() })
    .where(eq(workspaces.id, ctx.workspaceId));
  await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'carrier_settings.updated', entity: 'delivery', actorId: ctx.memberId, payload: { provider } });
  const secrets = await listSecrets(db);
  const keys = new Set(secrets.filter(s => s.key.startsWith(CARRIER_SECRET_PREFIX)).map(s => s.key));
  return buildProviderView(provider, merged, keys);
}

export async function loadCarrierAdapter(
  db: Db,
  workspaceId: string,
  provider: CarrierProviderId,
  fetcher?: Fetcher,
): Promise<{ adapter: DeliveryCarrierAdapter; settings: CarrierProviderSettings }> {
  const meta = CARRIER_PROVIDERS[provider];
  const allSettings = await loadAllCarrierSettings(db, workspaceId);
  const settings = defaultCarrierSettings(allSettings[provider]);
  const credentials: Record<string, string> = {};
  for (const field of [...meta.secrets.required, ...meta.secrets.optional]) {
    const val = await readSecret(db, workspaceId, carrierSecretKey(provider, field));
    if (val) credentials[field] = val;
  }
  for (const reqField of meta.secrets.required) {
    if (!credentials[reqField]) {
      throw new DomainError(422, 'carrier_secret_missing', `Carrier "${meta.name}" requires secret "${reqField}"`);
    }
  }
  const resolvedFetch = fetcher ?? carrierRuntime.fetch ?? carrierFetcher(allowedHostsForProvider(provider));
  const adapter = createCarrierAdapter({
    provider,
    fetch: resolvedFetch,
    credentials,
    settings,
    ...(carrierRuntime.sleep ? { sleep: carrierRuntime.sleep } : {}),
  });
  return { adapter, settings };
}

export async function quoteCarrier(
  db: Db,
  workspaceId: string,
  provider: CarrierProviderId,
  input: Omit<CarrierQuoteRequest, 'fromCity' | 'fromAddress'> & { deliveryId?: string; fromCity?: string; fromAddress?: string },
  fetcher?: Fetcher,
): Promise<CarrierQuoteOption[]> {
  const { adapter, settings } = await loadCarrierAdapter(db, workspaceId, provider, fetcher);
  try {
    return await adapter.quote({
      ...input,
      fromCity: input.fromCity || settings.senderCity || undefined,
      fromAddress: input.fromAddress || settings.senderAddress || undefined,
      tariffCode: input.tariffCode || settings.defaultTariff || undefined,
    });
  } catch (e) {
    mapCarrierError(e);
  }
}

export async function listCarrierPickupPoints(
  db: Db,
  workspaceId: string,
  provider: CarrierProviderId,
  input: CarrierPickupPointsRequest,
  fetcher?: Fetcher,
): Promise<CarrierPickupPoint[]> {
  const { adapter } = await loadCarrierAdapter(db, workspaceId, provider, fetcher);
  try {
    return await adapter.listPickupPoints(input);
  } catch (e) {
    mapCarrierError(e);
  }
}

async function syncCarrierDeliveryStatus(db: Db, ctx: DocCtx, deliveryId: string, nextStatus: DeliveryStatus): Promise<void> {
  const [d] = await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)).limit(1);
  if (!d || d.status === nextStatus) return;
  if (nextStatus === 'assigned') {
    const [meth] = d.methodId ? await db.select({ kind: deliveryMethods.kind }).from(deliveryMethods).where(eq(deliveryMethods.id, d.methodId)).limit(1) : [];
    if (meth?.kind === 'own_courier' && !d.courierMemberId) {
      await db.update(deliveries).set({ status: 'assigned', updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
      await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'delivery.status_changed', entity: 'delivery', recordId: deliveryId, actorId: ctx.memberId, payload: { documentId: d.documentId, from: d.status, to: 'assigned' } });
      return;
    }
    await db.update(deliveries).set({ status: 'assigned', updatedAt: new Date() }).where(eq(deliveries.id, deliveryId));
    await recordEvent(db, { workspaceId: ctx.workspaceId, type: 'delivery.status_changed', entity: 'delivery', recordId: deliveryId, actorId: ctx.memberId, payload: { documentId: d.documentId, from: d.status, to: 'assigned' } });
    return;
  }
  await changeDeliveryStatus(db, ctx, deliveryId, nextStatus, undefined, true);
}

export interface CreateCarrierShipmentInput {
  provider?: CarrierProviderId;
  tariffCode?: string;
  mode?: 'door' | 'pickup';
  pickupPointCode?: string;
  pickupPointAddress?: string;
  lengthCm?: number;
  widthCm?: number;
  heightCm?: number;
  volumeM3?: string;
  places?: number;
  pallets?: number;
  oversized?: boolean;
  rigidPackaging?: boolean;
  updateOurCost?: boolean;
  declaredValue?: string;
  comment?: string;
}

export async function createCarrierShipment(
  db: Db,
  ctx: DocCtx,
  deliveryId: string,
  input: CreateCarrierShipmentInput,
  fetcher?: Fetcher,
) {
  const [d] = await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)).for('update').limit(1);
  if (!d) throw new DomainError(404, 'not_found', 'delivery not found');
  const [existing] = await db.select({ id: deliveryShipments.id }).from(deliveryShipments).where(eq(deliveryShipments.deliveryId, deliveryId)).limit(1);
  if (existing) throw new DomainError(409, 'carrier_shipment_exists', 'A carrier shipment already exists for this delivery');

  const [meth] = d.methodId ? await db.select().from(deliveryMethods).where(eq(deliveryMethods.id, d.methodId)).limit(1) : [];
  const providerRaw = input.provider ?? meth?.carrierProvider;
  if (!providerRaw || !(CARRIER_PROVIDER_IDS as readonly string[]).includes(providerRaw)) {
    throw new DomainError(422, 'carrier_provider_required', 'Select a carrier provider for this delivery or delivery method');
  }
  const provider = providerRaw as CarrierProviderId;
  const { adapter, settings } = await loadCarrierAdapter(db, ctx.workspaceId, provider, fetcher);

  const [doc] = await db.select().from(documents).where(eq(documents.id, d.documentId)).limit(1);
  const [org] = doc?.organizationId ? await db.select().from(organizations).where(eq(organizations.id, doc.organizationId)).limit(1) : [];
  const lineRows = await db
    .select({ name: documentLines.name, qty: documentLines.qty, price: documentLines.price, weightKg: products.weightKg })
    .from(documentLines)
    .leftJoin(products, eq(products.id, documentLines.productId))
    .where(eq(documentLines.documentId, d.documentId));

  const tariffCode = input.tariffCode ?? meth?.carrierTariffCode ?? (settings.defaultTariff || undefined);
  const req: CarrierCreateShipmentRequest = {
    orderNumber: doc?.number || d.id.slice(0, 8),
    tariffCode,
    mode: input.mode ?? (input.pickupPointCode ? 'pickup' : 'door'),
    fromCity: settings.senderCity || undefined,
    fromAddress: settings.senderAddress || org?.actualAddress || org?.legalAddress || undefined,
    senderName: settings.senderName || org?.name || undefined,
    senderPhone: settings.senderPhone || org?.phone || undefined,
    toAddress: input.pickupPointAddress || d.address,
    pickupPointCode: input.pickupPointCode,
    recipientName: d.contactName || 'Получатель',
    recipientPhone: d.contactPhone || '+70000000000',
    recipientEmail: d.contactEmail || undefined,
    weightKg: dec(d.weightKg) > 0n ? d.weightKg : '1.000',
    ...(input.lengthCm !== undefined ? { lengthCm: input.lengthCm } : {}),
    ...(input.widthCm !== undefined ? { widthCm: input.widthCm } : {}),
    ...(input.heightCm !== undefined ? { heightCm: input.heightCm } : {}),
    ...(input.volumeM3 !== undefined ? { volumeM3: input.volumeM3 } : {}),
    ...(input.places !== undefined ? { places: input.places } : {}),
    ...(input.pallets !== undefined ? { pallets: input.pallets } : {}),
    ...(input.oversized !== undefined ? { oversized: input.oversized } : {}),
    ...(input.rigidPackaging !== undefined ? { rigidPackaging: input.rigidPackaging } : {}),
    declaredValue: input.declaredValue ?? doc?.total ?? '0',
    comment: input.comment ?? d.comment,
    items: lineRows.map(l => ({
      name: l.name,
      qty: Math.max(1, Math.round(Number(l.qty) || 1)),
      price: l.price,
      weightKg: l.weightKg ?? undefined,
    })),
  };

  let res;
  try {
    res = await adapter.createShipment(req);
  } catch (e) {
    mapCarrierError(e);
  }

  const now = new Date();
  const [shipment] = await db
    .insert(deliveryShipments)
    .values({
      workspaceId: ctx.workspaceId,
      deliveryId: d.id,
      provider,
      externalId: res.externalId,
      trackingNumber: res.trackingNumber,
      tariffCode: tariffCode ?? null,
      pickupPointCode: input.pickupPointCode ?? null,
      pickupPointAddress: input.pickupPointAddress ?? null,
      carrierStatus: res.status,
      quotedPrice: res.cost ?? d.ourCost,
      trackingHistory: [{ at: now.toISOString(), code: res.status, description: res.status, normalizedStatus: res.normalizedStatus }],
      lastSyncedAt: now,
    })
    .returning();

  if (input.updateOurCost !== false && res.cost !== null) {
    await db.update(deliveries).set({ ourCost: res.cost, updatedAt: now }).where(eq(deliveries.id, d.id));
  }
  if (res.normalizedStatus !== 'new') {
    await syncCarrierDeliveryStatus(db, ctx, d.id, res.normalizedStatus);
  }
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'delivery_shipment.created',
    entity: 'delivery_shipment',
    recordId: shipment!.id,
    actorId: ctx.memberId,
    payload: { deliveryId: d.id, provider, trackingNumber: res.trackingNumber },
  });
  return shipment!;
}

export async function getCarrierLabel(db: Db, ctx: DocCtx, deliveryId: string, fetcher?: Fetcher): Promise<CarrierLabelResult> {
  const [d] = await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)).limit(1);
  if (!d) throw new DomainError(404, 'not_found', 'delivery not found');
  const scope = await courierScope(db, ctx);
  if (scope && d.courierMemberId !== scope) throw new DomainError(404, 'not_found', 'delivery not found');
  const [s] = await db.select().from(deliveryShipments).where(eq(deliveryShipments.deliveryId, deliveryId)).limit(1);
  if (!s) throw new DomainError(404, 'not_found', 'carrier shipment not found');

  if (s.labelData && s.labelMime) {
    if (s.labelMime === 'text/uri-list') return { mime: 'application/pdf', url: s.labelData };
    if (s.labelMime === 'text/html') return { mime: 'text/html', html: s.labelData };
    return { mime: s.labelMime, dataBase64: s.labelData };
  }

  const provider = s.provider as CarrierProviderId;
  const { adapter } = await loadCarrierAdapter(db, ctx.workspaceId, provider, fetcher);
  let label: CarrierLabelResult;
  try {
    label = await adapter.getLabel({ externalId: s.externalId, trackingNumber: s.trackingNumber });
  } catch (e) {
    mapCarrierError(e);
  }

  const cacheMime = label.dataBase64 ? label.mime : label.html ? 'text/html' : label.url ? 'text/uri-list' : null;
  const cacheData = label.dataBase64 ?? label.html ?? label.url ?? null;
  if (cacheMime && cacheData) {
    await db.update(deliveryShipments).set({ labelMime: cacheMime, labelData: cacheData, updatedAt: new Date() }).where(eq(deliveryShipments.id, s.id));
  }
  return label;
}

export async function trackCarrierShipment(
  db: Db,
  ctx: DocCtx,
  deliveryId: string,
  fetcher?: Fetcher,
  options: { rawErrors?: boolean } = {},
) {
  const [d] = await db.select().from(deliveries).where(eq(deliveries.id, deliveryId)).limit(1);
  if (!d) throw new DomainError(404, 'not_found', 'delivery not found');
  const [s] = await db.select().from(deliveryShipments).where(eq(deliveryShipments.deliveryId, deliveryId)).limit(1);
  if (!s) throw new DomainError(404, 'not_found', 'carrier shipment not found');

  const provider = s.provider as CarrierProviderId;
  const { adapter } = await loadCarrierAdapter(db, ctx.workspaceId, provider, fetcher);
  let res;
  try {
    res = await adapter.getTracking({ externalId: s.externalId || undefined, trackingNumber: s.trackingNumber || undefined });
  } catch (e) {
    if (options.rawErrors) throw e;
    mapCarrierError(e);
  }

  const now = new Date();
  const [updated] = await db
    .update(deliveryShipments)
    .set({
      trackingNumber: res.trackingNumber || s.trackingNumber,
      carrierStatus: res.carrierStatus,
      trackingHistory: res.events,
      lastSyncedAt: now,
      updatedAt: now,
    })
    .where(eq(deliveryShipments.id, s.id))
    .returning();

  if (res.normalizedStatus !== 'new' && res.normalizedStatus !== d.status) {
    await syncCarrierDeliveryStatus(db, ctx, d.id, res.normalizedStatus);
  }
  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'delivery_shipment.tracked',
    entity: 'delivery_shipment',
    recordId: s.id,
    actorId: ctx.memberId,
    payload: { deliveryId: d.id, provider, carrierStatus: res.carrierStatus, status: res.normalizedStatus },
  });
  return updated!;
}

export interface ReconcileCarrierInput {
  from: string;
  to: string;
  invoiceNumber?: string;
  lines?: { invoiceNumber?: string; trackingNumber: string; externalId?: string; billedAmount: string; billedAt?: string }[];
}

export async function reconcileCarrierInvoices(
  db: Db,
  ctx: DocCtx,
  provider: CarrierProviderId,
  input: ReconcileCarrierInput,
  fetcher?: Fetcher,
) {
  let lines: CarrierInvoiceLine[];
  if (input.lines) {
    lines = input.lines.map(l => ({
      invoiceNumber: l.invoiceNumber || input.invoiceNumber || '',
      trackingNumber: l.trackingNumber,
      externalId: l.externalId,
      billedAmount: carrierMoney(l.billedAmount),
      billedAt: l.billedAt,
      raw: l,
    }));
  } else {
    const { adapter } = await loadCarrierAdapter(db, ctx.workspaceId, provider, fetcher);
    try {
      lines = await adapter.listInvoices({ from: input.from, to: input.to });
    } catch (e) {
      mapCarrierError(e);
    }
  }

  const shipments = await db
    .select({ s: deliveryShipments, ourCost: deliveries.ourCost })
    .from(deliveryShipments)
    .innerJoin(deliveries, eq(deliveries.id, deliveryShipments.deliveryId))
    .where(eq(deliveryShipments.provider, provider));

  const byTrack = new Map<string, { s: typeof deliveryShipments.$inferSelect; ourCost: string }>();
  const byExt = new Map<string, { s: typeof deliveryShipments.$inferSelect; ourCost: string }>();
  for (const row of shipments) {
    if (row.s.trackingNumber) byTrack.set(row.s.trackingNumber, row);
    if (row.s.externalId) byExt.set(row.s.externalId, row);
  }

  const created = [];
  let matched = 0;
  let mismatch = 0;
  let unmatched = 0;
  let totalExpected = 0n;
  let totalBilled = 0n;
  let totalDiff = 0n;

  for (const line of lines) {
    const match = (line.trackingNumber ? byTrack.get(line.trackingNumber) : undefined) ?? (line.externalId ? byExt.get(line.externalId) : undefined);
    const billed = carrierMoney(line.billedAmount);
    totalBilled += dec(billed);

    let status: 'matched' | 'mismatch' | 'unmatched' = 'unmatched';
    let expectedAmount: string | null = null;
    let diffAmount = billed;
    let shipmentId: string | null = null;

    if (match) {
      shipmentId = match.s.id;
      expectedAmount = match.s.quotedPrice ?? match.ourCost ?? '0.00';
      const diffDec = dec(billed) - dec(expectedAmount);
      diffAmount = fmt(diffDec, 2);
      status = diffDec === 0n ? 'matched' : 'mismatch';
      if (status === 'matched') matched++;
      else mismatch++;
      totalExpected += dec(expectedAmount);
      totalDiff += diffDec;

      const shipRecStatus: CarrierReconcileStatus = status;
      await db
        .update(deliveryShipments)
        .set({ billedAmount: billed, reconcileStatus: shipRecStatus, reconcileDiff: diffAmount, updatedAt: new Date() })
        .where(eq(deliveryShipments.id, match.s.id));
    } else {
      unmatched++;
      totalDiff += dec(billed);
    }

    const [row] = await db
      .insert(deliveryCarrierReconciliations)
      .values({
        workspaceId: ctx.workspaceId,
        provider,
        invoiceNumber: line.invoiceNumber || input.invoiceNumber || '',
        periodFrom: input.from,
        periodTo: input.to,
        trackingNumber: line.trackingNumber,
        externalId: line.externalId ?? null,
        shipmentId,
        expectedAmount,
        billedAmount: billed,
        diffAmount,
        status,
        raw: (line.raw && typeof line.raw === 'object' ? line.raw : {}) as Record<string, unknown>,
      })
      .returning();
    created.push(row!);
  }

  await recordEvent(db, {
    workspaceId: ctx.workspaceId,
    type: 'delivery_carrier_reconciliation.created',
    entity: 'delivery_carrier_reconciliation',
    actorId: ctx.memberId,
    payload: { provider, count: created.length, matched, mismatch, unmatched },
  });

  return {
    items: created,
    summary: {
      total: created.length,
      matched,
      mismatch,
      unmatched,
      totalExpected: fmt(totalExpected, 2),
      totalBilled: fmt(totalBilled, 2),
      totalDiff: fmt(totalDiff, 2),
    },
  };
}

export async function listCarrierReconciliations(
  db: Db,
  q: { provider?: CarrierProviderId; status?: 'matched' | 'mismatch' | 'unmatched'; limit?: number; offset?: number },
) {
  const where = and(
    q.provider ? eq(deliveryCarrierReconciliations.provider, q.provider) : undefined,
    q.status ? eq(deliveryCarrierReconciliations.status, q.status) : undefined,
  );
  const rows = await db
    .select({
      r: deliveryCarrierReconciliations,
      deliveryId: deliveryShipments.deliveryId,
      documentId: deliveries.documentId,
      documentNumber: documents.number,
    })
    .from(deliveryCarrierReconciliations)
    .leftJoin(deliveryShipments, eq(deliveryShipments.id, deliveryCarrierReconciliations.shipmentId))
    .leftJoin(deliveries, eq(deliveries.id, deliveryShipments.deliveryId))
    .leftJoin(documents, eq(documents.id, deliveries.documentId))
    .where(where)
    .orderBy(desc(deliveryCarrierReconciliations.createdAt))
    .limit(q.limit ?? 50)
    .offset(q.offset ?? 0);

  const [{ n } = { n: 0 }] = await db.select({ n: dsql<number>`count(*)::int` }).from(deliveryCarrierReconciliations).where(where);
  return {
    items: rows.map(row => ({
      ...row.r,
      deliveryId: row.deliveryId ?? null,
      documentId: row.documentId ?? null,
      documentNumber: row.documentNumber ?? null,
    })),
    total: n,
  };
}

/** Идентификаторы активных отправлений для фоновой синхронизации трекинга (используется воркером) */
export async function activeCarrierShipmentsForSync(db: Db, staleMinutes = 30) {
  const cutoff = new Date(Date.now() - staleMinutes * 60_000);
  return db
    .select({
      id: deliveryShipments.id,
      workspaceId: deliveryShipments.workspaceId,
      deliveryId: deliveryShipments.deliveryId,
      provider: deliveryShipments.provider,
      lastSyncedAt: deliveryShipments.lastSyncedAt,
    })
    .from(deliveryShipments)
    .innerJoin(deliveries, eq(deliveries.id, deliveryShipments.deliveryId))
    .where(
      and(
        inArray(deliveries.status, ['new', 'assigned', 'in_transit']),
        or(isNull(deliveryShipments.lastSyncedAt), lt(deliveryShipments.lastSyncedAt, cutoff)),
      ),
    )
    .limit(100);
}
