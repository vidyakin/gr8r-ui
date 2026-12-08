/* Типизированный клиент для фронтенда (`import { createApiClient } from '@erp/api/client'`).
   Разбит на независимые подклиенты `Sub<typeof xxxRoutes>` вместо монолитного `hc<AppType>`,
   чтобы tsc не разворачивал O(N^2) пересечение по 180+ роутерам и не тратил гигабайты RAM. */
import type { Hono } from 'hono';
import { hc } from 'hono/client';
import type { authRoutes } from './auth';
import type { inviteRoutes, workspaceRoutes } from './workspaces';
import type {
  activityRoutes,
  calendarEventRoutes,
  commentRoutes,
  eventRoutes,
  memberRoutes,
  notificationRoutes,
  projectRoutes,
  savedViewRoutes,
  statusRoutes,
  taskRoutes,
  teamRoutes,
  timeLogRoutes,
} from './routes/work';
import type { attachmentRoutes } from './routes/attachments';
import type { companyRoutes, contactRoutes, crmActivityRoutes, dealRoutes } from './routes/crm';
import type { organizationRoutes } from './routes/documents';
import type { securityRoutes } from './routes/security';
import type { integrationsRoutes } from './routes/integrations-1c';
import type { edoRoutes } from './routes/edo';
import type { markingRoutes } from './routes/marking';
import type { plmRoutes } from './routes/plm';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sub<T extends Hono<any, any, any>> = ReturnType<typeof hc<T>> extends infer R
  ? R extends { index: infer I }
    ? R & I
    : R
  : never;

export interface ApiClient {
  auth: Sub<typeof authRoutes>;
  workspaces: Sub<typeof workspaceRoutes>;
  invites: Sub<typeof inviteRoutes>;
  members: Sub<typeof memberRoutes>;
  teams: Sub<typeof teamRoutes>;
  statuses: Sub<typeof statusRoutes>;
  projects: Sub<typeof projectRoutes>;
  tasks: Sub<typeof taskRoutes>;
  comments: Sub<typeof commentRoutes>;
  'time-logs': Sub<typeof timeLogRoutes>;
  attachments: Sub<typeof attachmentRoutes>;
  'saved-views': Sub<typeof savedViewRoutes>;
  'calendar-events': Sub<typeof calendarEventRoutes>;
  notifications: Sub<typeof notificationRoutes>;
  activity: Sub<typeof activityRoutes>;
  events: Sub<typeof eventRoutes>;
  companies: Sub<typeof companyRoutes>;
  contacts: Sub<typeof contactRoutes>;
  deals: Sub<typeof dealRoutes>;
  'crm-activities': Sub<typeof crmActivityRoutes>;
  organizations: Sub<typeof organizationRoutes>;
  security: Sub<typeof securityRoutes>;
  integrations: Sub<typeof integrationsRoutes>;
  edo: Sub<typeof edoRoutes>;
  marking: Sub<typeof markingRoutes>;
  plm: Sub<typeof plmRoutes>;
}

export function createApiClient(baseUrl: string, opts: { workspaceId?: string; fetch?: typeof fetch } = {}): ApiClient {
  return hc(baseUrl, {
    fetch: opts.fetch,
    init: { credentials: 'include' },
    headers: () => (opts.workspaceId ? { 'X-Workspace-Id': opts.workspaceId } : ({} as Record<string, string>)),
  }) as unknown as ApiClient;
}
