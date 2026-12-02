import type { CaseRecord, CaseTypeId, WorkflowDefinition } from './types';

export const WORKFLOW_DEFINITIONS: Record<CaseTypeId, WorkflowDefinition> = {
  order: {
    id: 'order',
    version: '1.0.0',
    name: 'Bestellungen',
    shortName: 'Bestellung',
    description: 'Bestellungen, Teillieferungen, Sendungsverfolgung, Rechnungen und Reklamationen.',
    category: 'Einkauf & Logistik',
    requiredFields: ['merchant', 'orderNumber'],
    states: [
      { id: 'ordered', label: 'Bestellt', order: 1, defaultResponsibility: 'Dritte' },
      { id: 'confirmed', label: 'Bestätigt', order: 2, defaultResponsibility: 'Dritte' },
      { id: 'processing', label: 'In Bearbeitung', order: 3, defaultResponsibility: 'Dritte' },
      { id: 'partially_shipped', label: 'Teilversendet', order: 4, defaultResponsibility: 'Dritte' },
      { id: 'shipped', label: 'Versendet', order: 5, defaultResponsibility: 'Dritte' },
      { id: 'partially_delivered', label: 'Teilgeliefert', order: 6, defaultResponsibility: 'Dritte' },
      { id: 'delivered', label: 'Zugestellt', order: 7, defaultResponsibility: 'Mensch' },
      { id: 'completed', label: 'Abgeschlossen', order: 8, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      ordered: ['confirmed', 'processing', 'partially_shipped', 'shipped', 'completed'],
      confirmed: ['processing', 'partially_shipped', 'shipped', 'partially_delivered', 'delivered'],
      processing: ['partially_shipped', 'shipped', 'partially_delivered', 'delivered'],
      partially_shipped: ['shipped', 'partially_delivered', 'delivered'],
      shipped: ['partially_delivered', 'delivered'],
      partially_delivered: ['delivered'],
      delivered: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 5,
    escalationDays: 10,
    views: ['table', 'cards', 'kanban', 'timeline'],
  },
  return: {
    id: 'return',
    version: '1.0.0',
    name: 'Retouren',
    shortName: 'Retoure',
    description: 'Rücksendungen, Fristen, Rücksendeetiketten und bestätigte Geldeingänge.',
    category: 'Einkauf & Logistik',
    requiredFields: ['merchant', 'expectedRefundCents'],
    states: [
      { id: 'planned', label: 'Retoure geplant', order: 1, defaultResponsibility: 'Mensch' },
      { id: 'registered', label: 'Angemeldet', order: 2, defaultResponsibility: 'Dritte' },
      { id: 'label_received', label: 'Etikett erhalten', order: 3, defaultResponsibility: 'Mensch' },
      { id: 'sent_back', label: 'Zurückgesendet', order: 4, defaultResponsibility: 'Dritte' },
      { id: 'received_by_merchant', label: 'Beim Händler eingegangen', order: 5, defaultResponsibility: 'Dritte' },
      { id: 'refund_announced', label: 'Erstattung angekündigt', order: 6, defaultResponsibility: 'Dritte' },
      { id: 'refund_confirmed', label: 'Erstattung bestätigt', order: 7, defaultResponsibility: 'Mensch' },
      { id: 'completed', label: 'Abgeschlossen', order: 8, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      planned: ['registered', 'label_received'],
      registered: ['label_received', 'sent_back'],
      label_received: ['sent_back'],
      sent_back: ['received_by_merchant', 'refund_announced'],
      received_by_merchant: ['refund_announced', 'refund_confirmed'],
      refund_announced: ['refund_confirmed'],
      refund_confirmed: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 7,
    escalationDays: 14,
    views: ['table', 'cards', 'kanban', 'timeline'],
  },
  invoice: {
    id: 'invoice',
    version: '1.0.0',
    name: 'Rechnungen & Zahlungen',
    shortName: 'Rechnung',
    description: 'Rechnungseingang, sachliche Prüfung, Freigabe, Zahlung und Abschluss.',
    category: 'Finanzen',
    requiredFields: ['invoiceIssuer', 'totalCents'],
    states: [
      { id: 'received', label: 'Eingegangen', order: 1, defaultResponsibility: 'Hermes' },
      { id: 'in_review', label: 'In Prüfung', order: 2, defaultResponsibility: 'Mensch' },
      { id: 'approved', label: 'Freigegeben', order: 3, requiresApproval: true, defaultResponsibility: 'Mensch' },
      { id: 'paid', label: 'Bezahlt', order: 4, defaultResponsibility: 'Mensch' },
      { id: 'completed', label: 'Abgeschlossen', order: 5, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      received: ['in_review', 'approved'],
      in_review: ['approved', 'paid'],
      approved: ['paid'],
      paid: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 3,
    escalationDays: 7,
    views: ['table', 'cards', 'calendar', 'timeline'],
  },
  family_school: {
    id: 'family_school',
    version: '1.0.0',
    name: 'Familie & Schule',
    shortName: 'Familie & Schule',
    description: 'Schulmails, Elternbriefe, Ausflüge, Einverständniserklärungen und Termine.',
    category: 'Privat & Familie',
    requiredFields: ['familyMember', 'institution'],
    states: [
      { id: 'received', label: 'Eingegangen', order: 1, defaultResponsibility: 'Hermes' },
      { id: 'action_needed', label: 'Rückmeldung offen', order: 2, defaultResponsibility: 'Mensch' },
      { id: 'submitted', label: 'Rückgemeldet', order: 3, defaultResponsibility: 'Dritte' },
      { id: 'scheduled', label: 'Terminiert', order: 4, defaultResponsibility: 'Mensch' },
      { id: 'completed', label: 'Abgeschlossen', order: 5, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      received: ['action_needed', 'scheduled', 'completed'],
      action_needed: ['submitted', 'scheduled', 'completed'],
      submitted: ['scheduled', 'completed'],
      scheduled: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 3,
    escalationDays: 5,
    views: ['table', 'cards', 'calendar', 'timeline'],
  },
  home_energy: {
    id: 'home_energy',
    version: '1.0.0',
    name: 'Haus & Energie',
    shortName: 'Haus & Energie',
    description: 'Zählerstände, Wartungstermine, Handwerker, Energieverträge und Reparaturen.',
    category: 'Haus & Objekt',
    requiredFields: [],
    states: [
      { id: 'request_received', label: 'Aufforderung erhalten', order: 1, defaultResponsibility: 'Hermes' },
      { id: 'reading_required', label: 'Erfassung erforderlich', order: 2, defaultResponsibility: 'Mensch' },
      { id: 'recorded', label: 'Erfasst', order: 3, defaultResponsibility: 'Mensch' },
      { id: 'approved_for_submission', label: 'Übermittlung freigegeben', order: 4, requiresApproval: true, defaultResponsibility: 'Hermes' },
      { id: 'submitted', label: 'Übermittelt', order: 5, defaultResponsibility: 'Dritte' },
      { id: 'confirmed', label: 'Bestätigung erhalten', order: 6, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      request_received: ['reading_required', 'recorded'],
      reading_required: ['recorded'],
      recorded: ['approved_for_submission', 'submitted'],
      approved_for_submission: ['submitted'],
      submitted: ['confirmed'],
      confirmed: [],
    },
    defaultFollowUpDays: 5,
    escalationDays: 10,
    views: ['table', 'cards', 'calendar', 'timeline'],
  },
  real_estate: {
    id: 'real_estate',
    version: '1.0.0',
    name: 'Immobilien',
    shortName: 'Immobilien',
    description: 'Mieteranfragen, Reparaturen, Dienstleister und Fristen (ImmoDock-Referenz).',
    category: 'Haus & Objekt',
    requiredFields: ['propertyRef'],
    states: [
      { id: 'reported', label: 'Gemeldet', order: 1, defaultResponsibility: 'Hermes' },
      { id: 'triage', label: 'In Klärung', order: 2, defaultResponsibility: 'Mensch' },
      { id: 'contractor_assigned', label: 'Dienstleister beauftragt', order: 3, defaultResponsibility: 'Dritte' },
      { id: 'verified', label: 'Abgenommen', order: 4, defaultResponsibility: 'Mensch' },
      { id: 'completed', label: 'Abgeschlossen', order: 5, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      reported: ['triage', 'contractor_assigned'],
      triage: ['contractor_assigned', 'verified', 'completed'],
      contractor_assigned: ['verified', 'completed'],
      verified: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 4,
    escalationDays: 10,
    views: ['table', 'cards', 'kanban', 'timeline'],
  },
  contract: {
    id: 'contract',
    version: '1.0.0',
    name: 'Verträge & Versicherungen',
    shortName: 'Verträge',
    description: 'Laufzeiten, Kündigungsfristen, Beitragsanpassungen und Wiedervorlagen.',
    category: 'Verträge & Recht',
    requiredFields: ['contractProvider'],
    states: [
      { id: 'active_monitor', label: 'Überwacht', order: 1, defaultResponsibility: 'Hermes' },
      { id: 'review_due', label: 'Prüfung fällig', order: 2, defaultResponsibility: 'Mensch' },
      { id: 'decision_made', label: 'Entscheidung getroffen', order: 3, defaultResponsibility: 'Mensch' },
      { id: 'waiting_confirmation', label: 'Warte auf Bestätigung', order: 4, defaultResponsibility: 'Dritte' },
      { id: 'completed', label: 'Abgeschlossen', order: 5, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      active_monitor: ['review_due'],
      review_due: ['decision_made', 'completed'],
      decision_made: ['waiting_confirmation', 'completed'],
      waiting_confirmation: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 14,
    escalationDays: 30,
    views: ['table', 'cards', 'calendar', 'timeline'],
  },
  it_tech: {
    id: 'it_tech',
    version: '1.0.0',
    name: 'IT & Technik',
    shortName: 'IT & Technik',
    description: 'Server, Tower-Infrastruktur, Supporttickets, Garantiefälle und Hardware.',
    category: 'Technik',
    requiredFields: [],
    states: [
      { id: 'open', label: 'Offen', order: 1, defaultResponsibility: 'Mensch' },
      { id: 'analyzing', label: 'Analyse', order: 2, defaultResponsibility: 'Hermes' },
      { id: 'waiting_vendor', label: 'Warte auf Support', order: 3, defaultResponsibility: 'Dritte' },
      { id: 'resolved', label: 'Behoben', order: 4, defaultResponsibility: 'Mensch' },
      { id: 'completed', label: 'Abgeschlossen', order: 5, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      open: ['analyzing', 'waiting_vendor', 'resolved'],
      analyzing: ['waiting_vendor', 'resolved'],
      waiting_vendor: ['analyzing', 'resolved'],
      resolved: ['completed'],
      completed: [],
    },
    defaultFollowUpDays: 3,
    escalationDays: 7,
    views: ['table', 'cards', 'kanban', 'timeline'],
  },
  general: {
    id: 'general',
    version: '1.0.0',
    name: 'Allgemeine Vorgänge',
    shortName: 'Allgemein',
    description: 'Frei definierbare Sachverhalte ohne spezialisiertes Fachmodul.',
    category: 'Sonstiges',
    requiredFields: [],
    states: [
      { id: 'new', label: 'Neu', order: 1, defaultResponsibility: 'Mensch' },
      { id: 'in_progress', label: 'In Bearbeitung', order: 2, defaultResponsibility: 'Mensch' },
      { id: 'waiting', label: 'Warte auf Rückmeldung', order: 3, defaultResponsibility: 'Dritte' },
      { id: 'completed', label: 'Abgeschlossen', order: 4, isTerminal: true, defaultResponsibility: 'Mensch' },
    ],
    allowedTransitions: {
      new: ['in_progress', 'waiting', 'completed'],
      in_progress: ['waiting', 'completed'],
      waiting: ['in_progress', 'completed'],
      completed: [],
    },
    defaultFollowUpDays: 5,
    escalationDays: 14,
    views: ['table', 'cards', 'kanban', 'timeline'],
  },
};

export interface TransitionCheckResult {
  allowed: boolean;
  isLateRegression?: boolean;
  reason?: string;
}

export function getWorkflowStateOrder(caseTypeId: CaseTypeId, stateId: string): number {
  const def = WORKFLOW_DEFINITIONS[caseTypeId];
  const state = def.states.find((s) => s.id === stateId);
  return state ? state.order : -1;
}

export function getWorkflowStateLabel(caseTypeId: CaseTypeId, stateId: string): string {
  const def = WORKFLOW_DEFINITIONS[caseTypeId];
  return def.states.find((s) => s.id === stateId)?.label ?? stateId;
}

/**
 * Validates workflow transition, prevents unintended late-event regressions,
 * and enforces domain completion gates (missing order items, unconfirmed refunds).
 */
export function validateWorkflowTransition(
  caseRecord: CaseRecord,
  targetState: string,
  options?: { eventOccurredAt?: string; isExplicitCorrection?: boolean }
): TransitionCheckResult {
  const def = WORKFLOW_DEFINITIONS[caseRecord.caseTypeId];
  if (!def) {
    return { allowed: false, reason: `Unbekannter Vorgangstyp: ${caseRecord.caseTypeId}` };
  }

  const targetDef = def.states.find((s) => s.id === targetState);
  if (!targetDef) {
    return { allowed: false, reason: `Ungültiger Zielstatus „${targetState}“ für ${def.name}.` };
  }

  if (caseRecord.workflowState === targetState) {
    return { allowed: true };
  }

  const currentOrder = getWorkflowStateOrder(caseRecord.caseTypeId, caseRecord.workflowState);
  const targetOrder = targetDef.order;

  // Guard against late-arriving older messages causing backwards status regression
  if (!options?.isExplicitCorrection && targetOrder < currentOrder) {
    return {
      allowed: false,
      isLateRegression: true,
      reason: `Statusrückschritt von „${getWorkflowStateLabel(caseRecord.caseTypeId, caseRecord.workflowState)}“ auf „${targetDef.label}“ blockiert (verspätete Meldung).`,
    };
  }

  if (!options?.isExplicitCorrection) {
    const allowedNext = def.allowedTransitions[caseRecord.workflowState] ?? [];
    if (!allowedNext.includes(targetState)) {
      return {
        allowed: false,
        reason: `Übergang von „${getWorkflowStateLabel(caseRecord.caseTypeId, caseRecord.workflowState)}“ nach „${targetDef.label}“ ist laut Workflow v${def.version} nicht erlaubt.`,
      };
    }
  }

  // Domain completion gates
  if (targetDef.isTerminal) {
    if (caseRecord.caseTypeId === 'order') {
      const missingItems = caseRecord.items.filter(
        (item) => item.deliveredQuantity + item.returnedQuantity < item.quantity
      );
      if (missingItems.length > 0) {
        return {
          allowed: false,
          reason: `Abschluss blockiert: ${missingItems.length} Artikel sind noch nicht vollständig zugestellt (${missingItems.map((i) => i.name).join(', ')}).`,
        };
      }
      if (caseRecord.metadata.hasOpenComplaint) {
        return {
          allowed: false,
          reason: 'Abschluss blockiert: Für diese Bestellung besteht noch eine offene Reklamation.',
        };
      }
    }

    if (caseRecord.caseTypeId === 'return') {
      const expected = caseRecord.metadata.expectedRefundCents ?? 0;
      const confirmed = caseRecord.metadata.confirmedRefundCents ?? 0;
      if (caseRecord.workflowState !== 'refund_confirmed' && expected > 0 && confirmed <= 0) {
        return {
          allowed: false,
          reason: 'Abschluss blockiert: Eine angekündigte Erstattung ersetzt keinen bestätigten Geldeingang.',
        };
      }
    }
  }

  return { allowed: true };
}

export function formatEuroCents(cents?: number | null): string {
  if (cents === undefined || cents === null) return '—';
  const euros = cents / 100;
  return new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency: 'EUR',
  }).format(euros);
}

export function formatBerlinDate(iso?: string | null, includeTime = false): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    ...(includeTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  }).format(date);
}
