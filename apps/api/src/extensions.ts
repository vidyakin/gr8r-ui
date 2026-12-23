/* Реестр серверных расширений (docs/architecture/extensions.md).
   Каждое расширение монтируется на /api/ext/<id> под цепочкой сессия → членство → RLS. */
import type { Hono } from 'hono';
import type { Db } from '@erp/db';
import type { ExtensionManifest } from '@erp/shared';
import type { AppEnv } from './types';

export interface ApiExtensionEvent {
  type: string;
  entity: string;
  recordId: string | null;
  workspaceId: string;
  actorId: string | null;
  payload?: Record<string, unknown>;
}

export interface ApiExtension {
  manifest: ExtensionManifest;
  /** Hono-подприложение, монтируемое на /ext/<manifest.id> */
  routes?: Hono<AppEnv>;
  /** Подписка на доменные события (асинхронная реакция) */
  onEvent?: (event: ApiExtensionEvent, db: Db) => Promise<void>;
}

/** Активные расширения текущей сборки (генерируется при BUILD_EXTENSIONS). */
export const ACTIVE_API_EXTENSIONS: readonly ApiExtension[] = [];

/** Подключить все маршруты активных расширений к защищённому tenant-роутеру. */
export function mountApiExtensions(app: Hono<AppEnv>): void {
  for (const ext of ACTIVE_API_EXTENSIONS) {
    if (ext.routes) app.route(`/ext/${ext.manifest.id}`, ext.routes);
  }
}

/** Разослать доменное событие всем подписанным расширениям (ошибки изолированы). */
export async function dispatchExtensionEvent(event: ApiExtensionEvent, db: Db): Promise<void> {
  for (const ext of ACTIVE_API_EXTENSIONS) {
    if (!ext.onEvent) continue;
    try {
      await ext.onEvent(event, db);
    } catch (err) {
      console.error(`[ext:${ext.manifest.id}] onEvent failed:`, err);
    }
  }
}
