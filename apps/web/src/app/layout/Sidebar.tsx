/* Боковая навигация — порт renderSidebar() из shell/layout.js */
import * as React from 'react';
import { NavLink, useMatch, useNavigate } from 'react-router';
import {
  BookOpen,
  Newspaper,
  ChartGantt,
  ChevronRight,
  ChevronsUpDown,
  CircleHelp,
  Ellipsis,
  Keyboard,
  Link as LinkIcon,
  List,
  Lock,
  MessageCircle,
  PanelLeft,
  Paperclip,
  Plus,
  SquareKanban,
  Star,
} from 'lucide-react';
import { IconButton, Menu, MenuContent, MenuItem, MenuLabel, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger, Tooltip, toast } from '@/components/ui';
import { cn } from '@/lib/utils';
import { NAV_GROUPS, SECTIONS, type NavGroupId, type SectionId } from '../routes';
import { groupPanelId, useSidePanel } from './SidePanel';
import { useWorkspace } from '../data/store';
import { useSession } from '../data/session';
import { useSectionAccess } from '../positions/access';
import { useNewLeadsCount } from '../leads/data';
import { NewWorkspaceDialog } from '../overlays/new-workspace';
import { PROJECT_STATUS, allTasks, projectColor, visibleProjects } from '../data/selectors';
import { diffDays, parse, today } from '../lib/dates';
import { WorkspaceLogo } from '../components/brand';
import { NamedIcon } from '../components/icons';
import { UserMenu } from './UserMenu';
import { MemberAvatar } from '../components/workspace';
import { useHelp, useProjectForms, useShortcuts, useTeamForm } from '../overlays';
import { useCustomEntities } from '../meta/data';
import { entityIcon } from '../meta/icons';
import { t, useT } from '@/i18n';

const soon = (what: string) => toast.info(t('common.notMovedYet', { what }));

interface ItemProps {
  to: string;
  label: string;
  icon: React.ReactNode;
  count?: number | string;
  dot?: boolean;
  danger?: boolean;
  collapsed: boolean;
  end?: boolean;
}

/** NavLink с классом .sitem/.on. className-функция остаётся внутри: Radix Slot (Tooltip asChild)
    склеивает className как строки и превратил бы функцию в текст. */
function SideLink({ className, ...props }: Omit<React.ComponentProps<typeof NavLink>, 'className'> & { className?: string }) {
  return <NavLink className={({ isActive }) => cn('sitem', isActive && 'on', className)} {...props} />;
}

/** Пункт навигации (sItem). В свёрнутом режиме подпись уходит в тултип справа. */
function Item({ to, label, icon, count, dot, danger, collapsed, end }: ItemProps) {
  const link = (
    <SideLink to={to} end={end} aria-label={collapsed ? label : undefined}>
      {icon}
      <span className="trunc">{label}</span>
      {!!count && <span className={cn('ct', dot && 'dotc', danger && 'danger')}>{count}</span>}
    </SideLink>
  );
  return collapsed ? (
    <Tooltip content={label} side="right">
      {link}
    </Tooltip>
  ) : (
    link
  );
}

const CRM_IDS = ['crm', 'crmLeads', 'crmCases', 'crmAiChats', 'crmAds', 'crmDeals', 'crmFunnel', 'crmCompanies', 'crmContacts', 'email', 'crmCalls', 'crmActivities', 'crmSalesPlan', 'crmAppointments', 'crmQuoteTemplates'] as const;

function SectionItem({ id, collapsed, count, dot, danger }: { id: SectionId; collapsed: boolean; count?: number; dot?: boolean; danger?: boolean }) {
  const s = SECTIONS[id];
  const access = useSectionAccess();
  if (!access.id(id)) return null; // раздел скрыт должностями (задача 1172)
  return <Item to={s.path} label={s.name} icon={<s.icon size={16} />} count={count} dot={dot} danger={danger} collapsed={collapsed} end={s.path === '/' || s.path === '/projects' || s.path === '/members' || s.path === '/crm'} />;
}

