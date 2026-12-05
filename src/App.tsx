import { useCallback, useEffect, useState } from 'react';
import { LogOut, Moon, Plus, Search, Sun, X } from 'lucide-react';
import { AiInboxView, ApprovalsView } from './components/AiInboxAndApprovalsView';
import { AuthGate } from './components/AuthGate';
import { AutomationsView } from './components/AutomationsView';
import { CaseDetailDrawer } from './components/CaseDetailDrawer';
import { CasesView } from './components/CasesView';
import { CockpitDashboard } from './components/CockpitDashboard';
import { MobileTabBar } from './components/MobileTabBar';
import { NewCaseModal } from './components/NewCaseModal';
import {
  HermesActivityView,
  SettingsView,
  SystemStatusView,
} from './components/OperationsAndSettingsView';
import { GoalsView, ProjectsView } from './components/ProjectsAndGoalsView';
import { Sidebar } from './components/Sidebar';
import { DeadlinesView, WaitingView } from './components/WaitingAndDeadlinesView';
import { NAV_ITEMS, type NavModuleId } from './components/navConfig';
import type { EveningBriefingSection, McpToolSpec } from './engine/caseEngine';
import type { AuthIdentity, CaseRecord, CaseTypeId, HermesDatabaseState } from './engine/types';
import {
  hermesApi,
  setAuthToken,
  setUnauthorizedHandler,
  type AuthStatusResponse,
} from './services/api';

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [authIdentity, setAuthIdentity] = useState<AuthIdentity | null>(null);
  const [state, setState] = useState<HermesDatabaseState | null>(null);
  const [mcpTools, setMcpTools] = useState<McpToolSpec[]>([]);
  const [briefing, setBriefing] = useState<{
    generatedAtBerlin: string;
    sections: EveningBriefingSection[];
  }>({ generatedAtBerlin: '', sections: [] });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeNav, setActiveNav] = useState<NavModuleId>('cockpit');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [newCaseModalOpen, setNewCaseModalOpen] = useState(false);
  const [newCaseDefaultType, setNewCaseDefaultType] = useState<CaseTypeId>('general');
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return localStorage.getItem('hermes-theme') === 'dark';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
      localStorage.setItem('hermes-theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('hermes-theme', 'light');
    }
  }, [isDark]);

  const loadAuthStatus = useCallback(async () => {
    try {
      setLoadError(null);
      const status = await hermesApi.getAuthStatus();
      setAuthStatus(status);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Verbindung zur Case Engine fehlgeschlagen.');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      setLoadError(null);
      const data = await hermesApi.fetchState();
      setState(data.state);
      setMcpTools(data.mcpTools);
      setBriefing(data.briefing);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Verbindung zur Case Engine fehlgeschlagen.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthIdentity(null);
      setState(null);
      void loadAuthStatus();
    });
    return () => setUnauthorizedHandler(null);
  }, [loadAuthStatus]);

  useEffect(() => {
    void loadAuthStatus();
  }, [loadAuthStatus]);

  useEffect(() => {
    if (authIdentity) {
      setLoading(true);
      void loadBootstrap();
    }
  }, [authIdentity, loadBootstrap]);

  const handleLogout = async () => {
    try {
      await hermesApi.logout();
    } catch {
      // ignore network error on logout
    }
    setAuthToken(null);
    setAuthIdentity(null);
    setState(null);
    await loadAuthStatus();
  };

  const refreshState = async (nextState?: HermesDatabaseState) => {
    if (nextState) {
      setState(nextState);
    }
    const fresh = await hermesApi.fetchState();
    setState(fresh.state);
    setBriefing(fresh.briefing);
  };

  const selectedCase: CaseRecord | null =
    state && selectedCaseId ? state.cases.find((c) => c.id === selectedCaseId) ?? null : null;

  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeNav);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#F2F2F7] dark:bg-[#000000] flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3">
          <div className="h-5 w-40 rounded-lg bg-black/[0.08] dark:bg-white/[0.1] animate-pulse" />
          <div className="h-24 rounded-2xl bg-white/80 dark:bg-[#1C1C1E] animate-pulse" />
          <div className="h-24 rounded-2xl bg-white/80 dark:bg-[#1C1C1E] animate-pulse" />
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="min-h-screen bg-[#F2F2F7] dark:bg-[#000000] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl p-6 space-y-3 shadow-xs">
          <h1 className="text-[17px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Case Engine nicht erreichbar
          </h1>
          <p className="text-[13px] text-[#6E6E73] dark:text-[#98989D]">{loadError}</p>
          <button
            type="button"
            onClick={() => {
              setLoading(true);
              if (authIdentity) void loadBootstrap();
              else void loadAuthStatus();
            }}
            className="min-h-[44px] px-5 py-2.5 text-[14px] font-medium rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] transition-all"
          >
            Erneut verbinden
          </button>
        </div>
      </div>
    );
  }

  if (!authIdentity && authStatus) {
    return (
      <AuthGate
        authStatus={authStatus}
        onAuthenticated={(identity) => {
          setAuthIdentity(identity);
        }}
      />
    );
  }

  if (!state) {
    return null;
  }

  const isCaseListView =
    activeNav === 'my_actions' ||
    activeNav === 'all_cases' ||
    activeNav === 'orders' ||
    activeNav === 'returns' ||
    activeNav === 'invoices' ||
    activeNav === 'family_school' ||
    activeNav === 'home_real_estate';

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    if (value.trim() && !isCaseListView) {
      setActiveNav('all_cases');
    }
  };

  return (
    <div className="min-h-screen bg-[#F2F2F7] dark:bg-[#000000] text-[#1D1D1F] dark:text-[#F5F5F7] flex">
      <Sidebar
        activeNav={activeNav}
        onSelectNav={(nav) => {
          setActiveNav(nav);
          window.scrollTo({ top: 0, behavior: 'instant' });
        }}
        state={state}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Compact Apple Frosted Header (48px on iPhone, 56px on Desktop) */}
        <header className="sticky top-0 z-30 h-12 lg:h-14 pt-safe bg-[#F2F2F7]/85 dark:bg-[#000000]/85 backdrop-blur-2xl border-b border-black/[0.06] dark:border-white/[0.09] px-3.5 sm:px-6 flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <nav aria-label="Brotkrümel" className="flex items-center gap-1.5 text-[15px] lg:text-[14px] min-w-0 whitespace-nowrap">
              <span className="text-[#8E8E93] hidden sm:inline">
                {activeNavMeta?.group ?? 'Zentrale'}
              </span>
              <span className="text-[#C7C7CC] dark:text-[#48484A] hidden sm:inline" aria-hidden="true">
                /
              </span>
              <span className="font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                {activeNavMeta?.label ?? 'Cockpit'}
              </span>
            </nav>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Desktop Inline Apple Search Field */}
            <div className="relative hidden md:block">
              <Search className="w-3.5 h-3.5 text-[#8E8E93] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <label htmlFor="global-search" className="sr-only">
                Vorgänge durchsuchen
              </label>
              <input
                id="global-search"
                type="search"
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="Suchen…"
                className="w-48 lg:w-60 pl-8 pr-3 py-1.5 text-[13px] rounded-[10px] border border-transparent bg-black/[0.06] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#1C1C1E] focus:ring-2 focus:ring-[#007AFF]/40 dark:focus:ring-[#0A84FF]/50 transition-all"
              />
            </div>

            {/* Mobile Search Toggle */}
            <button
              type="button"
              onClick={() => setMobileSearchOpen((v) => !v)}
              aria-label="Suche ein- oder ausblenden"
              aria-expanded={mobileSearchOpen}
              className={`md:hidden w-10 h-10 rounded-full flex items-center justify-center transition-colors active:scale-95 ${
                mobileSearchOpen || searchQuery
                  ? 'bg-[#007AFF]/12 dark:bg-[#0A84FF]/20 text-[#007AFF] dark:text-[#0A84FF]'
                  : 'text-[#3A3A3C] dark:text-[#AEAEB2] hover:bg-black/[0.05] dark:hover:bg-white/[0.08]'
              }`}
            >
              <Search className="w-[18px] h-[18px]" />
            </button>

            {/* Theme Toggle */}
            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              aria-label={isDark ? 'Hellen Modus aktivieren' : 'Dunklen Modus aktivieren'}
              className="w-10 h-10 lg:w-9 lg:h-9 rounded-full lg:rounded-[10px] lg:border lg:border-black/[0.08] lg:dark:border-white/[0.1] lg:bg-white/80 lg:dark:bg-[#1C1C1E] flex items-center justify-center text-[#3A3A3C] dark:text-[#AEAEB2] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors active:scale-95"
            >
              {isDark ? <Sun className="w-[18px] h-[18px] lg:w-4 lg:h-4" /> : <Moon className="w-[18px] h-[18px] lg:w-4 lg:h-4" />}
            </button>

            {/* Logout */}
            <button
              type="button"
              onClick={() => void handleLogout()}
              title={`Abmelden (${authIdentity?.displayName ?? ''} · ${authIdentity?.role ?? ''})`}
              aria-label="Abmelden"
              className="w-10 h-10 lg:w-9 lg:h-9 rounded-full lg:rounded-[10px] lg:border lg:border-black/[0.08] lg:dark:border-white/[0.1] lg:bg-white/80 lg:dark:bg-[#1C1C1E] flex items-center justify-center text-[#3A3A3C] dark:text-[#AEAEB2] hover:bg-black/[0.05] dark:hover:bg-white/[0.08] transition-colors active:scale-95"
            >
              <LogOut className="w-[17px] h-[17px] lg:w-4 lg:h-4" />
            </button>

            {/* Primary Apple Blue Action */}
            <button
              type="button"
              onClick={() => {
                setNewCaseDefaultType('general');
                setNewCaseModalOpen(true);
              }}
              aria-label="Neuen Vorgang anlegen"
              className="inline-flex items-center justify-center gap-1.5 min-w-[40px] h-10 sm:h-9 px-2.5 sm:px-3.5 text-[13px] font-medium rounded-full sm:rounded-[10px] bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.97] transition-all whitespace-nowrap shrink-0 shadow-[0_1px_2px_rgba(0,122,255,0.22)]"
            >
              <Plus className="w-[18px] h-[18px] sm:w-4 sm:h-4" strokeWidth={2.3} />
              <span className="hidden sm:inline">Neuer Vorgang</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 w-full max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-7 pb-24 lg:pb-10">
          {mobileSearchOpen && (
            <div className="md:hidden mb-4 flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[#8E8E93] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <label htmlFor="mobile-global-search" className="sr-only">
                  Vorgänge durchsuchen
                </label>
                <input
                  id="mobile-global-search"
                  type="search"
                  autoFocus
                  value={searchQuery}
                  onChange={(e) => handleSearchChange(e.target.value)}
                  placeholder="Vorgang, Händler, Nummer suchen…"
                  className="w-full h-11 pl-10 pr-9 text-[15px] rounded-2xl bg-black/[0.06] dark:bg-[#1C1C1E] border border-transparent dark:border-white/[0.08] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#2C2C2E] focus:ring-2 focus:ring-[#007AFF]/40"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Suche leeren"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-black/15 dark:bg-white/20 flex items-center justify-center text-white"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen(false);
                  setSearchQuery('');
                }}
                className="min-h-[44px] px-2 text-[15px] font-medium text-[#007AFF] dark:text-[#0A84FF]"
              >
                Abbrechen
              </button>
            </div>
          )}

          {activeNav === 'cockpit' && (
            <CockpitDashboard
              state={state}
              briefing={briefing}
              onOpenCase={(c) => setSelectedCaseId(c.id)}
              onNavigate={setActiveNav}
              onDecideApproval={async (id, decision) => {
                const res = await hermesApi.decideApproval(id, decision);
                await refreshState(res.state);
              }}
            />
          )}

          {isCaseListView && (
            <CasesView
              mode={activeNav}
              cases={state.cases}
              searchQuery={searchQuery}
              onOpenCase={(c) => setSelectedCaseId(c.id)}
              onOpenNewCase={(defaultType) => {
                setNewCaseDefaultType(defaultType ?? 'general');
                setNewCaseModalOpen(true);
              }}
            />
          )}

          {activeNav === 'waiting' && (
            <WaitingView cases={state.cases} onOpenCase={(c) => setSelectedCaseId(c.id)} />
          )}

          {activeNav === 'deadlines' && (
            <DeadlinesView
              cases={state.cases}
              onOpenCase={(c) => setSelectedCaseId(c.id)}
              onToggleDeadline={async (caseId, deadlineId, field) => {
                const res = await hermesApi.toggleDeadline(caseId, deadlineId, field);
                await refreshState(res.state);
              }}
            />
          )}

          {activeNav === 'ai_inbox' && (
            <AiInboxView
              proposals={state.aiInbox}
              settings={state.settings}
              onIngestEmail={async (payload) => {
                const res = await hermesApi.ingestEmail(payload);
                await refreshState(res.state);
                return res.result.reason;
              }}
              onDecideProposal={async (proposalId, decision) => {
                const res = await hermesApi.decideAiProposal(proposalId, decision);
                await refreshState(res.state);
              }}
            />
          )}

          {activeNav === 'approvals' && (
            <ApprovalsView
              approvals={state.approvals}
              onDecideApproval={async (approvalId, decision, note) => {
                const res = await hermesApi.decideApproval(approvalId, decision, note);
                await refreshState(res.state);
              }}
            />
          )}

          {activeNav === 'projects' && (
            <ProjectsView
              projects={state.projects}
              onCreateProject={async (payload) => {
                const res = await hermesApi.createProject(payload);
                await refreshState(res.state);
              }}
              onUpdateMilestone={async (projectId, milestoneId, payload) => {
                const res = await hermesApi.updateMilestone(projectId, milestoneId, payload);
                await refreshState(res.state);
              }}
              onCompleteProject={async (projectId) => {
                const res = await hermesApi.completeProject(projectId);
                await refreshState(res.state);
              }}
            />
          )}

          {activeNav === 'goals' && (
            <GoalsView
              goals={state.goals}
              onRecordProgress={async (goalId, periodKey, delta) => {
                const res = await hermesApi.recordGoalProgress(goalId, periodKey, delta);
                await refreshState(res.state);
              }}
            />
          )}

          {activeNav === 'hermes_activity' && (
            <HermesActivityView
              auditLog={state.auditLog}
              mcpTools={mcpTools}
              settings={state.settings}
              onCallMcp={async (toolName, args) => {
                const res = await hermesApi.callMcpTool(toolName, args);
                await refreshState(res.state);
                return res;
              }}
            />
          )}

          {activeNav === 'automations' && (
            <AutomationsView
              authIdentity={authIdentity}
              onStatePossiblyChanged={async () => {
                await refreshState();
              }}
            />
          )}

          {activeNav === 'system_status' && (
            <SystemStatusView
              state={state}
              onRetryJob={async (jobId) => {
                const res = await hermesApi.retryJob(jobId);
                await refreshState(res.state);
              }}
              onRunMonitorSweep={async () => {
                const res = await hermesApi.runMonitorSweep();
                await refreshState(res.state);
                return res.report;
              }}
            />
          )}

          {activeNav === 'settings' && (
            <SettingsView
              settings={state.settings}
              dataMode={state.dataMode ?? 'production'}
              authIdentity={authIdentity}
              onUpdateSettings={async (patch) => {
                const res = await hermesApi.updateSettings(patch);
                await refreshState(res.state);
              }}
              onDownloadBackup={async () => {
                const raw = await hermesApi.downloadBackup();
                const blob = new Blob([raw], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `hermes-cockpit-backup-${new Date().toISOString().slice(0, 10)}.json`;
                a.click();
                URL.revokeObjectURL(url);
                await refreshState();
              }}
              onRestoreBackup={async (rawJson) => {
                const res = await hermesApi.restoreBackup(rawJson);
                await refreshState(res.state);
              }}
              onResetDemo={async () => {
                const res = await hermesApi.resetDemo();
                await refreshState(res.state);
              }}
            />
          )}
        </main>
      </div>

      {/* Fixed iOS Tab Bar on Mobile */}
      <MobileTabBar
        activeNav={activeNav}
        onSelectNav={(nav) => {
          setActiveNav(nav);
          setMobileMenuOpen(false);
          window.scrollTo({ top: 0, behavior: 'instant' });
        }}
        onOpenMore={() => setMobileMenuOpen(true)}
        moreOpen={mobileMenuOpen}
        state={state}
      />

      <CaseDetailDrawer
        caseRecord={selectedCase}
        onClose={() => setSelectedCaseId(null)}
        onTransition={async (caseId, targetState, expectedVersion, options) => {
          const res = await hermesApi.transitionCase(caseId, {
            targetState,
            expectedVersion,
            ...options,
          });
          await refreshState(res.state);
        }}
        onAddComment={async (caseId, text) => {
          const res = await hermesApi.addComment(caseId, text);
          await refreshState(res.state);
        }}
        onConfirmRefund={async (caseId, cents, note) => {
          const res = await hermesApi.confirmRefund(caseId, cents, note);
          await refreshState(res.state);
        }}
        onSyncVikunja={async (caseId, payload) => {
          const res = await hermesApi.syncVikunja(caseId, payload);
          await refreshState(res.state);
        }}
      />

      <NewCaseModal
        open={newCaseModalOpen}
        defaultType={newCaseDefaultType}
        onClose={() => setNewCaseModalOpen(false)}
        onCreate={async (payload) => {
          const res = await hermesApi.createCase(payload);
          await refreshState(res.state);
        }}
      />
    </div>
  );
}
