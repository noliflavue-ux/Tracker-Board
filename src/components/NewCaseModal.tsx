import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { CaseTypeId, Urgency } from '../engine/types';
import { WORKFLOW_DEFINITIONS } from '../engine/workflows';

interface NewCaseModalProps {
  open: boolean;
  defaultType?: CaseTypeId;
  onClose: () => void;
  onCreate: (payload: {
    caseTypeId: CaseTypeId;
    title: string;
    description: string;
    urgency: Urgency;
    nextStep?: string;
    waitingOnParty?: string;
    metadata?: Record<string, unknown>;
    deadlines?: Array<{
      title: string;
      dueAt: string;
      kind: 'general' | 'payment' | 'return_window' | 'delivery' | 'registration' | 'meter' | 'cancellation';
      completed: boolean;
      confirmedByHuman: boolean;
    }>;
  }) => Promise<void>;
}

export function NewCaseModal({ open, defaultType = 'general', onClose, onCreate }: NewCaseModalProps) {
  const [caseTypeId, setCaseTypeId] = useState<CaseTypeId>(defaultType);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [urgency, setUrgency] = useState<Urgency>('Normal');
  const [nextStep, setNextStep] = useState('');
  const [merchantOrParty, setMerchantOrParty] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [amountEuro, setAmountEuro] = useState('');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setCaseTypeId(defaultType);
    }
  }, [open, defaultType]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setError('Bitte gib einen aussagekräftigen Vorgangstitel ein.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const cents = amountEuro.trim() ? Math.round(Number(amountEuro.replace(',', '.')) * 100) : undefined;
      const metadata: Record<string, unknown> = {};
      if (caseTypeId === 'order' || caseTypeId === 'return') {
        if (merchantOrParty.trim()) metadata.merchant = merchantOrParty.trim();
        if (referenceNo.trim()) metadata.orderNumber = referenceNo.trim();
        if (cents !== undefined && !Number.isNaN(cents)) {
          if (caseTypeId === 'return') metadata.expectedRefundCents = cents;
          else metadata.totalCents = cents;
        }
      } else if (caseTypeId === 'invoice') {
        if (merchantOrParty.trim()) metadata.invoiceIssuer = merchantOrParty.trim();
        if (referenceNo.trim()) metadata.invoiceNumber = referenceNo.trim();
        if (cents !== undefined && !Number.isNaN(cents)) metadata.totalCents = cents;
      } else if (caseTypeId === 'family_school') {
        if (merchantOrParty.trim()) metadata.institution = merchantOrParty.trim();
      } else if (caseTypeId === 'real_estate') {
        if (referenceNo.trim()) metadata.propertyRef = referenceNo.trim();
      } else if (caseTypeId === 'contract') {
        if (merchantOrParty.trim()) metadata.contractProvider = merchantOrParty.trim();
      }

      const deadlines = deadlineDate
        ? [
            {
              title: 'Frist',
              dueAt: new Date(`${deadlineDate}T17:00:00.000Z`).toISOString(),
              kind: 'general' as const,
              completed: false,
              confirmedByHuman: true,
            },
          ]
        : [];

      await onCreate({
        caseTypeId,
        title: title.trim(),
        description: description.trim(),
        urgency,
        nextStep: nextStep.trim() || undefined,
        waitingOnParty: merchantOrParty.trim() || undefined,
        metadata,
        deadlines,
      });

      setTitle('');
      setDescription('');
      setNextStep('');
      setMerchantOrParty('');
      setReferenceNo('');
      setAmountEuro('');
      setDeadlineDate('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Vorgang konnte nicht angelegt werden.');
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'w-full h-11 sm:h-9 px-3.5 sm:px-3 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#3A3A3C] focus:ring-2 focus:ring-[#007AFF]/40';

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Neuen Vorgang anlegen"
    >
      <div
        className="fixed inset-0 bg-black/45 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div className="relative z-10 w-full sm:max-w-lg max-h-[92dvh] overflow-y-auto bg-white dark:bg-[#1C1C1E] border-t sm:border border-black/[0.08] dark:border-white/[0.12] rounded-t-[28px] sm:rounded-2xl shadow-2xl pb-safe">
        {/* iOS Sheet Grab Handle */}
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <div className="w-10 h-1 rounded-full bg-black/20 dark:bg-white/25" />
        </div>

        <div className="px-5 sm:px-6 py-3.5 sm:py-4 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between">
          <h2 className="text-[17px] font-display font-semibold tracking-[-0.02em] text-[#1D1D1F] dark:text-[#F5F5F7]">
            Neuen Vorgang anlegen
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Dialog schließen"
            className="w-9 h-9 rounded-full bg-black/[0.06] dark:bg-white/[0.1] text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#1D1D1F] dark:hover:text-white flex items-center justify-center active:scale-95 transition-transform"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-4 text-xs">
          {error && (
            <div className="p-3 rounded-xl bg-[#FF3B30]/[0.08] border border-[#FF3B30]/25 text-[#D70015] dark:text-[#FF6961]">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="nc-type" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Vorgangstyp (Modul A–I)
              </label>
              <select
                id="nc-type"
                value={caseTypeId}
                onChange={(e) => setCaseTypeId(e.target.value as CaseTypeId)}
                className={inputClass}
              >
                {Object.values(WORKFLOW_DEFINITIONS).map((wf) => (
                  <option key={wf.id} value={wf.id}>
                    {wf.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="nc-urgency" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Dringlichkeit
              </label>
              <select
                id="nc-urgency"
                value={urgency}
                onChange={(e) => setUrgency(e.target.value as Urgency)}
                className={inputClass}
              >
                <option value="Niedrig">Niedrig</option>
                <option value="Normal">Normal</option>
                <option value="Hoch">Hoch</option>
                <option value="Kritisch">Kritisch</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="nc-title" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              Titel *
            </label>
            <input
              id="nc-title"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="z. B. Heizungswartung 2027 Termin vereinbaren"
              className={inputClass}
            />
          </div>

          <div>
            <label htmlFor="nc-desc" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              Sachverhalt / Beschreibung
            </label>
            <textarea
              id="nc-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Kurze Zusammenfassung, betroffene Artikel oder Ausgangslage…"
              className="w-full px-3.5 sm:px-3 py-2.5 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#3A3A3C] focus:ring-2 focus:ring-[#007AFF]/40"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="nc-party" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Händler / Anbieter / Einrichtung
              </label>
              <input
                id="nc-party"
                type="text"
                value={merchantOrParty}
                onChange={(e) => setMerchantOrParty(e.target.value)}
                placeholder="z. B. Stadtwerke, Cyberport"
                className={inputClass}
              />
            </div>

            <div>
              <label htmlFor="nc-ref" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Referenznummer (Bestell-/Rechnungs-Nr.)
              </label>
              <input
                id="nc-ref"
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="z. B. B-2026-4410"
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="nc-amount" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Betrag in EUR (optional)
              </label>
              <input
                id="nc-amount"
                type="text"
                inputMode="decimal"
                value={amountEuro}
                onChange={(e) => setAmountEuro(e.target.value)}
                placeholder="z. B. 149,90"
                className={`${inputClass} font-mono tabular-nums`}
              />
            </div>

            <div>
              <label htmlFor="nc-deadline" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
                Frist (optional)
              </label>
              <input
                id="nc-deadline"
                type="date"
                value={deadlineDate}
                onChange={(e) => setDeadlineDate(e.target.value)}
                className={`${inputClass} font-mono`}
              />
            </div>
          </div>

          <div>
            <label htmlFor="nc-next" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              Nächster Schritt
            </label>
            <input
              id="nc-next"
              type="text"
              value={nextStep}
              onChange={(e) => setNextStep(e.target.value)}
              placeholder="Konkrete nächste Handlung"
              className={inputClass}
            />
          </div>

          <div className="grid grid-cols-2 sm:flex sm:items-center sm:justify-end gap-2.5 pt-3 border-t border-black/[0.06] dark:border-white/[0.08]">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] sm:min-h-[38px] px-4 py-2 text-[14px] sm:text-xs font-medium rounded-xl bg-black/[0.06] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] hover:bg-black/[0.09] dark:hover:bg-white/[0.15]"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-[44px] sm:min-h-[38px] px-5 py-2 text-[14px] sm:text-xs font-medium rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] disabled:opacity-50"
            >
              Vorgang erstellen
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
