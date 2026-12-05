export type NavModuleId =
  | 'cockpit'
  | 'my_actions'
  | 'ai_inbox'
  | 'all_cases'
  | 'orders'
  | 'returns'
  | 'invoices'
  | 'family_school'
  | 'home_real_estate'
  | 'waiting'
  | 'deadlines'
  | 'projects'
  | 'goals'
  | 'hermes_activity'
  | 'approvals'
  | 'automations'
  | 'settings'
  | 'system_status';

export interface NavItemConfig {
  id: NavModuleId;
  label: string;
  group: 'Zentrale' | 'Vorgangsmodule' | 'Planung & Steuerung' | 'System';
  alwaysVisible?: boolean;
}

export const NAV_ITEMS: NavItemConfig[] = [
  { id: 'cockpit', label: 'Cockpit', group: 'Zentrale', alwaysVisible: true },
  { id: 'my_actions', label: 'Mein Handlungsbedarf', group: 'Zentrale' },
  { id: 'ai_inbox', label: 'KI-Eingang', group: 'Zentrale' },
  { id: 'approvals', label: 'Freigaben', group: 'Zentrale' },
  { id: 'waiting', label: 'Warte auf', group: 'Zentrale' },

  { id: 'all_cases', label: 'Alle Vorgänge', group: 'Vorgangsmodule' },
  { id: 'orders', label: 'Bestellungen', group: 'Vorgangsmodule' },
  { id: 'returns', label: 'Retouren', group: 'Vorgangsmodule' },
  { id: 'invoices', label: 'Rechnungen', group: 'Vorgangsmodule' },
  { id: 'family_school', label: 'Familie & Schule', group: 'Vorgangsmodule' },
  { id: 'home_real_estate', label: 'Haus & Immobilien', group: 'Vorgangsmodule' },

  { id: 'deadlines', label: 'Fristen & Kalender', group: 'Planung & Steuerung' },
  { id: 'projects', label: 'Projekte', group: 'Planung & Steuerung' },
  { id: 'goals', label: 'Ziele', group: 'Planung & Steuerung' },
  { id: 'hermes_activity', label: 'Hermes-Aktivitäten', group: 'Planung & Steuerung' },

  { id: 'automations', label: 'Automatisierungen', group: 'System' },
  { id: 'system_status', label: 'Systemstatus', group: 'System' },
  { id: 'settings', label: 'Einstellungen', group: 'System', alwaysVisible: true },
];

export const NAV_GROUPS: Array<NavItemConfig['group']> = [
  'Zentrale',
  'Vorgangsmodule',
  'Planung & Steuerung',
  'System',
];