/** Строка группы меню: подпункты открываются во второй панели. Подсвечена, если текущий адрес — в этой группе. */
function GroupRow({ id, collapsed }: { id: NavGroupId; collapsed: boolean }) {
  const panel = useSidePanel();
  const access = useSectionAccess();
  const t = useT();
  const pid = groupPanelId(id);
  const expanded = panel.open && panel.id === pid;
  const label = t(`nav.groups.${id}`);
  const Icon = NAV_GROUPS[id].icon;
  if (!NAV_GROUPS[id].items.some(it => access.id(it.id))) return null; // все пункты группы скрыты должностями
  const row = (
    <button
      className={cn('sitem', panel.routeGroup === id && 'on', expanded && 'expanded')}
      aria-expanded={expanded}
      aria-controls="side-panel"
      aria-label={collapsed ? label : undefined}
      data-side-panel-trigger
      onClick={() => panel.toggle(pid)}
    >
      <Icon size={16} />
      <span className="trunc">{label}</span>
      <ChevronRight size={14} className="ct chev" />
    </button>
  );
  return collapsed ? (
    <Tooltip content={label} side="right">
      {row}
    </Tooltip>
  ) : (
    row
  );
}

const SUB_PAGES = [
  ['board', SquareKanban],
  ['list', List],
  ['timeline', ChartGantt],
  ['files', Paperclip],
] as const;

function ProjectItem({ id, collapsed }: { id: string; collapsed: boolean }) {
  const { data } = useWorkspace();
  const navigate = useNavigate();
  const p = data.projects.find(x => x.id === id)!;
  const match = useMatch('/projects/:id/:tab?');
  const on = match?.params.id === p.id;
  const [open, setOpen] = React.useState(false);
  const st = PROJECT_STATUS[p.status];
  const t = useT();

  const row = (
    <div
      className={cn('sitem', on && 'on')}
      role="link"
      tabIndex={0}
      onClick={() => navigate(`/projects/${p.id}`)}
      onKeyDown={e => e.key === 'Enter' && navigate(`/projects/${p.id}`)}
      aria-label={collapsed ? p.name : undefined}
    >
      <span
        className="pico"
        style={{ '--c': projectColor(p) } as React.CSSProperties}
        onClick={e => {
          e.stopPropagation();
          setOpen(o => !o);
        }}
      >
        <NamedIcon name={p.icon} size={12} />
      </span>
      <span className="trunc">{p.name}</span>
      {p.fav && (
        <span className="fav">
          <Star size={11} />
        </span>
      )}
      {p.private && (
        <span className="faint" style={{ marginLeft: 4 }}>
          <Lock size={11} />
        </span>
      )}
      <span className="sdot" style={{ background: st.c }} title={st.name} />
      <span className="hov" onClick={e => e.stopPropagation()}>
        <Menu>
          <MenuTrigger asChild>
            <button className="ibtn ibtn-xs" aria-label={t('nav.projectOptions')}>
              <Ellipsis size={14} />
            </button>
          </MenuTrigger>
          <MenuContent>
            <MenuItem icon={<Star size={15} />} onSelect={() => soon(t('nav.favorites'))}>
              {p.fav ? t('nav.removeFavorite') : t('nav.addFavorite')}
            </MenuItem>
            <MenuItem icon={<LinkIcon size={15} />} onSelect={() => toast(t('common.linkCopied'))}>
              {t('nav.copyLink')}
            </MenuItem>
          </MenuContent>
        </Menu>
        <button className="ibtn ibtn-xs" aria-label={open ? t('nav.collapse') : t('nav.expand')} aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <ChevronRight size={13} className={cn('chev', open && 'open')} />
        </button>
      </span>
    </div>
  );

  return (
    <div className="sproj">
      {collapsed ? (
        <Tooltip content={p.name} side="right">
          {row}
        </Tooltip>
      ) : (
        row
      )}
      <div className={cn('sub', open && !collapsed && 'open')}>
        {SUB_PAGES.map(([tab, Icon]) => (
          <SideLink key={tab} to={`/projects/${p.id}/${tab}`}>
            <Icon size={14} />
            <span>{t(`projectTabs.${tab}`)}</span>
          </SideLink>
        ))}
      </div>
    </div>
  );
}

