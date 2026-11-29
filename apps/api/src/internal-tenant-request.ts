import type { AppEnv } from './types';

/** Контекст передаётся по объекту запроса в памяти процесса. Заголовки клиента его не создают. */
export type InternalTenant = Pick<AppEnv['Variables'], 'user' | 'sessionId' | 'workspaceId' | 'memberId' | 'role' | 'tx' | 'db'>;
export const internalTenantRequests = new WeakMap<Request, InternalTenant>();
