import { CheckCircle2, FolderKanban, Inbox, LayoutDashboard, MoreHorizontal } from 'lucide-react';
import type { HermesDatabaseState } from '../engine/types';
import type { NavModuleId } from './navConfig';

interface MobileTabBarProps {
  activeNav: NavModuleId;
  onSelectNav: (id: NavModuleId) => void;
  onOpenMore: () => void;
  moreOpen: boolean;
  state: HermesDatabaseState;
}

const PRIMARY_TABS: ReadonlyArray<NavModuleId> = ['cockpit', 'my_actions', 'ai_inbox', 'projects'];

export function MobileTabBar({
  activeNav,
  onSelectNav,
  onOpenMore,
  moreOpen,
  state,
}: MobileTabBarProps) {
  const openCases = state.cases.filter(
    (c) => c.processingStatus !== 'Abgeschlossen' && c.processingStatus !== 'Archiviert'
  );
  const myActionsCount = openCases.filter(
    (c) =>
      c.processingStatus === 'Aktion durch mich erforderlich' ||
      c.processingStatus === 'Prüfung erforderlich'
  ).length;
  const inboxCount = state.aiInbox.filter(
    (p) => p.status === 'pending' || p.status === 'quarantined'
  ).length;
  const approvalsCount = state.approvals.filter((a) => a.status === 'pending').length;

  const isMoreActive = moreOpen || !PRIMARY_TABS.includes(activeNav);

  const tabs: Array<{
    id: NavModuleId | 'more';
    label: string;
    icon: typeof LayoutDashboard;
    active: boolean;
    badge?: number;
    onClick: () => void;
  }> = [
    {
      id: 'cockpit',
      label: 'Cockpit',
      icon: LayoutDashboard,
      active: !moreOpen && activeNav === 'cockpit',
      onClick: () => onSelectNav('cockpit'),
    },
    {
      id: 'my_actions',
      label: 'Aufgaben',
      icon: CheckCircle2,
      active: !moreOpen && activeNav === 'my_actions',
      badge: myActionsCount,
      onClick: () => onSelectNav('my_actions'),
    },
    {
      id: 'ai_inbox',
      label: 'Eingang',
      icon: Inbox,
      active: !moreOpen && activeNav === 'ai_inbox',
      badge: inboxCount,
      onClick: () => onSelectNav('ai_inbox'),
    },
    {
      id: 'projects',
      label: 'Projekte',
      icon: FolderKanban,
      active: !moreOpen && activeNav === 'projects',
      onClick: () => onSelectNav('projects'),
    },
    {
      id: 'more',
      label: 'Mehr',
      icon: MoreHorizontal,
      active: isMoreActive,
      badge: approvalsCount > 0 ? approvalsCount : undefined,
      onClick: onOpenMore,
    },
  ];

  return (
    <nav
      aria-label="iPhone-Navigation"
      className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#F9F9FB]/88 dark:bg-[#161618]/88 backdrop-blur-2xl border-t border-black/[0.08] dark:border-white/[0.11] pb-safe"
    >
      <div className="grid grid-cols-5 h-[60px] max-w-lg mx-auto px-1">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={tab.onClick}
              aria-current={tab.active ? 'page' : undefined}
              className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] min-w-[44px] rounded-xl transition-colors active:scale-95 ${
                tab.active
                  ? 'text-[#007AFF] dark:text-[#0A84FF]'
                  : 'text-[#8E8E93] dark:text-[#98989D] hover:text-[#1D1D1F] dark:hover:text-[#F5F5F7]'
              }`}
            >
              <span className="relative flex items-center justify-center">
                <Icon className="w-[22px] h-[22px]" strokeWidth={tab.active ? 2.2 : 1.8} />
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span
                    aria-label={`${tab.badge} offen`}
                    className="absolute -top-1 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] dark:bg-[#FF453A] text-white text-[10px] font-semibold leading-none flex items-center justify-center tabular-nums"
                  >
                    {tab.badge > 99 ? '99+' : tab.badge}
                  </span>
                )}
              </span>
              <span className="text-[10px] font-medium tracking-[-0.01em] leading-tight truncate max-w-full">
                {tab.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