export function Sidebar({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const { data } = useWorkspace();
  const shortcuts = useShortcuts();
  const help = useHelp();
  const unreadInbox = data.notifs.filter(n => !n.read && n.type !== 'update').length;
  const unreadAll = data.notifs.filter(n => !n.read).length;
  const myDue = allTasks(data).filter(t => t.assignee === data.me && t.status !== 'done' && t.due && diffDays(parse(t.due), today()) <= 0).length;
  const projects = visibleProjects(data).filter(p => p.status !== 'complete');
  const archived = data.tasks.filter(t => t.archived).length + data.projects.filter(p => p.archived).length;
  const me = data.members.find(m => m.id === data.me)!;
  const projectForms = useProjectForms();
  const teamForm = useTeamForm();
  const session = useSession();
  const navigate = useNavigate();
  const [newWs, setNewWs] = React.useState(false);
  const customEntities = useCustomEntities();
  const t = useT();
  const access = useSectionAccess();
  const showProjects = access.section('projects');
  const newLeadsCount = useNewLeadsCount(access.section('crm') && access.id('crmLeads'));
  /** Пункт раздела с другой подписью или без особых правил end — как SectionItem */
  const item = (id: SectionId, label?: string) => !access.id(id) ? null : <Item to={SECTIONS[id].path} label={label ?? SECTIONS[id].name} icon={React.createElement(SECTIONS[id].icon, { size: 16 })} collapsed={collapsed} />;

  return (
    <nav className="side" aria-label={t('nav.main')}>
      <NewWorkspaceDialog open={newWs} onOpenChange={setNewWs} />
      <div className="side-top">
        <div className="row" style={{ gap: 2 }}>
          <Menu>
            <MenuTrigger asChild>
              <button className="ws flex-1" aria-label={t('nav.switchWorkspace')}>
                <WorkspaceLogo ws={data.ws} />
                <span className="ws-name trunc">{data.ws.name}</span>
                <span className="chev-d faint">
                  <ChevronsUpDown size={13} />
                </span>
              </button>
            </MenuTrigger>
            <MenuContent className="min-w-[220px]">
              <MenuLabel>{t('nav.workspaces')}</MenuLabel>
              <MenuRadioGroup
                value={session.active?.id}
                onValueChange={id => {
                  session.switchWorkspace(id);
                  navigate('/');
                }}
              >
                {session.workspaces.map(w => (
                  <MenuRadioItem key={w.id} value={w.id} icon={<WorkspaceLogo ws={{ name: w.name, url: w.slug, c: w.color, brand: w.brand }} size={18} />}>
                    {w.name}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
              <MenuSeparator />
              <MenuItem icon={<Plus size={15} />} onSelect={() => setNewWs(true)}>
                {t('nav.createWorkspace')}
              </MenuItem>
            </MenuContent>
          </Menu>
          {!collapsed && (
            <IconButton size="sm" className="hide-m" label={t('nav.collapseSidebar')} shortcut="[" onClick={onToggle}>
              <PanelLeft size={15} />
            </IconButton>
          )}
        </div>
      </div>

      <div className="side-scroll">
        {collapsed && (
          <Tooltip content={t('nav.expandSidebar')} side="right">
            <button className="sitem" aria-label={t('nav.expandSidebar')} onClick={onToggle}>
              <PanelLeft size={16} />
            </button>
          </Tooltip>
        )}
        <SectionItem id="home" collapsed={collapsed} />
        <SectionItem id="inbox" collapsed={collapsed} count={unreadInbox} dot />
        <SectionItem id="mytasks" collapsed={collapsed} count={myDue} />
        <SectionItem id="favorites" collapsed={collapsed} />
        <SectionItem id="notifications" collapsed={collapsed} count={unreadAll} />

        <div className="sgroup">
          <div className="sgroup-h">{t('nav.groups.workspace')}</div>
          {(['overview', 'tenders', 'objects', 'projects', 'tasks', 'whiteboards', 'documents', 'ai_employees', 'chats', 'calendar', 'timeline', 'members', 'activity'] as const).map(id => (
            <SectionItem key={id} id={id} collapsed={collapsed} />
          ))}
        </div>

        {access.section('crm') && CRM_IDS.some(id => access.id(id)) && (
          <div className="sgroup">
            <div className="sgroup-h">{t('nav.groups.crm')}</div>
            {CRM_IDS.map(id => (
              <SectionItem key={id} id={id} collapsed={collapsed} count={id === 'crmLeads' ? newLeadsCount : undefined} dot={id === 'crmLeads'} danger={id === 'crmLeads'} />
            ))}
          </div>
        )}

        {access.section('catalog') && (
          <div className="sgroup">
            <div className="sgroup-h">{t('nav.groups.catalog')}</div>
            {item('catalog')}
          </div>
        )}

        {/* торговля, услуги, производство и финансы — одной строкой, подпункты во второй панели */}
        <div className="sgroup">
          {(['trade', 'services', 'production', 'transport', 'finance'] as const).map(id => (
            <GroupRow key={id} id={id} collapsed={collapsed} />
          ))}
          {item('marking', t('sections.marking'))}
        </div>

        {access.section('automations') && access.id('automations') && (
          <div className="sgroup">
            <div className="sgroup-h">{t('nav.groups.automation')}</div>
            {item('automations')}
          </div>
        )}

        {(access.id('analytics') || !!customEntities.length) && (
          <div className="sgroup">
            <div className="sgroup-h">{t('nav.groups.data')}</div>
            {item('analytics', t('sections.analytics'))}
            {customEntities.map(e => {
              const I = entityIcon(e.icon);
              return <Item key={e.key} to={`/data/${e.key}`} label={e.name} icon={<I size={16} />} collapsed={collapsed} />;
            })}
          </div>
        )}

        <div className="sgroup">
          <div className="sgroup-h">
            <span>{t('nav.groups.projects')}</span>
            <span className="sp" />
            <IconButton size="xs" label={t('nav.newProject')} shortcut="P" onClick={() => projectForms.create()}>
              <Plus size={14} />
            </IconButton>
          </div>
          {showProjects && projects.map(p => (
            <ProjectItem key={p.id} id={p.id} collapsed={collapsed} />
          ))}
          <SectionItem id="archive" collapsed={collapsed} count={archived} />
        </div>

        <div className="sgroup">
          <div className="sgroup-h">
            <span>{t('nav.groups.teams')}</span>
            <span className="sp" />
            <IconButton size="xs" label={t('nav.newTeam')} onClick={() => teamForm.create()}>
              <Plus size={14} />
            </IconButton>
          </div>
          {data.teams.map(t => (
            <Item key={t.id} to={`/teams/${t.id}`} label={t.name} icon={<NamedIcon name={t.icon} size={16} />} collapsed={collapsed} />
          ))}
        </div>
      </div>

      <div className="side-bot">
        <Menu>
          <MenuTrigger asChild>
            <button className="sitem" aria-label={collapsed ? t('nav.help') : undefined}>
              <CircleHelp size={16} />
              <span>{t('nav.helpResources')}</span>
            </button>
          </MenuTrigger>
          <MenuContent side="top">
            <MenuItem icon={<BookOpen size={15} />} shortcut="F1" onSelect={() => help.open()}>
              {t('nav.documentation')}
            </MenuItem>
            <MenuItem icon={<Newspaper size={15} />} onSelect={() => navigate(SECTIONS.changelog.path)}>
              {t('sections.changelog')}
            </MenuItem>
            <MenuItem icon={<Keyboard size={15} />} shortcut="?" onSelect={() => shortcuts.open()}>
              {t('nav.shortcuts')}
            </MenuItem>
            <MenuItem icon={<MessageCircle size={15} />}>{t('nav.support')}</MenuItem>
          </MenuContent>
        </Menu>
        <SectionItem id="upgrade" collapsed={collapsed} />
        <SectionItem id="settings" collapsed={collapsed} />
        <UserMenu side="top" align="start">
          <button className="sitem" style={{ height: 36 }} aria-label={collapsed ? t('nav.profile') : undefined}>
            <MemberAvatar id={data.me} online tooltip={false} />
            <span className="trunc" style={{ color: 'var(--text)', fontWeight: 500 }}>
              {me.name}
            </span>
            <span className="ct">
              <ChevronsUpDown size={13} />
            </span>
          </button>
        </UserMenu>
      </div>
    </nav>
  );
}
