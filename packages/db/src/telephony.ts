/* Звонки и касания CRM (docs/architecture/leads.md). Вебхук определяет воркспейс по токену,
   затем запись звонка, касаний, задач и outbox идёт в транзакции арендатора. */
import { randomBytes } from 'node:crypto';
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import {
  normalizePhone, TELEPHONY_PROVIDERS, type CrmCallsListQuery, type TelephonyClickToCallInput, type TelephonyConnectionUpsert,
  type TelephonyExtensionUpsert, type TelephonyProvider, type TelephonyRingingEvent,
} from '@erp/shared';
import type { Db, Sql } from './client';
import { withContext } from './context';
import type { DocCtx } from './documents';
import { DomainError } from './errors';
import { recordEvent } from './events';
import { insertLead } from './leads';
import { companies, contacts, crmActivities, crmCalls, dealContacts, deals, jobs, leads, members, telephonyConnections, telephonyExtensions } from './schema';
import { deleteSecret, listSecrets, readSecret, setSecret } from './secrets';
import { telephonyAdapters, type ProviderCallEvent, type TelephonyCredentials } from './telephony/adapters';
import { eventDate, secondsBetween } from './telephony/adapters/common';
import { telephonyHttpUrl } from './telephony/http';
import { uuidv7 } from './uuid';

export { audioFileExtension, telephonyAdapters } from './telephony/adapters';
export { readTelephonyBody, telephonyFetch, telephonyHttpUrl } from './telephony/http';

export const TELEPHONY_DOWNLOAD_JOB = 'telephony.download_recording';
export const TELEPHONY_TRANSCRIBE_JOB = 'telephony.transcribe';

export type TelephonyConnection = typeof telephonyConnections.$inferSelect;
export type CrmCall = typeof crmCalls.$inferSelect;
// Reconciliation metadata stays internal to the call row.
type CallMeta = { callbackTaskId?: string; provisionalEnd?: boolean; commandId?: string; ringingSent?: boolean };

const missing = () => new DomainError(404, 'not_found', 'Telephony record not found');
const secretFields = ['apiKeySecret', 'apiSaltSecret', 'sttApiKeySecret'] as const;

function publicConnection(connection: TelephonyConnection, keys: Set<string>) {
  const { apiKeySecret, apiSaltSecret, sttApiKeySecret, ...settings } = connection;
  return {
    ...settings,
    hasApiKey: apiKeySecret !== null && keys.has(apiKeySecret),
    hasApiSalt: apiSaltSecret !== null && keys.has(apiSaltSecret),
    hasSttApiKey: sttApiKeySecret !== null && keys.has(sttApiKeySecret),
  };
}

export async function listTelephonyConnections(db: Db) {
  const rows = await db.select().from(telephonyConnections).orderBy(asc(telephonyConnections.createdAt), asc(telephonyConnections.id));
  const keys = new Set((await listSecrets(db)).map(secret => secret.key));
  return rows.map(row => publicConnection(row, keys));
}

export async function getTelephonyConnection(db: Db, id: string, lock = false) {
  const query = db.select().from(telephonyConnections).where(eq(telephonyConnections.id, id)).limit(1);
  const [row] = await (lock ? query.for('no key update') : query);
  return row ?? null;
}

function validateEndpoint(raw: string | null | undefined) {
  if (raw == null) return;
  try {
    const url = telephonyHttpUrl(raw);
    if (url.hash) throw new Error();
  } catch {
    throw new DomainError(422, 'invalid_telephony_url', 'Telephony endpoints must use HTTP(S) without embedded credentials or fragments');
  }
}

