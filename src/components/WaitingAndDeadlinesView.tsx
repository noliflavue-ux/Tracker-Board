import { CalendarClock, CheckCircle2, ChevronRight, Clock, ShieldCheck } from 'lucide-react';
import type { CaseRecord } from '../engine/types';
import {
  WORKFLOW_DEFINITIONS,
  formatBerlinDate,
  getWorkflowStateLabel,
} from '../engine/workflows';

interface WaitingViewProps {
  cases: CaseRecord[];
  onOpenCase: (c: CaseRecord) => void;
}

const CARD_CLASS =
  'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

export function WaitingView({ cases, onOpenCase }: WaitingViewProps) {
  const waitingCases = cases.filter((c) => c.processingStatus === 'Warte auf Dritte');

  const daysWaiting = (iso?: string) => {
    if (!iso) return 0;
    const diff = Date.now() - new Date(iso).getTime();
    return Math.max(0, Math.floor(diff / 86400_000));
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Warte auf Dritte
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Vorgänge bei Händlern, Handwerkern, Support oder Einrichtungen — inkl. Wiedervorlage und Eskalationsvorschlag.
        </p>
      </div>

      {waitingCases.length === 0 ? (
        <div className={`${CARD_CLASS} p-10 text-center text-[14px] text-[#6E6E73] dark:text-[#98989D]`}>
          Aktuell wartest du auf keine offenen Rückmeldungen Dritter.
        </div>
      ) : (
        <div className="space-y-3.5">
          {waitingCases.map((c) => {
            const days = daysWaiting(c.waitingSince);
            return (
              <div key={c.id} className={`${CARD_CLASS} p-4 sm:p-5 space-y-3.5`}>
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
                      <span className="font-mono tabular-nums font-medium text-[#007AFF] dark:text-[#409CFF]">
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
                    <h2 className="mt-1 text-[16px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] leading-snug">
                      {c.title}
                    </h2>
                  </div>

                  <button
                    type="button"
                    onClick={() => onOpenCase(c)}
                    className="inline-flex items-center justify-center gap-1 min-h-[40px] sm:min-h-[34px] px-3.5 py-2 sm:py-1.5 text-[13px] sm:text-xs font-medium rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] hover:bg-black/[0.08] dark:hover:bg-white/[0.15] whitespace-nowrap shrink-0 self-start"
                  >
                    Öffnen <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5 pt-3 border-t border-black/[0.06] dark:border-white/[0.08] text-xs">
                  <div>
                    <div className="text-[#6E6E73] dark:text-[#98989D]">Warte auf</div>
                    <div className="mt-0.5 font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {c.waitingOnParty ?? 'Externe Stelle'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6E6E73] dark:text-[#98989D]">Wartet seit</div>
                    <div className="mt-0.5 font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[#8E8E93]" />
                      {formatBerlinDate(c.waitingSince)} ({days} Tage)
                    </div>
                  </div>
                  <div>
                    <div className="text-[#6E6E73] dark:text-[#98989D]">Nächste Überprüfung</div>
                    <div className="mt-0.5 font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                      {formatBerlinDate(c.nextFollowUpAt)}
                    </div>
                  </div>
                </div>

                {c.suggestedDelayAction && (
                  <div className="p-3.5 rounded-xl bg-[#F2F2F7]/85 dark:bg-[#2C2C2E]/75 text-xs text-[#3A3A3C] dark:text-[#D1D1D6]">
                    <span className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">Hermes-Vorschlag: </span>
                    {c.suggestedDelayAction}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface DeadlinesViewProps {
  cases: CaseRecord[];
  onOpenCase: (c: CaseRecord) => void;
  onToggleDeadline: (caseId: string, deadlineId: string, field: 'completed' | 'confirmedByHuman') => Promise<void>;
}

export function DeadlinesView({ cases, onOpenCase, onToggleDeadline }: DeadlinesViewProps) {
  const allDeadlines = cases
    .flatMap((c) => c.deadlines.map((d) => ({ caseRecord: c, deadline: d })))
    .sort((a, b) => new Date(a.deadline.dueAt).getTime() - new Date(b.deadline.dueAt).getTime());

  const now = Date.now();

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Fristen & Kalender
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Alle Zahlungs-, Rücksende-, Kündigungs- und Schulfristen chronologisch nach Europe/Berlin.
        </p>
      </div>

      {/* Mobile Grouped List (iPhone < md — Zero Horizontal Overflow) */}
      <div className={`md:hidden ${CARD_CLASS}`}>
        <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {allDeadlines.map(({ caseRecord, deadline }) => {
            const isOverdue = !deadline.completed && new Date(deadline.dueAt).getTime() < now;
            return (
              <li key={deadline.id} className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div
                      className={`text-[15px] font-medium leading-snug ${
                        deadline.completed
                          ? 'line-through text-[#8E8E93]'
                          : 'text-[#1D1D1F] dark:text-[#F5F5F7]'
                      }`}
                    >
                      {deadline.title}
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenCase(caseRecord)}
                      className="mt-0.5 text-xs text-[#007AFF] dark:text-[#409CFF] text-left"
                    >
                      <span className="font-mono">{caseRecord.caseNumber}</span> · {caseRecord.title}
                    </button>
                  </div>
                  <span
                    className={`text-xs font-mono tabular-nums shrink-0 inline-flex items-center gap-1 ${
                      deadline.completed
                        ? 'line-through text-[#8E8E93]'
                        : isOverdue
                        ? 'text-[#FF3B30] dark:text-[#FF453A] font-semibold'
                        : 'text-[#3A3A3C] dark:text-[#D1D1D6]'
                    }`}
                  >
                    <CalendarClock className="w-3.5 h-3.5" />
                    {formatBerlinDate(deadline.dueAt)}
                  </span>
                </div>

                <div className="text-xs">
                  {deadline.confirmedByHuman ? (
                    <span className="inline-flex items-center gap-1 text-[#248A3D] dark:text-[#30D158] font-medium">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Menschlich bestätigt
                    </span>
                  ) : (
                    <span className="text-[#D97706] dark:text-[#FF9F0A] font-medium">Automatisch erkannt</span>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => onToggleDeadline(caseRecord.id, deadline.id, 'confirmedByHuman')}
                    className="min-h-[40px] px-3 py-2 text-xs font-medium rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7]"
                  >
                    {deadline.confirmedByHuman ? 'Bestätigung lösen' : 'Frist bestätigen'}
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleDeadline(caseRecord.id, deadline.id, 'completed')}
                    className={`min-h-[40px] inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl ${
                      deadline.completed
                        ? 'bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7]'
                        : 'bg-[#007AFF] dark:bg-[#0A84FF] text-white'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {deadline.completed ? 'Wieder öffnen' : 'Erledigt'}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Desktop Table (md+) */}
      <div className={`hidden md:block ${CARD_CLASS} overflow-x-auto`}>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">
              <th className="py-3 px-4 whitespace-nowrap">Fällig am</th>
              <th className="py-3 px-4">Frist & Vorgang</th>
              <th className="py-3 px-4 whitespace-nowrap">Prüfstatus</th>
              <th className="py-3 px-4 whitespace-nowrap text-right">Aktionen</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07] text-sm">
            {allDeadlines.map(({ caseRecord, deadline }) => {
              const isOverdue = !deadline.completed && new Date(deadline.dueAt).getTime() < now;
              return (
                <tr key={deadline.id} className="hover:bg-black/[0.025] dark:hover:bg-white/[0.04]">
                  <td className="py-3.5 px-4 whitespace-nowrap font-mono text-xs tabular-nums">
                    <span
                      className={`inline-flex items-center gap-1.5 ${
                        deadline.completed
                          ? 'line-through text-[#8E8E93]'
                          : isOverdue
                          ? 'text-[#FF3B30] dark:text-[#FF453A] font-semibold'
                          : 'text-[#1D1D1F] dark:text-[#F5F5F7]'
                      }`}
                    >
                      <CalendarClock className="w-3.5 h-3.5" />
                      {formatBerlinDate(deadline.dueAt)}
                    </span>
                  </td>
                  <td className="py-3.5 px-4">
                    <div
                      className={`font-medium ${
                        deadline.completed
                          ? 'line-through text-[#8E8E93]'
                          : 'text-[#1D1D1F] dark:text-[#F5F5F7]'
                      }`}
                    >
                      {deadline.title}
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenCase(caseRecord)}
                      className="text-xs text-[#6E6E73] dark:text-[#98989D] hover:text-[#007AFF] dark:hover:text-[#409CFF]"
                    >
                      <span className="font-mono">{caseRecord.caseNumber}</span> · {caseRecord.title}
                    </button>
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap text-xs">
                    {deadline.confirmedByHuman ? (
                      <span className="inline-flex items-center gap-1 text-[#248A3D] dark:text-[#30D158] font-medium">
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Menschlich bestätigt
                      </span>
                    ) : (
                      <span className="text-[#D97706] dark:text-[#FF9F0A] font-medium">Automatisch erkannt</span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap text-right space-x-2">
                    <button
                      type="button"
                      onClick={() => onToggleDeadline(caseRecord.id, deadline.id, 'confirmedByHuman')}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-black/[0.08] dark:hover:bg-white/[0.15]"
                    >
                      {deadline.confirmedByHuman ? 'Bestätigung lösen' : 'Frist bestätigen'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleDeadline(caseRecord.id, deadline.id, 'completed')}
                      className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded-lg bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {deadline.completed ? 'Wieder öffnen' : 'Erledigt'}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
