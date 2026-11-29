/* Движок сигналов MRP (Action / Exception Messages): чистый расчёт исключений по итогам многоуровневого MRP-прогона.
   Виды: expedite (ускорить), de_expedite (отложить), cancel (отменить), shortage (дефицит), late_order (просроченный запуск). */
import { dec, fmt } from './decimal';
import type { MrpPeggingEntry, StockFlow } from './replenishment';

export const MRP_SIGNAL_KINDS = ['expedite', 'de_expedite', 'cancel', 'shortage', 'late_order'] as const;
export type MrpSignalKind = (typeof MRP_SIGNAL_KINDS)[number];

export const MRP_SIGNAL_SEVERITIES = ['info', 'warn', 'critical'] as const;
export type MrpSignalSeverity = (typeof MRP_SIGNAL_SEVERITIES)[number];

export const MRP_SIGNAL_STATUSES = ['open', 'applied', 'dismissed'] as const;
export type MrpSignalStatus = (typeof MRP_SIGNAL_STATUSES)[number];

export interface MrpSignalRowInput {
  productId: string;
  productName?: string | null;
  warehouseId: string | null;
  replenishment: 'purchase' | 'production' | 'transfer';
  balance: string;
  reserved: string;
  minQty: string;
  recommendation: string;
  dueDate: string | null;
  orderDate?: string | null;
  bomLevel?: number;
  incoming: StockFlow[];
  demand: StockFlow[];
  pegging?: MrpPeggingEntry[];
}

export interface ComputeMrpSignalsInput {
  today: string;
  rows: MrpSignalRowInput[];
  /** Порог дней, после которого ранний приход считается de_expedite (по умолчанию 7) */
  deExpediteThresholdDays?: number;
}

export interface ComputedMrpSignal {
  kind: MrpSignalKind;
  severity: MrpSignalSeverity;
  productId: string;
  warehouseId: string | null;
  documentId: string | null;
  suggestedDate: string | null;
  qty: string;
  payload: Record<string, unknown>;
}

/** Разница в календарных днях между ISO-датами (b - a) */
function diffDays(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 0;
  return Math.round((tb - ta) / 86_400_000);
}

/** Найти первый связанный заказ покупателя в pegging-цепочке или спросе (для ATP-рисков) */
function findCustomerOrderLink(row: MrpSignalRowInput): { id: string | null; number: string | null } | null {
  for (const p of row.pegging ?? []) {
    if (p.sourceType === 'customer_order') return { id: p.sourceId, number: p.sourceNumber };
    for (const c of p.chain ?? []) {
      if (c.sourceType === 'customer_order') return { id: c.sourceId, number: c.sourceNumber };
    }
  }
  const coFlow = row.demand.find(d => d.source === 'customer_order');
  if (coFlow) return { id: coFlow.documentId ?? null, number: coFlow.label ?? null };
  return null;
}

/** Дата первого падения доступного остатка ниже minQty без учёта открытых приходов (или по спросу) */
function findFirstDeficitDate(netBalance: bigint, minQty: bigint, demand: StockFlow[], today: string): string | null {
  if (netBalance < minQty) return today;
  const sorted = [...demand].sort((a, b) => a.date.localeCompare(b.date));
  let running = netBalance;
  for (const f of sorted) {
    running -= dec(f.qty);
    if (running < minQty) return f.date;
  }
  return null;
}

