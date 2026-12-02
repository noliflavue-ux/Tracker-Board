import { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  History,
  MessageSquarePlus,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { CaseRecord } from '../engine/types';
import {
  WORKFLOW_DEFINITIONS,
  formatBerlinDate,
  formatEuroCents,
  getWorkflowStateLabel,
} from '../engine/workflows';

interface CaseDetailDrawerProps {
  caseRecord: CaseRecord | null;
  onClose: () => void;
  onTransition: (
    caseId: string,
    targetState: string,
    expectedVersion: number,
    options?: { note?: string; isExplicitCorrection?: boolean }
  ) => Promise<void>;
  onAddComment: (caseId: string, text: string) => Promise<void>;
  onConfirmRefund: (caseId: string, cents: number, note?: string) => Promise<void>;
  onSyncVikunja: (
    caseId: string,
    payload: { title?: string; actionRequired?: string; toggleCompletedExternalId?: string }
  ) => Promise<void>;
}

export function CaseDetailDrawer({
  caseRecord,
  onClose,
  onTransition,
  onAddComment,
  onConfirmRefund,
  onSyncVikunja,
}: CaseDetailDrawerProps) {
  const [commentText, setCommentText] = useState('');
  const [refundEuroInput, setRefundEuroInput] = useState('');
  const [vikunjaTitle, setVikunjaTitle] = useState('');
  const [showCorrection, setShowCorrection] = useState(false);
  const [correctionTarget, setCorrectionTarget] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!caseRecord) return null;

  const wf = WORKFLOW_DEFINITIONS[caseRecord.caseTypeId];
  const allowedNextStates = wf.allowedTransitions[caseRecord.workflowState] ?? [];
  const currentOrder = wf.states.find((s) => s.id === caseRecord.workflowState)?.order ?? 0;

  const handleAction = async (fn: () => Promise<void>) => {
    setErrorMsg(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Aktion fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end lg:items-stretch lg:justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={`Vorgang ${caseRecord.caseNumber}`}
    >
      <div
        className="fixed inset-0 bg-black/45 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full lg:max-w-2xl max-h-[92dvh] lg:max-h-full lg:h-full bg-white dark:bg-[#1C1C1E] rounded-t-[28px] lg:rounded-none lg:rounded-l-2xl overflow-y-auto border-t lg:border-t-0 lg:border-l border-black/[0.08] dark:border-white/[0.12] flex flex-col shadow-2xl pb-safe">
        {/* iOS Sheet Grab Handle (Mobile Only) */}
        <div className="lg:hidden sticky top-0 z-20 flex justify-center pt-2.5 pb-1 bg-white/95 dark:bg-[#1C1C1E]/95 backdrop-blur-xl shrink-0">
          <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/25" />
        </div>

        {/* Drawer Header */}
        <div className="sticky top-0 lg:top-0 z-10 bg-white/92 dark:bg-[#1C1C1E]/92 backdrop-blur-xl border-b border-black/[0.06] dark:border-white/[0.08] px-5 sm:px-6 py-3.5 sm:py-4 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#6E6E73] dark:text-[#98989D]">
              <span className="font-mono tabular-nums font-semibold text-[#007AFF] dark:text-[#409CFF]">
                {caseRecord.caseNumber}
              </span>
              <span aria-hidden="true">·</span>
              <span>{wf.name}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">v{caseRecord.version}</span>
              {caseRecord.isTestData && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>Testdatensatz</span>
                </>
              )}
            </div>
            <h2 className="mt-1 text-[18px] sm:text-lg font-display font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-snug">
              {caseRecord.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Vorgangsdetail schließen"
            className="w-9 h-9 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#1D1D1F] dark:hover:text-white flex items-center justify-center shrink-0 active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-6 flex-1">
          {errorMsg && (
            <div className="p-3.5 rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/[0.08] text-xs text-[#D70015] dark:text-[#FF6961] flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#FF3B30] dark:text-[#FF453A]" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Core Status Metadata Row (Grouped Apple Surface) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5 p-4 rounded-2xl bg-[#F2F2F7]/85 dark:bg-[#2C2C2E]/75 text-xs">
            <div>
              <div className="text-[#6E6E73] dark:text-[#98989D]">Bearbeitungsstatus</div>
              <div className="mt-1 font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {caseRecord.processingStatus}
                {caseRecord.isOverdue && (
                  <span className="text-[#FF3B30] dark:text-[#FF453A]"> · Überfällig</span>
                )}
              </div>
            </div>
            <div>
              <div className="text-[#6E6E73] dark:text-[#98989D]">Prozessphase</div>
              <div className="mt-1 font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {getWorkflowStateLabel(caseRecord.caseTypeId, caseRecord.workflowState)}
              </div>
            </div>
            <div>
              <div className="text-[#6E6E73] dark:text-[#98989D]">Verantwortlich</div>
              <div className="mt-1 font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                {caseRecord.responsibility}
                {caseRecord.waitingOnParty ? ` (${caseRecord.waitingOnParty})` : ''}
              </div>
            </div>
            <div>
              <div className="text-[#6E6E73] dark:text-[#98989D]">Dringlichkeit</div>
              <div className="mt-1 font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{caseRecord.urgency}</div>
            </div>
          </div>

          {/* Description & Next Step */}
          <div className="space-y-3 text-sm">
            <p className="text-[#3A3A3C] dark:text-[#D1D1D6] leading-relaxed">{caseRecord.description}</p>
            <div className="p-3.5 rounded-2xl bg-[#007AFF]/[0.07] dark:bg-[#0A84FF]/[0.14] border border-[#007AFF]/15 dark:border-[#0A84FF]/25 text-xs">
              <span className="font-semibold text-[#007AFF] dark:text-[#409CFF]">Nächster Schritt: </span>
              <span className="text-[#1D1D1F] dark:text-[#F5F5F7]">{caseRecord.nextStep}</span>
            </div>
          </div>

          {/* Workflow Visualization & Transitions */}
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                Prozessphase (Workflow v{caseRecord.workflowVersion})
              </h3>
              <button
                type="button"
                onClick={() => setShowCorrection((v) => !v)}
                className="text-xs font-medium text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80"
              >
                {showCorrection ? 'Abbrechen' : 'Status korrigieren'}
              </button>
            </div>

            <ol className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {wf.states.map((st) => {
                const isCurrent = st.id === caseRecord.workflowState;
                const isDone = st.order < currentOrder;
                return (
                  <li
                    key={st.id}
                    className={`px-3 py-2 rounded-xl border text-xs flex items-center gap-1.5 ${
                      isCurrent
                        ? 'border-[#007AFF] dark:border-[#0A84FF] bg-[#007AFF]/[0.1] dark:bg-[#0A84FF]/[0.2] text-[#007AFF] dark:text-[#409CFF] font-semibold'
                        : isDone
                        ? 'border-[#34C759]/30 dark:border-[#30D158]/30 bg-[#34C759]/[0.08] dark:bg-[#30D158]/[0.12] text-[#248A3D] dark:text-[#30D158]'
                        : 'border-black/[0.07] dark:border-white/[0.08] text-[#6E6E73] dark:text-[#98989D]'
                    }`}
                  >
                    {isDone && <Check className="w-3.5 h-3.5 shrink-0" />}
                    <span className="truncate">{st.label}</span>
                  </li>
                );
              })}
            </ol>

            {/* Allowed Transitions */}
            {allowedNextStates.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <span className="text-xs text-[#6E6E73] dark:text-[#98989D] w-full sm:w-auto">
                  Erlaubter Übergang:
                </span>
                {allowedNextStates.map((nextId) => (
                  <button
                    key={nextId}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      handleAction(() => onTransition(caseRecord.id, nextId, caseRecord.version))
                    }
                    className="min-h-[42px] sm:min-h-[34px] px-3.5 py-2 sm:py-1.5 text-[13px] sm:text-xs font-medium rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] transition-all disabled:opacity-50"
                  >
                    → {getWorkflowStateLabel(caseRecord.caseTypeId, nextId)}
                  </button>
                ))}
              </div>
            )}

            {/* Explicit Audited Correction */}
            {showCorrection && (
              <div className="p-4 rounded-2xl border border-[#FF9500]/30 bg-[#FF9500]/[0.08] space-y-3 text-xs">
                <div className="font-medium text-[#B25000] dark:text-[#FF9F0A] flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  Nachvollziehbare Statuskorrektur (wird protokolliert)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <select
                    aria-label="Zielstatus für Korrektur"
                    value={correctionTarget}
                    onChange={(e) => setCorrectionTarget(e.target.value)}
                    className="h-11 sm:h-9 px-3 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#2C2C2E] text-[15px] sm:text-xs text-[#1D1D1F] dark:text-[#F5F5F7]"
                  >
                    <option value="">Zielstatus wählen…</option>
                    {wf.states.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    placeholder="Begründung der Korrektur"
                    className="h-11 sm:h-9 px-3 rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#2C2C2E] text-[15px] sm:text-xs text-[#1D1D1F] dark:text-[#F5F5F7]"
                  />
                </div>
                <button
                  type="button"
                  disabled={!correctionTarget || busy}
                  onClick={() =>
                    handleAction(async () => {
                      await onTransition(caseRecord.id, correctionTarget, caseRecord.version, {
                        isExplicitCorrection: true,
                        note: correctionReason || 'Manuelle Korrektur im Cockpit',
                      });
                      setShowCorrection(false);
                      setCorrectionTarget('');
                      setCorrectionReason('');
                    })
                  }
                  className="min-h-[42px] sm:min-h-[36px] px-4 py-2 rounded-xl bg-[#FF9500] dark:bg-[#FF9F0A] text-white font-medium hover:opacity-90 disabled:opacity-50"
                >
                  Korrektur protokollieren & anwenden
                </button>
              </div>
            )}
          </section>

          {/* Return Refund Confirmation Panel */}
          {caseRecord.caseTypeId === 'return' && (
            <section className="p-4 rounded-2xl bg-[#F2F2F7]/85 dark:bg-[#2C2C2E]/75 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <h3 className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">Erstattungsprüfung (Retoure)</h3>
                <span className="font-mono tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                  Erwartet: {formatEuroCents(caseRecord.metadata.expectedRefundCents)} · Bestätigt:{' '}
                  {formatEuroCents(caseRecord.metadata.confirmedRefundCents ?? 0)}
                </span>
              </div>
              <p className="text-xs text-[#6E6E73] dark:text-[#98989D] leading-relaxed">
                Eine angekündigte Erstattung schließt die Retoure nicht ab. Bestätige hier den tatsächlichen Geldeingang
                (auch Teilerstattungen werden automatisch erkannt).
              </p>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <label htmlFor="refund-amount-input" className="sr-only">
                  Bestätigter Erstattungsbetrag in Euro
                </label>
                <input
                  id="refund-amount-input"
                  type="number"
                  step="0.01"
                  min="0"
                  placeholder={
                    caseRecord.metadata.expectedRefundCents
                      ? (caseRecord.metadata.expectedRefundCents / 100).toFixed(2)
                      : '0.00'
                  }
                  value={refundEuroInput}
                  onChange={(e) => setRefundEuroInput(e.target.value)}
                  className="h-11 sm:h-9 sm:w-40 px-3 text-[15px] sm:text-xs font-mono tabular-nums rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-white dark:bg-[#1C1C1E] text-[#1D1D1F] dark:text-[#F5F5F7]"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const fallback = (caseRecord.metadata.expectedRefundCents ?? 0) / 100;
                    const parsed = refundEuroInput.trim() ? Number(refundEuroInput) : fallback;
                    if (Number.isNaN(parsed) || parsed < 0) return;
                    handleAction(async () => {
                      await onConfirmRefund(caseRecord.id, Math.round(parsed * 100));
                      setRefundEuroInput('');
                    });
                  }}
                  className="min-h-[44px] sm:min-h-[36px] px-4 py-2 text-[14px] sm:text-xs font-medium rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] transition-all"
                >
                  Geldeingang bestätigen
                </button>
              </div>
            </section>
          )}

          {/* Order Items & Tracking */}
          {caseRecord.items.length > 0 && (
            <section className="space-y-2.5">
              <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                Artikel & Teillieferungen
              </h3>
              <div className="border border-black/[0.06] dark:border-white/[0.09] rounded-2xl overflow-hidden">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F2F2F7]/85 dark:bg-[#2C2C2E] text-[#6E6E73] dark:text-[#98989D]">
                    <tr>
                      <th className="py-2.5 px-3.5">Artikel</th>
                      <th className="py-2.5 px-3.5 text-right">Geliefert</th>
                      <th className="py-2.5 px-3.5 text-right">Preis</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                    {caseRecord.items.map((item) => (
                      <tr key={item.id}>
                        <td className="py-2.5 px-3.5">
                          <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{item.name}</div>
                          {item.shipmentRef && (
                            <div className="font-mono text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                              Sendung: {item.shipmentRef}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                          {item.deliveredQuantity}/{item.quantity}
                        </td>
                        <td className="py-2.5 px-3.5 text-right font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                          {formatEuroCents(item.unitPriceCents)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Vikunja Tasks */}
          <section className="space-y-2.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
              <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                Verknüpfte Vikunja-Aufgaben
              </h3>
              <span className="text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                Führendes System: Vikunja
              </span>
            </div>

            {caseRecord.taskLinks.length > 0 && (
              <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl overflow-hidden">
                {caseRecord.taskLinks.map((task) => (
                  <li key={task.id} className="px-4 py-3 flex items-center justify-between gap-3 text-xs">
                    <label className="flex items-start gap-3 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={task.completed}
                        onChange={() =>
                          handleAction(() =>
                            onSyncVikunja(caseRecord.id, { toggleCompletedExternalId: task.externalTaskId })
                          )
                        }
                        className="mt-0.5 w-4 h-4 rounded accent-[#007AFF] dark:accent-[#0A84FF]"
                      />
                      <span className="min-w-0">
                        <span
                          className={`block text-[13px] font-medium ${
                            task.completed
                              ? 'line-through text-[#8E8E93]'
                              : 'text-[#1D1D1F] dark:text-[#F5F5F7]'
                          }`}
                        >
                          {task.title}
                        </span>
                        <span className="block text-[11px] text-[#6E6E73] dark:text-[#98989D] font-mono">
                          {task.externalTaskId} · {task.projectTitle} ·{' '}
                          {task.syncStatus === 'pending_retry' ? 'Outbox (Wiederholung)' : 'Synchronisiert'}
                        </span>
                      </span>
                    </label>
                    {task.completed && <CheckCircle2 className="w-4 h-4 text-[#34C759] dark:text-[#30D158] shrink-0" />}
                  </li>
                ))}
              </ul>
            )}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <label htmlFor="vikunja-task-input" className="sr-only">
                Neue Vikunja-Aufgabe anlegen
              </label>
              <input
                id="vikunja-task-input"
                type="text"
                value={vikunjaTitle}
                onChange={(e) => setVikunjaTitle(e.target.value)}
                placeholder="Aufgabe an Vikunja senden…"
                className="flex-1 h-11 sm:h-9 px-3 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/60 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7]"
              />
              <button
                type="button"
                disabled={!vikunjaTitle.trim() || busy}
                onClick={() =>
                  handleAction(async () => {
                    await onSyncVikunja(caseRecord.id, {
                      title: vikunjaTitle.trim(),
                      actionRequired: caseRecord.nextStep,
                    });
                    setVikunjaTitle('');
                  })
                }
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-3.5 text-[13px] sm:text-xs font-medium rounded-xl bg-black/[0.06] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-black/[0.09] dark:hover:bg-white/[0.16] disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                An Vikunja senden
              </button>
            </div>
          </section>

          {/* Paperless Documents & Source Evidence */}
          {(caseRecord.documentLinks.length > 0 || caseRecord.sources.length > 0) && (
            <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Paperless-ngx Dokumente
                </h3>
                {caseRecord.documentLinks.length === 0 ? (
                  <div className="text-xs text-[#8E8E93]">Keine Dokumente verknüpft.</div>
                ) : (
                  <ul className="space-y-2">
                    {caseRecord.documentLinks.map((doc) => (
                      <li
                        key={doc.id}
                        className="p-3.5 rounded-2xl bg-[#F2F2F7]/75 dark:bg-[#2C2C2E]/75 text-xs space-y-1"
                      >
                        <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7] flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 truncate">
                            <FileText className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#409CFF] shrink-0" />
                            <span className="truncate">{doc.title}</span>
                          </span>
                          <ExternalLink className="w-3.5 h-3.5 text-[#8E8E93] shrink-0" />
                        </div>
                        <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D] font-mono">
                          #{doc.documentId} · {doc.archiveSerialNumber ?? doc.documentType}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="space-y-2">
                <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Quellenbelege (Nachweis)
                </h3>
                {caseRecord.sources.length === 0 ? (
                  <div className="text-xs text-[#8E8E93]">Keine automatischen Extraktionen.</div>
                ) : (
                  <ul className="space-y-2">
                    {caseRecord.sources.map((src) => (
                      <li
                        key={src.id}
                        className="p-3.5 rounded-2xl bg-[#F2F2F7]/75 dark:bg-[#2C2C2E]/75 text-xs space-y-1"
                      >
                        <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D] font-mono">
                          {src.extractedField}:{' '}
                          <strong className="text-[#1D1D1F] dark:text-[#F5F5F7]">{src.extractedValue}</strong>
                        </div>
                        <p className="text-[#3A3A3C] dark:text-[#D1D1D6] italic leading-snug">
                          „{src.excerpt}“
                        </p>
                        <div className="text-[11px] text-[#8E8E93]">
                          {src.modelName ?? src.extractionMethod} · {formatBerlinDate(src.receivedAt)}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}

          {/* Chronological Timeline & Comment Composer */}
          <section className="space-y-3 pt-4 border-t border-black/[0.06] dark:border-white/[0.08]">
            <h3 className="text-[13px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] inline-flex items-center gap-1.5">
              <History className="w-4 h-4 text-[#8E8E93]" />
              Chronologische Historie ({caseRecord.events.length})
            </h3>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!commentText.trim()) return;
                handleAction(async () => {
                  await onAddComment(caseRecord.id, commentText.trim());
                  setCommentText('');
                });
              }}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
            >
              <label htmlFor="case-comment-input" className="sr-only">
                Notiz oder Ereignis zur Historie hinzufügen
              </label>
              <input
                id="case-comment-input"
                type="text"
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Kommentar oder Rückmeldung protokollieren…"
                className="flex-1 h-11 sm:h-9 px-3 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/60 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7]"
              />
              <button
                type="submit"
                disabled={!commentText.trim() || busy}
                className="inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-4 text-[13px] sm:text-xs font-medium rounded-xl bg-[#1D1D1F] dark:bg-[#F5F5F7] text-white dark:text-[#1D1D1F] hover:opacity-90 disabled:opacity-50 whitespace-nowrap"
              >
                <MessageSquarePlus className="w-3.5 h-3.5" />
                Speichern
              </button>
            </form>

            <ol className="space-y-3.5 pl-3 border-l border-black/[0.1] dark:border-white/[0.12] ml-1.5 pt-1">
              {caseRecord.events.map((ev) => (
                <li key={ev.id} className="relative pl-4 text-xs space-y-0.5">
                  <span
                    aria-hidden="true"
                    className={`absolute -left-[5px] top-1.5 w-2 h-2 rounded-full ${
                      ev.type === 'late_event_ignored' || ev.type === 'security.blocked'
                        ? 'bg-[#FF3B30] dark:bg-[#FF453A]'
                        : ev.type === 'correction.applied'
                        ? 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                        : 'bg-[#007AFF] dark:bg-[#0A84FF]'
                    }`}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{ev.title}</span>
                    <span className="font-mono text-[11px] tabular-nums text-[#8E8E93]">
                      {ev.actor} · {formatBerlinDate(ev.timestamp, true)}
                    </span>
                  </div>
                  <p className="text-[#6E6E73] dark:text-[#AEAEB2] leading-relaxed">{ev.detail}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}
