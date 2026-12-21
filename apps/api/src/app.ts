/* Сборка приложения Hono. createApp({ sql }) принимает зависимости, поэтому тесты поднимают его на тестовой БД без порта. */
import { and, eq, gt } from 'drizzle-orm';
import { Hono } from 'hono';
import { getConnInfo, upgradeWebSocket, websocket } from 'hono/bun';
import { cors } from 'hono/cors';
import { createMiddleware } from 'hono/factory';
import { createSql, databaseUrl, events, isUuid, memberships, members, memberSections, readMyReadableModules, users, withContext, type Sql } from '@erp/db';
import { adminRoutes } from './admin';
import { authRoutes } from './auth';
import { loadConfig, numberingSqlOptions } from './env';
import { AppError, dbUnavailable, forbidden, onError, onNotFound } from './errors';
import { requireModule, requireSection, requireSession, requestLogger, tenant, workspaceAccessError } from './middleware';
import { MODULE_OF_PATH, SECTION_OF_API_PATH } from '@erp/shared';
import { licenseRoutes } from './routes/license';
import { securityRoutes } from './routes/security';
import { INTERNAL_HEADER, INTERNAL_IP_HEADER, INTERNAL_SECRET } from './token-rate';
import { objectRoutes } from './routes/objects';
import { tenderRoutes } from './routes/tenders';
import { developmentRoutes } from './routes/development';
import { estimateRoutes, objectEstimateRoutes } from './routes/estimates';
import { apiTokenRoutes } from './routes/api-tokens';
import { webhookRoutes } from './routes/webhooks';
import { v1Routes } from './routes/v1';
import { objectActObjectRoutes, objectActRoutes } from './routes/object-acts';
import { objectSubActObjectRoutes, objectSubActRoutes } from './routes/object-subcontract';
import { objectForecastObjectRoutes, objectForecastRoutes } from './routes/object-forecast';
import { objectReportRoutes } from './routes/object-reports';
import { memberLaborRoutes, objectShiftObjectRoutes, objectShiftRoutes } from './routes/object-shifts';
import { brigadeRoutes } from './routes/brigades';
import { attachmentRoutes } from './routes/attachments';
import { Hub, coalesceEvents, eventMessage } from './realtime';
import { attributeRoutes, barcodeRoutes, categoryRoutes, productRoutes, unitRoutes, variantRoutes } from './routes/catalog';
import { bomLineRoutes, itemRoutes, productionRoutes, workCenterRoutes } from './routes/production';
import { productionOrderRoutes } from './routes/production-orders';
import { plmRoutes } from './routes/plm';
import { productionPlanRoutes } from './routes/production-plans';
import { stockLevelRoutes } from './routes/stock-levels';
import { landedCostRoutes } from './routes/landed-costs';
import { costAllocationRoutes } from './routes/cost-allocations';
import { pieceworkRoutes, operationAssignmentRoutes } from './routes/piecework';
import { productionStageRoutes } from './routes/production-stages';
import { productionReportRoutes } from './routes/production-reports';
import { planningRoutes } from './routes/planning';
import { productionWorkbenchRoutes } from './routes/production-workbench';
import { companyRoutes, contactRoutes, crmActivityRoutes, crmAiRoutes, dealRoutes } from './routes/crm';
import { bankAccountRoutes, companyBankRoutes, companyPartnerRoutes, productPartnerRoutes, costItemRoutes, documentRoutes, organizationBankRoutes, organizationRoutes, stockRoutes, warehouseRoutes } from './routes/documents';
import { wmsRoutes } from './routes/wms';
import { wmsOrderRoutes } from './routes/wms-orders';
import { salesProfitRoutes } from './routes/sales-profit';
import { analyticsRoutes } from './routes/analytics';
import { intercompanyRoutes } from './routes/intercompany';
import { supplierRatingRoutes } from './routes/supplier-ratings';
import { componentOwnerRoutes, processorReportRoutes, processorTransferRoutes, tollingRoutes } from './routes/tolling';
import { inwardSubcontractRoutes } from './routes/inward-subcontracting';
import { documentStateRoutes, workOrderAssignmentRoutes, workOrderKindRoutes, workOrderRoutes } from './routes/work-orders';
import { serviceReportRoutes } from './routes/service-reports';
import { salesPlanRoutes } from './routes/sales-plan';
import { appointmentRoutes } from './routes/appointments';
import { markingRoutes } from './routes/marking';
import { labelTemplateRoutes } from './routes/label-templates';
import { edoRoutes } from './routes/edo';
import { repairItemRoutes, serialRoutes } from './routes/serials';
import { batchQualityRoutes, defectReasonRoutes, reworkRoutes } from './routes/quality';
import { traceabilityRoutes } from './routes/traceability';
import { deliveryMethodRoutes, deliveryRoutes } from './routes/delivery';
import { fleetRoutes } from './routes/fleet';
import { machineryRoutes } from './routes/machinery';
import { weighingRoutes } from './routes/weighings';
import { tripRoutes } from './routes/trips';
import { transportAnalyticsRoutes } from './routes/transport-analytics';
import { transportOrderRoutes } from './routes/transport-orders';
import { positionRoutes, productKindRoutes } from './routes/positions';
import { departmentRoutes } from './routes/departments';
import { projectTemplateRoutes } from './routes/project-templates';
import { secretRoutes } from './routes/secrets';
import { caseFormRoutes, caseRoutes, caseSlaRoutes } from './routes/cases';
import { emailRoutes, mailboxRoutes } from './routes/email';
import { bankConnectionRoutes, paymentLinkRoutes } from './routes/integrations';
import { productSubstituteRoutes } from './routes/product-substitutes';
import { integrationsRoutes } from './routes/integrations-1c';
import { serviceRoutes } from './routes/services';
import { contractRoutes, tariffPlanRoutes } from './routes/contracts';
import { billingRoutes } from './routes/billing';
import { calculationRoutes } from './routes/calculations';
import { materialAllocationRoutes, otherCostsRoutes, productionClosingRoutes } from './routes/production-closing';
import { investmentRoutes } from './routes/investments';
import { cashFlowItemRoutes, cashRegisterRoutes, paymentRoutes } from './routes/payments';
import { approvalRoutes, approvalRouteRoutes, approvalTaskRoutes } from './routes/approvals';
import { paymentCalendarRoutes, paymentRequestRoutes } from './routes/payment-calendar';
import { openingBalanceRoutes } from './routes/opening-balances';
import { payrollRoutes } from './routes/payroll';
import { pricingRoutes } from './routes/pricing';
import { loyaltyRoutes } from './routes/loyalty';
import { docTemplateRoutes } from './routes/doc-templates';
import { bankImportRoutes } from './routes/bank-import';
import { flowRoutes, flowRunRoutes } from './routes/flows';
import { hookRoutes } from './routes/hooks';
import { telephonyHookRoutes, telephonyRoutes } from './routes/telephony';
import { completeAiAgent, type AiAgentComplete } from './ai-agent/provider';
import { aiAdapterRoutes, aiModelProfileRoutes } from './routes/ai-employee-providers';
import { aiEmployeeRoutes } from './routes/ai-employees';
import { aiAgentRoutes, limitAiAgentTurns } from './routes/ai-agent';
import { aiChatRoutes } from './routes/ai-chats';
import { leadFormRoutes, leadRoutes, leadStatusRoutes } from './routes/leads';
import { dealFunnelRoutes, dealLostReasonRoutes, dealPipelineRoutes, dealStageRoutes } from './routes/pipelines';
import { adCampaignRoutes, adExpenseRoutes, adReportRoutes, leadSourceRoutes } from './routes/ad';
import { entityRoutes } from './routes/meta';
import { createWhiteboardRoutes } from './routes/whiteboards';
import { chatRoutes } from './routes/chats';
import { kbFileRoutes, kbRoutes } from './routes/kb';
import { publicChatRoutes } from './routes/public-chats';
import { publicDeliveryRoutes } from './routes/public-delivery';
import { publicSupplierRoutes } from './routes/public-supplier';
import { supplierPortalRoutes } from './routes/supplier-portal';
import { mcpRoutes } from './mcp/server';
import { dataSearchRoutes, recordsRoutes } from './routes/records';
import {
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
import type { AppConfig, AppEnv } from './types';
import { inviteRoutes, workspaceRoutes } from './workspaces';
import { internalTenantRequests } from './internal-tenant-request';
import { SessionCache } from './session-cache';
import { AccessCache } from './access-cache';

export { websocket };

const HEALTH_TIMEOUT_MS = 2000;

export interface AppDeps {
  sql: Sql;
  config?: Partial<AppConfig>;
  hub?: Hub;
  sessionCache?: SessionCache;
  accessCache?: AccessCache;
  numberingSql?: Sql;
  aiAgentComplete?: AiAgentComplete;
}

/** Ресурсы арендатора: каждый путь защищён цепочкой «сессия → членство → транзакция с RLS» */
export const TENANT_PATHS = ['/projects', '/statuses', '/tasks', '/comments', '/time-logs', '/notifications', '/members', '/teams', '/saved-views', '/calendar-events', '/activity', '/events', '/companies', '/contacts', '/deals', '/deal-pipelines', '/deal-stages', '/deal-lost-reasons', '/deal-funnel', '/crm-activities', '/crm', '/telephony', '/entities', '/data', '/data-search', '/units', '/product-categories', '/attribute-defs', '/products', '/work-centers', '/manufactured-items', '/bom-lines', '/production', '/plm', '/production-orders', '/production-plans', '/stock-levels', '/organizations', '/bank-accounts', '/warehouses', '/cost-items', '/documents', '/order-calculations', '/cost-allocations', '/stock', '/wms', '/flows', '/flow-runs', '/work-orders', '/work-order-assignments', '/work-order-kinds', '/document-states', '/services', '/contracts', '/tariff-plans', '/billing', '/other-costs', '/material-allocations', '/investments', '/processing', '/inward-subcontract', '/processor-reports', '/supplier-orders', '/supplier-portal', '/serials', '/marking', '/edo', '/repair-items', '/sales-plan', '/appointments', '/delivery-methods', '/deliveries', '/positions', '/departments', '/product-kinds', '/leads', '/lead-statuses', '/lead-forms', '/cases', '/case-forms', '/case-sla-rules', '/lead-sources', '/ad-campaigns', '/ad-expenses', '/ad-report', '/ai-chats', '/ai-agent', '/ai-employees', '/ai-adapters', '/ai-model-profiles', '/secrets', '/mailboxes', '/emails', '/payments', '/payment-calendar', '/payment-requests', '/opening-balances', '/bank-import', '/cash-registers', '/cash-flow-items', '/bank-connections', '/payment-links', '/integrations', '/payroll', '/pricing', '/loyalty', '/doc-templates', '/license', '/fleet', '/trips', '/transport-orders', '/attachments', '/defect-reasons', '/landed-costs', '/objects', '/tenders', '/development', '/supplier-ratings', '/estimates', '/shifts', '/brigades', '/object-acts', '/sub-acts', '/objects-forecast', '/api-tokens', '/security', '/webhooks', '/project-templates', '/approval-routes', '/approvals', '/approval-tasks', '/whiteboards', '/chats', '/weighings', '/kb', '/analytics', '/intercompany'];

function buildTenantApi(getApp: () => Hono<AppEnv>, complete: AiAgentComplete) {
  const guarded = new Hono<AppEnv>();
  guarded.post('/ai-agent/sessions/:id/messages', requireSession, limitAiAgentTurns());
  const limitEmployeeTurn = limitAiAgentTurns();
  guarded.post('/ai-employees/:id/chat', requireSession, limitEmployeeTurn);
  guarded.post('/ai-employees/:id/test-run', requireSession, limitEmployeeTurn);
  guarded.post('/ai-adapters/:id/check', requireSession, limitEmployeeTurn);
  for (const p of TENANT_PATHS) {
    // каждый корневой путь принадлежит модулю (@erp/shared licensing): путь без модуля — ошибка сборки, а не дыра в запрете
    const module = MODULE_OF_PATH.get(p);
    if (!module) throw new Error(`Tenant path ${p} does not belong to any module (packages/shared/src/licensing.ts)`);
    const chain = module === 'core' ? [requireSession, tenant()] : [requireSession, tenant(), requireModule(module)];
    // путь одного раздела закрыт участнику, которому раздел скрыт должностями (docs/architecture/positions.md)
    const section = SECTION_OF_API_PATH.get(p);
    if (section) chain.push(requireSection(section));
    // Шаблон `${p}/*` в Hono совпадает и с самим `${p}`: второй use(p, …) прогонял цепочку дважды — вложенная транзакция
    // ждала второе соединение, и пачка запросов к корневым путям исчерпывала пул (взаимная блокировка до дедлайна)
    guarded.use(`${p}/*`, ...chain);
  }
  return guarded
    .route('/projects', projectRoutes)
    .route('/statuses', statusRoutes)
    .route('/tasks', taskRoutes)
    .route('/comments', commentRoutes)
    .route('/time-logs', timeLogRoutes)
    .route('/notifications', notificationRoutes)
    .route('/members', memberRoutes)
    .route('/members', memberLaborRoutes)
    .route('/teams', teamRoutes)
    .route('/saved-views', savedViewRoutes)
    .route('/calendar-events', calendarEventRoutes)
    .route('/attachments', attachmentRoutes)
    .route('/supplier-portal', supplierPortalRoutes)
    .route('/activity', activityRoutes)
    .route('/events', eventRoutes)
    .route('/companies', companyRoutes)
    .route('/companies', companyBankRoutes)
    .route('/companies', companyPartnerRoutes)
    .route('/contacts', contactRoutes)
    .route('/deals', dealRoutes)
    .route('/deal-pipelines', dealPipelineRoutes)
    .route('/deal-stages', dealStageRoutes)
    .route('/deal-lost-reasons', dealLostReasonRoutes)
    .route('/deal-funnel', dealFunnelRoutes)
    .route('/crm-activities', crmActivityRoutes)
    .route('/crm', crmAiRoutes)
    .route('/telephony', telephonyRoutes)
    .route('/leads', leadRoutes)
    .route('/lead-statuses', leadStatusRoutes)
    .route('/lead-sources', leadSourceRoutes)
    .route('/ad-campaigns', adCampaignRoutes)
    .route('/ad-expenses', adExpenseRoutes)
    .route('/ad-report', adReportRoutes)
    .route('/lead-forms', leadFormRoutes)
    .route('/ai-chats', aiChatRoutes)
    .route('/ai-employees', aiEmployeeRoutes(getApp))
    .route('/ai-adapters', aiAdapterRoutes)
    .route('/ai-model-profiles', aiModelProfileRoutes)
    .route('/ai-agent', aiAgentRoutes(getApp, complete))
    .route('/cases', caseRoutes)
    .route('/case-forms', caseFormRoutes)
    .route('/case-sla-rules', caseSlaRoutes)
    .route('/entities', entityRoutes)
    .route('/data-search', dataSearchRoutes)
    .route('/data', recordsRoutes)
    .route('/units', unitRoutes)
    .route('/product-categories', categoryRoutes)
    .route('/attribute-defs', attributeRoutes)
    .route('/products', barcodeRoutes)
    .route('/products', productRoutes)
    .route('/products', variantRoutes)
    .route('/products', productPartnerRoutes)
    .route('/products', productSubstituteRoutes)
    .route('/work-centers', workCenterRoutes)
    .route('/manufactured-items', itemRoutes)
    .route('/bom-lines', bomLineRoutes)
    .route('/plm', plmRoutes)
    .route('/production', productionRoutes)
    .route('/production', productionWorkbenchRoutes)
    .route('/production', productionStageRoutes)
    .route('/production', productionReportRoutes)
    .route('/production', pieceworkRoutes)
    .route('/production', planningRoutes)
    .route('/production', productionClosingRoutes)
    .route('/production', reworkRoutes)
    .route('/production', machineryRoutes)
    .route('/defect-reasons', defectReasonRoutes)
    .route('/order-calculations', calculationRoutes)
    .route('/production-orders', productionOrderRoutes)
    .route('/production-orders', operationAssignmentRoutes)
    .route('/production-plans', productionPlanRoutes)
    .route('/stock-levels', stockLevelRoutes)
    .route('/organizations', organizationRoutes)
    .route('/organizations', organizationBankRoutes)
    .route('/bank-accounts', bankAccountRoutes)
    .route('/warehouses', warehouseRoutes)
    .route('/cost-items', costItemRoutes)
    .route('/documents', salesProfitRoutes)
    .route('/analytics', analyticsRoutes)
    .route('/intercompany', intercompanyRoutes)
    .route('/documents', documentRoutes)
    .route('/other-costs', otherCostsRoutes)
    .route('/landed-costs', landedCostRoutes)
    .route('/cost-allocations', costAllocationRoutes)
    .route('/material-allocations', materialAllocationRoutes)
    .route('/investments', investmentRoutes)
    .route('/payments', paymentRoutes)
    .route('/payment-calendar', paymentCalendarRoutes)
    .route('/payment-requests', paymentRequestRoutes)
    .route('/approval-routes', approvalRouteRoutes)
    .route('/approvals', approvalRoutes)
    .route('/approval-tasks', approvalTaskRoutes)
    .route('/opening-balances', openingBalanceRoutes)
    .route('/payroll', payrollRoutes)
    .route('/pricing', pricingRoutes)
    .route('/loyalty', loyaltyRoutes)
    .route('/doc-templates', docTemplateRoutes)
    .route('/bank-import', bankImportRoutes)
    .route('/cash-registers', cashRegisterRoutes)
    .route('/cash-flow-items', cashFlowItemRoutes)
    .route('/processing', tollingRoutes)
    .route('/inward-subcontract', inwardSubcontractRoutes)
    .route('/production/inward-subcontract', inwardSubcontractRoutes)
    .route('/supplier-orders', processorTransferRoutes)
    .route('/processor-reports', processorReportRoutes)
    .route('/production-orders', componentOwnerRoutes)
    .route('/work-orders', workOrderRoutes)
    .route('/serials', serialRoutes)
    .route('/marking', markingRoutes)
    .route('/label-templates', labelTemplateRoutes)
    .route('/edo', edoRoutes)
    .route('/delivery-methods', deliveryMethodRoutes)
    .route('/deliveries', deliveryRoutes)
    .route('/fleet', fleetRoutes)
    .route('/trips', transportAnalyticsRoutes)
    .route('/trips', tripRoutes)
    .route('/transport-orders', transportOrderRoutes)
    .route('/positions', positionRoutes)
    .route('/departments', departmentRoutes)
    .route('/project-templates', projectTemplateRoutes)
    .route('/product-kinds', productKindRoutes)
    .route('/secrets', secretRoutes)
    .route('/mailboxes', mailboxRoutes)
    .route('/emails', emailRoutes)
    .route('/bank-connections', bankConnectionRoutes)
    .route('/integrations', integrationsRoutes)
    .route('/payment-links', paymentLinkRoutes)
    .route('/repair-items', repairItemRoutes)
    .route('/work-order-assignments', workOrderAssignmentRoutes)
    .route('/work-order-kinds', workOrderKindRoutes)
    .route('/document-states', documentStateRoutes)
    .route('/services', serviceRoutes)
    .route('/services', serviceReportRoutes)
    .route('/sales-plan', salesPlanRoutes)
    .route('/appointments', appointmentRoutes)
    .route('/contracts', contractRoutes)
    .route('/tariff-plans', tariffPlanRoutes)
    .route('/billing', billingRoutes)
    .route('/stock', stockRoutes)
    .route('/stock', batchQualityRoutes)
    .route('/stock', traceabilityRoutes)
    .route('/wms', wmsRoutes)
    .route('/wms', wmsOrderRoutes)
    .route('/flows', flowRoutes)
    .route('/flow-runs', flowRunRoutes)
    .route('/supplier-ratings', supplierRatingRoutes)
    .route('/license', licenseRoutes)
    .route('/objects', objectEstimateRoutes)
    .route('/objects', objectRoutes)
    .route('/objects', objectShiftObjectRoutes)
    .route('/objects', objectActObjectRoutes)
    .route('/objects', objectSubActObjectRoutes)
    .route('/objects', objectForecastObjectRoutes)
    .route('/objects', objectReportRoutes)
    .route('/tenders', tenderRoutes)
    .route('/development', developmentRoutes)
    .route('/shifts', objectShiftRoutes)
    .route('/brigades', brigadeRoutes)
    .route('/object-acts', objectActRoutes)
    .route('/objects-forecast', objectForecastRoutes)
    .route('/sub-acts', objectSubActRoutes)
    .route('/estimates', estimateRoutes)
    .route('/api-tokens', apiTokenRoutes)
    .route('/security', securityRoutes)
    .route('/webhooks', webhookRoutes)
    .route('/whiteboards', createWhiteboardRoutes(complete))
    .route('/chats', chatRoutes)
    .route('/kb', kbRoutes)
    .route('/weighings', weighingRoutes);
}

export function createApp(deps: AppDeps) {
  const config: AppConfig = { ...loadConfig(), ...deps.config };
  const hub = deps.hub ?? new Hub(databaseUrl());
  hub.attachCollab(deps.sql);
  const sessionCache = deps.sessionCache ?? new SessionCache(config.sessionCacheTtlMs);
  const accessCache = deps.accessCache ?? new AccessCache(config.accessCacheTtlMs);
  // свой маленький пул: запрос, держащий соединение основного, не ждёт второе из того же пула
  const numberingSql = deps.numberingSql ?? createSql(databaseUrl(), numberingSqlOptions(config));
  // MCP вызывает маршруты всего приложения (apps/api/src/mcp): ссылка ставится после сборки
  let self: Hono<AppEnv> | null = null;
  const tenantApi = buildTenantApi(() => self!, deps.aiAgentComplete ?? completeAiAgent);

  const app = new Hono<AppEnv>()
    .use('*', async (c, next) => {
      c.set('sql', deps.sql);
      c.set('config', config);
      c.set('sessionCache', sessionCache);
      c.set('accessCache', accessCache);
      c.set('numberingSql', numberingSql);
      const forwarded = internalTenantRequests.get(c.req.raw);
      if (forwarded) {
        internalTenantRequests.delete(c.req.raw);
        const { user, sessionId, workspaceId, memberId, role, tx, db } = forwarded;
        c.set('user', user);
        c.set('sessionId', sessionId);
        c.set('workspaceId', workspaceId);
        c.set('memberId', memberId);
        c.set('role', role);
        c.set('tx', tx);
        c.set('db', db);
      }
      let ip = 'unknown';
      try {
        const forwarded = config.trustProxy ? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() : undefined;
        const internal = c.req.header(INTERNAL_HEADER) === INTERNAL_SECRET ? c.req.header(INTERNAL_IP_HEADER) : undefined;
        ip = internal || forwarded || getConnInfo(c).remote.address || 'unknown';
      } catch {
        /* вне Bun.serve (тесты через app.request) адреса нет */
      }
      c.set('ip', ip.length <= 64 ? ip : 'unknown');
      await next();
    })
    .use('*', requestLogger)
    .use(
      '*',
      createMiddleware<AppEnv>(async (c, next) => {
        // публичные вебхуки сами отвечают CORS для любых сайтов (без cookie)
        if (!config.corsOrigins.length || c.req.path.startsWith('/hooks/')) return next();
        return cors({ origin: config.corsOrigins, credentials: true, allowHeaders: ['Content-Type', 'X-Workspace-Id', 'X-Request-Id'], exposeHeaders: ['X-Request-Id'] })(c, next);
      }),
    )
    .get('/health', async c => {
      // Пул без свободных соединений ставит запрос в очередь без таймаута — ограничиваем ожидание сами
      let timer: Timer | undefined;
      try {
        await Promise.race([c.get('sql')`select 1`, new Promise((_, reject) => (timer = setTimeout(() => reject(dbUnavailable()), HEALTH_TIMEOUT_MS)))]);
        return c.json({ status: 'ok' as const, db: 'up' as const, time: new Date().toISOString(), ws: hub.connections });
      } catch {
        return c.json({ status: 'degraded' as const, db: 'down' as const, time: new Date().toISOString(), ws: hub.connections }, 503);
      } finally {
        clearTimeout(timer);
      }
    })
    .route('/auth', authRoutes)
    .route('/workspaces', workspaceRoutes)
    .route('/invites', inviteRoutes)
    .route('/admin', adminRoutes)
    .route('/hooks', hookRoutes)
    .route('/hooks', telephonyHookRoutes)
    .route('/public/chats', publicChatRoutes)
    .route('/public/delivery', publicDeliveryRoutes)
    .route('/public/supplier', publicSupplierRoutes)
    .route('/mcp', mcpRoutes(() => self!))
    .route('/v1', v1Routes)
    // WebSocket: сессия (cookie) → членство → подписка на события воркспейса. Воркспейс — ?workspace=<uuid> (браузер не ставит заголовки)
    .get(
      '/ws',
      requireSession,
      createMiddleware<AppEnv>(async (c, next) => {
        const wsId = (c.req.query('workspace') ?? c.req.header('x-workspace-id') ?? '').toLowerCase();
        if (!isUuid(wsId)) throw new AppError(400, 'workspace_required', 'Query parameter "workspace" must be a workspace UUID');
        const origin = c.req.header('origin');
        if (origin && config.corsOrigins.length && !config.corsOrigins.includes(origin) && new URL(origin).host !== c.req.header('host')) throw forbidden('Origin is not allowed');
        const user = c.get('user');
        const wsMeta = await withContext(c.get('sql'), { userId: user.id }, async (db, tx) => {
          const [ms] = await db.select({ role: memberships.role }).from(memberships).where(and(eq(memberships.workspaceId, wsId), eq(memberships.userId, user.id))).limit(1);
          if (!ms) throw forbidden('You are not a member of this workspace');
          await tx`select set_config('app.workspace_id', ${wsId}, true)`;
          const [me] = await db.select({ id: members.id, status: members.status }).from(members).where(and(eq(members.workspaceId, wsId), eq(members.userId, user.id))).limit(1);
          if (!me || me.status === 'deactivated') throw forbidden('You are not an active member of this workspace');
          const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, user.id)).limit(1);
          const blocked = await workspaceAccessError(c, db, wsId);
          if (blocked) throw blocked;
          const crm = (await readMyReadableModules(db)).has('crm')
            && (ms.role === 'owner' || ms.role === 'admin' || (await memberSections(db, me.id, ms.role)).includes('crm'));
          let crmAccess: { visibleOwners: string[] | null } | null = null;
          if (crm) {
            const [scope] = await tx<{ owners: string[] | null }[]>`select app_visible_owner_ids() as owners`;
            crmAccess = { visibleOwners: scope?.owners ?? null };
          }
          return { role: ms.role, userName: u?.name ?? user.name, crmAccess };
        });
        c.set('wsCrmAccess', wsMeta.crmAccess);
        c.set('wsRole', wsMeta.role);
        c.set('wsUserName', wsMeta.userName);
        c.set('workspaceId', wsId);
        await next();
      }),
      upgradeWebSocket(c => {
        const wsId = c.get('workspaceId');
        const since = c.req.query('since');
        const userId = c.get('user').id;
        const userName = c.get('wsUserName') ?? c.get('user').name;
        const role = c.get('wsRole');
        const sql = c.get('sql');
        const identity = { userId, userName, role };
        return {
          onOpen: async (_evt, ws) => {
            hub.join(wsId, ws.raw as never, { userId, userName, role, sessionId: c.get('sessionId'), crm: c.get('wsCrmAccess') !== null, visibleOwners: c.get('wsCrmAccess')?.visibleOwners ?? null });
            ws.send(JSON.stringify({ type: 'ready', workspaceId: wsId }));
            // Догоняем пропущенное: события после since (id — uuid v7). Клиент дедуплицирует по event.id
            if (since && isUuid(since)) {
              const missed = await withContext(sql, { userId, workspaceId: wsId }, db => db.select().from(events).where(gt(events.id, since)).orderBy(events.id).limit(500));
              // свёрнуто по паре «сущность + тип», как и живой поток (realtime.ts)
              const envelopes = missed.filter(e => !e.type.startsWith('telephony.') || (c.get('wsCrmAccess') && e.type !== 'telephony.ringing')).map(e => ({ id: e.id, workspaceId: e.workspaceId, type: e.type, entity: e.entity, recordId: e.recordId, actorId: e.actorId, createdAt: e.createdAt.toISOString() }));
              for (const c of coalesceEvents(envelopes)) ws.send(eventMessage(c, { replay: true }));
            }
          },
          onMessage: (evt, ws) => {
            const raw = String(evt.data);
            if (raw === 'ping') {
              ws.send(JSON.stringify({ type: 'pong' }));
              return;
            }
            if (!raw.startsWith('{')) return;
            let msg: Record<string, unknown>;
            try {
              msg = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              return;
            }
            if (!msg || typeof msg.type !== 'string') return;
            if (msg.type === 'ping') {
              ws.send(JSON.stringify({ type: 'pong' }));
              return;
            }
            const collab = hub.collab;
            if (!collab) return;
            const socket = ws.raw as never;
            if (msg.type === 'wb.join') void collab.handleJoin(wsId, socket, identity, msg);
            else if (msg.type === 'wb.update') collab.handleUpdate(wsId, socket, identity, msg);
            else if (msg.type === 'wb.awareness') collab.handleAwareness(wsId, socket, msg);
            else if (msg.type === 'wb.leave') void collab.handleLeave(wsId, socket, msg);
          },
          onClose: (_evt, ws) => hub.leave(wsId, ws.raw as never),
        };
      }),
    )
    .route('/kb', kbFileRoutes)
    .route('/', tenantApi)
    .onError(onError)
    .notFound(onNotFound);
  self = app as unknown as Hono<AppEnv>;

  return { app, hub, sessionCache, accessCache, numberingSql };
}

/** Тип для типизированного клиента: `hc<AppType>(baseUrl)` из hono/client */
export type AppType = ReturnType<typeof createApp>['app'];
