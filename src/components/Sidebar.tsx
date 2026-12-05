import {
  Activity,
  Bot,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  Clock,
  FolderKanban,
  GraduationCap,
  Inbox,
  LayoutDashboard,
  Layers,
  Package,
  Receipt,
  RotateCcw,
  Server,
  Settings,
  ShieldCheck,
  Target,
  Timer,
  X,
} from 'lucide-react';
import type { HermesDatabaseState } from '../engine/types';
import { NAV_GROUPS, NAV_ITEMS, type NavModuleId } from './navConfig';

interface SidebarProps {
  activeNav: NavModuleId;
  onSelectNav: (id: NavModuleId) => void;
  state: HermesDatabaseState;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

function getNavIcon(id: NavModuleId) {
  switch (id) {
    case 'cockpit':
      return LayoutDashboard;
    case 'my_actions':
      return CheckCircle2;
    case 'ai_inbox':
      return Inbox;
    case 'approvals':
      return ShieldCheck;
    case 'waiting':
      return Clock;
    case 'all_cases':
      return Layers;
    case 'orders':
      return Package;
    case 'returns':
      return RotateCcw;
    case 'invoices':
      return Receipt;
    case 'family_school':
      return GraduationCap;
    case 'home_real_estate':
      return Building2;
    case 'deadlines':
      return CalendarClock;
    case 'projects':
      return FolderKanban;
    case 'goals':
      return Target;
    case 'hermes_activity':
      return Bot;
    case 'automations':
      return Timer;
    case 'system_status':
      return Server;
    case 'settings':
      return Settings;
    default:
      return Activity;
  }
}

function getNavCount(id: NavModuleId, state: HermesDatabaseState): number | null {
  const openCases = state.cases.filter(
    (c) => c.processingStatus !== 'Abgeschlossen' && c.processingStatus !== 'Archiviert'
  );
  switch (id) {
    case 'my_actions':
      return openCases.filter(
        (c) => c.processingStatus === 'Aktion durch mich erforderlich' || c.processingStatus === 'Prüfung erforderlich'
      ).length;
    case 'ai_inbox':
      return state.aiInbox.filter((p) => p.status === 'pending' || p.status === 'quarantined').length;
    case 'approvals':
      return state.approvals.filter((a) => a.status === 'pending').length;
    case 'waiting':
      return openCases.filter((c) => c.processingStatus === 'Warte auf Dritte').length;
    case 'all_cases':
      return openCases.length;
    case 'orders':
      return openCases.filter((c) => c.caseTypeId === 'order').length;
    case 'returns':
      return openCases.filter((c) => c.caseTypeId === 'return').length;
    case 'invoices':
      return openCases.filter((c) => c.caseTypeId === 'invoice').length;
    case 'family_school':
      return openCases.filter((c) => c.caseTypeId === 'family_school').length;
    case 'home_real_estate':
      return openCases.filter((c) => c.caseTypeId === 'home_energy' || c.caseTypeId === 'real_estate').length;
    case 'projects':
      return state.projects.filter((p) => p.status !== 'Abgeschlossen').length;
    case 'goals':
      return state.goals.length;
    default:
      return null;
  }
}

export function Sidebar({ activeNav, onSelectNav, state, mobileOpen, onCloseMobile }: SidebarProps) {
  const hiddenSet = new Set(state.settings.hiddenNavModules);

  const desktopSidebar = (
    <div className="flex h-full flex-col bg-[#F5F5F7]/92 dark:bg-[#161618]/92 backdrop-blur-2xl border-r border-black/[0.08] dark:border-white/[0.09]">
      <div className="flex items-center justify-between px-5 h-14 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
        <button
          type="button"
          onClick={() => {
            onSelectNav('cockpit');
            onCloseMobile();
          }}
          className="text-[16px] font-display font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7] whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] rounded-lg"
        >
          Hermes Cockpit
        </button>
      </div>

      <nav aria-label="Hauptnavigation" className="flex-1 overflow-y-auto px-3 py-3.5 space-y-4">
        {NAV_GROUPS.map((group) => {
          const items = NAV_ITEMS.filter(
            (item) => item.group === group && (item.alwaysVisible || !hiddenSet.has(item.id))
          );
          if (items.length === 0) return null;
          return (
            <div key={group}>
              <div className="px-2.5 mb-1 text-[11px] font-semibold tracking-[0.01em] text-[#8E8E93] dark:text-[#8E8E93]">
                {group}
              </div>
              <ul className="space-y-0.5">
                {items.map((item) => {
                  const Icon = getNavIcon(item.id);
                  const count = getNavCount(item.id, state);
                  const isActive = activeNav === item.id;
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        onClick={() => {
                          onSelectNav(item.id);
                          onCloseMobile();
                        }}
                        aria-current={isActive ? 'page' : undefined}
                        className={`w-full flex items-center justify-between gap-2 px-2.5 py-[7px] rounded-[10px] text-[13px] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
                          isActive
                            ? 'bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.2] text-[#007AFF] dark:text-[#409CFF] font-medium'
                            : 'text-[#3A3A3C] dark:text-[#D1D1D6] hover:bg-black/[0.045] dark:hover:bg-white/[0.07] hover:text-[#1D1D1F] dark:hover:text-white'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={`w-[16px] h-[16px] shrink-0 ${
                              isActive
                                ? 'text-[#007AFF] dark:text-[#409CFF]'
                                : 'text-[#8E8E93] dark:text-[#8E8E93]'
                            }`}
                            strokeWidth={isActive ? 2.1 : 1.8}
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {count !== null && count > 0 && (
                          <span
                            className={`text-xs font-mono tabular-nums shrink-0 ${
                              isActive
                                ? 'text-[#007AFF] dark:text-[#409CFF] font-semibold'
                                : item.id === 'approvals' || item.id === 'my_actions'
                                  ? 'text-[#FF9500] dark:text-[#FF9F0A] font-medium'
                                  : 'text-[#8E8E93]'
                            }`}
                          >
                            {count}
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </nav>

      <div className="px-4 py-3 border-t border-black/[0.06] dark:border-white/[0.08] text-xs text-[#6E6E73] dark:text-[#98989D] space-y-1 shrink-0">
        <div className="flex items-center justify-between">
          <span>KI-Modus</span>
          <span className="font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
            {state.settings.aiOperatingMode}
          </span>
        </div>
        <div className="flex items-center justify-between">
          <span>KI-Schreibzugriff</span>
          <span
            className={
              state.settings.aiWritesEnabled
                ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                : 'text-[#D70015] dark:text-[#FF453A] font-medium'
            }
          >
            {state.settings.aiWritesEnabled ? 'Aktiv' : 'Gesperrt'}
          </span>
        </div>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">{desktopSidebar}</aside>

      {/* Native iOS Rounded Bottom Sheet for "Mehr" / All Modules on iPhone */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex flex-col justify-end">
          <div
            className="fixed inset-0 bg-black/40 backdrop-blur-[2px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Alle Bereiche"
            className="relative z-10 w-full max-h-[86dvh] bg-[#F2F2F7] dark:bg-[#1C1C1E] rounded-t-[28px] border-t border-black/[0.08] dark:border-white/[0.12] flex flex-col overflow-hidden shadow-2xl pb-safe"
          >
            {/* iOS Grab Handle */}
            <div className="flex justify-center pt-2.5 pb-1 shrink-0">
              <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/25" />
            </div>

            <div className="flex items-center justify-between px-5 py-2.5 border-b border-black/[0.06] dark:border-white/[0.08] shrink-0">
              <span className="text-[17px] font-display font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Alle Bereiche
              </span>
              <button
                type="button"
                onClick={onCloseMobile}
                aria-label="Menü schließen"
                className="w-9 h-9 rounded-full bg-black/[0.06] dark:bg-white/[0.1] flex items-center justify-center text-[#6E6E73] dark:text-[#AEAEB2] active:scale-95 transition-transform"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <nav aria-label="Mobile Modulauswahl" className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
              {NAV_GROUPS.map((group) => {
                const items = NAV_ITEMS.filter(
                  (item) => item.group === group && (item.alwaysVisible || !hiddenSet.has(item.id))
                );
                if (items.length === 0) return null;
                return (
                  <div key={group}>
                    <div className="px-3 mb-1.5 text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                      {group}
                    </div>
                    <ul className="bg-white dark:bg-[#2C2C2E] rounded-2xl border border-black/[0.05] dark:border-white/[0.06] divide-y divide-black/[0.06] dark:divide-white/[0.08] overflow-hidden">
                      {items.map((item) => {
                        const Icon = getNavIcon(item.id);
                        const count = getNavCount(item.id, state);
                        const isActive = activeNav === item.id;
                        return (
                          <li key={item.id}>
                            <button
                              type="button"
                              onClick={() => {
                                onSelectNav(item.id);
                                onCloseMobile();
                              }}
                              aria-current={isActive ? 'page' : undefined}
                              className={`w-full min-h-[48px] px-4 py-2.5 flex items-center justify-between gap-3 text-[15px] transition-colors active:bg-black/[0.04] dark:active:bg-white/[0.06] ${
                                isActive
                                  ? 'text-[#007AFF] dark:text-[#0A84FF] font-medium'
                                  : 'text-[#1D1D1F] dark:text-[#F5F5F7]'
                              }`}
                            >
                              <span className="flex items-center gap-3 min-w-0">
                                <Icon
                                  className={`w-[19px] h-[19px] shrink-0 ${
                                    isActive
                                      ? 'text-[#007AFF] dark:text-[#0A84FF]'
                                      : 'text-[#8E8E93] dark:text-[#98989D]'
                                  }`}
                                  strokeWidth={1.9}
                                />
                                <span className="truncate">{item.label}</span>
                              </span>
                              <span className="flex items-center gap-2 shrink-0">
                                {count !== null && count > 0 && (
                                  <span
                                    className={`text-[14px] font-mono tabular-nums ${
                                      item.id === 'approvals' || item.id === 'my_actions'
                                        ? 'text-[#FF9500] dark:text-[#FF9F0A] font-semibold'
                                        : 'text-[#8E8E93]'
                                    }`}
                                  >
                                    {count}
                                  </span>
                                )}
                                <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                              </span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}

              {/* Status Footer inside Sheet */}
              <div className="bg-white dark:bg-[#2C2C2E] rounded-2xl border border-black/[0.05] dark:border-white/[0.06] px-4 py-3 text-[13px] text-[#6E6E73] dark:text-[#98989D] space-y-1.5">
                <div className="flex items-center justify-between">
                  <span>KI-Betriebsmodus</span>
                  <span className="font-mono text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {state.settings.aiOperatingMode}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>KI-Schreibzugriff</span>
                  <span
                    className={
                      state.settings.aiWritesEnabled
                        ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                        : 'text-[#D70015] dark:text-[#FF453A] font-medium'
                    }
                  >
                    {state.settings.aiWritesEnabled ? 'Aktiv' : 'Gesperrt'}
                  </span>
                </div>
              </div>
            </nav>
          </aside>
        </div>
      )}
    </>
  );
}