export async function saveTelephonyConnection(db: Db, ctx: DocCtx, input: TelephonyConnectionUpsert) {
  const { id, apiKey, apiSalt, sttApiKey, ...settings } = input;
  validateEndpoint(settings.apiUrl);
  validateEndpoint(settings.sttBaseUrl);
  if (settings.sttBaseUrl && new URL(settings.sttBaseUrl).search) {
    throw new DomainError(422, 'invalid_telephony_url', 'The STT base URL must not contain a query string');
  }

  const current = id ? await getTelephonyConnection(db, id, true) : null;
  if (id && !current) throw missing();
  if (current && current.provider !== settings.provider) {
    throw new DomainError(422, 'telephony_provider_immutable', 'Create a connection to use a different telephony provider');
  }
  const connectionId = current?.id ?? uuidv7();
  const keys = new Set((await listSecrets(db)).map(secret => secret.key));
  if (current && (
    (current.apiKeySecret && keys.has(current.apiKeySecret) && settings.apiUrl !== undefined && settings.apiUrl !== current.apiUrl && apiKey === undefined) ||
    (current.sttApiKeySecret && keys.has(current.sttApiKeySecret) && settings.sttBaseUrl !== undefined && settings.sttBaseUrl !== current.sttBaseUrl && sttApiKey === undefined)
  )) {
    throw new DomainError(422, 'telephony_key_required', 'Provide or clear the key when changing its endpoint');
  }
  const secretValues = { apiKeySecret: apiKey, apiSaltSecret: apiSalt, sttApiKeySecret: sttApiKey };
  const secrets = {
    apiKeySecret: current?.apiKeySecret ?? null,
    apiSaltSecret: current?.apiSaltSecret ?? null,
    sttApiKeySecret: current?.sttApiKeySecret ?? null,
  };
  for (const [index, field] of secretFields.entries()) {
    const value = secretValues[field];
    if (value === undefined) continue;
    const key = secrets[field] ?? `telephony.${connectionId}.${index}`;
    if (value) {
      await setSecret(db, ctx, key, value);
      keys.add(key);
      secrets[field] = key;
    } else {
      if (keys.delete(key)) await deleteSecret(db, ctx, key);
      secrets[field] = null;
    }
  }

  const patch = { ...settings, ...secrets, updatedAt: new Date() };
  const [row] = current
    ? await db.update(telephonyConnections).set(patch).where(eq(telephonyConnections.id, connectionId)).returning()
    : await db.insert(telephonyConnections).values({
      ...patch, id: connectionId, workspaceId: ctx.workspaceId, webhookToken: randomBytes(32).toString('base64url'),
    }).returning();
  return publicConnection(row!, keys);
}

export async function deleteTelephonyConnection(db: Db, ctx: DocCtx, id: string) {
  const [row] = await db.delete(telephonyConnections).where(eq(telephonyConnections.id, id)).returning();
  if (!row) throw missing();
  const keys = new Set((await listSecrets(db)).map(secret => secret.key));
  for (const field of secretFields) {
    const key = row[field];
    if (key && keys.has(key)) await deleteSecret(db, ctx, key);
  }
}

/** Системный поиск возвращает только идентификаторы. Дальнейшее чтение проходит через RLS. */
export async function findTelephonyConnectionByToken(pool: Sql, provider: TelephonyProvider, token: string) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  return withContext(pool, {}, async db => {
    const [row] = await db.select({ id: telephonyConnections.id, workspaceId: telephonyConnections.workspaceId })
      .from(telephonyConnections).where(and(eq(telephonyConnections.provider, provider), eq(telephonyConnections.webhookToken, token), eq(telephonyConnections.enabled, true)));
    return row ?? null;
  }, 'app_worker');
}

export async function readTelephonyCredentials(db: Db, connection: TelephonyConnection): Promise<TelephonyCredentials> {
  const { workspaceId, apiUrl, webhookToken, apiKeySecret, apiSaltSecret } = connection;
  const apiKey = apiKeySecret ? await readSecret(db, workspaceId, apiKeySecret) : null;
  const apiSalt = apiSaltSecret ? await readSecret(db, workspaceId, apiSaltSecret) : null;
  // A removed secret must never silently enable token-only Generic webhook authentication.
  if ((apiKeySecret && !apiKey) || (apiSaltSecret && !apiSalt)) {
    throw new DomainError(422, 'telephony_secret_missing', 'A configured telephony secret is missing');
  }
  return { apiUrl, webhookToken, apiKey, apiSalt };
}

export function listTelephonyExtensions(db: Db) {
  return db.select().from(telephonyExtensions).orderBy(asc(telephonyExtensions.extension), asc(telephonyExtensions.id));
}

export async function saveTelephonyExtension(db: Db, workspaceId: string, input: TelephonyExtensionUpsert) {
  const [row] = await db.insert(telephonyExtensions).values({ workspaceId, ...input }).onConflictDoUpdate({
    target: [telephonyExtensions.workspaceId, telephonyExtensions.connectionId, telephonyExtensions.extension],
    set: { memberId: input.memberId, sipLogin: input.sipLogin },
  }).returning();
  return row!;
}

export async function deleteTelephonyExtension(db: Db, id: string) {
  const [row] = await db.delete(telephonyExtensions).where(eq(telephonyExtensions.id, id)).returning({ id: telephonyExtensions.id });
  if (!row) throw missing();
}

async function extensionOf(db: Db, connectionId: string, extension: string | null) {
  if (!extension) return null;
  const [row] = await db.select({ memberId: telephonyExtensions.memberId, extension: telephonyExtensions.extension }).from(telephonyExtensions)
    .innerJoin(members, and(eq(members.id, telephonyExtensions.memberId), eq(members.workspaceId, telephonyExtensions.workspaceId)))
    .where(and(eq(telephonyExtensions.connectionId, connectionId),
      or(eq(telephonyExtensions.extension, extension), eq(telephonyExtensions.sipLogin, extension)), eq(members.status, 'active')))
    .orderBy(desc(eq(telephonyExtensions.extension, extension)), asc(telephonyExtensions.id)).limit(1);
  return row ?? null;
}

