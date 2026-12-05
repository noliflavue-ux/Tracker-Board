import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  KeyRound,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Server,
  ShieldAlert,
  Trash2,
  Upload,
  UserPlus,
  Wifi,
} from 'lucide-react';
import type { McpToolSpec } from '../engine/caseEngine';
import type {
  AgentWorkOrderRecord,
  AiOperatingMode,
  AuditLogEntry,
  AuthIdentity,
  AuthRole,
  EnvSecretStatus,
  HermesDatabaseState,
  SystemSettings,
} from '../engine/types';
import { formatBerlinDate } from '../engine/workflows';
import { hermesApi } from '../services/api';
import { MailAccountsSettingsSection } from './MailAccountsSettingsSection';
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

  // V0.3 Persistent Autonomous Agent Work Orders
  const [workOrders, setWorkOrders] = useState<AgentWorkOrderRecord[]>([]);
  const [woTitle, setWoTitle] = useState('');
  const [woDescription, setWoDescription] = useState('');
  const [woScope, setWoScope] = useState<AgentWorkOrderRecord['permissionScope']>('tier1_only');

  useEffect(() => {
    void hermesApi
      .listWorkOrders()
      .then((res) => setWorkOrders(res.workOrders))
      .catch(() => {});
  }, []);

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
          Standard-MCP-Server (@modelcontextprotocol/sdk) auf <span className="font-mono">/mcp</span> und <span className="font-mono">stdio</span> mit derselben Case-Engine-Logik und RBAC.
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

      {/* V0.3 Autonomous Hermes Agent Work Orders */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-4`}>
        <div>
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Autonome Hermes-Arbeitsaufträge ({workOrders.length})
          </h2>
          <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
            Persistente Warteschlange mit atomarem Lease-Locking (<span className="font-mono">FOR UPDATE SKIP LOCKED</span>) für Recherche, Nachfass-Entwürfe und komplexe Sachbearbeitung ohne n8n.
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs items-end">
          <div className="sm:col-span-3">
            <label htmlFor="wo-scope" className="block text-[#6E6E73] dark:text-[#98989D] mb-1 font-medium">
              Berechtigungsrahmen
            </label>
            <select
              id="wo-scope"
              value={woScope}
              onChange={(e) => setWoScope(e.target.value as AgentWorkOrderRecord['permissionScope'])}
              className={INPUT_CLASS}
            >
              <option value="readonly">Nur Lesen (Recherche)</option>
              <option value="tier1_only">Stufe 1 (Entwürfe & Notizen)</option>
              <option value="tier2_with_approval">Stufe 2 (mit Freigabe)</option>
            </select>
          </div>
          <div className="sm:col-span-3">
            <label htmlFor="wo-title" className="block text-[#6E6E73] dark:text-[#98989D] mb-1 font-medium">
              Titel
            </label>
            <input
              id="wo-title"
              type="text"
              value={woTitle}
              onChange={(e) => setWoTitle(e.target.value)}
              placeholder="z. B. Retourenfrist prüfen"
              className={INPUT_CLASS}
            />
          </div>
          <div className="sm:col-span-4">
            <label htmlFor="wo-instr" className="block text-[#6E6E73] dark:text-[#98989D] mb-1 font-medium">
              Anweisung an Hermes Agent
            </label>
            <input
              id="wo-instr"
              type="text"
              value={woDescription}
              onChange={(e) => setWoDescription(e.target.value)}
              placeholder="Kontext und gewünschtes Ergebnis…"
              className={INPUT_CLASS}
            />
          </div>
          <div className="sm:col-span-2">
            <button
              type="button"
              disabled={!woTitle.trim() || !woDescription.trim()}
              onClick={async () => {
                await hermesApi.createWorkOrder({
                  permissionScope: woScope,
                  title: woTitle.trim(),
                  description: woDescription.trim(),
                });
                setWoTitle('');
                setWoDescription('');
                const refreshed = await hermesApi.listWorkOrders();
                setWorkOrders(refreshed.workOrders);
              }}
              className="w-full min-h-[38px] px-3 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium disabled:opacity-50"
            >
              Anlegen
            </button>
          </div>
        </div>

        {workOrders.length === 0 ? (
          <div className="text-xs text-[#8E8E93]">Keine offenen oder abgeschlossenen Arbeitsaufträge vorhanden.</div>
        ) : (
          <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08] border-t border-black/[0.06] dark:border-white/[0.08] text-xs">
            {workOrders.slice(0, 12).map((wo) => (
              <li key={wo.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {wo.title}{' '}
                    <span className="font-mono text-[11px] text-[#8E8E93]">
                      ({wo.permissionScope} · {wo.priority})
                    </span>
                  </div>
                  <div className="text-[#6E6E73] dark:text-[#98989D]">
                    {typeof wo.result?.summary === 'string' ? wo.result.summary : wo.description}
                  </div>
                  <div className="font-mono text-[11px] text-[#8E8E93] tabular-nums">
                    Erstellt: {formatBerlinDate(wo.createdAt, true)}
                    {wo.leaseOwner ? ` · Lease: ${wo.leaseOwner}` : ''}
                    {wo.attempts > 0 ? ` · Versuche: ${wo.attempts}` : ''}
                  </div>
                </div>
                <span
                  className={`font-medium shrink-0 ${
                    wo.status === 'completed'
                      ? 'text-[#248A3D] dark:text-[#30D158]'
                      : wo.status === 'failed'
                      ? 'text-[#FF3B30] dark:text-[#FF453A]'
                      : wo.status === 'claimed' || wo.status === 'in_progress'
                      ? 'text-[#007AFF] dark:text-[#409CFF]'
                      : 'text-[#D97706] dark:text-[#FF9F0A]'
                  }`}
                >
                  {wo.status}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Audit Log */}
      <section className={CARD_CLASS}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Unveränderliches Audit-Protokoll ({auditLog.length})
          </h2>
        </div>

        <ul className="md:hidden divide-y divide-black/[0.06] dark:divide-white/[0.08]">
          {auditLog.map((entry) => (
            <li key={entry.id} className="px-4 py-3.5 space-y-1 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {entry.actor}
                  {entry.actorRole ? ` (${entry.actorRole})` : ''} ·{' '}
                  <span className="font-mono text-[#6E6E73] dark:text-[#98989D]">
                    {entry.action} (S{entry.tier})
                  </span>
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

        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-[#6E6E73] dark:text-[#98989D]">
                <th className="py-3 px-4 whitespace-nowrap">Zeitpunkt</th>
                <th className="py-3 px-4 whitespace-nowrap">Akteur / Rolle</th>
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
                    {entry.actorRole ? (
                      <span className="ml-1.5 font-mono text-[11px] text-[#8E8E93]">{entry.actorRole}</span>
                    ) : null}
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
  onRunMonitorSweep: () => Promise<{
    executedAt: string;
    changedCaseCount: number;
    findings: Array<{ category: string; message: string; severity: string }>;
  }>;
}

export function SystemStatusView({ state, onRetryJob, onRunMonitorSweep }: SystemStatusViewProps) {
  const [monitorReport, setMonitorReport] = useState<{
    executedAt: string;
    changedCaseCount: number;
    findings: Array<{ category: string; message: string; severity: string }>;
  } | null>(null);
  const [runningSweep, setRunningSweep] = useState(false);

  return (
    <div className="space-y-6 lg:space-y-7">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
            Systemstatus & Integrationen
          </h1>
          <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
            Datenmodus: <span className="font-mono font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{state.dataMode}</span> · Letztes Backup:{' '}
            <span className="font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
              {formatBerlinDate(state.lastBackupAt, true)}
            </span>
          </p>
        </div>

        <button
          type="button"
          disabled={runningSweep}
          onClick={async () => {
            setRunningSweep(true);
            try {
              const rep = await onRunMonitorSweep();
              setMonitorReport(rep);
            } finally {
              setRunningSweep(false);
            }
          }}
          className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 py-2 rounded-xl bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] text-xs font-medium text-[#007AFF] dark:text-[#0A84FF] hover:bg-black/[0.03] disabled:opacity-50"
        >
          <Activity className="w-3.5 h-3.5" />
          {runningSweep ? 'Überwachung läuft…' : 'Hintergrund-Überwachung jetzt ausführen'}
        </button>
      </div>

      {monitorReport && (
        <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-2.5 text-xs`}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[14px] text-[#1D1D1F] dark:text-[#F5F5F7]">
              Überwachungslauf ({monitorReport.findings.length} Hinweise · {monitorReport.changedCaseCount} neu überfällig)
            </span>
            <span className="font-mono text-[#8E8E93]">{formatBerlinDate(monitorReport.executedAt, true)}</span>
          </div>
          {monitorReport.findings.length === 0 ? (
            <div className="text-[#248A3D] dark:text-[#30D158]">Keine überfälligen Fristen, Blocker oder Verzögerungen erkannt.</div>
          ) : (
            <ul className="space-y-1.5">
              {monitorReport.findings.map((f, idx) => (
                <li key={idx} className="text-[#3A3A3C] dark:text-[#D1D1D6]">
                  <span className="font-mono text-[11px] text-[#8E8E93] mr-2">[{f.category}]</span>
                  {f.message}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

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

      {/* Persistent Job Queue */}
      <section className={CARD_CLASS}>
        <div className="px-4 sm:px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08]">
          <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
            Persistente Auftragswarteschlange & Outbox ({state.jobs.length})
          </h2>
        </div>
        <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08] text-xs">
          {state.jobs.map((job) => (
            <li key={job.id} className="px-4 sm:px-5 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-1">
                <div className="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{job.payloadSummary}</div>
                <div className="text-[#6E6E73] dark:text-[#98989D] font-mono">
                  {job.kind} · Versuche: {job.attempts}/{job.maxAttempts}
                  {job.deferredCount ? ` · Dienst-Pausen: ${job.deferredCount}` : ''} · {formatBerlinDate(job.updatedAt, true)}
                </div>
                {job.waitingReason && (
                  <div className="text-[#007AFF] dark:text-[#409CFF]">{job.waitingReason}</div>
                )}
                {job.lastError && <div className="text-[#D97706] dark:text-[#FF9F0A]">{job.lastError}</div>}
                {job.resultProof && (
                  <div className="text-[#248A3D] dark:text-[#30D158] font-mono text-[11px]">
                    Nachweis: {JSON.stringify(job.resultProof)}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-3 shrink-0">
                <span
                  className={
                    job.status === 'completed'
                      ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                      : job.status === 'failed' || job.status === 'dead_letter'
                      ? 'text-[#FF3B30] dark:text-[#FF453A] font-medium'
                      : job.status === 'waiting_for_service'
                      ? 'text-[#007AFF] dark:text-[#409CFF] font-medium'
                      : 'text-[#D97706] dark:text-[#FF9F0A] font-medium'
                  }
                >
                  {job.status === 'completed'
                    ? 'Verifiziert erledigt'
                    : job.status === 'waiting_for_service'
                    ? 'Wartet auf Dienst'
                    : job.status === 'queued'
                    ? 'Warteschlange'
                    : job.status === 'dead_letter'
                    ? 'Dead-Letter'
                    : job.status === 'running'
                    ? 'Aktiv'
                    : 'Fehlgeschlagen'}
                </span>
                {job.status !== 'completed' && (
                  <button
                    type="button"
                    onClick={() => onRetryJob(job.id)}
                    className="min-h-[36px] px-3 py-1.5 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium"
                  >
                    Real wiederholen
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
  dataMode: 'production' | 'demo';
  authIdentity: AuthIdentity | null;
  onUpdateSettings: (patch: Partial<SystemSettings>) => Promise<void>;
  onDownloadBackup: () => Promise<void>;
  onRestoreBackup: (rawJson: string) => Promise<void>;
  onResetDemo: () => Promise<void>;
}

function AppleToggle({
  checked,
  onChange,
  label,
  disabled = false,
  activeColor = 'bg-[#34C759] dark:bg-[#30D158]',
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
  disabled?: boolean;
  activeColor?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className={`relative inline-flex h-[31px] w-[51px] shrink-0 cursor-pointer rounded-full transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] disabled:opacity-45 disabled:cursor-not-allowed ${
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
  dataMode,
  authIdentity,
  onUpdateSettings,
  onDownloadBackup,
  onRestoreBackup,
  onResetDemo,
}: SettingsViewProps) {
  const isAdmin = authIdentity?.role === 'admin';

  // Local editable form state for LLM & Integration URLs / Models
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(settings.ollamaBaseUrl);
  const [stage1Model, setStage1Model] = useState(settings.preferredStage1Model);
  const [stage2Model, setStage2Model] = useState(settings.preferredStage2Model);
  const [cloudBaseUrl, setCloudBaseUrl] = useState(settings.cloudBaseUrl);
  const [cloudModel, setCloudModel] = useState(settings.cloudModel);
  const [vikunjaBaseUrl, setVikunjaBaseUrl] = useState(settings.vikunjaBaseUrl);
  const [vikunjaDefaultProjectId, setVikunjaDefaultProjectId] = useState(String(settings.vikunjaDefaultProjectId));
  const [paperlessBaseUrl, setPaperlessBaseUrl] = useState(settings.paperlessBaseUrl ?? '');
  const [immodockBaseUrl, setImmodockBaseUrl] = useState(settings.immodockBaseUrl ?? '');
  const [telegramChatId, setTelegramChatId] = useState(settings.telegramChatId ?? '');
  const [githubDefaultRepo, setGithubDefaultRepo] = useState(settings.githubDefaultRepo ?? 'noliflavue-ux/Tracker-Board');

  const [envStatus, setEnvStatus] = useState<EnvSecretStatus | null>(null);
  const [ollamaTestMsg, setOllamaTestMsg] = useState<string | null>(null);
  const [vikunjaTestMsg, setVikunjaTestMsg] = useState<string | null>(null);
  const [directTestMsg, setDirectTestMsg] = useState<string | null>(null);
  const [restoreText, setRestoreText] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Admin RBAC Users & Service Tokens state
  const [users, setUsers] = useState<Array<{ id: string; username: string; displayName: string; role: AuthRole; active: boolean }>>([]);
  const [tokens, setTokens] = useState<Array<{ id: string; name: string; role: AuthRole; tokenPrefix: string; active: boolean; lastUsedAt?: string }>>([]);
  const [newUserName, setNewUserName] = useState('');
  const [newUserDisplay, setNewUserDisplay] = useState('');
  const [newUserRole, setNewUserRole] = useState<AuthRole>('user');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newTokenName, setNewTokenName] = useState('');
  const [newTokenRole, setNewTokenRole] = useState<AuthRole>('hermes_agent');
  const [justCreatedToken, setJustCreatedToken] = useState<string | null>(null);

  useEffect(() => {
    setOllamaBaseUrl(settings.ollamaBaseUrl);
    setStage1Model(settings.preferredStage1Model);
    setStage2Model(settings.preferredStage2Model);
    setCloudBaseUrl(settings.cloudBaseUrl);
    setCloudModel(settings.cloudModel);
    setVikunjaBaseUrl(settings.vikunjaBaseUrl);
    setVikunjaDefaultProjectId(String(settings.vikunjaDefaultProjectId));
    setPaperlessBaseUrl(settings.paperlessBaseUrl ?? '');
    setImmodockBaseUrl(settings.immodockBaseUrl ?? '');
    setTelegramChatId(settings.telegramChatId ?? '');
    setGithubDefaultRepo(settings.githubDefaultRepo ?? 'noliflavue-ux/Tracker-Board');
  }, [settings]);

  useEffect(() => {
    void hermesApi.fetchEnvStatus().then(setEnvStatus).catch(() => {});
    if (isAdmin) {
      void hermesApi
        .listUsersAndTokens()
        .then((res) => {
          setUsers(res.users);
          setTokens(res.tokens);
        })
        .catch(() => {});
    }
  }, [isAdmin]);

  const toggleHiddenModule = (id: string) => {
    if (!isAdmin) return;
    const current = new Set(settings.hiddenNavModules);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    void onUpdateSettings({ hiddenNavModules: Array.from(current) });
  };

  const saveEndpoints = async () => {
    try {
      await onUpdateSettings({
        ollamaBaseUrl: ollamaBaseUrl.trim(),
        preferredStage1Model: stage1Model.trim(),
        preferredStage2Model: stage2Model.trim(),
        cloudBaseUrl: cloudBaseUrl.trim(),
        cloudModel: cloudModel.trim(),
        vikunjaBaseUrl: vikunjaBaseUrl.trim(),
        vikunjaDefaultProjectId: Math.max(1, Number(vikunjaDefaultProjectId) || 1),
        paperlessBaseUrl: paperlessBaseUrl.trim(),
        immodockBaseUrl: immodockBaseUrl.trim(),
        telegramChatId: telegramChatId.trim(),
        githubDefaultRepo: githubDefaultRepo.trim(),
      });
      setStatusMsg('Endpunkte und Integrationen dauerhaft in PostgreSQL gespeichert.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Speichern fehlgeschlagen.');
    }
  };

  return (
    <div className="space-y-6 lg:space-y-7 max-w-4xl">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Einstellungen & Sicherheit
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Angemeldet als <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{authIdentity?.displayName}</span> (
          <span className="font-mono text-xs">{authIdentity?.role}</span>). Externe API-Tokens verbleiben strikt serverseitig in <span className="font-mono">.env</span>.
        </p>
      </div>

      {!isAdmin && (
        <div className="p-3.5 rounded-2xl border border-[#FF9500]/30 bg-[#FF9500]/10 text-xs font-medium text-[#9A5B00] dark:text-[#FF9F0A] flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0" />
          Schreibzugriff auf Systemeinstellungen, Backup, Restore und Benutzerverwaltung ist Administratoren vorbehalten.
        </div>
      )}

      {statusMsg && (
        <div className="p-3.5 rounded-2xl border border-[#007AFF]/25 bg-[#007AFF]/[0.08] text-xs font-medium text-[#007AFF] dark:text-[#409CFF]">
          {statusMsg}
        </div>
      )}

      {/* Sub-Section 1: LLM-Verbindung & Endpunkte (Ollama / Cloud / Vikunja) */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-5`}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-2">
              <Server className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" />
              LLM-Verbindung & Endpunkte (Ollama · Vikunja · Cloud)
            </h2>
            <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
              Konfiguriere lokale Endpunkt-URLs und Modellnamen. Zugangs-Tokens werden aus Sicherheitsgründen nie im Browser gespeichert, sondern über Server-Umgebungsvariablen (<span className="font-mono">.env</span>) gelesen.
            </p>
          </div>
        </div>

        {/* Ollama Local Endpoint */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="sm:col-span-2 space-y-1.5">
            <label htmlFor="ollama-url" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Ollama Base-URL (Mac mini im LAN)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="ollama-url"
                type="url"
                disabled={!isAdmin}
                value={ollamaBaseUrl}
                onChange={(e) => setOllamaBaseUrl(e.target.value)}
                placeholder="http://192.168.178.50:11434"
                className={`${INPUT_CLASS} font-mono`}
              />
              <button
                type="button"
                onClick={async () => {
                  setOllamaTestMsg('Prüfe Verbindung zu Ollama…');
                  try {
                    const res = await hermesApi.testOllama(ollamaBaseUrl);
                    setOllamaTestMsg(
                      res.reachable
                        ? `Erreichbar (${res.latencyMs} ms) · Modelle: ${res.models.join(', ') || 'keine gemeldet'}`
                        : `Nicht erreichbar (${res.error ?? 'Timeout'})`
                    );
                  } catch (err) {
                    setOllamaTestMsg(err instanceof Error ? err.message : 'Test fehlgeschlagen.');
                  }
                }}
                className="min-h-[40px] sm:min-h-[36px] px-3.5 rounded-xl bg-black/[0.06] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium whitespace-nowrap inline-flex items-center justify-center gap-1.5"
              >
                <Wifi className="w-3.5 h-3.5" />
                Verbindung testen
              </button>
            </div>
            {ollamaTestMsg && <div className="text-[11px] font-mono text-[#6E6E73] dark:text-[#98989D]">{ollamaTestMsg}</div>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="stage1-model" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Stufe-1-Modell (Schnell-Klassifikation)
            </label>
            <input
              id="stage1-model"
              type="text"
              disabled={!isAdmin}
              value={stage1Model}
              onChange={(e) => setStage1Model(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="stage2-model" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Stufe-2-Modell (Tiefe Extraktion)
            </label>
            <input
              id="stage2-model"
              type="text"
              disabled={!isAdmin}
              value={stage2Model}
              onChange={(e) => setStage2Model(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cloud-url" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Optionaler Cloud-Endpunkt (nur HYBRID/CLOUD)
            </label>
            <input
              id="cloud-url"
              type="url"
              disabled={!isAdmin}
              value={cloudBaseUrl}
              onChange={(e) => setCloudBaseUrl(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="cloud-model" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Optionales Cloud-Modell
            </label>
            <input
              id="cloud-model"
              type="text"
              disabled={!isAdmin}
              value={cloudModel}
              onChange={(e) => setCloudModel(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
        </div>

        {/* Vikunja REST Endpoint */}
        <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.08] grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div className="sm:col-span-2 space-y-1.5">
            <label htmlFor="vikunja-url" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Vikunja Base-URL (Tower)
            </label>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="vikunja-url"
                type="url"
                disabled={!isAdmin}
                value={vikunjaBaseUrl}
                onChange={(e) => setVikunjaBaseUrl(e.target.value)}
                placeholder="http://vikunja:3456"
                className={`${INPUT_CLASS} font-mono`}
              />
              <button
                type="button"
                onClick={async () => {
                  setVikunjaTestMsg('Prüfe Verbindung zu Vikunja…');
                  try {
                    const res = await hermesApi.testVikunja(vikunjaBaseUrl);
                    setVikunjaTestMsg(
                      res.reachable
                        ? `Erreichbar (${res.latencyMs} ms, Version ${res.version ?? '?'}) · ${res.projects?.length ?? 0} Projekte`
                        : `Nicht erreichbar (${res.error ?? 'Token/URL prüfen'})`
                    );
                  } catch (err) {
                    setVikunjaTestMsg(err instanceof Error ? err.message : 'Test fehlgeschlagen.');
                  }
                }}
                className="min-h-[40px] sm:min-h-[36px] px-3.5 rounded-xl bg-black/[0.06] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium whitespace-nowrap inline-flex items-center justify-center gap-1.5"
              >
                <Wifi className="w-3.5 h-3.5" />
                Vikunja testen
              </button>
            </div>
            {vikunjaTestMsg && <div className="text-[11px] font-mono text-[#6E6E73] dark:text-[#98989D]">{vikunjaTestMsg}</div>}
          </div>

          <div className="space-y-1.5">
            <label htmlFor="vikunja-proj" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Standard-Projekt-ID
            </label>
            <input
              id="vikunja-proj"
              type="number"
              min={1}
              disabled={!isAdmin}
              value={vikunjaDefaultProjectId}
              onChange={(e) => setVikunjaDefaultProjectId(e.target.value)}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
        </div>

        {/* Direct Native Tower Integrations (Paperless, ImmoDock, Telegram, GitHub) */}
        <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.08] grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div className="space-y-1.5">
            <label htmlFor="paperless-url" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Paperless-ngx Base-URL (Dokumente · direkt)
            </label>
            <input
              id="paperless-url"
              type="url"
              disabled={!isAdmin}
              value={paperlessBaseUrl}
              onChange={(e) => setPaperlessBaseUrl(e.target.value)}
              placeholder="http://paperless-webserver:8000"
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="immodock-url" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              ImmoDock Base-URL (Immobilien · direkt)
            </label>
            <input
              id="immodock-url"
              type="url"
              disabled={!isAdmin}
              value={immodockBaseUrl}
              onChange={(e) => setImmodockBaseUrl(e.target.value)}
              placeholder="http://immodock:8080"
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="telegram-chat" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Telegram Chat-ID (Briefing 19:00 & Freigaben)
            </label>
            <input
              id="telegram-chat"
              type="text"
              disabled={!isAdmin}
              value={telegramChatId}
              onChange={(e) => setTelegramChatId(e.target.value)}
              placeholder="123456789"
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="github-repo" className="block font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              GitHub Standard-Repository
            </label>
            <input
              id="github-repo"
              type="text"
              disabled={!isAdmin}
              value={githubDefaultRepo}
              onChange={(e) => setGithubDefaultRepo(e.target.value)}
              placeholder="noliflavue-ux/Tracker-Board"
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>

          <div className="sm:col-span-2 flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={async () => {
                setDirectTestMsg('Teste Paperless-ngx…');
                const res = await hermesApi.testPaperless(paperlessBaseUrl);
                setDirectTestMsg(
                  res.reachable
                    ? `Paperless OK (${res.latencyMs} ms · ${res.documentCount ?? 0} Dokumente)`
                    : `Paperless: ${res.error ?? 'nicht erreichbar'}`
                );
              }}
              className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium"
            >
              Paperless testen
            </button>
            <button
              type="button"
              onClick={async () => {
                setDirectTestMsg('Teste ImmoDock…');
                const res = await hermesApi.testImmodock(immodockBaseUrl);
                setDirectTestMsg(
                  res.reachable ? `ImmoDock OK (${res.latencyMs} ms)` : `ImmoDock: ${res.error ?? 'nicht erreichbar'}`
                );
              }}
              className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium"
            >
              ImmoDock testen
            </button>
            <button
              type="button"
              onClick={async () => {
                setDirectTestMsg('Teste Telegram Bot-API…');
                const res = await hermesApi.testTelegram();
                setDirectTestMsg(
                  res.reachable
                    ? `Telegram Bot @${res.botUsername ?? '?'} erreichbar (${res.latencyMs} ms)`
                    : `Telegram: ${res.error ?? 'nicht konfiguriert'}`
                );
              }}
              className="min-h-[34px] px-3 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] font-medium"
            >
              Telegram testen
            </button>
          </div>
          {directTestMsg && (
            <div className="sm:col-span-2 text-[11px] font-mono text-[#6E6E73] dark:text-[#98989D]">{directTestMsg}</div>
          )}
        </div>

        {/* Read-only Server-side Secrets Status */}
        {envStatus && (
          <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.08] space-y-2 text-xs">
            <div className="font-medium text-[#3A3A3C] dark:text-[#D1D1D6]">
              Serverseitige Geheimnisse (.env · schreibgeschützte Statusanzeige)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono text-[11px]">
              {[
                ['Datenbank', envStatus.databaseLabel, envStatus.isProductionDatabase],
                ['HERMES_CREDENTIALS_KEY (Mail AES)', envStatus.credentialsKeyConfigured ? 'gesetzt' : 'fehlt (Dev-Key aktiv)', envStatus.credentialsKeyConfigured],
                ['VIKUNJA_API_TOKEN', envStatus.vikunjaTokenConfigured ? 'gesetzt' : 'fehlt', envStatus.vikunjaTokenConfigured],
                ['PAPERLESS_API_TOKEN', envStatus.paperlessTokenConfigured ? 'gesetzt' : 'fehlt', envStatus.paperlessTokenConfigured],
                ['TELEGRAM_BOT_TOKEN', envStatus.telegramBotTokenConfigured ? 'gesetzt' : 'fehlt', envStatus.telegramBotTokenConfigured],
                ['IMMODOCK_API_TOKEN', envStatus.immodockTokenConfigured ? 'gesetzt' : 'optional / ungesetzt', envStatus.immodockTokenConfigured],
                ['GITHUB_TOKEN', envStatus.githubTokenConfigured ? 'gesetzt' : 'optional / ungesetzt', envStatus.githubTokenConfigured],
                ['OLLAMA_API_TOKEN', envStatus.ollamaTokenConfigured ? 'gesetzt' : 'optional / ungesetzt', envStatus.ollamaTokenConfigured],
              ].map(([name, val, ok]) => (
                <div
                  key={String(name)}
                  className="px-3 py-2 rounded-xl bg-[#F2F2F7]/75 dark:bg-[#2C2C2E]/75 flex flex-col gap-0.5"
                >
                  <span className="text-[#3A3A3C] dark:text-[#D1D1D6] break-all">{String(name)}</span>
                  <span className={ok ? 'text-[#248A3D] dark:text-[#30D158]' : 'text-[#8E8E93]'}>{String(val)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {isAdmin && (
          <div className="pt-2">
            <button
              type="button"
              onClick={() => void saveEndpoints()}
              className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white text-xs font-medium hover:opacity-90"
            >
              <Save className="w-3.5 h-3.5" />
              Endpunkte & Modelle speichern
            </button>
          </div>
        )}
      </section>

      {/* Sub-Section 1b: Standalone IMAP & SMTP Mail Accounts */}
      <MailAccountsSettingsSection isAdmin={isAdmin} onStatusMessage={setStatusMsg} />

      {/* Sub-Section 2: Local-First AI Mode & Security Switches */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-5`}>
        <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          Local-First KI-Architektur & Sicherheitsschalter
        </h2>

        <div className="space-y-2">
          <div className="text-xs font-medium text-[#6E6E73] dark:text-[#98989D]">KI-Betriebsmodus</div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {(
              [
                ['LOCAL_ONLY', 'LOCAL_ONLY', 'Ausschließlich lokal (Ollama). Kein Cloud-Fallback bei Ausfall.'],
                ['HYBRID', 'HYBRID', 'Lokal bevorzugt; Cloud nur für explizit freigegebene Aufträge.'],
                ['CLOUD', 'CLOUD', 'Optionaler Übergangsmodus ohne Pflichtbindung.'],
              ] as Array<[AiOperatingMode, string, string]>
            ).map(([mode, label, desc]) => (
              <button
                key={mode}
                type="button"
                disabled={!isAdmin}
                onClick={() => void onUpdateSettings({ aiOperatingMode: mode })}
                className={`p-3.5 rounded-2xl border text-left transition-all space-y-1 disabled:opacity-50 ${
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
              disabled={!isAdmin}
              checked={settings.aiWritesEnabled}
              onChange={() => void onUpdateSettings({ aiWritesEnabled: !settings.aiWritesEnabled })}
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
              disabled={!isAdmin}
              checked={settings.shadowModeEnabled}
              onChange={() => void onUpdateSettings({ shadowModeEnabled: !settings.shadowModeEnabled })}
              label="Shadow Mode umschalten"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                Risikoarme Updates automatisch anwenden (Opt-in)
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Nur aktiv, wenn Shadow Mode aus ist: validierte Status-Updates bestehender Vorgänge werden direkt über advanceCaseWorkflow verbucht.
              </div>
            </div>
            <AppleToggle
              disabled={!isAdmin}
              checked={settings.autoApplyLowRiskUpdates}
              onChange={() => void onUpdateSettings({ autoApplyLowRiskUpdates: !settings.autoApplyLowRiskUpdates })}
              label="Automatische risikoarme Updates umschalten"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                Lokaler Ollama-Server aktiv
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Bei Deaktivierung oder Ausfall werden E-Mails mit vollständigem Payload in PostgreSQL gepuffert.
              </div>
            </div>
            <AppleToggle
              disabled={!isAdmin}
              checked={settings.ollamaOnline}
              onChange={() => void onUpdateSettings({ ollamaOnline: !settings.ollamaOnline })}
              label="Ollama-Aktivierung umschalten"
            />
          </div>

          <div className="py-3.5 flex items-center justify-between gap-4">
            <div>
              <div className="text-[14px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                Vikunja-Synchronisation aktiv
              </div>
              <div className="text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                Bei Ausfall werden neue Aufgaben verlustfrei in der Outbox gepuffert und später durch den Worker synchronisiert.
              </div>
            </div>
            <AppleToggle
              disabled={!isAdmin}
              checked={settings.vikunjaOnline}
              onChange={() => void onUpdateSettings({ vikunjaOnline: !settings.vikunjaOnline })}
              label="Vikunja-Synchronisation umschalten"
            />
          </div>
        </div>
      </section>

      {/* Sub-Section 3: Admin RBAC Users & Service Tokens */}
      {isAdmin && (
        <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-5`}>
          <div>
            <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" />
              Benutzer & Service-Tokens (RBAC)
            </h2>
            <p className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
              Rollen: <span className="font-mono">admin</span>, <span className="font-mono">user</span>, <span className="font-mono">hermes_agent</span>, <span className="font-mono">n8n_service</span>, <span className="font-mono">readonly_integration</span>.
            </p>
          </div>

          {justCreatedToken && (
            <div className="p-3.5 rounded-xl bg-[#34C759]/10 border border-[#34C759]/30 space-y-1 text-xs">
              <div className="font-semibold text-[#248A3D] dark:text-[#30D158]">
                Neues Service-Token (wird nur einmal angezeigt – jetzt sicher kopieren):
              </div>
              <div className="font-mono break-all select-all text-[#1D1D1F] dark:text-[#F5F5F7]">{justCreatedToken}</div>
            </div>
          )}

          {/* Create Service Token */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs items-end">
            <div className="sm:col-span-5">
              <label htmlFor="tok-name" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Service-Token-Name (z. B. n8n-tower)
              </label>
              <input
                id="tok-name"
                type="text"
                value={newTokenName}
                onChange={(e) => setNewTokenName(e.target.value)}
                placeholder="hermes-mcp-client"
                className={INPUT_CLASS}
              />
            </div>
            <div className="sm:col-span-4">
              <label htmlFor="tok-role" className="block font-medium text-[#6E6E73] dark:text-[#98989D] mb-1">
                Rolle
              </label>
              <select
                id="tok-role"
                value={newTokenRole}
                onChange={(e) => setNewTokenRole(e.target.value as AuthRole)}
                className={INPUT_CLASS}
              >
                <option value="hermes_agent">hermes_agent</option>
                <option value="n8n_service">n8n_service</option>
                <option value="readonly_integration">readonly_integration</option>
                <option value="user">user</option>
                <option value="admin">admin</option>
              </select>
            </div>
            <div className="sm:col-span-3">
              <button
                type="button"
                disabled={!newTokenName.trim()}
                onClick={async () => {
                  try {
                    const created = await hermesApi.createServiceToken({
                      name: newTokenName.trim(),
                      role: newTokenRole,
                    });
                    setJustCreatedToken(created.token);
                    setNewTokenName('');
                    const refreshed = await hermesApi.listUsersAndTokens();
                    setUsers(refreshed.users);
                    setTokens(refreshed.tokens);
                  } catch (err) {
                    setStatusMsg(err instanceof Error ? err.message : 'Token-Erstellung fehlgeschlagen.');
                  }
                }}
                className="w-full min-h-[38px] px-3 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium disabled:opacity-50"
              >
                Token erstellen
              </button>
            </div>
          </div>

          {tokens.length > 0 && (
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08] text-xs border-t border-black/[0.06] dark:border-white/[0.08]">
              {tokens.map((t) => (
                <li key={t.id} className="py-2.5 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{t.name}</span>{' '}
                    <span className="font-mono text-[#6E6E73] dark:text-[#98989D]">
                      ({t.role} · {t.tokenPrefix}…)
                    </span>
                  </div>
                  {t.active ? (
                    <button
                      type="button"
                      onClick={async () => {
                        await hermesApi.revokeServiceToken(t.id);
                        const refreshed = await hermesApi.listUsersAndTokens();
                        setTokens(refreshed.tokens);
                      }}
                      className="inline-flex items-center gap-1 text-[#FF3B30] dark:text-[#FF453A] font-medium"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Widerrufen
                    </button>
                  ) : (
                    <span className="text-[#8E8E93]">Widerrufen</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {/* Create User */}
          <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.08] space-y-3">
            <div className="text-xs font-medium text-[#3A3A3C] dark:text-[#D1D1D6] inline-flex items-center gap-1.5">
              <UserPlus className="w-3.5 h-3.5" />
              Neuen Benutzer anlegen ({users.length} aktiv)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 text-xs items-end">
              <div className="sm:col-span-3">
                <input
                  type="text"
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  placeholder="Benutzername"
                  className={INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-3">
                <input
                  type="text"
                  value={newUserDisplay}
                  onChange={(e) => setNewUserDisplay(e.target.value)}
                  placeholder="Anzeigename"
                  className={INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-2">
                <select
                  value={newUserRole}
                  onChange={(e) => setNewUserRole(e.target.value as AuthRole)}
                  className={INPUT_CLASS}
                >
                  <option value="user">user</option>
                  <option value="admin">admin</option>
                  <option value="readonly_integration">readonly</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <input
                  type="password"
                  value={newUserPassword}
                  onChange={(e) => setNewUserPassword(e.target.value)}
                  placeholder="Passwort (8+)"
                  className={INPUT_CLASS}
                />
              </div>
              <div className="sm:col-span-2">
                <button
                  type="button"
                  disabled={!newUserName.trim() || newUserPassword.length < 8}
                  onClick={async () => {
                    try {
                      await hermesApi.createUser({
                        username: newUserName.trim(),
                        displayName: newUserDisplay.trim() || newUserName.trim(),
                        role: newUserRole,
                        password: newUserPassword,
                      });
                      setNewUserName('');
                      setNewUserDisplay('');
                      setNewUserPassword('');
                      const refreshed = await hermesApi.listUsersAndTokens();
                      setUsers(refreshed.users);
                      setStatusMsg('Benutzer erfolgreich angelegt.');
                    } catch (err) {
                      setStatusMsg(err instanceof Error ? err.message : 'Benutzeranlage fehlgeschlagen.');
                    }
                  }}
                  className="w-full min-h-[38px] px-3 rounded-xl bg-black/[0.06] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] font-medium disabled:opacity-50"
                >
                  Anlegen
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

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
                  disabled={!isAdmin}
                  checked={visible}
                  onChange={() => toggleHiddenModule(item.id)}
                  className="w-4 h-4 rounded accent-[#007AFF] dark:accent-[#0A84FF]"
                />
              </label>
            );
          })}
        </div>
      </section>

      {/* Backup, Restore & Production-Locked Demo Reset */}
      <section className={`${CARD_CLASS} p-4 sm:p-5 space-y-4`}>
        <h2 className="text-[15px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
          Datensicherung & Wiederherstellung
        </h2>
        <div className="flex flex-col sm:flex-row sm:items-center gap-2.5 text-xs">
          <button
            type="button"
            disabled={!isAdmin}
            onClick={async () => {
              try {
                await onDownloadBackup();
                setStatusMsg('JSON-Backup erfolgreich exportiert.');
              } catch (err) {
                setStatusMsg(err instanceof Error ? err.message : 'Backup fehlgeschlagen.');
              }
            }}
            className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium hover:opacity-90 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            Backup herunterladen (.json)
          </button>

          {dataMode === 'demo' && isAdmin && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await onResetDemo();
                  setStatusMsg('Demo-Datenbestand wurde auf den Ausgangszustand zurückgesetzt.');
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : 'Reset fehlgeschlagen.');
                }
              }}
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] font-medium hover:bg-black/[0.08] dark:hover:bg-white/[0.15]"
            >
              <RotateCcw className="w-4 h-4" />
              Demo-Daten zurücksetzen (nur Entwicklung)
            </button>
          )}
        </div>

        <div className="space-y-2.5 text-xs pt-3 border-t border-black/[0.06] dark:border-white/[0.08]">
          <label htmlFor="restore-json-input" className="block text-[#6E6E73] dark:text-[#98989D] font-medium">
            Backup-JSON transaktional wiederherstellen
          </label>
          <textarea
            id="restore-json-input"
            rows={3}
            disabled={!isAdmin}
            value={restoreText}
            onChange={(e) => setRestoreText(e.target.value)}
            placeholder="Exportiertes Hermes-Cockpit-Backup-JSON hier einfügen…"
            className="w-full px-3.5 py-2.5 font-mono text-[13px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7]"
          />
          <button
            type="button"
            disabled={!isAdmin || !restoreText.trim()}
            onClick={async () => {
              try {
                await onRestoreBackup(restoreText);
                setRestoreText('');
                setStatusMsg('Backup erfolgreich transaktional in PostgreSQL wiederhergestellt.');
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
