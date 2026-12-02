import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  SlidersHorizontal,
} from 'lucide-react';
import type { EveningBriefingSection } from '../engine/caseEngine';
import { evaluateGoal, evaluateProjectProgress } from '../engine/projectsGoals';
import type { CaseRecord, HermesDatabaseState } from '../engine/types';
import {
  WORKFLOW_DEFINITIONS,
  formatBerlinDate,
  formatEuroCents,
  getWorkflowStateLabel,
} from '../engine/workflows';
import type { NavModuleId } from './navConfig';

interface CockpitDashboardProps {
  state: HermesDatabaseState;
  briefing: {
    generatedAtBerlin: string;
    sections: EveningBriefingSection[];
  };
  onOpenCase: (caseRecord: CaseRecord) => void;
  onNavigate: (nav: NavModuleId) => void;
  onDecideApproval: (approvalId: string, decision: 'approved' | 'rejected') => Promise<void>;
}

type WidgetKey = 'actions' | 'approvals' | 'orders_returns' | 'waiting' | 'projects_goals' | 'briefing';

export function CockpitDashboard({
  state,
  briefing,
  onOpenCase,
  onNavigate,
  onDecideApproval,
}: CockpitDashboardProps) {
  const [urgencyFilter, setUrgencyFilter] = useState<'alle' | 'Hoch' | 'Normal'>('alle');
  const [responsibilityFilter, setResponsibilityFilter] = useState<'alle' | 'Mensch' | 'Dritte' | 'Hermes'>('alle');
  const [showWidgetConfig, setShowWidgetConfig] = useState(false);
  const [visibleWidgets, setVisibleWidgets] = useState<Record<WidgetKey, boolean>>({
    actions: true,
    approvals: true,
    orders_returns: true,
    waiting: true,
    projects_goals: true,
    briefing: false,
  });

  const openCases = state.cases.filter(
    (c) => c.processingStatus !== 'Abgeschlossen' && c.processingStatus !== 'Archiviert'
  );

  const filteredOpenCases = openCases.filter((c) => {
    if (urgencyFilter !== 'alle' && c.urgency !== urgencyFilter) return false;
    if (responsibilityFilter !== 'alle' && c.responsibility !== responsibilityFilter) return false;
    return true;
  });

  const myActionCases = filteredOpenCases.filter(
    (c) => c.processingStatus === 'Aktion durch mich erforderlich' || c.processingStatus === 'Prüfung erforderlich'
  );
  const overdueCases = openCases.filter((c) => c.isOverdue);
  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');
  const waitingCases = filteredOpenCases.filter((c) => c.processingStatus === 'Warte auf Dritte');
  const openOrders = openCases.filter((c) => c.caseTypeId === 'order');
  const openReturns = openCases.filter((c) => c.caseTypeId === 'return');
  const pendingRefundTotalCents = openReturns.reduce(
    (sum, r) => sum + Math.max(0, (r.metadata.expectedRefundCents ?? 0) - (r.metadata.confirmedRefundCents ?? 0)),
    0
  );
  const blockedProjects = state.projects.filter((p) => p.status === 'Blockiert' || Boolean(p.blockerNote));
  const hermesActivitiesToday = state.auditLog.filter((a) => a.actor === 'Hermes').slice(0, 4);
  const offlineOrDegraded = state.integrations.filter((i) => i.status === 'offline' || i.status === 'degraded');

  const upcomingDeadlines = openCases
    .flatMap((c) =>
      c.deadlines
        .filter((d) => !d.completed)
        .map((d) => ({ caseRecord: c, deadline: d }))
    )
    .sort((a, b) => new Date(a.deadline.dueAt).getTime() - new Date(b.deadline.dueAt).getTime())
    .slice(0, 5);

  const toggleWidget = (key: WidgetKey) => {
    setVisibleWidgets((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const cardClass =
    'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

  return (
    <div className="space-y-6 lg:space-y-7">
      {/* Large iOS/macOS Title Header & Apple Segmented Controls */}
      <div className="flex flex-col gap-3.5 lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-lg">
          <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight text-balance">
            Zentrales Cockpit
          </h1>
          <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
            Weniger Verwaltung. Mehr Überblick über Vorgänge, Fristen, Freigaben und Ziele.
          </p>
        </div>

        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center p-[3px] rounded-[11px] bg-black/[0.06] dark:bg-white/[0.1] shrink-0">
            {(['alle', 'Mensch', 'Dritte'] as const).map((resp) => (
              <button
                key={resp}
                type="button"
                onClick={() => setResponsibilityFilter(resp)}
                className={`min-h-[34px] lg:min-h-[30px] px-2.5 sm:px-3 py-1 text-[12px] font-medium rounded-[8px] transition-all whitespace-nowrap ${
                  responsibilityFilter === resp
                    ? 'bg-white dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
                    : 'text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#1D1D1F] dark:hover:text-white'
                }`}
              >
                {resp === 'alle' ? 'Alle Rollen' : resp}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center p-[3px] rounded-[11px] bg-black/[0.06] dark:bg-white/[0.1] shrink-0">
            {(['alle', 'Hoch'] as const).map((urg) => (
              <button
                key={urg}
                type="button"
                onClick={() => setUrgencyFilter(urg)}
                className={`min-h-[34px] lg:min-h-[30px] px-2.5 sm:px-3 py-1 text-[12px] font-medium rounded-[8px] transition-all whitespace-nowrap ${
                  urgencyFilter === urg
                    ? 'bg-white dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
                    : 'text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#1D1D1F] dark:hover:text-white'
                }`}
              >
                {urg === 'alle' ? 'Alle' : 'Nur Hoch'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowWidgetConfig((v) => !v)}
            className={`inline-flex items-center gap-1.5 min-h-[40px] lg:min-h-[36px] px-3 text-[12px] font-medium rounded-[11px] border transition-colors whitespace-nowrap shrink-0 ${
              showWidgetConfig
                ? 'bg-[#007AFF]/10 dark:bg-[#0A84FF]/20 border-[#007AFF]/30 text-[#007AFF] dark:text-[#409CFF]'
                : 'border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-[#1C1C1E] text-[#3A3A3C] dark:text-[#D1D1D6] hover:bg-black/[0.03] dark:hover:bg-white/[0.06]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            Widgets
          </button>
        </div>
      </div>

      {/* Widget Configuration Bar */}
      {showWidgetConfig && (
        <div className={`${cardClass} p-4 flex flex-wrap items-center gap-x-5 gap-y-2.5 text-sm`}>
          <span className="text-xs font-semibold text-[#6E6E73] dark:text-[#98989D]">Sichtbare Bereiche:</span>
          {(
            [
              ['actions', 'Mein Handlungsbedarf & Fristen'],
              ['approvals', 'Freigaben'],
              ['orders_returns', 'Bestellungen & Retouren'],
              ['waiting', 'Warte auf Dritte'],
              ['projects_goals', 'Projekte & Ziele'],
              ['briefing', 'Abendbriefing (19:00)'],
            ] as Array<[WidgetKey, string]>
          ).map(([key, label]) => (
            <label key={key} className="inline-flex items-center gap-2 text-[13px] text-[#1D1D1F] dark:text-[#F5F5F7] cursor-pointer min-h-[32px]">
              <input
                type="checkbox"
                checked={visibleWidgets[key]}
                onChange={() => toggleWidget(key)}
                className="w-4 h-4 rounded accent-[#007AFF] dark:accent-[#0A84FF]"
              />
              {label}
            </label>
          ))}
        </div>
      )}

      {/* Apple Grouped KPI Tiles (2-col on iPhone, 5-col on Desktop) */}
      <section aria-label="Tageskennzahlen" className="grid grid-cols-2 lg:grid-cols-5 gap-2.5 lg:gap-3.5">
        <button
          type="button"
          onClick={() => onNavigate('my_actions')}
          className={`${cardClass} p-4 text-left hover:border-black/[0.12] dark:hover:border-white/[0.16] active:scale-[0.98] transition-all`}
        >
          <div className="flex items-center justify-between text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
            <span>Heute für mich</span>
            <ChevronRight className="w-3.5 h-3.5 text-[#C7C7CC] dark:text-[#48484A]" />
          </div>
          <div className="mt-1.5 text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.03em] tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7] leading-none">
            {myActionCases.length}
          </div>
          <div className="mt-2 text-[12px] text-[#6E6E73] dark:text-[#98989D] truncate">
            {overdueCases.length > 0 ? (
              <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium">{overdueCases.length} überfällig</span>
            ) : (
              'Keine überfälligen'
            )}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('approvals')}
          className={`${cardClass} p-4 text-left hover:border-black/[0.12] dark:hover:border-white/[0.16] active:scale-[0.98] transition-all`}
        >
          <div className="flex items-center justify-between text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
            <span>Offene Freigaben</span>
            <ChevronRight className="w-3.5 h-3.5 text-[#C7C7CC] dark:text-[#48484A]" />
          </div>
          <div className="mt-1.5 text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.03em] tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7] leading-none">
            {pendingApprovals.length}
          </div>
          <div className="mt-2 text-[12px] text-[#D97706] dark:text-[#FF9F0A] font-medium truncate">
            Stufe 2 prüfpflichtig
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('returns')}
          className={`${cardClass} p-4 text-left hover:border-black/[0.12] dark:hover:border-white/[0.16] active:scale-[0.98] transition-all`}
        >
          <div className="flex items-center justify-between text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
            <span>Offene Erstattungen</span>
            <ChevronRight className="w-3.5 h-3.5 text-[#C7C7CC] dark:text-[#48484A]" />
          </div>
          <div className="mt-1.5 text-[24px] lg:text-[25px] font-display font-bold tracking-[-0.03em] tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7] leading-none">
            {formatEuroCents(pendingRefundTotalCents)}
          </div>
          <div className="mt-2 text-[12px] text-[#6E6E73] dark:text-[#98989D] tabular-nums truncate">
            {openOrders.length} {openOrders.length === 1 ? 'Bestellung' : 'Bestellungen'} · {openReturns.length}{' '}
            {openReturns.length === 1 ? 'Retoure' : 'Retouren'}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('waiting')}
          className={`${cardClass} p-4 text-left hover:border-black/[0.12] dark:hover:border-white/[0.16] active:scale-[0.98] transition-all`}
        >
          <div className="flex items-center justify-between text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
            <span>Warte auf Dritte</span>
            <ChevronRight className="w-3.5 h-3.5 text-[#C7C7CC] dark:text-[#48484A]" />
          </div>
          <div className="mt-1.5 text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.03em] tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7] leading-none">
            {waitingCases.length}
          </div>
          <div className="mt-2 text-[12px] text-[#6E6E73] dark:text-[#98989D] truncate">
            Rückmeldungen & Pakete
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('system_status')}
          className={`${cardClass} p-4 text-left hover:border-black/[0.12] dark:hover:border-white/[0.16] active:scale-[0.98] transition-all col-span-2 lg:col-span-1`}
        >
          <div className="flex items-center justify-between text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
            <span>System & KI-Eingang</span>
            <ChevronRight className="w-3.5 h-3.5 text-[#C7C7CC] dark:text-[#48484A]" />
          </div>
          <div className="mt-1.5 text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.03em] tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7] leading-none">
            {state.aiInbox.filter((p) => p.status === 'pending').length}
          </div>
          <div className="mt-2 text-[12px] text-[#6E6E73] dark:text-[#98989D] truncate">
            {offlineOrDegraded.length > 0 ? (
              <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium">
                {offlineOrDegraded.length} Störung(en)
              </span>
            ) : (
              'Kern aktiv · Testdaten'
            )}
          </div>
        </button>
      </section>

      {/* Primary Two-Column Focus: My Actions + Deadlines & Pending Approvals */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {visibleWidgets.actions && (
          <section className={`xl:col-span-7 ${cardClass}`}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <div className="min-w-0 pr-2">
                <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Mein Handlungsbedarf
                </h2>
                <p className="text-[12px] text-[#6E6E73] dark:text-[#98989D] truncate">
                  Entscheidungen und nächste Schritte für dich
                </p>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('my_actions')}
                className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap shrink-0"
              >
                Alle <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            {myActionCases.length === 0 ? (
              <div className="p-8 text-center text-[14px] text-[#6E6E73] dark:text-[#98989D]">
                Keine offenen Vorgänge für den gewählten Filter.
              </div>
            ) : (
              <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                {myActionCases.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onOpenCase(c)}
                      className="w-full min-h-[64px] px-4 sm:px-5 py-3.5 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04] active:bg-black/[0.04] dark:active:bg-white/[0.07] transition-colors flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] sm:text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {c.title}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-[#6E6E73] dark:text-[#98989D]">
                          <span className="font-mono tabular-nums text-[#3A3A3C] dark:text-[#D1D1D6]">
                            {c.caseNumber}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{WORKFLOW_DEFINITIONS[c.caseTypeId].shortName}</span>
                          <span aria-hidden="true">·</span>
                          <span>{getWorkflowStateLabel(c.caseTypeId, c.workflowState)}</span>
                          {c.isOverdue && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium">Überfällig</span>
                            </>
                          )}
                        </div>
                        <div className="mt-1 text-[12px] text-[#3A3A3C] dark:text-[#AEAEB2] line-clamp-1">
                          {c.nextStep}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className="text-[12px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                          {c.deadlines[0] ? formatBerlinDate(c.deadlines[0].dueAt) : c.urgency}
                        </span>
                        <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* Right Column: Approvals + Upcoming Deadlines */}
        <div className="xl:col-span-5 space-y-5">
          {visibleWidgets.approvals && (
            <section className={cardClass}>
              <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
                <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Ausstehende Freigaben
                </h2>
                <button
                  type="button"
                  onClick={() => onNavigate('approvals')}
                  className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
                >
                  Übersicht <ChevronRight className="w-4 h-4" />
                </button>
              </div>
              {pendingApprovals.length === 0 ? (
                <div className="p-5 text-[13px] text-[#6E6E73] dark:text-[#98989D] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#34C759] dark:text-[#30D158]" />
                  Alle Freigaben wurden bearbeitet.
                </div>
              ) : (
                <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                  {pendingApprovals.map((apr) => (
                    <li key={apr.id} className="px-4 sm:px-5 py-4 space-y-3">
                      <div>
                        <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] leading-snug">
                          {apr.title}
                        </div>
                        <div className="mt-1 text-[12px] text-[#6E6E73] dark:text-[#98989D] flex flex-wrap items-center gap-x-2">
                          <span className="font-mono tabular-nums">{apr.caseNumber ?? apr.id}</span>
                          <span aria-hidden="true">·</span>
                          <span>Gültig bis {formatBerlinDate(apr.expiresAt)}</span>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onDecideApproval(apr.id, 'approved')}
                          className="min-h-[40px] sm:min-h-[34px] px-3.5 py-2 sm:py-1.5 text-[13px] sm:text-[12px] font-medium rounded-xl sm:rounded-[10px] bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap"
                        >
                          Freigeben
                        </button>
                        <button
                          type="button"
                          onClick={() => onDecideApproval(apr.id, 'rejected')}
                          className="min-h-[40px] sm:min-h-[34px] px-3.5 py-2 sm:py-1.5 text-[13px] sm:text-[12px] font-medium rounded-xl sm:rounded-[10px] bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-black/[0.08] dark:hover:bg-white/[0.15] active:scale-[0.98] transition-all whitespace-nowrap"
                        >
                          Ablehnen
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          <section className={cardClass}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Nächste Fristen
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('deadlines')}
                className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
              >
                Kalender <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {upcomingDeadlines.map(({ caseRecord, deadline }) => {
                const isPast = new Date(deadline.dueAt).getTime() < Date.now();
                return (
                  <li key={deadline.id}>
                    <button
                      type="button"
                      onClick={() => onOpenCase(caseRecord)}
                      className="w-full min-h-[54px] px-4 sm:px-5 py-3 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04] active:bg-black/[0.04] transition-colors flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {deadline.title}
                        </div>
                        <div className="text-[12px] text-[#6E6E73] dark:text-[#98989D] font-mono tabular-nums">
                          {caseRecord.caseNumber} · {WORKFLOW_DEFINITIONS[caseRecord.caseTypeId].shortName}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`text-[12px] font-mono tabular-nums ${
                            isPast
                              ? 'text-[#FF3B30] dark:text-[#FF453A] font-semibold'
                              : 'text-[#6E6E73] dark:text-[#AEAEB2]'
                          }`}
                        >
                          {formatBerlinDate(deadline.dueAt)}
                        </span>
                        <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      </div>

      {/* Second Row: Orders & Returns + Waiting On + Hermes Today */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 items-start">
        {visibleWidgets.orders_returns && (
          <section className={cardClass}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Bestellungen & Retouren
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('orders')}
                className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
              >
                Alle <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {[...openOrders, ...openReturns].map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => onOpenCase(c)}
                    className="w-full min-h-[60px] px-4 sm:px-5 py-3.5 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04] active:bg-black/[0.04] transition-colors flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                        {c.metadata.merchant ?? c.title}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#6E6E73] dark:text-[#98989D] flex flex-wrap items-center gap-x-1.5">
                        <span className="font-mono">{c.caseNumber}</span>
                        <span aria-hidden="true">·</span>
                        <span>{getWorkflowStateLabel(c.caseTypeId, c.workflowState)}</span>
                        {c.isOverdue && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium">Überfällig</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[13px] font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {c.caseTypeId === 'return'
                          ? formatEuroCents(c.metadata.expectedRefundCents)
                          : formatEuroCents(c.metadata.totalCents)}
                      </span>
                      <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {visibleWidgets.waiting && (
          <section className={cardClass}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Warte auf Rückmeldung
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('waiting')}
                className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
              >
                Liste <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {waitingCases.slice(0, 4).map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => onOpenCase(c)}
                    className="w-full min-h-[60px] px-4 sm:px-5 py-3.5 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04] active:bg-black/[0.04] transition-colors flex items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                        {c.waitingOnParty ?? 'Externe Partei'}
                      </div>
                      <div className="mt-0.5 text-[12px] text-[#6E6E73] dark:text-[#98989D] truncate">{c.title}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[12px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {formatBerlinDate(c.waitingSince)}
                      </span>
                      <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Hermes Today */}
        <section className={cardClass}>
          <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
            <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
              Hermes Aktivität
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('hermes_activity')}
              className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
            >
              Protokoll <ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {hermesActivitiesToday.map((log) => (
              <li key={log.id} className="px-4 sm:px-5 py-3 text-[12px] space-y-0.5">
                <div className="flex items-center justify-between text-[#8E8E93]">
                  <span className="font-mono tabular-nums">{log.targetId}</span>
                  <span className="font-mono tabular-nums">{formatBerlinDate(log.timestamp, true)}</span>
                </div>
                <div className="text-[#1D1D1F] dark:text-[#E5E5EA] leading-snug">{log.summary}</div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {/* Third Row: Projects & Weekly Goals */}
      {visibleWidgets.projects_goals && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
          <section className={cardClass}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Projekte ({blockedProjects.length} {blockedProjects.length === 1 ? 'Hinweis' : 'Hinweise'})
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('projects')}
                className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
              >
                Öffnen <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {state.projects.map((p) => {
                const prog = evaluateProjectProgress(p);
                return (
                  <li key={p.id} className="px-4 sm:px-5 py-3.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{p.title}</span>
                      <span className="text-[12px] font-mono tabular-nums text-[#6E6E73] dark:text-[#AEAEB2] shrink-0">
                        {prog.completedCount}/{prog.totalCount}
                      </span>
                    </div>
                    <div className="h-[6px] w-full rounded-full bg-black/[0.07] dark:bg-white/[0.12] overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          p.status === 'Blockiert'
                            ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                            : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                        }`}
                        style={{ width: `${prog.ratioPercent}%` }}
                      />
                    </div>
                    {p.blockerNote && (
                      <div className="flex items-center gap-1.5 text-[12px] text-[#D97706] dark:text-[#FF9F0A]">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{p.blockerNote}</span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <section className={cardClass}>
            <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Persönliche Ziele
              </h2>
              <button
                type="button"
                onClick={() => onNavigate('goals')}
                className="min-h-[36px] px-2 text-[13px] font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 inline-flex items-center gap-0.5 whitespace-nowrap"
              >
                Statistiken <ChevronRight className="w-4 h-4" />
              </button>
            </div>
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {state.goals.map((g) => {
                const stats = evaluateGoal(g);
                return (
                  <li key={g.id} className="px-4 sm:px-5 py-3.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{g.title}</span>
                      <span className="text-[12px] font-mono tabular-nums text-[#3A3A3C] dark:text-[#D1D1D6] shrink-0">
                        {stats.totalActual}/{stats.totalExpectedSoFar} Ist/Soll
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-[#6E6E73] dark:text-[#98989D]">
                      <span
                        className={
                          stats.statusLabel === 'Auf Kurs' || stats.statusLabel === 'Erreicht'
                            ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                            : 'text-[#D97706] dark:text-[#FF9F0A] font-medium'
                        }
                      >
                        {stats.statusLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">Serie: {stats.currentStreak}</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">Rückstand: {stats.deficit}</span>
                    </div>
                    {g.hermesSuggestion && (
                      <p className="text-[12px] text-[#6E6E73] dark:text-[#AEAEB2] leading-snug">
                        {g.hermesSuggestion}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}

      {/* Optional Evening Briefing Panel */}
      <section className={cardClass}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#007AFF]/10 dark:bg-[#0A84FF]/15 text-[#007AFF] dark:text-[#0A84FF] flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-[15px] font-display font-semibold tracking-[-0.015em] text-[#1D1D1F] dark:text-[#F5F5F7]">
                Tägliches Abendbriefing ({state.settings.eveningBriefingTime} Uhr)
              </h2>
              <p className="text-[12px] text-[#6E6E73] dark:text-[#98989D]">
                9-Punkte-Zusammenfassung für Telegram & Cockpit ({state.settings.timezone})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => toggleWidget('briefing')}
            aria-expanded={visibleWidgets.briefing}
            className="min-h-[40px] sm:min-h-[34px] px-3.5 py-2 sm:py-1.5 text-[13px] sm:text-[12px] font-medium rounded-xl sm:rounded-[10px] bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-black/[0.08] dark:hover:bg-white/[0.15] transition-colors whitespace-nowrap self-start sm:self-auto"
          >
            {visibleWidgets.briefing ? 'Briefing schließen' : 'Briefing anzeigen'}
          </button>
        </div>

        {visibleWidgets.briefing && (
          <div className="px-4 sm:px-5 pb-5 pt-3 border-t border-black/[0.06] dark:border-white/[0.08] grid grid-cols-1 md:grid-cols-3 gap-5">
            {briefing.sections.map((sec) => (
              <div key={sec.index} className="space-y-1.5">
                <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {sec.index}. {sec.title}
                </h3>
                <ul className="space-y-1 text-[12px] text-[#6E6E73] dark:text-[#AEAEB2]">
                  {sec.items.map((item, idx) => (
                    <li key={idx} className="leading-relaxed">
                      • {item}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
