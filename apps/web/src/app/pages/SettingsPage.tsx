/* Настройки — порт pageSettings и settingsBody из pages/settings.js.
   Раздел — часть адреса (/settings/:section), поэтому переключается ссылками и работает с кнопкой «назад». */
import * as React from 'react';
import { NavLink, Navigate, useNavigate, useParams } from 'react-router';
import { Tab, Tabs, TabsList } from '@/components/ui';
import { SECTIONS } from '../routes';
import { DEFAULT_SECTION, SET_NAV, SET_TAB_GROUPS } from '../settings/nav';
import { AppearanceSection, DateTimeSection, LanguageSection, MembersSection, PermissionsSection, ProjectsSection, TeamsSection, WorkspaceSection } from '../settings/general';
import { DataModelSection } from '../settings/data-model';
import { MarkingSettingsSection } from '../settings/marking-settings';
import { EdoSettingsSection } from '../settings/edo-settings';
import { PlmSection, ProductionSection } from '../settings/production';
import { CostItemsSection, OrganizationsSection, WarehousesSection } from '../settings/documents';
import { WorkOrderKindsSection } from '../settings/work-orders';
import { DeliveryMethodsSection } from '../settings/delivery';
import { PositionsSection, ProductKindsSection } from '../settings/positions';
import { DepartmentsSection } from '../settings/departments';
import { ApprovalRoutesSection } from '../approvals/RoutesSettings';
import { ProjectTemplatesSection } from '../settings/project-templates';
import { LeadFormsSection, LeadStatusesSection } from '../settings/leads';
import { CasesSettingsSection } from '../settings/cases';
import { DealPipelinesSection, LostReasonsSection } from '../settings/deal-pipelines';
import { LeadSourcesSection } from '../settings/lead-sources';
import { TelephonySettingsSection } from '../settings/telephony-settings';
import { IntegrationsSection } from '../settings/integrations';
import { MailSection } from '../settings/mail';
import { TenantsSection } from '../settings/tenants';
import { PlansSection } from '../settings/plans';
import { RequestsSection } from '../settings/requests';
import { useLicense } from '../licensing/data';
import { MODULE_OF_SETTING } from '@erp/shared';
import { useSession } from '../data/session';
import { NotificationsSection, PreferencesSection, ProfileSection, ShortcutsSection } from '../settings/personal';
import { InvoicesSection, PasswordSection, PaymentSection, PlanSection, SessionsSection } from '../settings/account';
import { TotpSection, WorkspaceSecuritySection } from '../settings/security';
import { NotFoundPage } from './PlaceholderPage';
import { useT, type TKey } from '@/i18n';

function Body({ sec, title }: { sec: string; title: string }) {
  switch (sec) {
    case 'workspace':
      return <WorkspaceSection title={title} />;
    case 'appearance':
      return <AppearanceSection title={title} />;
    case 'language':
      return <LanguageSection title={title} />;
    case 'datetime':
      return <DateTimeSection title={title} />;
    case 'members':
      return <MembersSection title={title} />;
    case 'teams':
      return <TeamsSection title={title} />;
    case 'projects':
      return <ProjectsSection title={title} />;
    case 'permissions':
      return <PermissionsSection title={title} />;
    case 'data-model':
      return <DataModelSection title={title} />;
    case 'production':
      return <ProductionSection title={title} />;
    case 'marking':
      return <MarkingSettingsSection title={title} />;
    case 'edo':
      return <EdoSettingsSection title={title} />;
    case 'plm':
      return <PlmSection title={title} />;
    case 'organizations':
      return <OrganizationsSection title={title} />;
    case 'warehouses':
      return <WarehousesSection title={title} />;
    case 'cost-items':
      return <CostItemsSection title={title} />;
    case 'work-orders':
      return <WorkOrderKindsSection title={title} />;
    case 'delivery-methods':
      return <DeliveryMethodsSection title={title} />;
    case 'positions':
      return <PositionsSection title={title} />;
    case 'departments':
      return <DepartmentsSection title={title} />;
    case 'approval-routes':
      return <ApprovalRoutesSection title={title} />;
    case 'project-templates':
      return <ProjectTemplatesSection title={title} />;
    case 'deal-pipelines':
      return <DealPipelinesSection title={title} />;
    case 'lost-reasons':
      return <LostReasonsSection title={title} />;
    case 'lead-statuses':
      return <LeadStatusesSection title={title} />;
    case 'lead-forms':
      return <LeadFormsSection title={title} />;
    case 'cases':
      return <CasesSettingsSection title={title} />;
    case 'lead-sources':
      return <LeadSourcesSection title={title} />;
    case 'mail':
      return <MailSection title={title} />;
    case 'telephony':
      return <TelephonySettingsSection title={title} />;
    case 'integrations':
      return <IntegrationsSection title={title} />;
    case 'plans':
      return <PlansSection title={title} />;
    case 'requests':
      return <RequestsSection title={title} />;
    case 'tenants':
      return <TenantsSection title={title} />;
    case 'product-kinds':
      return <ProductKindsSection title={title} />;
    case 'notif-assign':
      return <NotificationsSection id={sec} title={title} />;
    case 'profile':
      return <ProfileSection title={title} />;
    case 'preferences':
      return <PreferencesSection title={title} />;
    case 'shortcuts':
      return <ShortcutsSection title={title} />;
    case 'two-factor':
      return <TotpSection title={title} />;
    case 'workspace-security':
      return <WorkspaceSecuritySection title={title} />;
    case 'password':
      return <PasswordSection title={title} />;
    case 'sessions':
      return <SessionsSection title={title} />;
    case 'plan':
      return <PlanSection title={title} />;
    case 'payment':
      return <PaymentSection title={title} />;
    default:
      return <InvoicesSection title={title} />;
  }
}