/** SQL equivalent of normalizePhone for contacts, which don't have a phone_norm column. */
function contactPhoneNorm() {
  const digits = sql`regexp_replace(${contacts.phone}, '\\D', '', 'g')`;
  return sql`case
    when ltrim(${contacts.phone}) like '+%' and length(${digits}) between 8 and 15 then '+' || ${digits}
    when ltrim(${contacts.phone}) like '+%' then ''
    when length(${digits}) = 10 then '+7' || ${digits}
    when ${digits} ~ '^[78][0-9]{10}$' then '+7' || right(${digits}, 10)
    when length(${digits}) between 7 and 15 then '+' || ${digits}
    else '' end`;
}

async function findCallClient(db: Db, phoneNorm: string) {
  if (!phoneNorm) return { contact: null, lead: null, company: null, deal: null, ownerId: null };
  const [lead] = await db.select({ id: leads.id, name: leads.name, ownerId: leads.ownerId, companyId: leads.companyId, contactId: leads.contactId, dealId: leads.dealId })
    .from(leads).where(and(eq(leads.phoneNorm, phoneNorm), isNull(leads.archivedAt)))
    .orderBy(desc(isNull(leads.convertedAt)), desc(leads.updatedAt), asc(leads.id)).limit(1);
  const [contact] = await db.select({ id: contacts.id, name: contacts.name, ownerId: contacts.ownerId, companyId: contacts.companyId })
    .from(contacts).where(and(isNull(contacts.archivedAt), or(
      sql`${contactPhoneNorm()} = ${phoneNorm}`, lead?.contactId ? eq(contacts.id, lead.contactId) : undefined,
    ))).orderBy(desc(sql`${contactPhoneNorm()} = ${phoneNorm}`), desc(contacts.updatedAt), asc(contacts.id)).limit(1);
  const companyId = contact?.companyId ?? lead?.companyId;
  const contactDeal = contact ? exists(db.select({ id: dealContacts.dealId }).from(dealContacts)
    .where(and(eq(dealContacts.workspaceId, deals.workspaceId), eq(dealContacts.dealId, deals.id), eq(dealContacts.contactId, contact.id)))) : undefined;
  const dealMatch = or(contactDeal, companyId ? eq(deals.companyId, companyId) : undefined, lead?.dealId ? eq(deals.id, lead.dealId) : undefined);
  const [deal] = dealMatch ? await db.select({ id: deals.id, title: deals.name, companyId: deals.companyId, ownerId: deals.ownerId })
    .from(deals).where(and(isNull(deals.archivedAt), dealMatch))
    .orderBy(desc(isNull(deals.closedAt)), ...(contactDeal ? [desc(contactDeal)] : []), desc(deals.updatedAt), asc(deals.id)).limit(1) : [];
  const resolvedCompanyId = companyId ?? deal?.companyId;
  const [company] = resolvedCompanyId ? await db.select({ id: companies.id, name: companies.name, ownerId: companies.ownerId })
    .from(companies).where(and(eq(companies.id, resolvedCompanyId), isNull(companies.archivedAt))).limit(1) : [];
  return {
    contact: contact ? { id: contact.id, name: contact.name } : null,
    lead: lead ? { id: lead.id, name: lead.name } : null,
    company: company ? { id: company.id, name: company.name } : null,
    deal: deal ? { id: deal.id, title: deal.title } : null,
    ownerId: contact?.ownerId ?? lead?.ownerId ?? deal?.ownerId ?? company?.ownerId ?? null,
  };
}

export async function routeTelephonyCaller(db: Db, connection: TelephonyConnection, phone: string): Promise<{ user?: string }> {
  if (!connection.smartRouting) return {};
  const client = await findCallClient(db, normalizePhone(phone));
  if (!client.ownerId) return {};
  const [extension] = await db.select({ extension: telephonyExtensions.extension }).from(telephonyExtensions)
    .innerJoin(members, and(eq(members.id, telephonyExtensions.memberId), eq(members.workspaceId, telephonyExtensions.workspaceId)))
    .where(and(eq(telephonyExtensions.connectionId, connection.id), eq(telephonyExtensions.memberId, client.ownerId), eq(members.status, 'active')))
    .orderBy(asc(telephonyExtensions.createdAt), asc(telephonyExtensions.id)).limit(1);
  return extension ? { user: extension.extension } : {};
}

const callMeta = (call: CrmCall | undefined): CallMeta => (call?.rawPayload ?? {}) as CallMeta;

