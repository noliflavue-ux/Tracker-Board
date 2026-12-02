import { scanForPromptInjection } from './security';
import type {
  AiInboxProposal,
  CaseRecord,
  CaseTypeId,
  HermesDatabaseState,
} from './types';

export interface IncomingEmailPayload {
  messageId: string;
  sender: string;
  subject: string;
  body: string;
  receivedAt: string;
  rawLlmJsonOverride?: string;
}

export interface EmailMatchResult {
  status: 'matched' | 'none' | 'ambiguous';
  matchedCase?: CaseRecord;
  candidateCases?: CaseRecord[];
  matchedBy?: string;
}

export interface EmailPipelineOutcome {
  deduplicated: boolean;
  proposal?: AiInboxProposal;
  reason: string;
  extractedObligations: string[];
  shouldCreateTasks: boolean;
}

export function normalizeText(input: string): string {
  return input
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractMerchantDomain(sender: string): string {
  const match = sender.match(/@([a-z0-9.-]+)/i);
  if (!match) return sender.toLowerCase();
  const parts = match[1].toLowerCase().split('.');
  return parts.length >= 2 ? parts[parts.length - 2] : parts[0];
}

export function extractReferenceNumbers(text: string): {
  orderNumber?: string;
  invoiceNumber?: string;
  trackingNumber?: string;
  ticketNumber?: string;
} {
  const orderMatch = text.match(
    /(?:Bestellnummer|Bestell-Nr\.?|Bestellung|Order(?:\s*ID|#)?)[\s:#-]*([A-Z0-9-]*\d[A-Z0-9-]{2,23})/i
  );
  const invoiceMatch = text.match(/(?:Rechnungsnummer|Rechnung(?:\s*Nr\.?)?|Invoice[\s#-]*)[\s:#-]*([A-Z0-9-]{4,24})/i);
  const trackingMatch = text.match(/(?:Sendungsnummer|Tracking(?:\s*Nr\.?)?|Paketnummer)[\s:#-]*([A-Z0-9]{8,30})/i);
  const ticketMatch = text.match(/(?:Ticket(?:nummer|-Nr\.?)?|Vorgang)[\s:#-]*([A-Z0-9-]{4,20})/i);

  return {
    orderNumber: orderMatch?.[1],
    invoiceNumber: invoiceMatch?.[1],
    trackingNumber: trackingMatch?.[1],
    ticketNumber: ticketMatch?.[1],
  };
}

export function extractGermanDeadlineIso(text: string): string | undefined {
  // Matches DD.MM.YYYY
  const match = text.match(/\b(0?[1-9]|[12]\d|3[01])\.(0?[1-9]|1[0-2])\.(20\d{2})\b/);
  if (!match) return undefined;
  const day = match[1].padStart(2, '0');
  const month = match[2].padStart(2, '0');
  const year = match[3];
  return `${year}-${month}-${day}T17:00:00.000Z`;
}

export function classifyEmailDeterministically(subject: string, body: string): {
  classification: string;
  caseTypeId: CaseTypeId;
  proposedWorkflowState?: string;
  isInfoOnly: boolean;
} {
  const combined = `${subject} ${body}`.toLowerCase();

  if (/(newsletter|abmelden|werbung|rabattcode|black week)/.test(combined)) {
    return { classification: 'Werbung / Newsletter', caseTypeId: 'general', isInfoOnly: true };
  }

  if (/(schule|grundschule|gymnasium|elternbrief|klassenfahrt|förderverein)/.test(combined)) {
    const hasObligation = /(einverständnis|anmelden|bis zum|mitbringen|überweisen|rückmeldung|unterschreiben)/.test(
      combined
    );
    return {
      classification: hasObligation ? 'Schulmail (Handlungsbedarf)' : 'Schulmail (Reine Information)',
      caseTypeId: 'family_school',
      proposedWorkflowState: hasObligation ? 'action_needed' : 'received',
      isInfoOnly: !hasObligation,
    };
  }

  if (/(rückerstattung|erstattung|gutschrift)/.test(combined)) {
    const confirmed = /(erfolgt|gutgeschrieben|auf ihrem konto eingegangen|bestätigt)/.test(combined);
    return {
      classification: confirmed ? 'Zahlungsbestätigung (Erstattung)' : 'Erstattungsankündigung',
      caseTypeId: 'return',
      proposedWorkflowState: confirmed ? 'refund_confirmed' : 'refund_announced',
      isInfoOnly: false,
    };
  }

  if (/(retoure|rücksendung|rücksendeetikett)/.test(combined)) {
    return {
      classification: 'Retoureninformation',
      caseTypeId: 'return',
      proposedWorkflowState: combined.includes('etikett') ? 'label_received' : 'registered',
      isInfoOnly: false,
    };
  }

  if (/(zugestellt|geliefert|empfangen)/.test(combined) && /(paket|sendung|bestellung|lieferung)/.test(combined)) {
    return {
      classification: 'Lieferbestätigung',
      caseTypeId: 'order',
      proposedWorkflowState: combined.includes('teil') ? 'partially_delivered' : 'delivered',
      isInfoOnly: false,
    };
  }

  if (/(versendet|verschickt|auf dem weg|unterwegs|sendungsverfolgung|dhl|dpd|hermes paket)/.test(combined)) {
    return {
      classification: 'Versandbestätigung',
      caseTypeId: 'order',
      proposedWorkflowState: combined.includes('teil') ? 'partially_shipped' : 'shipped',
      isInfoOnly: false,
    };
  }

  if (/(bestellbestätigung|vielen dank für ihre bestellung|bestellnummer)/.test(combined)) {
    return {
      classification: 'Bestellbestätigung',
      caseTypeId: 'order',
      proposedWorkflowState: 'confirmed',
      isInfoOnly: false,
    };
  }

  if (/(mahnung|zahlungsfrist|rechnung|rechnungsnummer)/.test(combined)) {
    return {
      classification: combined.includes('mahnung') ? 'Mahnung' : 'Rechnung',
      caseTypeId: 'invoice',
      proposedWorkflowState: 'in_review',
      isInfoOnly: false,
    };
  }

  if (/(zählerstand|stromzähler|wasserzähler|heizungswartung|stadtwerke)/.test(combined)) {
    return {
      classification: 'Frist / Zählerstand',
      caseTypeId: 'home_energy',
      proposedWorkflowState: 'reading_required',
      isInfoOnly: false,
    };
  }

  return {
    classification: 'Reine Information',
    caseTypeId: 'general',
    isInfoOnly: !/(frist|bitte|erforderlich|antwort|termin)/.test(combined),
  };
}

/**
 * Matches an email strictly against existing cases.
 * Critically: Order numbers are scoped by merchant so two different merchants
 * sharing the same order number (e.g. #10042) NEVER collide or auto-merge.
 */
export function matchEmailToExistingCase(
  state: HermesDatabaseState,
  payload: IncomingEmailPayload,
  refs: { orderNumber?: string; invoiceNumber?: string; trackingNumber?: string; ticketNumber?: string }
): EmailMatchResult {
  const senderDomain = extractMerchantDomain(payload.sender);
  const combinedLower = `${payload.subject} ${payload.body}`.toLowerCase();

  // 1. Exact tracking number match (globally unique per carrier shipment)
  if (refs.trackingNumber) {
    const byTracking = state.cases.filter((c) =>
      c.metadata.trackingNumbers?.some((t) => t.toLowerCase() === refs.trackingNumber!.toLowerCase())
    );
    if (byTracking.length === 1) {
      return { status: 'matched', matchedCase: byTracking[0], matchedBy: `Sendungsnummer ${refs.trackingNumber}` };
    }
  }

  // 2. Order number match STRICTLY scoped by merchant identity
  if (refs.orderNumber) {
    const sameOrderNum = state.cases.filter(
      (c) =>
        c.caseTypeId === 'order' &&
        c.metadata.orderNumber?.toLowerCase() === refs.orderNumber!.toLowerCase()
    );
    if (sameOrderNum.length > 0) {
      const merchantMatched = sameOrderNum.filter((c) => {
        const merchantLower = (c.metadata.merchant ?? '').toLowerCase();
        if (!merchantLower) return false;
        return (
          merchantLower.includes(senderDomain) ||
          senderDomain.includes(merchantLower.replace(/[^a-z0-9]/g, '')) ||
          combinedLower.includes(merchantLower)
        );
      });
      if (merchantMatched.length === 1) {
        return {
          status: 'matched',
          matchedCase: merchantMatched[0],
          matchedBy: `Händler + Bestellnummer ${refs.orderNumber}`,
        };
      }
      if (merchantMatched.length > 1) {
        return { status: 'ambiguous', candidateCases: merchantMatched };
      }
      // Order number exists, but merchant does NOT match -> keep strictly separate!
      return { status: 'none' };
    }
  }

  // 3. Invoice number match scoped by issuer
  if (refs.invoiceNumber) {
    const byInvoice = state.cases.filter(
      (c) =>
        c.caseTypeId === 'invoice' &&
        c.metadata.invoiceNumber?.toLowerCase() === refs.invoiceNumber!.toLowerCase()
    );
    if (byInvoice.length === 1) {
      return { status: 'matched', matchedCase: byInvoice[0], matchedBy: `Rechnungsnummer ${refs.invoiceNumber}` };
    }
  }

  // 4. Ambiguous subject/merchant heuristic: if multiple open cases belong to same merchant without explicit order number
  const openSameMerchant = state.cases.filter((c) => {
    if (c.processingStatus === 'Abgeschlossen' || c.processingStatus === 'Archiviert') return false;
    const merchant = (c.metadata.merchant ?? c.metadata.institution ?? c.metadata.invoiceIssuer ?? '').toLowerCase();
    return merchant.length >= 3 && (merchant.includes(senderDomain) || combinedLower.includes(merchant));
  });

  if (openSameMerchant.length > 1) {
    return {
      status: 'ambiguous',
      candidateCases: openSameMerchant,
    };
  }

  return { status: 'none' };
}

export function extractObligationsFromText(body: string): string[] {
  const clean = normalizeText(body);
  const obligations: string[] = [];
  const clauses = clean.split(/(?:[.;!\n]|(?:\s+und\s+bitte\s+))/i).map((s) => s.trim());

  for (const clause of clauses) {
    if (
      clause.length >= 12 &&
      /(bitte|einverständnis|anmelden|überweisen|mitbringen|rückmeldung|zählerstand|unterschreiben|zahlen|bestätigen)/i.test(
        clause
      )
    ) {
      obligations.push(clause);
    }
  }
  return obligations;
}

export function runEmailPipeline(
  state: HermesDatabaseState,
  payload: IncomingEmailPayload
): EmailPipelineOutcome {
  // Step 1: Message-ID deduplication
  if (state.processedMessageIds.includes(payload.messageId)) {
    return {
      deduplicated: true,
      reason: `Dublettenprüfung: Nachricht ${payload.messageId} wurde bereits verarbeitet.`,
      extractedObligations: [],
      shouldCreateTasks: false,
    };
  }

  const cleanBody = normalizeText(payload.body);
  const fullText = `${payload.subject} ${cleanBody}`;

  // Step 2: Prompt injection defense (Untrusted input quarantine)
  const injection = scanForPromptInjection(fullText);
  if (injection.detected) {
    const proposal: AiInboxProposal = {
      id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      receivedAt: payload.receivedAt,
      messageId: payload.messageId,
      sender: payload.sender,
      subject: payload.subject,
      classification: 'Sicherheitswarnung (Prompt Injection)',
      routingStage: 'Stufe 0 (Regeln)',
      modelUsed: 'Hermes Prompt-Firewall',
      proposedAction: 'quarantine_injection',
      caseTypeId: 'general',
      extractedJson: {
        blocked: true,
        matched_rule: injection.matchedPattern,
      },
      evidenceExcerpt: cleanBody.slice(0, 180),
      validationStatus: 'prompt_injection_blocked',
      validationMessage:
        'Manipulative Systemanweisung in eingehender E-Mail erkannt. Automatische Werkzeugausführung blockiert und in Quarantäne verschoben.',
      status: 'quarantined',
      isShadowMode: state.settings.shadowModeEnabled,
    };
    return {
      deduplicated: false,
      proposal,
      reason: 'Prompt Injection blockiert und in Quarantäne gestellt.',
      extractedObligations: [],
      shouldCreateTasks: false,
    };
  }

  // Step 3: Validate optional structured LLM JSON output (tests invalid JSON & ungrounded hallucination)
  if (payload.rawLlmJsonOverride !== undefined) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(payload.rawLlmJsonOverride) as Record<string, unknown>;
    } catch {
      const proposal: AiInboxProposal = {
        id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        receivedAt: payload.receivedAt,
        messageId: payload.messageId,
        sender: payload.sender,
        subject: payload.subject,
        classification: 'Extraktionsfehler (Ungültiges JSON)',
        routingStage: 'Stufe 3 (Menschliche Prüfung)',
        modelUsed: state.settings.preferredStage1Model,
        proposedAction: 'manual_review',
        caseTypeId: 'general',
        extractedJson: { raw_error: 'JSON.parse fehlgeschlagen' },
        evidenceExcerpt: cleanBody.slice(0, 180),
        validationStatus: 'invalid_json',
        validationMessage:
          'KI-Ausgabe entspricht nicht dem JSON-Schema. Ergebnis wurde nicht übernommen und in den KI-Eingang geleitet.',
        status: 'pending',
        isShadowMode: true,
      };
      return {
        deduplicated: false,
        proposal,
        reason: 'Ungültiges KI-JSON in KI-Eingang geroutet.',
        extractedObligations: [],
        shouldCreateTasks: false,
      };
    }

    // Grounding check: every extracted external_reference must exist verbatim in source text!
    const extRef = typeof parsed.external_reference === 'string' ? parsed.external_reference : undefined;
    if (extRef && !fullText.toLowerCase().includes(extRef.toLowerCase())) {
      const proposal: AiInboxProposal = {
        id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        receivedAt: payload.receivedAt,
        messageId: payload.messageId,
        sender: payload.sender,
        subject: payload.subject,
        classification: 'Unbelegte Extraktion (Halluzinationsschutz)',
        routingStage: 'Stufe 3 (Menschliche Prüfung)',
        modelUsed: state.settings.preferredStage1Model,
        proposedAction: 'manual_review',
        caseTypeId: (parsed.case_type as CaseTypeId) || 'order',
        extractedJson: parsed,
        evidenceExcerpt: cleanBody.slice(0, 180),
        validationStatus: 'ungrounded_value',
        validationMessage: `Extrahierte Referenz „${extRef}“ ist im Originaltext nicht belegt. Übernahme verweigert.`,
        status: 'pending',
        isShadowMode: true,
      };
      return {
        deduplicated: false,
        proposal,
        reason: `Unbelegte Bestellnummer „${extRef}“ blockiert.`,
        extractedObligations: [],
        shouldCreateTasks: false,
      };
    }
  }

  // Step 4: Deterministic classification, reference extraction & obligations
  const classified = classifyEmailDeterministically(payload.subject, cleanBody);
  const refs = extractReferenceNumbers(fullText);
  const detectedDeadline = extractGermanDeadlineIso(fullText);
  const obligations = classified.isInfoOnly ? [] : extractObligationsFromText(cleanBody);
  const match = matchEmailToExistingCase(state, payload, refs);

  // Ambiguous matching must NEVER auto-merge
  if (match.status === 'ambiguous') {
    const proposal: AiInboxProposal = {
      id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      receivedAt: payload.receivedAt,
      messageId: payload.messageId,
      sender: payload.sender,
      subject: payload.subject,
      classification: classified.classification,
      routingStage: 'Stufe 3 (Menschliche Prüfung)',
      modelUsed: state.settings.preferredStage2Model,
      proposedAction: 'manual_review',
      caseTypeId: classified.caseTypeId,
      extractedJson: {
        schema_version: '1.0',
        case_type: classified.caseTypeId,
        candidate_cases: match.candidateCases?.map((c) => c.caseNumber) ?? [],
        detected_deadline: detectedDeadline ?? null,
      },
      evidenceExcerpt: cleanBody.slice(0, 180),
      validationStatus: 'ambiguous_match',
      validationMessage: `Zuordnung nicht eindeutig (${match.candidateCases?.map((c) => c.caseNumber).join(', ')}). Keine automatische Zusammenführung.`,
      status: 'pending',
      isShadowMode: true,
    };
    return {
      deduplicated: false,
      proposal,
      reason: 'Uneindeutige Zuordnung an KI-Eingang übergeben.',
      extractedObligations: obligations,
      shouldCreateTasks: false,
    };
  }

  const proposedAction: AiInboxProposal['proposedAction'] =
    match.status === 'matched'
      ? 'update_case'
      : classified.isInfoOnly
      ? 'info_only'
      : 'create_case';

  const merchantHint = extractMerchantDomain(payload.sender);
  const proposal: AiInboxProposal = {
    id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    receivedAt: payload.receivedAt,
    messageId: payload.messageId,
    sender: payload.sender,
    subject: payload.subject,
    classification: classified.classification,
    routingStage: classified.isInfoOnly ? 'Stufe 0 (Regeln)' : 'Stufe 1 (Lokales Kleines Modell)',
    modelUsed: classified.isInfoOnly ? 'Deterministischer Vorfilter' : state.settings.preferredStage1Model,
    proposedAction,
    targetCaseId: match.matchedCase?.id,
    targetCaseNumber: match.matchedCase?.caseNumber,
    caseTypeId: match.matchedCase?.caseTypeId ?? classified.caseTypeId,
    extractedJson: {
      schema_version: '1.0',
      case_type: match.matchedCase?.caseTypeId ?? classified.caseTypeId,
      merchant: merchantHint,
      external_reference: refs.orderNumber ?? refs.invoiceNumber ?? refs.ticketNumber ?? null,
      tracking_number: refs.trackingNumber ?? null,
      proposed_status: classified.proposedWorkflowState ?? null,
      detected_deadline: detectedDeadline ?? null,
      obligations,
      human_action_required: obligations.length > 0 && !classified.isInfoOnly,
      matched_by: match.matchedBy ?? null,
    },
    evidenceExcerpt: cleanBody.slice(0, 220),
    validationStatus: 'valid',
    validationMessage: classified.isInfoOnly
      ? 'Reine Information erkannt – es werden keine unnötigen Aufgaben erzeugt.'
      : match.status === 'matched'
      ? `Eindeutig zugeordnet zu ${match.matchedCase!.caseNumber} über ${match.matchedBy}.`
      : 'Validiertes JSON-Schema mit vollständigem Quellenbeleg.',
    status: 'pending',
    isShadowMode: state.settings.shadowModeEnabled,
  };

  return {
    deduplicated: false,
    proposal,
    reason: proposal.validationMessage,
    extractedObligations: obligations,
    shouldCreateTasks: !classified.isInfoOnly && obligations.length > 0,
  };
}
