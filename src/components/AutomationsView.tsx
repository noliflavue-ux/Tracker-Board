import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Play,
  RefreshCw,
  Timer,
} from 'lucide-react';
import type {
  AuthIdentity,
  AutomationRunRecord,
  ScheduledAutomationRecord,
} from '../engine/types';
import { formatBerlinDate } from '../engine/workflows';
import { hermesApi } from '../services/api';

const CARD_CLASS =
  'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

interface AutomationsViewProps {
  authIdentity: AuthIdentity | null;
  onStatePossiblyChanged: () => Promise<void>;
}

function formatScheduleLabel(a: ScheduledAutomationRecord): string {
  if (a.scheduleKind === 'daily_berlin' && a.timeOfDayBerlin) {
    return `Täglich ${a.timeOfDayBerlin} Uhr (Europe/Berlin)`;
  }
  if (a.scheduleKind === 'weekly_berlin' && a.timeOfDayBerlin) {
    return `Wöchentlich ${a.timeOfDayBerlin} Uhr (Europe/Berlin)`;
  }
  if (a.intervalMinutes && a.intervalMinutes >= 60) {
    const hrs = Math.round((a.intervalMinutes / 60) * 10) / 10;
    return `Alle ${hrs} Std.`;
  }
  return `Alle ${a.intervalMinutes ?? 15} Min.`;
}

function formatOutcomeText(status?: string): { label: string; className: string } {
  switch (status) {
    case 'success':
      return { label: 'Erfolgreich', className: 'text-[#248A3D] dark:text-[#30D158]' };
    case 'partial':
      return { label: 'Teilweise', className: 'text-[#D97706] dark:text-[#FF9F0A]' };
    case 'error':
      return { label: 'Fehler', className: 'text-[#FF3B30] dark:text-[#FF453A]' };
    case 'running':
      return { label: 'Läuft…', className: 'text-[#007AFF] dark:text-[#409CFF]' };
    case 'skipped':
      return { label: 'Übersprungen', className: 'text-[#8E8E93]' };
    default:
      return { label: 'Noch nicht ausgeführt', className: 'text-[#8E8E93]' };
  }
}