async function lockCallKey(db: Db, workspaceId: string, provider: TelephonyProvider, externalId: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`telephony:${workspaceId}:${provider}:${externalId}`}, 0))`);
}

async function callByExternalId(db: Db, workspaceId: string, provider: TelephonyProvider, externalId: string) {
  const [call] = await db.select().from(crmCalls).where(and(eq(crmCalls.workspaceId, workspaceId), eq(crmCalls.provider, provider), eq(crmCalls.externalId, externalId)))
    .limit(1).for('update');
  return call;
}

const activityEvent = (db: Db, workspaceId: string, id: string, action: 'created' | 'updated' | 'deleted') =>
  recordEvent(db, { workspaceId, type: `crm_activity.${action}`, entity: 'crm_activity', recordId: id });

export async function recordTelephonyUpdate(db: Db, call: Pick<CrmCall, 'id' | 'workspaceId' | 'memberId'>) {
  await recordEvent(db, { workspaceId: call.workspaceId, type: 'telephony.updated', entity: 'telephony', recordId: call.id, actorId: call.memberId });
}

async function writeCallActivity(db: Db, call: CrmCall, meta: CallMeta, autoTaskOnMissed: boolean, clientOwnerId?: string | null) {
  const { workspaceId, leadId, companyId, contactId, dealId, id: callId } = call;
  const links = { leadId, companyId, contactId, dealId };
  const phone = call.direction === 'in' ? call.fromNumber : call.toNumber;
  const direction = call.direction === 'in' ? 'Входящий' : 'Исходящий';
  const subject = call.status === 'missed' ? `Пропущенный звонок ${phone}`.trim() : `${direction} звонок ${phone}`.trim();
  const fields = { ...links, subject, authorId: call.memberId };
  let activityId = call.activityId;
  if (activityId) {
    const [updated] = await db.update(crmActivities).set({ ...fields, updatedAt: new Date() }).where(eq(crmActivities.id, activityId)).returning({ id: crmActivities.id });
    activityId = updated?.id ?? null;
    if (activityId) await activityEvent(db, workspaceId, activityId, 'updated');
  }
  if (!activityId) {
    const [row] = await db.insert(crmActivities).values({
      workspaceId, ...fields, type: 'call', system: true, body: call.aiSummary,
    }).returning({ id: crmActivities.id });
    activityId = row!.id;
    await activityEvent(db, workspaceId, activityId, 'created');
  }
  if (call.status === 'missed' && autoTaskOnMissed && !meta.callbackTaskId) {
    const [task] = await db.insert(crmActivities).values({
      workspaceId, ...links, authorId: call.memberId ?? clientOwnerId ?? null, type: 'task', subject: 'Перезвонить', body: phone || null,
      done: false, dueDate: new Date().toISOString().slice(0, 10),
    }).returning({ id: crmActivities.id });
    meta.callbackTaskId = task!.id;
    await activityEvent(db, workspaceId, task!.id, 'created');
  }
  if (call.status !== 'missed' && meta.callbackTaskId) {
    const [removed] = await db.delete(crmActivities).where(and(eq(crmActivities.id, meta.callbackTaskId), eq(crmActivities.done, false)))
      .returning({ id: crmActivities.id });
    if (removed) await activityEvent(db, workspaceId, removed.id, 'deleted');
    delete meta.callbackTaskId;
  }
  const [updated] = await db.update(crmCalls).set({ activityId, rawPayload: meta }).where(eq(crmCalls.id, callId)).returning();
  return updated!;
}

export async function processTelephonyEvent(db: Db, connection: TelephonyConnection, event: ProviderCallEvent) {
  const { workspaceId, provider } = connection;
  const { externalId } = event;
  if (event.commandId && event.commandId !== externalId) await lockCallKey(db, workspaceId, provider, event.commandId);
  await lockCallKey(db, workspaceId, provider, externalId);
  let current = await callByExternalId(db, workspaceId, provider, externalId);
  let pendingLinks: Partial<CrmCall> = {};
  if (event.commandId && event.commandId !== externalId) {
    const pending = await callByExternalId(db, workspaceId, provider, event.commandId);
    if (pending?.connectionId === connection.id && !pending.endedAt) {
      if (!current) {
        await db.update(crmCalls).set({ externalId }).where(eq(crmCalls.id, pending.id));
        current = { ...pending, externalId };
      } else if (!pending.activityId && !hasRecordingSource(pending) && (!current.connectionId || current.connectionId === connection.id)) {
        const { leadId, contactId, companyId, dealId } = pending;
        pendingLinks = { leadId, contactId, companyId, dealId };
        await db.delete(crmCalls).where(eq(crmCalls.id, pending.id));
      }
    }
  }
  // The schema identifies a provider call per workspace. Keep another connection's row intact on a collision.
  if (current?.connectionId && current.connectionId !== connection.id) {
    throw new DomainError(409, 'telephony_call_conflict', 'This external call ID belongs to another connection');
  }

  const meta = callMeta(current);
  if (event.commandId) meta.commandId = event.commandId;
  const ended = Boolean(current?.endedAt && !meta.provisionalEnd);
  const provisional = event.provisionalEnd === true;
  const wasAnswered = current?.status === 'answered';
  const patchEnded = event.event === 'ended' && (!provisional || (!ended && !wasAnswered));
  const patchAnswered = event.event === 'answered' && !ended;
  const patchRinging = event.event === 'ringing' && !ended && (!current || current.status === 'ringing');
  const canAdvance = patchEnded || patchAnswered || patchRinging;
  const details = canAdvance || !current?.phoneNorm;
  const status = patchEnded && event.inferEndedStatus && wasAnswered ? 'answered' : canAdvance ? event.status : current?.status ?? 'ringing';
  const now = new Date();
  const startedAt = (details && (!patchRinging || !current?.startedAt || (event.startedAt && event.startedAt < current.startedAt))
    ? event.startedAt : undefined) ?? current?.startedAt ?? event.answeredAt ?? event.endedAt ?? now;
  const answeredAt = (patchEnded ? event.answeredAt : undefined) ?? current?.answeredAt ?? (patchAnswered ? event.answeredAt ?? now : undefined);
  const calculatedEnd = event.durationSec === undefined ? undefined : new Date(startedAt.getTime() + event.durationSec * 1000);
  const endedAt = patchEnded ? event.endedAt ?? current?.endedAt ?? calculatedEnd ?? now
    : patchAnswered && meta.provisionalEnd ? null : current?.endedAt;
  if (patchEnded || patchAnswered) meta.provisionalEnd = patchEnded && provisional;

  const extension = canAdvance || !current?.extension ? event.extension ?? current?.extension ?? null : current.extension;
  const mapping = await extensionOf(db, connection.id, extension);
  const phoneNorm = (details ? normalizePhone(event.clientPhone) : '') || current?.phoneNorm || '';
  if (patchEnded && connection.autoCreateLead && phoneNorm && !current?.leadId && !current?.contactId && !current?.dealId) {
    // Concurrent calls from the same number reuse the first auto-created lead.
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`telephony-lead:${workspaceId}:${phoneNorm}`}, 0))`);
  }
  const client = await findCallClient(db, phoneNorm);
  const memberId = mapping?.memberId ?? current?.memberId ?? null;
  let leadId = pendingLinks.leadId ?? current?.leadId ?? client.lead?.id ?? null;
  const contactId = pendingLinks.contactId ?? current?.contactId ?? client.contact?.id ?? null;
  const companyId = pendingLinks.companyId ?? current?.companyId ?? client.company?.id ?? null;
  const dealId = pendingLinks.dealId ?? current?.dealId ?? client.deal?.id ?? null;
  if (patchEnded && connection.autoCreateLead && phoneNorm && !leadId && !contactId && !companyId && !dealId) {
    const lead = await insertLead(db, { workspaceId, memberId: null }, { name: `Звонок ${phoneNorm}`, phone: phoneNorm, source: 'Звонок', ownerId: memberId });
    leadId = lead.id;
  }

  const recordingExternalId = current?.recordingExternalId ?? event.recordingExternalId;
  const recordingUrl = current?.recordingStatus === 'ready' ? current.recordingUrl : event.recordingUrl ?? current?.recordingUrl;
  const fields = {
    connectionId: connection.id, direction: details ? event.direction : current!.direction, status, phoneNorm,
    fromNumber: (details && event.fromNumber) || current?.fromNumber || event.fromNumber,
    toNumber: (details && event.toNumber) || current?.toNumber || event.toNumber,
    extension: mapping?.extension ?? extension, memberId,
    leadId, companyId, contactId, dealId, endedAt,
    startedAt, answeredAt,
    durationSec: (patchEnded ? event.durationSec ?? secondsBetween(startedAt, endedAt ?? undefined) : canAdvance ? event.durationSec : undefined) ?? current?.durationSec ?? 0,
    talkSec: (patchEnded ? event.talkSec ?? secondsBetween(answeredAt, endedAt ?? undefined) : canAdvance ? event.talkSec : undefined) ?? current?.talkSec ?? 0,
    recordingExternalId, recordingUrl, rawPayload: meta, updatedAt: now,
  };
  const ringing = patchRinging && fields.direction === 'in' && status === 'ringing'
    && (!meta.ringingSent || current?.fromNumber !== fields.fromNumber || current.extension !== fields.extension || current.memberId !== memberId);
  if (ringing) meta.ringingSent = true;
  const [saved] = await db.insert(crmCalls).values({ workspaceId, provider, externalId, ...fields })
    .onConflictDoUpdate({ target: [crmCalls.workspaceId, crmCalls.provider, crmCalls.externalId], set: fields }).returning();
  let call = saved!;
  const linksChanged = current?.leadId !== leadId || current?.contactId !== contactId || current?.companyId !== companyId || current?.dealId !== dealId;
  if (patchEnded || (call.activityId && (linksChanged || patchAnswered))) {
    call = await writeCallActivity(db, call, meta, connection.autoTaskOnMissed, client.ownerId);
  }
  if (connection.downloadRecordings && (call.recordingStatus === 'none' || (call.recordingStatus === 'failed' && recordingUrl !== current?.recordingUrl))
    && hasRecordingSource(call)) {
    await queueCallJob(db, call, TELEPHONY_DOWNLOAD_JOB, call.recordingStatus !== 'failed');
    await db.update(crmCalls).set({ recordingStatus: 'pending' }).where(eq(crmCalls.id, call.id));
    call.recordingStatus = 'pending';
  }
  if (ringing) {
    const payload: TelephonyRingingEvent = {
      callId: call.id, direction: call.direction, status: call.status, phone: call.fromNumber,
      extension: call.extension, memberId: call.memberId, contact: client.contact, lead: client.lead, deal: client.deal, company: client.company,
    };
    await recordEvent(db, { workspaceId, type: 'telephony.ringing', entity: 'telephony', recordId: call.id, actorId: memberId, realtimePayload: payload });
  }
  await recordTelephonyUpdate(db, call);
  return call;
}