export function SettingsPage() {
  const t = useT();
  const navigate = useNavigate();
  const { section } = useParams();
  const { user, active } = useSession();
  const canManageSecurity = active?.role === 'admin' || active?.role === 'owner';
  const modules = useLicense().data?.modules;
  // пункты выключенных модулей (docs/architecture/licensing.md) скрыты, пока набор не загружен — видны все
  const moduleOn = (k: string) => {
    const m = MODULE_OF_SETTING.get(k);
    return !m || (modules?.includes(m) ?? m !== 'plm');
  };
  const tabVisible = (k: string) => moduleOn(k) && (k !== 'marking' || canManageSecurity);
  const itemVisible = (k: string) => {
    if (k === 'workspace-security' && !canManageSecurity) return false;
    const tabs = SET_TAB_GROUPS[k];
    return tabs ? tabs.some(([tabId]) => tabVisible(tabId)) : tabVisible(k);
  };
  const nav = (user?.isOperator ? SET_NAV : SET_NAV.filter(([g]) => g !== 'operator')).map(([g, items]) => [g, items.filter(([k]) => itemVisible(k))] as (typeof SET_NAV)[number]);
  if (!section) return <Navigate to={`${SECTIONS.settings.path}/${DEFAULT_SECTION}`} replace />;
  if (section === 'agent-access') return <Navigate to={`${SECTIONS.settings.path}/integrations?tab=agent-access`} replace />;
  if (section === 'ai-providers') return <Navigate to={`${SECTIONS.settings.path}/integrations`} replace />;
  // если открыт корневой id группы вкладок (например /settings/crm), который сам не является вкладкой — переходим на первую доступную вкладку
  const groupSelf = SET_TAB_GROUPS[section]?.filter(([k]) => tabVisible(k));
  if (groupSelf && !groupSelf.some(([k]) => k === section)) {
    return groupSelf[0] ? <Navigate to={`${SECTIONS.settings.path}/${groupSelf[0][0]}`} replace /> : <NotFoundPage />;
  }
  const activeGroupEntry = Object.entries(SET_TAB_GROUPS)
    .map(([groupKey, tabs]) => [groupKey, tabs.filter(([k]) => tabVisible(k))] as const)
    .find(([, tabs]) => tabs.some(([k]) => k === section));
  const activeGroupKey = activeGroupEntry?.[0];
  const activeTabs = activeGroupEntry?.[1];
  const cur = nav.flatMap(g => g[1]).find(x => x[0] === section) ?? activeTabs?.find(([k]) => k === section);
  if (!cur) return <NotFoundPage />;
  return (
    <div className="set">
      <nav className="set-nav" aria-label={t('pages.settings.navLabel')}>
        {nav.map(([g, items]) => (
          <React.Fragment key={g}>
            <div className="gh">{t(`settings.nav.groups.${g}` as TKey)}</div>
            {items.map(([k, nKey, Icon]) => (
              <NavLink key={k} to={`${SECTIONS.settings.path}/${k}`} className={({ isActive }) => `sitem ${isActive || k === activeGroupKey ? 'on' : ''}`}>
                <Icon size={15} />
                <span>{t(`settings.nav.items.${nKey}` as TKey)}</span>
              </NavLink>
            ))}
          </React.Fragment>
        ))}
      </nav>
      <div className="set-body">
        <div className={section === 'departments' ? 'set-in wide' : 'set-in'}>
          {activeTabs && (
            <div style={{ marginBottom: 16 }}>
              <Tabs value={section} onValueChange={v => navigate(`${SECTIONS.settings.path}/${v}`)}>
                <TabsList>
                  {activeTabs.map(([k, nKey]) => (
                    <Tab key={k} value={k}>
                      {t(`settings.nav.items.${nKey}` as TKey)}
                    </Tab>
                  ))}
                </TabsList>
              </Tabs>
            </div>
          )}
          <Body sec={section} title={t(`settings.nav.items.${cur[1]}` as TKey)} />
        </div>
      </div>
    </div>
  );
}