export function AutomationsView({ authIdentity, onStatePossiblyChanged }: AutomationsViewProps) {
  const isAdmin = authIdentity?.role === 'admin';
  const [automations, setAutomations] = useState<ScheduledAutomationRecord[]>([]);
  const [recentRuns, setRecentRuns] = useState<AutomationRunRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    try {
      const res = await hermesApi.listAutomations();
      setAutomations(res.automations);
      setRecentRuns(res.recentRuns);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Automatisierungen konnten nicht geladen werden.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleToggle = async (auto: ScheduledAutomationRecord) => {
    if (!isAdmin) return;
    try {
      const res = await hermesApi.updateAutomation(auto.key, { enabled: !auto.enabled });
      setAutomations(res.automations);
      setRecentRuns(res.recentRuns);
      setFeedback(`„${auto.name}“ wurde ${!auto.enabled ? 'aktiviert' : 'pausiert'}.`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Status konnte nicht geändert werden.');
    }
  };

  const handleManualRun = async (auto: ScheduledAutomationRecord) => {
    setRunningKey(auto.key);
    setFeedback(null);
    try {
      const res = await hermesApi.runAutomationNow(auto.key);
      setAutomations(res.automations);
      setRecentRuns(res.recentRuns);
      setFeedback(
        `„${auto.name}“ abgeschlossen (${res.run.status}): ${res.run.summary || `${res.run.processedCount} verarbeitet`}`
      );
      await onStatePossiblyChanged();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Manuelle Ausführung fehlgeschlagen.');
    } finally {
      setRunningKey(null);
    }
  };

  const activeCount = automations.filter((a) => a.enabled).length;
  const failedCount = automations.filter((a) => a.lastOutcome === 'error').length;

  return (
    <div className="space-y-6 lg:space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
            Automatisierungen
          </h1>
          <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
            Integrierter PostgreSQL-Scheduler (Europe/Berlin, ohne n8n, ohne Redis) ·{' '}
            <span className="font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
              {activeCount}/{automations.length}
            </span>{' '}
            aktiv
            {failedCount > 0 ? (
              <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium"> · {failedCount} mit Fehler</span>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadData()}
          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-xs font-medium text-[#007AFF] dark:text-[#0A84FF] hover:bg-black/[0.03]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Aktualisieren
        </button>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-2xl border border-[#007AFF]/25 bg-[#007AFF]/[0.08] text-xs font-medium text-[#007AFF] dark:text-[#409CFF]">
          {feedback}
        </div>
      )}

      {/* Built-in Automations List */}
      <section className={CARD_CLASS}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-2">
            <Timer className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" />
            Hintergrundprozesse ({automations.length})
          </h2>
          <span className="text-xs text-[#8E8E93] font-mono">FOR UPDATE SKIP LOCKED</span>
        </div>

        {loading ? (
          <div className="p-5 text-xs text-[#8E8E93]">Lade Automatisierungen…</div>
        ) : (
          <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
            {automations.map((auto) => {
              const outcome = formatOutcomeText(auto.lastOutcome);
              const isRunning = runningKey === auto.key;
              return (
                <li
                  key={auto.key}
                  className="px-4 sm:px-5 py-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="text-[14px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {auto.name}
                      </span>
                      <span className="text-[11px] font-mono text-[#8E8E93]">{auto.responsibleComponent}</span>
                      <span className={`text-xs font-medium inline-flex items-center gap-1 ${outcome.className}`}>
                        {auto.lastOutcome === 'success' ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : auto.lastOutcome === 'error' ? (
                          <AlertTriangle className="w-3.5 h-3.5" />
                        ) : (
                          <Clock className="w-3.5 h-3.5" />
                        )}
                        {outcome.label}
                      </span>
                    </div>

                    <p className="text-xs text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
                      {auto.description}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                      <span>Plan: {formatScheduleLabel(auto)}</span>
                      <span>
                        Letzter Lauf: {auto.lastRunAt ? formatBerlinDate(auto.lastRunAt, true) : '—'}
                      </span>
                      <span>
                        Nächster Lauf: {auto.nextRunAt ? formatBerlinDate(auto.nextRunAt, true) : '—'}
                      </span>
                      <span>Verarbeitet: {auto.lastProcessedCount}</span>
                      {auto.retryCount > 0 && (
                        <span className="text-[#FF3B30] dark:text-[#FF453A]">
                          Fehler/Retries: {auto.retryCount}
                        </span>
                      )}
                    </div>

                    {auto.lastSummary && (
                      <div className="text-xs text-[#3A3A3C] dark:text-[#D1D1D6]">{auto.lastSummary}</div>
                    )}
                    {auto.lastError && (
                      <div className="text-xs text-[#FF3B30] dark:text-[#FF453A]">{auto.lastError}</div>
                    )}
                  </div>

                  <div className="flex items-center justify-between lg:justify-end gap-3 shrink-0 pt-2 lg:pt-0 border-t lg:border-t-0 border-black/[0.05] dark:border-white/[0.06]">
                    <label className="inline-flex items-center gap-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
                      <span>{auto.enabled ? 'Aktiv' : 'Pausiert'}</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={auto.enabled}
                        aria-label={`${auto.name} umschalten`}
                        disabled={!isAdmin}
                        onClick={() => void handleToggle(auto)}
                        className={`relative inline-flex h-[28px] w-[46px] shrink-0 cursor-pointer rounded-full transition-colors duration-200 disabled:opacity-45 ${
                          auto.enabled
                            ? 'bg-[#34C759] dark:bg-[#30D158]'
                            : 'bg-black/[0.16] dark:bg-white/[0.22]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`pointer-events-none inline-block h-[24px] w-[24px] transform rounded-full bg-white shadow transition duration-200 mt-[2px] ${
                            auto.enabled ? 'translate-x-[20px]' : 'translate-x-[2px]'
                          }`}
                        />
                      </button>
                    </label>

                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={() => void handleManualRun(auto)}
                      className="min-h-[40px] sm:min-h-[36px] px-3.5 py-1.5 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-xs font-medium text-[#007AFF] dark:text-[#409CFF] hover:bg-black/[0.09] dark:hover:bg-white/[0.15] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Play className="w-3.5 h-3.5" />
                      {isRunning ? 'Läuft…' : 'Jetzt ausführen'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Recent Execution Logs */}
      <section className={CARD_CLASS}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Ausführungsprotokoll ({recentRuns.length})
          </h2>
        </div>

        {recentRuns.length === 0 ? (
          <div className="p-5 text-xs text-[#8E8E93]">
            Noch keine Ausführungen protokolliert. Starte eine Automatisierung manuell oder warte auf den nächsten Scheduler-Takt.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-[#6E6E73] dark:text-[#98989D]">
                  <th className="py-3 px-4 whitespace-nowrap">Start</th>
                  <th className="py-3 px-4 whitespace-nowrap">Automatisierung</th>
                  <th className="py-3 px-4 whitespace-nowrap">Auslöser</th>
                  <th className="py-3 px-4">Ergebnis</th>
                  <th className="py-3 px-4 whitespace-nowrap text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
                {recentRuns.map((run) => {
                  const outcome = formatOutcomeText(run.status);
                  return (
                    <tr key={run.id}>
                      <td className="py-2.5 px-4 font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] whitespace-nowrap">
                        {formatBerlinDate(run.startedAt, true)}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[#1D1D1F] dark:text-[#F5F5F7] whitespace-nowrap">
                        {run.automationKey}
                      </td>
                      <td className="py-2.5 px-4 font-mono text-[#6E6E73] dark:text-[#98989D] whitespace-nowrap">
                        {run.triggeredBy}
                      </td>
                      <td className="py-2.5 px-4 text-[#3A3A3C] dark:text-[#D1D1D6]">
                        {run.errorMessage ? (
                          <span className="text-[#FF3B30] dark:text-[#FF453A]">{run.errorMessage}</span>
                        ) : (
                          `${run.summary || 'Ausgeführt'} (${run.processedCount})`
                        )}
                      </td>
                      <td className={`py-2.5 px-4 text-right whitespace-nowrap font-medium ${outcome.className}`}>
                        {outcome.label}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