export function publicTelephonyCall(call: CrmCall) {
  const { rawPayload: _rawPayload, recordingUrl: _recordingUrl, recordingExternalId: _recordingExternalId, recordingS3Key: _recordingS3Key, ...publicFields } = call;
  return publicFields;
}

function visibleCalls(db: Db) {
  const owners = sql`(select app_visible_owner_ids())`;
  return or(
    sql`${owners} is null`, sql`${crmCalls.memberId} = any(${owners}::uuid[])`,
    and(isNull(crmCalls.dealId), isNull(crmCalls.contactId), isNull(crmCalls.companyId), isNull(crmCalls.leadId)),
    exists(db.select({ id: deals.id }).from(deals).where(eq(deals.id, crmCalls.dealId))),
    exists(db.select({ id: contacts.id }).from(contacts).where(eq(contacts.id, crmCalls.contactId))),
    exists(db.select({ id: companies.id }).from(companies).where(eq(companies.id, crmCalls.companyId))),
    exists(db.select({ id: leads.id }).from(leads).where(eq(leads.id, crmCalls.leadId))),
  );
}

export async function getCall(db: Db, id: string, lock = false) {
  const query = db.select().from(crmCalls).where(and(eq(crmCalls.id, id), visibleCalls(db))).limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw missing();
  return row;
}

