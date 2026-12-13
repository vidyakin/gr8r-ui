/* Разделы настроек — порт SET_NAV и SHORTCUTS из pages/settings.js и overlays/modals.js.
   Строки здесь — ключи словаря, в UI переводятся через t('settings.nav.groups.<group>'|'settings.nav.items.<item>'|'settings.shortcuts.groups.<group>'|'settings.shortcuts.items.<item>').
   id — сегмент URL (routes.ts), оставлены kebab-case и цифры как было. */
import { Copy, Inbox, Mail, Layers, CircleX, GitBranch, Plug, Shapes, Stamp, Building2, Database, Factory, Clock, CreditCard, FolderKanban, Gem, Keyboard, KeyRound, Languages, MonitorSmartphone, Palette, Receipt, Server, Shield, SlidersHorizontal, User, UserCheck, Users, UsersRound, type LucideIcon } from 'lucide-react';
import { MOD } from '../lib/platform';

export const SET_NAV: [string, [id: string, nameKey: string, icon: LucideIcon][]][] = [
  [
    'general',
    [
      ['workspace', 'workspace', Building2],
      ['appearance', 'appearance', Palette],
      ['language', 'language', Languages],
      ['datetime', 'datetime', Clock],
    ],
  ],
  [
    'workspace',
    [
      ['organizations', 'organizations', Building2],
      ['members', 'members', Users],
      ['teams', 'teams', UsersRound],
      ['projects', 'projects', FolderKanban],
      ['permissions', 'permissions', Shield],
      ['data-model', 'dataModel', Database],
      ['production', 'production', Factory],
      ['project-templates', 'projectTemplates', Copy],
      ['product-kinds', 'productKinds', Shapes],
      ['approval-routes', 'approvalRoutes', Stamp],
      ['crm', 'crm', GitBranch],
      ['lost-reasons', 'lostReasons', CircleX],
      ['mail', 'mail', Mail],
      ['integrations', 'integrations', Plug],
    ],
  ],
  [
    'notifications',
    [
      ['notif-assign', 'notifAssign', UserCheck],
    ],
  ],
  [
    'personal',
    [
      ['profile', 'profile', User],
      ['preferences', 'preferences', SlidersHorizontal],
      ['shortcuts', 'shortcuts', Keyboard],
    ],
  ],
  [
    'security',
    [
      ['two-factor', 'twoFactor', KeyRound],
      ['workspace-security', 'workspaceSecurity', Shield],
      ['password', 'password', KeyRound],
      ['sessions', 'sessions', MonitorSmartphone],
    ],
  ],
  [
    'billing',
    [
      ['plan', 'plan', Gem],
      ['payment', 'payment', CreditCard],
      ['invoices', 'invoices', Receipt],
    ],
  ],
  // Только для оператора установки (users.is_operator), SettingsPage скрывает группу остальным
  ['operator', [['tenants', 'tenants', Server], ['plans', 'plans', Layers], ['requests', 'requests', Inbox]]],
];

/** Группы разделов настроек, объединённых на одной странице со вкладками (сохраняют свои URL /settings/:id) */
export const SET_TAB_GROUPS: Record<string, readonly [id: string, nameKey: string][]> = {
  organizations: [
    ['organizations', 'organizations'],
    ['positions', 'positions'],
    ['departments', 'departments'],
    ['warehouses', 'warehouses'],
    ['edo', 'edo'],
    ['cost-items', 'costItems'],
    ['delivery-methods', 'deliveryMethods'],
  ],
  production: [
    ['production', 'productionSettings'],
    ['marking', 'marking'],
    ['plm', 'plm'],
    ['work-orders', 'workOrders'],
  ],
  crm: [
    ['lead-statuses', 'leadStatuses'],
    ['lead-forms', 'leadForms'],
    ['lead-sources', 'leadSources'],
    ['deal-pipelines', 'dealPipelines'],
    ['telephony', 'telephony'],
    ['cases', 'cases'],
  ],
};

export const DEFAULT_SECTION = 'appearance';
export const SET_SECTIONS = SET_NAV.flatMap(g => g[1]);

export const SHORTCUTS: [string, [nameKey: string, keys: string[]][]][] = [
  [
    'general',
    [
      ['commandMenu', [MOD, 'K']],
      ['search', ['/']],
      ['keyboardShortcuts', ['?']],
      ['toggleSidebar', ['[']],
      ['toggleDarkMode', [MOD, 'Shift', 'L']],
      ['closePanel', ['Esc']],
    ],
  ],
  [
    'create',
    [
      ['newTask', ['N']],
      ['newProject', ['P']],
      ['submitForm', [MOD, '↵']],
      ['sendComment', [MOD, '↵']],
    ],
  ],
  [
    'navigate',
    [
      ['goHome', ['G', 'H']],
      ['goMyTasks', ['G', 'T']],
      ['goProjects', ['G', 'P']],
      ['goInbox', ['G', 'I']],
      ['goCalendar', ['G', 'C']],
      ['goSettings', ['G', 'S']],
    ],
  ],
  [
    'command',
    [
      ['moveSelection', ['↑', '↓']],
      ['runCommand', ['↵']],
      ['searchMode', ['Tab']],
    ],
  ],
];
