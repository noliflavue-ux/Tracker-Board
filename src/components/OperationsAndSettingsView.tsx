import { useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { McpToolSpec } from '../engine/caseEngine';
import type {
  AiOperatingMode,
  AuditLogEntry,
  HermesDatabaseState,
  SystemSettings,
} from '../engine/types';
import { formatBerlinDate } from '../engine/workflows';
import { NAV_ITEMS } from './navConfig';

const CARD_CLASS =
  'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

const INPUT_CLASS =
  'w-full h-11 sm:h-9 px-3.5 sm:px-3 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#3A3A3C] focus:ring-2 focus:ring-[#007AFF]/40';

interface HermesActivityViewProps {
  auditLog: AuditLogEntry[];
  mcpTools: McpToolSpec[];
  settings: SystemSettings;
  onCallMcp: (toolName: string, args: Record<string, unknown>) => Promise<{
    ok: boolean;
    data?: unknown;
    error?: string;
  }>;
}

export function HermesActivityView({
  auditLog,
  mcpTools,
  settings,
  onCallMcp,
}: HermesActivityViewProps) {
  const [selectedTool, setSelectedTool] = useState<string>('dashboard_summary');
  const [queryArg, setQueryArg] = useState('Cyberport');
  const [mcpOutput, setMcpOutput] = useState<{ ok: boolean; payload: unknown } | null>(null);
  const [busy, setBusy] = useState(false);

  const runTool = async () => {
    setBusy(true);
    try {
      const args: Record<string, unknown> =
        selectedTool === 'case_search'
          ? { query: queryArg }
          : selectedTool === 'case_create'
          ? { caseTypeId: 'home_energy', title: 'Heizungswartung Termin anfragen', description: 'Per MCP angelegt.' }
          : {};
      const res = await onCallMcp(selectedTool, args);
      setMcpOutput({ ok: res.ok, payload: res.ok ? res.data : { error: res.error } });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6 lg:space-y-7">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Hermes-Aktivitäten & MCP
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Alle KI-Aktionen laufen über dieselbe Case-Engine-Geschäftslogik wie REST und UI. Kein direkter DB-Zugriff.
        </p>
      </div>

      {/* Interactive MCP Workbench */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-4`}>
        <div>
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" />
            MCP-Werkzeug-Konsole ({mcpTools.length} Werkzeuge)
          </h2>
          <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
            KI-Schreibzugriff:{' '}
            <span
              className={
                settings.aiWritesEnabled
                  ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                  : 'text-[#FF3B30] dark:text-[#FF453A] font-medium'
              }
            >
              {settings.aiWritesEnabled ? 'Aktiv (Stufe 1 erlaubt, Stufe 3 gesperrt)' : 'Zentral gesperrt (Kill-Switch)'}
            </span>
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs items-end">
          <div className="md:col-span-6">
            <label htmlFor="mcp-tool-select" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              MCP-Werkzeug auswählen
            </label>
            <select
              id="mcp-tool-select"
              value={selectedTool}
              onChange={(e) => setSelectedTool(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            >
              {mcpTools.map((t) => (
                <option key={t.name} value={t.name}>
                  {t.name} [{t.mode === 'read' ? 'Lesen' : `Schreiben · Stufe ${t.tier}`}] — {t.description}
                </option>
              ))}
            </select>
          </div>

          {selectedTool === 'case_search' && (
            <div className="md:col-span-4">
              <label htmlFor="mcp-query-input" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Suchbegriff
              </label>
              <input
                id="mcp-query-input"
                type="text"
                value={queryArg}
                onChange={(e) => setQueryArg(e.target.value)}
                className={INPUT_CLASS}
              />
            </div>
          )}

          <div className="md:col-span-2">
            <button
              type="button"
              disabled={busy}
              onClick={runTool}
              className="w-full min-h-[44px] sm:min-h-[36px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium hover:opacity-90 active:scale-[0.98] disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              Ausführen
            </button>
          </div>
        </div>

        {mcpOutput && (
          <div className="space-y-1.5">
            <div className="text-xs font-medium">
              {mcpOutput.ok ? (
                <span className="text-[#248A3D] dark:text-[#30D158]">Antwort (Erfolgreich)</span>
              ) : (
                <span className="text-[#FF3B30] dark:text-[#FF453A]">Abgewiesen (Sicherheitsregel gegriffen)</span>
              )}
            </div>
            <pre className="p-3.5 rounded-xl bg-[#1C1C1E] dark:bg-black text-[#F5F5F7] font-mono text-[11px] overflow-x-auto max-h-64 border border-white/10">
              {JSON.stringify(mcpOutput.payload, null, 2)}
            </pre>
          </div>
        )}
      </section>

      {/* Audit Log */}
      <section className={CARD_CLASS}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Unveränderliches Audit-Protokoll ({auditLog.length})
          </h2>
        </div>

        {/* Mobile Grouped Audit List (< md) */}
        <ul className="md:hidden divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {auditLog.map((entry) => (
            <li key={entry.id} className="px-4 py-3.5 space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {entry.actor} · <span className="font-mono text-[#6E6E73] dark:text-[#98989D]">{entry.action} (S{entry.tier})</span>
                </span>
                <span className="font-medium shrink-0">
                  {entry.outcome === 'allowed' && (
                    <span className="text-[#248A3D] dark:text-[#30D158]">Erlaubt</span>
                  )}
                  {entry.outcome === 'blocked' && (
                    <span className="text-[#FF3B30] dark:text-[#FF453A]">Blockiert</span>
                  )}
                  {entry.outcome === 'queued' && (
                    <span className="text-[#D97706] dark:text-[#FF9F0A]">Warteschlange</span>
                  )}
                </span>
              </div>
              <div className="text-[#3A3A3C] dark:text-[#D1D1D6] leading-snug">{entry.summary}</div>
              <div className="font-mono text-[11px] tabular-nums text-[#8E8E93]">
                {formatBerlinDate(entry.timestamp, true)}
              </div>
            </li>
          ))}
        </ul>

        {/* Desktop Table (md+) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-[#6E6E73] dark:text-[#98989D]">
                <th className="py-3 px-4 whitespace-nowrap">Zeitpunkt</th>
                <th className="py-3 px-4 whitespace-nowrap">Akteur</th>
                <th className="py-3 px-4 whitespace-nowrap">Aktion</th>
                <th className="py-3 px-4">Zusammenfassung</th>
                <th className="py-3 px-4 whitespace-nowrap text-right">Ergebnis</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07]">
              {auditLog.map((entry) => (
                <tr key={entry.id}>
                  <td className="py-3 px-4 font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D] whitespace-nowrap">
                    {formatBerlinDate(entry.timestamp, true)}
                  </td>
                  <td className="py-3 px-4 font-medium text-[#1D1D1F] dark:text-[#F5F5F7] whitespace-nowrap">
                    {entry.actor}
                  </td>
                  <td className="py-3 px-4 font-mono text-[#3A3A3C] dark:text-[#D1D1D6] whitespace-nowrap">
                    {entry.action} (S{entry.tier})
                  </td>
                  <td className="py-3 px-4 text-[#3A3A3C] dark:text-[#D1D1D6]">{entry.summary}</td>
                  <td className="py-3 px-4 text-right whitespace-nowrap font-medium">
                    {entry.outcome === 'allowed' && (
                      <span className="text-[#248A3D] dark:text-[#30D158]">Erlaubt</span>
                    )}
                    {entry.outcome === 'blocked' && (
                      <span className="text-[#FF3B30] dark:text-[#FF453A]">Blockiert</span>
                    )}
                    {entry.outcome === 'queued' && (
                      <span className="text-[#D97706] dark:text-[#FF9F0A]">Warteschlange</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

interface SystemStatusViewProps {
  state: HermesDatabaseState;
  onRetryJob: (jobId: string) => Promise<void>;
}

export function SystemStatusView({ state, onRetryJob }: SystemStatusViewProps) {
  return (
    <div className="space-y-6 lg:space-y-7">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Systemstatus & Integrationen
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Überwachung lokaler Dienste und klar markierter Mock-Integrationen. Letztes Backup:{' '}
          <span className="font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
            {formatBerlinDate(state.lastBackupAt, true)}
          </span>
          .
        </p>
      </div>

      {/* Integration Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {state.integrations.map((integ) => {
          const isOk = integ.status === 'operational';
          const isMock = integ.status === 'simulated_mock';
          return (
            <div key={integ.id} className={`${CARD_CLASS} p-4 sm:p-5 space-y-2.5`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-[15px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{integ.name}</div>
                  <div className="text-xs text-[#6E6E73] dark:text-[#98989D]">{integ.role}</div>
                </div>
                <span
                  className={`text-xs font-medium shrink-0 inline-flex items-center gap-1 ${
                    isOk
                      ? 'text-[#248A3D] dark:text-[#30D158]'
                      : isMock
                      ? 'text-[#007AFF] dark:text-[#409CFF]'
                      : 'text-[#FF3B30] dark:text-[#FF453A]'
                  }`}
                >
                  {isOk ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : isMock ? (
                    <RefreshCw className="w-3.5 h-3.5" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5" />
                  )}
                  {integ.modeLabel}
                </span>
              </div>
              <p className="text-xs text-[#3A3A3C] dark:text-[#D1D1D6] leading-relaxed">{integ.detail}</p>
              <div className="pt-2.5 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between text-[11px] font-mono text-[#8E8E93]">
                <span className="truncate max-w-[65%]">{integ.endpoint}</span>
                <span className="tabular-nums">{formatBerlinDate(integ.lastSyncAt, true)}</span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Processing Job Queue */}
      <section className={CARD_CLASS}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Auftragswarteschlange & Outbox ({state.jobs.length})
          </h2>
        </div>
        <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08] text-xs">
          {state.jobs.map((job) => (
            <li key={job.id} className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{job.payloadSummary}</div>
                <div className="text-[#6E6E73] dark:text-[#98989D] font-mono">
                  {job.kind} · Versuche: {job.attempts}/{job.maxAttempts} · {formatBerlinDate(job.updatedAt, true)}
                </div>
                {job.lastError && <div className="text-[#D97706] dark:text-[#FF9F0A]">{job.lastError}</div>}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span
                  className={
                    job.status === 'completed'
                      ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                      : job.status === 'failed' || job.status === 'dead_letter'
                      ? 'text-[#FF3B30] dark:text-[#FF453A] font-medium'
                      : 'text-[#D97706] dark:text-[#FF9F0A] font-medium'
                  }
                >
                  {job.status === 'completed'
                    ? 'Abgeschlossen'
                    : job.status === 'queued'
                    ? 'Warteschlange'
                    : 'Fehlgeschlagen'}
                </span>
                {job.status !== 'completed' && (
                  <button
                    type="button"
                    onClick={() => onRetryJob(job.id)}
                    className="min-h-[36px] px-3 py-1.5 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium"
                  >
                    Jetzt wiederholen
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

interface SettingsViewProps {
  settings: SystemSettings;
  onUpdateSettings: (patch: Partial<SystemSettings>) => Promise<void>;
  onDownloadBackup: () => Promise<void>;
  onRestoreBackup: (rawJson: string) => Promise<void>;
  onResetDemo: () => Promise<void>;
}

function AppleToggle({
  checked,
  onChange,
  label,
  activeColor = 'bg-[#34C759] dark:bg-[#30D158]',
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  activeColor?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={`relative inline-flex h-[31px] w-[51px] shrink-0 cursor-pointer rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
        checked ? activeColor : 'bg-black/[0.16] dark:bg-white/[0.22]'
      }`}
    >
      <span
        aria-hidden="true"
        className={`pointer-events-none inline-block h-[27px] w-[27px] transform rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,0.2)] transition duration-200 mt-[2px] ${
          checked ? 'translate-x-[22px]' : 'translate-x-[2px]'
        }`}
      />
    </button>
  );
}

export function SettingsView({
  settings,
  onUpdateSettings,
  onDownloadBackup,
  onRestoreBackup,
  onResetDemo,
}: SettingsViewProps) {
  const [restoreText, setRestoreText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const toggleHiddenModule = (id: string) => {
    const current = new Set(settings.hiddenNavModules);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    onUpdateSettings({ hiddenNavModules: Array.from(current) });
  };

  return (
    <div className="space-y-6 lg:space-y-7 max-w-4xl">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Einstellungen & Sicherheit
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Local-First KI-Modus, zentraler Kill-Switch, anpassbare Navigation sowie Backup & Wiederherstellung.
        </p>
      </div>

      {statusMsg && (
        <div className="p-3.5 rounded-2xl border border-[#007AFF]/25 bg-[#007AFF]/[0.08] text-xs font-medium text-[#007AFF] dark:text-[#409CFF]">
          {statusMsg}
        </div>
      )}

      {/* Local-First AI Mode & Apple-style Switches */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-5`}>
        <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          Local-First KI-Architektur & Sicherheitsschalter
        </h2>

        <div className="space-y-2">
          <div className="text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">KI-Betriebsmodus</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                ['LOCAL_ONLY', 'LOCAL_ONLY', 'Ausschließlich lokal (Ollama/MLX). Externe Cloud-Aufrufe gesperrt.'],
                ['HYBRID', 'HYBRID', 'Lokal bevorzugt; Cloud nur für explizit freigegebene Aufträge.'],
                ['CLOUD', 'CLOUD', 'Übergangsmodus bis der Mac mini KI-Knoten bereitsteht.'],
              ] as Array<[AiOperatingMode, string, string]>
            ).map(([mode, label, desc]) => (
              <button
                key={mode}
                type="button"
                onClick={() => onUpdateSettings({ aiOperatingMode: mode })}
                className={`p-3.5 rounded-2xl border text-left transition-all space-y-1 ${
                  settings.aiOperatingMode === mode
                    ? 'border-[#007AFF] dark:border-[#0A84FF] bg-[#007AFF]/[0.08] dark:bg-[#0A84FF]/[0.16]'
                    : 'border-black/[0.08] dark:border-white/[0.1] hover:border-black/[0.16] dark:hover:border-white/[0.2]'
                }`}
              >
                <div className="text-xs font-mono font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{label}</div>
                <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D] leading-snug">{desc}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.08] text-xs">
          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-[#FF3B30] dark:text-[#FF453A]" />
                KI-Schreiboperationen (Kill-Switch)
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Bei Deaktivierung werden schreibende MCP- und Agenten-Aktionen sofort technisch blockiert.
              </div>
            </div>
            <AppleToggle
              checked={settings.aiWritesEnabled}
              onChange={() => onUpdateSettings({ aiWritesEnabled: !settings.aiWritesEnabled })}
              label="Zentrale KI-Schreiboperationen umschalten"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                Shadow Mode (E-Mail-Pipeline)
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Änderungen aus E-Mails werden im KI-Eingang vorgeschlagen statt direkt verbucht.
              </div>
            </div>
            <AppleToggle
              checked={settings.shadowModeEnabled}
              onChange={() => onUpdateSettings({ shadowModeEnabled: !settings.shadowModeEnabled })}
              label="Shadow Mode umschalten"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                Lokaler Ollama-Server erreichbar
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Simuliere Ausfall des Mac mini: Aufträge landen sicher in der Warteschlange.
              </div>
            </div>
            <AppleToggle
              checked={settings.ollamaOnline}
              onChange={() => onUpdateSettings({ ollamaOnline: !settings.ollamaOnline })}
              label="Ollama-Erreichbarkeit umschalten"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                Vikunja-Server erreichbar
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Neue Aufgaben werden bei Nichterreichbarkeit verlustfrei in der Outbox gepuffert.
              </div>
            </div>
            <AppleToggle
              checked={settings.vikunjaOnline}
              onChange={() => onUpdateSettings({ vikunjaOnline: !settings.vikunjaOnline })}
              label="Vikunja-Erreichbarkeit umschalten"
            />
          </div>
        </div>
      </section>

      {/* Customizable Navigation Modules */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-3`}>
        <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          Anpassbare Navigation
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5 text-[13px]">
          {NAV_ITEMS.filter((item) => !item.alwaysVisible).map((item) => {
            const visible = !settings.hiddenNavModules.includes(item.id);
            return (
              <label
                key={item.id}
                className="min-h-[40px] px-3 py-2 rounded-xl bg-[#F2F2F7]/65 dark:bg-[#2C2C2E]/65 inline-flex items-center justify-between gap-2 text-[#1D1D1F] dark:text-[#F5F5F7] cursor-pointer"
              >
                <span className="truncate">{item.label}</span>
                <input
                  type="checkbox"
                  checked={visible}
                  onChange={() => toggleHiddenModule(item.id)}
                  className="w-4 h-4 rounded accent-[#007AFF] dark:accent-[#0A84FF]"
                />
              </label>
            );
          })}
        </div>
      </section>

      {/* Backup, Restore & Reset */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-4`}>
        <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          Datensicherung & Wiederherstellung
        </h2>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 text-xs">
          <button
            type="button"
            onClick={async () => {
              await onDownloadBackup();
              setStatusMsg('JSON-Backup erfolgreich exportiert.');
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium hover:opacity-90"
          >
            <Download className="w-4 h-4" />
            Backup herunterladen (.json)
          </button>

          <button
            type="button"
            onClick={async () => {
              await onResetDemo();
              setStatusMsg('Testdatenbestand wurde auf den Ausgangszustand zurückgesetzt.');
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] font-medium hover:bg-black/[0.08] dark:hover:bg-white/[0.15]"
          >
            <RotateCcw className="w-4 h-4" />
            Testdaten zurücksetzen
          </button>
        </div>

        <div className="space-y-2.5 text-xs pt-3 border-t border-black/[0.06] dark:border-white/[0.08]">
          <label htmlFor="restore-json-input" className="block text-[#6E6E73] dark:text-[#98989D] font-medium">
            Backup-JSON wiederherstellen
          </label>
          <textarea
            id="restore-json-input"
            rows={3}
            value={restoreText}
            onChange={(e) => setRestoreText(e.target.value)}
            placeholder="Exportiertes Hermes-Cockpit-Backup-JSON hier einfügen…"
            className="w-full px-3.5 py-2.5 font-mono text-[13px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7]"
          />
          <button
            type="button"
            disabled={!restoreText.trim()}
            onClick={async () => {
              try {
                await onRestoreBackup(restoreText);
                setRestoreText('');
                setStatusMsg('Backup erfolgreich wiederhergestellt.');
              } catch (err) {
                setStatusMsg(err instanceof Error ? err.message : 'Wiederherstellung fehlgeschlagen.');
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-[36px] px-4 py-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] font-medium hover:bg-black/[0.08] dark:hover:bg-white/[0.15] disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5" />
            Backup einspielen
          </button>
        </div>
      </section>
    </div>
  );
}