function filterCalls(query: Partial<CrmCallsListQuery>): SQL | undefined {
  const from = eventDate(query.from);
  const to = eventDate(query.to);
  if ((query.from && !from) || (query.to && !to)) throw new DomainError(400, 'invalid_telephony_date', 'Invalid call date range');
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(query.to!)) to.setUTCHours(23, 59, 59, 999);
  const q = query.q?.replace(/[\\%_]/g, '\\$&');
  const phone = normalizePhone(query.q);
  return and(
    query.direction ? eq(crmCalls.direction, query.direction) : undefined,
    query.status ? eq(crmCalls.status, query.status) : undefined,
    query.memberId ? eq(crmCalls.memberId, query.memberId) : undefined,
    query.leadId ? eq(crmCalls.leadId, query.leadId) : undefined,
    query.contactId ? eq(crmCalls.contactId, query.contactId) : undefined,
    query.companyId ? eq(crmCalls.companyId, query.companyId) : undefined,
    query.dealId ? eq(crmCalls.dealId, query.dealId) : undefined,
    from ? gte(crmCalls.startedAt, from) : undefined,
    to ? lte(crmCalls.startedAt, to) : undefined,
    q ? or(ilike(crmCalls.fromNumber, `%${q}%`), ilike(crmCalls.toNumber, `%${q}%`),
      ilike(crmCalls.phoneNorm, `%${q}%`), phone ? eq(crmCalls.phoneNorm, phone) : undefined) : undefined,
  );
}

export async function listCalls(db: Db, query: CrmCallsListQuery) {
  const where = and(visibleCalls(db), filterCalls(query));
  const items = await db.select({
    id: crmCalls.id, workspaceId: crmCalls.workspaceId, connectionId: crmCalls.connectionId, provider: crmCalls.provider,
    externalId: crmCalls.externalId, direction: crmCalls.direction, status: crmCalls.status,
    fromNumber: crmCalls.fromNumber, toNumber: crmCalls.toNumber, phoneNorm: crmCalls.phoneNorm,
    extension: crmCalls.extension, memberId: crmCalls.memberId, leadId: crmCalls.leadId, contactId: crmCalls.contactId,
    companyId: crmCalls.companyId, dealId: crmCalls.dealId, activityId: crmCalls.activityId,
    startedAt: crmCalls.startedAt, answeredAt: crmCalls.answeredAt, endedAt: crmCalls.endedAt,
    durationSec: crmCalls.durationSec, talkSec: crmCalls.talkSec, recordingMime: crmCalls.recordingMime,
    recordingSize: crmCalls.recordingSize, recordingStatus: crmCalls.recordingStatus, transcriptStatus: crmCalls.transcriptStatus,
    aiSummaryStatus: crmCalls.aiSummaryStatus, createdAt: crmCalls.createdAt, updatedAt: crmCalls.updatedAt,
  }).from(crmCalls).where(where).orderBy(desc(crmCalls.startedAt), desc(crmCalls.id)).limit(query.limit).offset(query.offset);
  const stats = await getCallStats(db, query);
  return { items, total: stats.total, limit: query.limit, offset: query.offset, stats };
}

