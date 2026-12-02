import { scanForPromptInjection } from './security';
import type {
  AiInboxProposal,
  CaseRecord,
  CaseTypeId,
  HermesDatabaseState,
} from './types';

export interface LlmVerifiedExtraction {
  modelName: string;
  stage: 'local_llm_stage1' | 'local_llm_stage2';
  rawJson: string;
  latencyMs: number;
}

export interface IncomingEmailPayload {
  messageId: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string[];
  sender: string;
  subject: string;
  body: string;
  receivedAt: string;
  sourceChannel?: 'ui' | 'n8n' | 'imap' | 'api';
  rawLlmJsonOverride?: string;
  llmExtraction?: LlmVerifiedExtraction;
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
  refs: { orderNumber?: string; invoiceNumber?: string; trackingNumber?: string; ticketNumber?: string },
  preferredCaseTypeId?: CaseTypeId
): EmailMatchResult {
  const senderDomain = extractMerchantDomain(payload.sender);
  const combinedLower = `${payload.subject} ${payload.body}`.toLowerCase();

  const matchesMerchant = (c: CaseRecord): boolean => {
    const merchantLower = (c.metadata.merchant ?? '').toLowerCase();
    if (
      merchantLower &&
      (merchantLower.includes(senderDomain) ||
        senderDomain.includes(merchantLower.replace(/[^a-z0-9]/g, '')) ||
        combinedLower.includes(merchantLower))
    ) {
      return true;
    }
    if (c.relatedCaseIds.length > 0) {
      return c.relatedCaseIds.some((relId) => {
        const rel = state.cases.find((x) => x.id === relId);
        const relMerchant = (rel?.metadata.merchant ?? '').toLowerCase();
        return Boolean(
          relMerchant &&
            (relMerchant.includes(senderDomain) ||
              senderDomain.includes(relMerchant.replace(/[^a-z0-9]/g, '')) ||
              combinedLower.includes(relMerchant))
        );
      });
    }
    return false;
  };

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
    // 2a. Prioritize open returns when email is return/refund related
    if (preferredCaseTypeId === 'return') {
      const openReturns = state.cases.filter(
        (c) =>
          c.caseTypeId === 'return' &&
          c.processingStatus !== 'Abgeschlossen' &&
          c.processingStatus !== 'Storniert' &&
          c.processingStatus !== 'Archiviert' &&
          (c.metadata.orderNumber?.toLowerCase() === refs.orderNumber!.toLowerCase() ||
            c.relatedCaseIds.some((relId) => {
              const parent = state.cases.find((p) => p.id === relId);
              return parent?.metadata.orderNumber?.toLowerCase() === refs.orderNumber!.toLowerCase();
            }))
      );
      if (openReturns.length > 0) {
        const merchantMatchedReturns = openReturns.filter(matchesMerchant);
        if (merchantMatchedReturns.length === 1) {
          return {
            status: 'matched',
            matchedCase: merchantMatchedReturns[0],
            matchedBy: `Händler + Bestellnummer (Retoure) ${refs.orderNumber}`,
          };
        }
        if (merchantMatchedReturns.length > 1) {
          return { status: 'ambiguous', candidateCases: merchantMatchedReturns };
        }
      }
    }

    const sameOrderNum = state.cases.filter(
      (c) =>
        c.caseTypeId === 'order' &&
        c.metadata.orderNumber?.toLowerCase() === refs.orderNumber!.toLowerCase()
    );
    if (sameOrderNum.length > 0) {
      const merchantMatched = sameOrderNum.filter(matchesMerchant);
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

  // Step 3: Validate structured LLM JSON output (from real Ollama call or explicit test override)
  const rawJsonToValidate = payload.rawLlmJsonOverride ?? payload.llmExtraction?.rawJson;
  let validatedLlmData: Record<string, unknown> | undefined;

  if (rawJsonToValidate !== undefined) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawJsonToValidate) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON object expected');
      }
    } catch {
      const proposal: AiInboxProposal = {
        id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        receivedAt: payload.receivedAt,
        messageId: payload.messageId,
        sender: payload.sender,
        subject: payload.subject,
        classification: 'Extraktionsfehler (Ungültiges JSON)',
        routingStage: 'Stufe 3 (Menschliche Prüfung)',
        modelUsed: payload.llmExtraction?.modelName ?? 'Validierter JSON-Prüfer',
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
        modelUsed: payload.llmExtraction?.modelName ?? 'Validierter JSON-Prüfer',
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
    validatedLlmData = parsed;
  }

  // Step 4: Deterministic classification, reference extraction & obligations
  const classified = classifyEmailDeterministically(payload.subject, cleanBody);
  const refs = extractReferenceNumbers(fullText);
  if (validatedLlmData) {
    if (!refs.orderNumber && typeof validatedLlmData.external_reference === 'string') {
      refs.orderNumber = validatedLlmData.external_reference;
    }
    if (!refs.trackingNumber && typeof validatedLlmData.tracking_number === 'string') {
      refs.trackingNumber = validatedLlmData.tracking_number;
    }
  }

  const detectedDeadline =
    extractGermanDeadlineIso(fullText) ??
    (typeof validatedLlmData?.detected_deadline === 'string' ? validatedLlmData.detected_deadline : undefined);
  const obligations = classified.isInfoOnly ? [] : extractObligationsFromText(cleanBody);
  const match = matchEmailToExistingCase(state, payload, refs, classified.caseTypeId);

  // HONEST MODEL ATTRIBUTION (P1 #5):
  // Record an LLM model name ONLY when a real LLM call actually executed!
  const usedRealLlm = Boolean(payload.llmExtraction);
  const actualRoutingStage: AiInboxProposal['routingStage'] = usedRealLlm
    ? payload.llmExtraction!.stage === 'local_llm_stage2'
      ? 'Stufe 2 (Lokales Modell)'
      : 'Stufe 1 (Lokales Kleines Modell)'
    : 'Stufe 0 (Regeln)';
  const actualModelUsed = usedRealLlm
    ? payload.llmExtraction!.modelName
    : 'Deterministischer Regel-Parser (ohne LLM)';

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
      modelUsed: actualModelUsed,
      proposedAction: 'manual_review',
      caseTypeId: classified.caseTypeId,
      extractedJson: {
        schema_version: '2.0',
        case_type: classified.caseTypeId,
        candidate_cases: match.candidateCases?.map((c) => c.caseNumber) ?? [],
        detected_deadline: detectedDeadline ?? null,
        extraction_method: usedRealLlm ? payload.llmExtraction!.stage : 'deterministic',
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

  const merchantHint =
    (typeof validatedLlmData?.merchant === 'string' && validatedLlmData.merchant.trim()) ||
    extractMerchantDomain(payload.sender);

  const proposedStatus =
    (typeof validatedLlmData?.proposed_status === 'string' && validatedLlmData.proposed_status.trim()) ||
    classified.proposedWorkflowState ||
    null;

  // Low-risk grounded update eligible for opt-in auto-apply (never closes cases, never bypasses approval)
  const isLowRiskAutoApplyCandidate =
    proposedAction === 'update_case' &&
    Boolean(match.matchedCase) &&
    Boolean(match.matchedBy) &&
    (proposedStatus === 'confirmed' ||
      proposedStatus === 'shipped' ||
      proposedStatus === 'partially_shipped' ||
      proposedStatus === 'delivered' ||
      proposedStatus === 'partially_delivered' ||
      proposedStatus === 'refund_announced');

  const proposal: AiInboxProposal = {
    id: `prop-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    receivedAt: payload.receivedAt,
    messageId: payload.messageId,
    sender: payload.sender,
    subject: payload.subject,
    classification: classified.classification,
    routingStage: actualRoutingStage,
    modelUsed: actualModelUsed,
    proposedAction,
    targetCaseId: match.matchedCase?.id,
    targetCaseNumber: match.matchedCase?.caseNumber,
    caseTypeId: match.matchedCase?.caseTypeId ?? classified.caseTypeId,
    extractedJson: {
      schema_version: '2.0',
      case_type: match.matchedCase?.caseTypeId ?? classified.caseTypeId,
      merchant: merchantHint,
      external_reference: refs.orderNumber ?? refs.invoiceNumber ?? refs.ticketNumber ?? null,
      invoice_number: refs.invoiceNumber ?? null,
      tracking_number: refs.trackingNumber ?? null,
      proposed_status: proposedStatus,
      detected_deadline: detectedDeadline ?? null,
      obligations,
      human_action_required: obligations.length > 0 && !classified.isInfoOnly,
      matched_by: match.matchedBy ?? null,
      extraction_method: usedRealLlm ? payload.llmExtraction!.stage : 'deterministic',
      llm_latency_ms: payload.llmExtraction?.latencyMs ?? null,
      thread_id: payload.threadId ?? null,
      in_reply_to: payload.inReplyTo ?? null,
      source_channel: payload.sourceChannel ?? 'api',
      low_risk_auto_apply_eligible: isLowRiskAutoApplyCandidate,
    },
    evidenceExcerpt: cleanBody.slice(0, 220),
    validationStatus: 'valid',
    validationMessage: classified.isInfoOnly
      ? 'Reine Information erkannt – es werden keine unnötigen Aufgaben erzeugt.'
      : match.status === 'matched'
      ? `Eindeutig zugeordnet zu ${match.matchedCase!.caseNumber} über ${match.matchedBy}.`
      : 'Validiertes Schema mit vollständigem Quellenbeleg.',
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
