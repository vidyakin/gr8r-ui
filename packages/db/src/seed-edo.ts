/* Демо-сид модуля ЭДО на FakeEdoAdapter: подключение, исходящие и входящий УПД 5.03 (задача #1532). */
import { and, eq, isNull } from 'drizzle-orm';
import { buildUpdXml, encodeCp1251 } from '@erp/shared';
import type { Db } from './client';
import { edoObjectKey } from './edo/outgoing';
import { getFileStore } from './file-store';
import { edoConnections, edoCounterpartyBoxes, edoDocuments, edoEvents, edoSyncRuns, organizations } from './schema';

export interface EdoSeedOptions {
  customerId?: string;
  supplierId?: string;
  log?: (msg: string) => void;
}

/** Идемпотентный демо-сценарий ЭДО для воркспейса */
export async function seedEdo(db: Db, wsId: string, memberId: string, opts: EdoSeedOptions = {}): Promise<void> {
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name, inn: organizations.inn, kpp: organizations.kpp })
    .from(organizations)
    .where(and(eq(organizations.workspaceId, wsId), isNull(organizations.archivedAt)))
    .limit(1);
  if (!org) return;

  const now = new Date();
  const [conn] = await db
    .insert(edoConnections)
    .values({
      workspaceId: wsId,
      organizationId: org.id,
      provider: 'fake',
      env: 'sandbox',
      enabled: true,
      boxId: 'fake-box-demo-org',
      fnsParticipantId: '2BM-DEMO-FUTUREERP',
      syncEnabled: true,
      syncIntervalMin: 5,
      lastEventCursor: 'fake-cursor-demo-1',
      lastSyncAt: now,
    })
    .onConflictDoUpdate({
      target: [edoConnections.workspaceId, edoConnections.organizationId, edoConnections.provider],
      set: { enabled: true, lastSyncAt: now, updatedAt: now },
    })
    .returning();
  if (!conn) return;

  for (const cpId of [opts.customerId, opts.supplierId].filter((v): v is string => Boolean(v))) {
    await db
      .insert(edoCounterpartyBoxes)
      .values({
        workspaceId: wsId,
        counterpartyId: cpId,
        provider: 'fake',
        boxId: `fake-cp-${cpId.slice(0, 8)}`,
        fnsParticipantId: `2BM-CP-${cpId.slice(0, 6).toUpperCase()}`,
        roamingStatus: 'active',
        checkedAt: now,
      })
      .onConflictDoNothing();
  }

  const today = now.toISOString().slice(0, 10);
  const demoDocs = [
    {
      externalEntityId: 'demo-edo-out-signed-1',
      externalMessageId: 'demo-msg-out-1',
      direction: 'out' as const,
      status: 'signed' as const,
      counterpartyId: opts.customerId ?? null,
      docNumber: 'УПД-00014',
      fileName: 'ON_NSCHFDOPPR_DEMO_00014.xml',
      totalAmount: '148500.00',
      sentAt: new Date(now.getTime() - 48 * 3600_000),
      signedAt: new Date(now.getTime() - 44 * 3600_000),
    },
    {
      externalEntityId: 'demo-edo-out-sent-2',
      externalMessageId: 'demo-msg-out-2',
      direction: 'out' as const,
      status: 'sent' as const,
      counterpartyId: opts.customerId ?? null,
      docNumber: 'УПД-00015',
      fileName: 'ON_NSCHFDOPPR_DEMO_00015.xml',
      totalAmount: '64200.00',
      sentAt: new Date(now.getTime() - 2 * 3600_000),
      signedAt: null,
    },
    {
      externalEntityId: 'demo-edo-in-awaiting-3',
      externalMessageId: 'demo-msg-in-3',
      direction: 'in' as const,
      status: 'awaiting_sign' as const,
      counterpartyId: opts.supplierId ?? null,
      docNumber: 'ВХ-2026-14',
      fileName: 'ON_NSCHFDOPPR_DEMO_IN_14.xml',
      totalAmount: '92400.00',
      sentAt: new Date(now.getTime() - 3600_000),
      signedAt: null,
    },
  ];

  for (const d of demoDocs) {
    const [inserted] = await db
      .insert(edoDocuments)
      .values({
        workspaceId: wsId,
        connectionId: conn.id,
        organizationId: org.id,
        counterpartyId: d.counterpartyId,
        direction: d.direction,
        docType: 'upd',
        updFunction: 'СЧФДОП',
        status: d.status,
        externalMessageId: d.externalMessageId,
        externalEntityId: d.externalEntityId,
        fileName: d.fileName,
        docNumber: d.docNumber,
        docDate: today,
        totalAmount: d.totalAmount,
        sentAt: d.sentAt,
        signedAt: d.signedAt,
        createdBy: memberId,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      await db.insert(edoEvents).values({
        workspaceId: wsId,
        edoDocId: inserted.id,
        eventType: d.direction === 'in' ? 'incoming.received' : 'outgoing.sent',
        statusFrom: null,
        statusTo: d.status,
        actorId: memberId,
      });

      if (d.direction === 'in') {
        const store = getFileStore();
        if (store) {
          const sampleXml = buildUpdXml({
            number: d.docNumber,
            date: today,
            kind: 'СЧФДОП',
            seller: { kind: 'legal', name: 'ООО Поставщик Материалов', inn: '7707083893', kpp: '773601001' },
            buyer: { kind: 'legal', name: org.name, inn: org.inn || '7701234567', kpp: org.kpp || '770101001' },
            lines: [
              { n: 1, name: 'Профиль алюминиевый 40×40', code: 'ALU-40', unitCode: '796', unitSymbol: 'шт', qty: '20', price: '3850.00', net: '77000.00', vatRate: '20', vatAmount: '15400.00', total: '92400.00' },
            ],
            totals: { net: '77000.00', vat: '15400.00', total: '92400.00' },
            signer: { position: 'Директор', fio: { last: 'Смирнов', first: 'Алексей' } },
            fileId: d.fileName.replace(/\.xml$/, ''),
          });
          await store.put(edoObjectKey(wsId, inserted.id, 'content'), encodeCp1251(sampleXml), 'application/xml; charset=windows-1251');
        }
      }
    }
  }

  await db.insert(edoSyncRuns).values({
    workspaceId: wsId,
    connectionId: conn.id,
    trigger: 'scheduled',
    status: 'ok',
    fetchedCount: 3,
    updatedCount: 3,
    startedAt: new Date(now.getTime() - 300_000),
    finishedAt: now,
  });

  opts.log?.('seedEdo: seeded demo EDO connection and 3 UPD documents');
}
