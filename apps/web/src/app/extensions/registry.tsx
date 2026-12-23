/* Реестр клиентских расширений и точек вставки (docs/architecture/extensions.md). */
import type * as React from 'react';
import type { ExtensionManifest, FormContractId, TabSlotId } from '@erp/shared';

export interface WebExtensionTab {
  slot: TabSlotId;
  id: string;
  label: string;
  component: React.ComponentType<{ entityId: string; canWrite: boolean }>;
}

export interface WebExtensionRoute {
  path: string;
  component: React.ComponentType;
}

export interface WebExtensionNavItem {
  group: string;
  id: string;
  label: string;
  path: string;
  icon?: React.ComponentType<{ size?: number }>;
}

export interface WebExtension {
  manifest: ExtensionManifest;
  /** Подмена форм ядра по contract ID (аналог расширений 1С) */
  formOverrides?: Partial<Record<FormContractId, React.ComponentType<any>>>;
  /** Дополнительные вкладки в существующих карточках */
  tabs?: readonly WebExtensionTab[];
  /** Дополнительные маршруты */
  routes?: readonly WebExtensionRoute[];
  /** Дополнительные пункты меню */
  navItems?: readonly WebExtensionNavItem[];
}

/** Активные расширения текущей сборки (генерируется при BUILD_EXTENSIONS). */
export const ACTIVE_WEB_EXTENSIONS: readonly WebExtension[] = [];

function isSafeMode(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.search.includes('safeMode=1') || window.localStorage.getItem('erp:safeMode') === '1';
}

export function getFormOverride<TProps extends object>(formId: FormContractId): React.ComponentType<TProps> | null {
  if (isSafeMode()) return null;
  for (let i = ACTIVE_WEB_EXTENSIONS.length - 1; i >= 0; i--) {
    const override = ACTIVE_WEB_EXTENSIONS[i]?.formOverrides?.[formId];
    if (override) return override as React.ComponentType<TProps>;
  }
  return null;
}

export function getExtensionTabs(slot: TabSlotId): WebExtensionTab[] {
  if (isSafeMode()) return [];
  return ACTIVE_WEB_EXTENSIONS.flatMap(ext => (ext.tabs ?? []).filter(tab => tab.slot === slot));
}

export function getExtensionRoutes(): WebExtensionRoute[] {
  if (isSafeMode()) return [];
  return ACTIVE_WEB_EXTENSIONS.flatMap(ext => [...(ext.routes ?? [])]);
}

export function getExtensionNavItems(group: string): WebExtensionNavItem[] {
  if (isSafeMode()) return [];
  return ACTIVE_WEB_EXTENSIONS.flatMap(ext => (ext.navItems ?? []).filter(item => item.group === group));
}
