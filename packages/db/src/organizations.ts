/* Страновые настройки организации в транзакции воркспейса. */
import { asc, desc, eq, isNull } from 'drizzle-orm';
import { DEFAULT_VALUATION_METHOD, getCountryPack, isValuationMethod, parseValuationMethod, type ValuationMethod } from '@erp/shared';
import type { Db } from './client';
import { organizations, workspaces } from './schema';

export async function organizationCurrency(db: Db, id: string): Promise<string> {
  const [org] = await db.select({ country: organizations.country }).from(organizations).where(eq(organizations.id, id)).limit(1);
  return getCountryPack(org?.country).currency;
}

export async function organizationVatDefaults(db: Db, id: string) {
  const [org] = await db.select({ country: organizations.country, defaultVatRate: organizations.defaultVatRate })
    .from(organizations).where(eq(organizations.id, id)).limit(1);
  return vatDefaults(org);
}

function vatDefaults(org?: { country: string; defaultVatRate: string }) {
  const pack = getCountryPack(org?.country);
  const configured = org?.defaultVatRate;
  const defaultVatRate = configured && pack.vatRates.includes(configured) ? configured : pack.defaultVatRate;
  return { pack, defaultVatRate };
}

export async function workspaceVatDefaults(db: Db) {
  const [org] = await db.select({ country: organizations.country, defaultVatRate: organizations.defaultVatRate })
    .from(organizations).where(isNull(organizations.archivedAt))
    .orderBy(desc(organizations.isDefault), asc(organizations.createdAt)).limit(1);
  const { pack, defaultVatRate } = vatDefaults(org);
  return { pack, defaultVatRate: pack.code === 'RU' ? pack.defaultVatRate : defaultVatRate };
}

/* ---------------- метод оценки запасов (задача 1389) ---------------- */

/** Метод оценки запасов по умолчанию в воркспейсе: workspaces.settings.valuationMethod, иначе скользящая средняя */
export async function workspaceValuationMethod(db: Db, workspaceId: string): Promise<ValuationMethod> {
  const [ws] = await db.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  return parseValuationMethod(ws?.settings?.valuationMethod);
}

/** Метод оценки запасов организации: свой, иначе из настроек воркспейса, иначе скользящая средняя */
export async function resolveValuationMethod(db: Db, workspaceId: string, organizationId?: string | null): Promise<ValuationMethod> {
  if (organizationId) {
    const [org] = await db.select({ method: organizations.valuationMethod }).from(organizations).where(eq(organizations.id, organizationId)).limit(1);
    if (isValuationMethod(org?.method)) return org.method;
  }
  return workspaceValuationMethod(db, workspaceId);
}

/** Методы всех организаций воркспейса одним запросом: id → метод (только заданные явно) и метод по умолчанию.
    Нужно пересчёту себестоимости, который идёт по движениям документов разных организаций */
export async function loadValuationMethods(db: Db, workspaceId: string): Promise<{ byOrganization: Map<string, ValuationMethod>; fallback: ValuationMethod }> {
  const rows = await db.select({ id: organizations.id, method: organizations.valuationMethod }).from(organizations).where(eq(organizations.workspaceId, workspaceId));
  const byOrganization = new Map(rows.filter(r => isValuationMethod(r.method)).map(r => [r.id, r.method as ValuationMethod]));
  return { byOrganization, fallback: await workspaceValuationMethod(db, workspaceId) };
}

/** Есть ли в воркспейсе организация или настройка с методом, отличным от скользящей средней:
    только тогда пересчёт себестоимости пересчитывает FIFO-слои и средние за месяц */
export async function hasValuationOverride(db: Db, workspaceId: string): Promise<boolean> {
  const { byOrganization, fallback } = await loadValuationMethods(db, workspaceId);
  return fallback !== DEFAULT_VALUATION_METHOD || [...byOrganization.values()].some(m => m !== DEFAULT_VALUATION_METHOD);
}