export async function getCallStats(db: Db, query: Partial<CrmCallsListQuery> = {}) {
  const countIf = (condition: SQL) => sql<number>`count(*) filter (where ${condition})`.mapWith(Number);
  const [stats] = await db.select({
    total: count(),
    inbound: countIf(eq(crmCalls.direction, 'in')),
    outbound: countIf(eq(crmCalls.direction, 'out')),
    answered: countIf(eq(crmCalls.status, 'answered')),
    missed: countIf(eq(crmCalls.status, 'missed')),
    busy: countIf(eq(crmCalls.status, 'busy')),
    failed: countIf(eq(crmCalls.status, 'failed')),
    durationSec: sql<number>`coalesce(sum(${crmCalls.durationSec}), 0)`.mapWith(Number),
    talkSec: sql<number>`coalesce(sum(${crmCalls.talkSec}), 0)`.mapWith(Number),
  }).from(crmCalls).where(and(visibleCalls(db), filterCalls(query)));
  return stats!;
}

export async function decorateActivitiesWithCalls<T extends { id: string }>(db: Db, activities: T[]) {
  if (!activities.length) return [];
  const calls = await db.select({
    id: crmCalls.id, activityId: crmCalls.activityId, direction: crmCalls.direction, status: crmCalls.status,
    fromNumber: crmCalls.fromNumber, toNumber: crmCalls.toNumber, phoneNorm: crmCalls.phoneNorm, durationSec: crmCalls.durationSec,
    talkSec: crmCalls.talkSec, recordingStatus: crmCalls.recordingStatus, transcriptStatus: crmCalls.transcriptStatus,
    aiSummaryStatus: crmCalls.aiSummaryStatus,
  }).from(crmCalls).where(and(visibleCalls(db), inArray(crmCalls.activityId, activities.map(activity => activity.id))));
  const byActivity = new Map(calls.map(({ activityId, ...call }) => [activityId, call]));
  return activities.map(activity => ({ ...activity, call: byActivity.get(activity.id) ?? null }));
}

export function hasRecordingSource(call: Pick<CrmCall, 'provider' | 'recordingExternalId' | 'recordingUrl'>) {
  return Boolean(call.provider === 'mango' ? call.recordingExternalId : call.recordingUrl);
}

/** Callers hold the call's row lock (or have just inserted it) while checking and enqueuing. */
export async function queueCallJob(db: Db, call: Pick<CrmCall, 'workspaceId' | 'id'>, type: typeof TELEPHONY_DOWNLOAD_JOB | typeof TELEPHONY_TRANSCRIBE_JOB, includeRunning = true) {
  const [active] = await db.select({ id: jobs.id }).from(jobs).where(and(
    eq(jobs.workspaceId, call.workspaceId), eq(jobs.type, type), inArray(jobs.status, includeRunning ? ['queued', 'running'] : ['queued']),
    sql`${jobs.payload}->>'callId' = ${call.id}`,
  )).limit(1);
  if (active) return active.id;
  const [job] = await db.insert(jobs).values({
    workspaceId: call.workspaceId, type, queue: 'telephony', payload: { callId: call.id },
  }).returning({ id: jobs.id });
  return job!.id;
}

export async function enqueueTranscribe(db: Db, callId: string) {
  const call = await getCall(db, callId, true);
  if (call.transcriptStatus === 'ready' && call.aiSummaryStatus === 'ready') return { call: publicTelephonyCall(call), jobId: null };
  const download = !call.recordingS3Key && call.transcriptStatus !== 'ready';
  if (download && (!hasRecordingSource(call) || !call.connectionId)) {
    throw new DomainError(409, 'telephony_recording_unavailable', 'No recording is available for transcription');
  }
  // A running job may already have committed its last phase or its terminal failure.
  const includeRunning = download ? call.recordingStatus !== 'failed'
    : call.transcriptStatus !== 'failed' && (call.transcriptStatus !== 'ready' || call.aiSummaryStatus === 'pending');
  const jobId = await queueCallJob(db, call, download ? TELEPHONY_DOWNLOAD_JOB : TELEPHONY_TRANSCRIBE_JOB, includeRunning);
  const [updated] = await db.update(crmCalls).set({
    ...(download && { recordingStatus: 'pending' as const }),
    ...(call.transcriptStatus !== 'ready' && { transcriptStatus: 'pending' as const }),
    ...(call.aiSummaryStatus !== 'ready' && { aiSummaryStatus: 'pending' as const }),
    updatedAt: new Date(),
  }).where(eq(crmCalls.id, call.id)).returning();
  await recordTelephonyUpdate(db, updated!);
  return { call: publicTelephonyCall(updated!), jobId };
}