/** Чистый расчёт Action / Exception Messages по строкам многоуровневого MRP-прогона */
export function computeMrpSignals(input: ComputeMrpSignalsInput): ComputedMrpSignal[] {
  const { today, rows } = input;
  const thresholdDays = Math.max(1, Math.trunc(input.deExpediteThresholdDays ?? 7));
  const signals: ComputedMrpSignal[] = [];

  for (const row of rows) {
    const balance = dec(row.balance);
    const reserved = dec(row.reserved);
    const netBalance = balance - reserved;
    const minQty = dec(row.minQty);
    const recommendation = dec(row.recommendation);

    let totalDemand = 0n;
    let earliestDemandDate: string | null = null;
    for (const d of row.demand) {
      const q = dec(d.qty);
      if (q <= 0n) continue;
      totalDemand += q;
      if (earliestDemandDate === null || d.date < earliestDemandDate) earliestDemandDate = d.date;
    }

    const firstDeficitDate = findFirstDeficitDate(netBalance, minQty, row.demand, today);

    // 1. Проверка открытых входящих заказов (поставщикам / на производство / перемещений)
    for (const inc of row.incoming) {
      const incQty = dec(inc.qty);
      if (incQty <= 0n || !inc.documentId) continue;

      if (totalDemand === 0n && netBalance >= minQty) {
        signals.push({
          kind: 'cancel',
          severity: 'info',
          productId: row.productId,
          warehouseId: row.warehouseId,
          documentId: inc.documentId,
          suggestedDate: null,
          qty: fmt(incQty, 3),
          payload: {
            source: inc.source,
            label: inc.label ?? null,
            currentDate: inc.date,
            reason: 'no_demand',
            bomLevel: row.bomLevel ?? null,
          },
        });
        continue;
      }

      if (firstDeficitDate !== null && inc.date > firstDeficitDate) {
        const delayDays = diffDays(firstDeficitDate, inc.date);
        signals.push({
          kind: 'expedite',
          severity: firstDeficitDate <= today ? 'critical' : 'warn',
          productId: row.productId,
          warehouseId: row.warehouseId,
          documentId: inc.documentId,
          suggestedDate: firstDeficitDate,
          qty: fmt(incQty, 3),
          payload: {
            source: inc.source,
            label: inc.label ?? null,
            currentDate: inc.date,
            delayDays,
            bomLevel: row.bomLevel ?? null,
          },
        });
        continue;
      }

      if (earliestDemandDate !== null && netBalance >= minQty) {
        const earlyDays = diffDays(inc.date, earliestDemandDate);
        if (earlyDays >= thresholdDays) {
          signals.push({
            kind: 'de_expedite',
            severity: 'info',
            productId: row.productId,
            warehouseId: row.warehouseId,
            documentId: inc.documentId,
            suggestedDate: earliestDemandDate,
            qty: fmt(incQty, 3),
            payload: {
              source: inc.source,
              label: inc.label ?? null,
              currentDate: inc.date,
              earlyDays,
              bomLevel: row.bomLevel ?? null,
            },
          });
        }
      }
    }

    // 2. ATP-риски и непокрытый дефицит (late_order и shortage)
    if (recommendation > 0n) {
      const co = findCustomerOrderLink(row);
      const orderDate = row.orderDate ?? null;

      if (orderDate !== null && orderDate < today) {
        signals.push({
          kind: 'late_order',
          severity: co ? 'critical' : 'warn',
          productId: row.productId,
          warehouseId: row.warehouseId,
          documentId: co?.id ?? null,
          suggestedDate: today,
          qty: fmt(recommendation, 3),
          payload: {
            orderDate,
            dueDate: row.dueDate,
            daysLate: diffDays(orderDate, today),
            replenishment: row.replenishment,
            bomLevel: row.bomLevel ?? null,
            customerOrderNumber: co?.number ?? null,
          },
        });
      }

      signals.push({
        kind: 'shortage',
        severity: co ? 'critical' : 'warn',
        productId: row.productId,
        warehouseId: row.warehouseId,
        documentId: co?.id ?? null,
        suggestedDate: orderDate && orderDate >= today ? orderDate : (row.dueDate ?? today),
        qty: fmt(recommendation, 3),
        payload: {
          dueDate: row.dueDate,
          orderDate,
          replenishment: row.replenishment,
          bomLevel: row.bomLevel ?? null,
          customerOrderNumber: co?.number ?? null,
          peggingCount: row.pegging?.length ?? 0,
        },
      });
    }
  }

  return signals;
}