export async function clickToCall(db: Db, ctx: DocCtx, input: TelephonyClickToCallInput) {
  const phone = normalizePhone(input.phone);
  if (!phone && !/^\d{3,6}$/.test(input.phone)) throw new DomainError(422, 'invalid_phone', 'Enter a phone number or an internal extension');
  const [mapping] = ctx.memberId ? await db.select({ connection: telephonyConnections, extension: telephonyExtensions }).from(telephonyExtensions)
    .innerJoin(telephonyConnections, and(eq(telephonyConnections.workspaceId, telephonyExtensions.workspaceId), eq(telephonyConnections.id, telephonyExtensions.connectionId)))
    .where(and(eq(telephonyExtensions.memberId, ctx.memberId), eq(telephonyConnections.enabled, true),
      input.connectionId
        ? eq(telephonyConnections.id, input.connectionId)
        : or(eq(telephonyConnections.provider, 'mango'), isNotNull(telephonyConnections.apiUrl))))
    .orderBy(asc(telephonyConnections.createdAt), asc(telephonyExtensions.createdAt), asc(telephonyExtensions.id)).limit(1) : [];
  if (!mapping) throw new DomainError(422, 'telephony_extension_required', 'An extension on an enabled telephony connection is required');
  const { connection, extension } = mapping;
  const { leadId, contactId, companyId, dealId } = input;
  const [lead, contact, company, deal] = await Promise.all([
    leadId ? db.select({ id: leads.id }).from(leads).where(and(eq(leads.id, leadId), isNull(leads.archivedAt))) : [],
    contactId ? db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), isNull(contacts.archivedAt))) : [],
    companyId ? db.select({ id: companies.id }).from(companies).where(and(eq(companies.id, companyId), isNull(companies.archivedAt))) : [],
    dealId ? db.select({ id: deals.id }).from(deals).where(and(eq(deals.id, dealId), isNull(deals.archivedAt))) : [],
  ]);
  if ((leadId && !lead.length) || (contactId && !contact.length) || (companyId && !company.length) || (dealId && !deal.length)) throw missing();
  const credentials = await readTelephonyCredentials(db, connection);
  const commandId = uuidv7();
  const result = await telephonyAdapters[connection.provider].initiateCall(credentials, {
    commandId, phone: phone || input.phone, extension: extension.extension, sipLogin: extension.sipLogin,
  });
  const links = {
    ...(leadId ? { leadId } : {}), ...(contactId ? { contactId } : {}),
    ...(companyId ? { companyId } : {}), ...(dealId ? { dealId } : {}),
  };
  if (!result.externalId) return { ok: true as const, commandId, callId: null };
  const externalId = result.externalId;
  await lockCallKey(db, ctx.workspaceId, connection.provider, commandId);
  if (externalId !== commandId) await lockCallKey(db, ctx.workspaceId, connection.provider, externalId);
  const [existing] = await db.select().from(crmCalls).where(and(eq(crmCalls.workspaceId, ctx.workspaceId), eq(crmCalls.connectionId, connection.id),
    or(eq(crmCalls.externalId, externalId), sql`${crmCalls.rawPayload}->>'commandId' = ${commandId}`))).limit(1).for('update');
  if (existing) {
    const [linked] = await db.update(crmCalls).set({
      ...links,
      fromNumber: existing.fromNumber || extension.extension,
      toNumber: existing.toNumber || phone || input.phone,
      phoneNorm: existing.phoneNorm || phone,
      memberId: existing.memberId ?? ctx.memberId,
      extension: existing.extension ?? extension.extension,
      updatedAt: new Date(),
    }).where(eq(crmCalls.id, existing.id)).returning();
    if (linked?.activityId) await writeCallActivity(db, linked, callMeta(linked), connection.autoTaskOnMissed);
    await recordTelephonyUpdate(db, linked!);
    return { ok: true as const, commandId, callId: existing.id };
  }
  const [created] = await db.insert(crmCalls).values({
    workspaceId: ctx.workspaceId, connectionId: connection.id, provider: connection.provider, externalId,
    direction: 'out', status: 'ringing', fromNumber: extension.extension, toNumber: phone || input.phone,
    phoneNorm: phone, extension: extension.extension, memberId: ctx.memberId, ...links,
  }).onConflictDoNothing().returning();
  if (created) await recordTelephonyUpdate(db, created);
  return { ok: true as const, commandId, callId: created?.id ?? null };
}

export const isTelephonyProvider = (value: string): value is TelephonyProvider => TELEPHONY_PROVIDERS.some(provider => provider === value);
