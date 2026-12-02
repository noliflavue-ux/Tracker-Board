import { runEmailPipeline, type IncomingEmailPayload } from './emailPipeline';
import { evaluateGoal, evaluateProjectProgress } from './projectsGoals';
import { authorizeAction, computeParameterHash, resolveAiProvider } from './security';
import type {
  ApprovalRequest,
  AuditLogEntry,
  CaseDeadline,
  CaseEvent,
  CaseItem,
  CaseRecord,
  CaseTypeId,
  HermesDatabaseState,
  PaperlessDocLink,
  PermissionTier,
  ProcessingStatus,
  Responsibility,
  SourceEvidence,
  Urgency,
  VikunjaTaskLink,
} from './types';
import {
  WORKFLOW_DEFINITIONS,
  formatBerlinDate,
  formatEuroCents,
  getWorkflowStateLabel,
  validateWorkflowTransition,
} from './workflows';

export interface EngineResult<T = unknown> {
  ok: boolean;
  state: HermesDatabaseState;
  data?: T;
  error?: string;
}

function cloneState(state: HermesDatabaseState): HermesDatabaseState {
  return JSON.parse(JSON.stringify(state)) as HermesDatabaseState;
}

function appendAudit(
  state: HermesDatabaseState,
  entry: Omit<AuditLogEntry, 'id' | 'timestamp'>
): void {
  state.auditLog.unshift({
    ...entry,
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
  });
  if (state.auditLog.length > 200) {
    state.auditLog = state.auditLog.slice(0, 200);
  }
}

export function formatCaseNumber(seq: number, year = 2026): string {
  return `H-${year}-${String(seq).padStart(4, '0')}`;
}

export function recomputeOverdueFlags(state: HermesDatabaseState, nowIso = new Date().toISOString()): HermesDatabaseState {
  const next = cloneState(state);
  const now = new Date(nowIso).getTime();

  for (const c of next.cases) {
    if (c.processingStatus === 'Abgeschlossen' || c.processingStatus === 'Storniert' || c.processingStatus === 'Archiviert') {
      c.isOverdue = false;
      continue;
    }
    const hasExpiredDeadline = c.deadlines.some((d) => !d.completed && new Date(d.dueAt).getTime() < now);
    const hasExpiredDelivery =
      c.caseTypeId === 'order' &&
      c.workflowState !== 'delivered' &&
      c.workflowState !== 'completed' &&
      Boolean(c.metadata.expectedDeliveryAt && new Date(c.metadata.expectedDeliveryAt).getTime() < now);

    c.isOverdue = hasExpiredDeadline || hasExpiredDelivery;
  }
  return next;
}

export interface CreateCaseInput {
  caseTypeId: CaseTypeId;
  title: string;
  description: string;
  urgency?: Urgency;
  responsibility?: Responsibility;
  processingStatus?: ProcessingStatus;
  nextStep?: string;
  waitingOnParty?: string;
  metadata?: CaseRecord['metadata'];
  items?: Array<Omit<CaseItem, 'id'> & { id?: string }>;
  deadlines?: Array<Omit<CaseDeadline, 'id'>>;
  relatedCaseIds?: string[];
  actor?: 'Mensch' | 'Hermes' | 'MCP';
}

export function createCase(state: HermesDatabaseState, input: CreateCaseInput): EngineResult<CaseRecord> {
  const actor = input.actor ?? 'Mensch';
  const auth = authorizeAction({ actor, actionType: 'case.create', settings: state.settings });
  if (!auth.allowed) {
    const nextBlocked = cloneState(state);
    appendAudit(nextBlocked, {
      actor,
      action: 'case.create',
      targetType: 'security',
      targetId: 'system',
      summary: auth.reason,
      tier: auth.tier,
      outcome: 'blocked',
    });
    return { ok: false, state: nextBlocked, error: auth.reason };
  }

  const def = WORKFLOW_DEFINITIONS[input.caseTypeId];
  if (!def) {
    return { ok: false, state, error: `Unbekannter Vorgangstyp: ${input.caseTypeId}` };
  }

  const next = cloneState(state);
  const now = new Date().toISOString();
  const caseNumber = formatCaseNumber(next.nextCaseSequence);
  next.nextCaseSequence += 1;

  const initialState = def.states[0];
  const resp = input.responsibility ?? initialState.defaultResponsibility ?? 'Mensch';
  const procStatus: ProcessingStatus =
    input.processingStatus ??
    (resp === 'Dritte'
      ? 'Warte auf Dritte'
      : resp === 'Hermes'
      ? 'Aktion durch Hermes erforderlich'
      : 'Aktion durch mich erforderlich');

  const id = `case-${caseNumber.toLowerCase()}`;
  const deadlines: CaseDeadline[] = (input.deadlines ?? []).map((d, idx) => ({
    ...d,
    id: `dl-${id}-${idx + 1}`,
  }));
  const items: CaseItem[] = (input.items ?? []).map((it, idx) => ({
    ...it,
    id: it.id || `item-${id}-${idx + 1}`,
  }));

  const followUpDate = new Date(Date.now() + def.defaultFollowUpDays * 86400_000).toISOString();

  const linkedCandidates = new Set<string>(
    (input.relatedCaseIds ?? []).filter((rid): rid is string => typeof rid === 'string' && rid.trim().length > 0)
  );
  if (input.metadata?.linkedOrderCaseId) {
    linkedCandidates.add(input.metadata.linkedOrderCaseId);
  }
  const resolvedRelatedIds = Array.from(linkedCandidates)
    .map((rid) => next.cases.find((existing) => existing.id === rid || existing.caseNumber === rid)?.id)
    .filter((rid): rid is string => Boolean(rid));

  const newCase: CaseRecord = {
    id,
    caseNumber,
    caseTypeId: input.caseTypeId,
    workflowVersion: def.version,
    title: input.title.trim(),
    description: input.description.trim(),
    processingStatus: procStatus,
    workflowState: initialState.id,
    responsibility: resp,
    urgency: input.urgency ?? 'Normal',
    isOverdue: deadlines.some((d) => !d.completed && new Date(d.dueAt).getTime() < Date.now()),
    nextStep: input.nextStep?.trim() || `Nächster Schritt für ${def.shortName} prüfen`,
    waitingSince: procStatus === 'Warte auf Dritte' ? now : undefined,
    waitingOnParty: input.waitingOnParty ?? input.metadata?.merchant ?? input.metadata?.institution,
    nextFollowUpAt: followUpDate,
    metadata: input.metadata ?? {},
    items,
    deadlines,
    events: [
      {
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        caseId: id,
        type: 'case.created',
        timestamp: now,
        eventOccurredAt: now,
        actor: actor === 'MCP' ? 'Hermes' : actor,
        title: `Vorgang ${caseNumber} angelegt`,
        detail: `${def.name} im Status „${initialState.label}“ erstellt.`,
      },
    ],
    sources: [
      {
        id: `src-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        sourceId: `manual-${id}`,
        sourceType: 'manual',
        receivedAt: now,
        excerpt: input.description.trim() || input.title.trim(),
        extractedField: 'title',
        extractedValue: input.title.trim(),
        extractionMethod: actor === 'Mensch' ? 'manual' : 'deterministic',
        validated: true,
      },
    ],
    taskLinks: [],
    documentLinks: [],
    relatedCaseIds: resolvedRelatedIds,
    version: 1,
    createdAt: now,
    updatedAt: now,
    isTestData: false,
  };

  for (const relId of resolvedRelatedIds) {
    const parent = next.cases.find((existing) => existing.id === relId);
    if (parent && !parent.relatedCaseIds.includes(newCase.id)) {
      parent.relatedCaseIds = [...parent.relatedCaseIds, newCase.id];
      parent.updatedAt = now;
    }
  }

  next.cases.unshift(newCase);
  appendAudit(next, {
    actor,
    action: 'case.create',
    targetType: 'case',
    targetId: newCase.caseNumber,
    summary: `Vorgang „${newCase.title}“ (${newCase.caseNumber}) erstellt.`,
    tier: 1,
    outcome: 'allowed',
  });

  return { ok: true, state: next, data: newCase };
}

export function advanceCaseWorkflow(
  state: HermesDatabaseState,
  params: {
    caseId: string;
    targetState: string;
    actor: 'Mensch' | 'Hermes' | 'MCP';
    expectedVersion?: number;
    eventOccurredAt?: string;
    idempotencyKey?: string;
    note?: string;
    isExplicitCorrection?: boolean;
  }
): EngineResult<CaseRecord> {
  const next = cloneState(state);
  const targetCase = next.cases.find((c) => c.id === params.caseId || c.caseNumber === params.caseId);
  if (!targetCase) {
    return { ok: false, state, error: `Vorgang ${params.caseId} nicht gefunden.` };
  }

  // Idempotency check
  if (params.idempotencyKey && targetCase.events.some((e) => e.idempotencyKey === params.idempotencyKey)) {
    return { ok: true, state, data: targetCase };
  }

  // Optimistic locking check
  if (params.expectedVersion !== undefined && targetCase.version !== params.expectedVersion) {
    return {
      ok: false,
      state,
      error: `Versionskonflikt (Optimistic Locking): Erwartet v${params.expectedVersion}, aktuell v${targetCase.version}. Bitte Vorgang neu laden.`,
    };
  }

  const actionType = params.isExplicitCorrection ? 'case.modify_confirmed' : 'case.transition_allowed';
  const auth = authorizeAction({ actor: params.actor, actionType, settings: next.settings });
  if (!auth.allowed) {
    appendAudit(next, {
      actor: params.actor,
      action: actionType,
      targetType: 'security',
      targetId: targetCase.caseNumber,
      summary: auth.reason,
      tier: auth.tier,
      outcome: 'blocked',
    });
    return { ok: false, state: next, error: auth.reason };
  }

  const check = validateWorkflowTransition(targetCase, params.targetState, {
    eventOccurredAt: params.eventOccurredAt,
    isExplicitCorrection: params.isExplicitCorrection,
  });

  const now = new Date().toISOString();

  if (!check.allowed) {
    if (check.isLateRegression) {
      // Log the late-arriving event without regressing state!
      targetCase.events.unshift({
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        caseId: targetCase.id,
        type: 'late_event_ignored',
        timestamp: now,
        eventOccurredAt: params.eventOccurredAt ?? now,
        actor: params.actor === 'MCP' ? 'Hermes' : params.actor,
        title: 'Verspätete Statusmeldung ignoriert',
        detail: check.reason ?? 'Statusrückschritt verhindert.',
        idempotencyKey: params.idempotencyKey,
      });
      targetCase.updatedAt = now;
      return { ok: false, state: next, error: check.reason };
    }
    return { ok: false, state, error: check.reason };
  }

  const prevLabel = getWorkflowStateLabel(targetCase.caseTypeId, targetCase.workflowState);
  const nextLabel = getWorkflowStateLabel(targetCase.caseTypeId, params.targetState);
  const def = WORKFLOW_DEFINITIONS[targetCase.caseTypeId];
  const nextStateDef = def.states.find((s) => s.id === params.targetState);

  targetCase.workflowState = params.targetState;
  if (nextStateDef?.isTerminal) {
    targetCase.processingStatus = 'Abgeschlossen';
    targetCase.isOverdue = false;
    targetCase.waitingSince = undefined;
  } else if (nextStateDef?.defaultResponsibility === 'Dritte') {
    targetCase.processingStatus = 'Warte auf Dritte';
    targetCase.responsibility = 'Dritte';
    targetCase.waitingSince = targetCase.waitingSince ?? now;
  } else if (nextStateDef?.defaultResponsibility === 'Mensch') {
    targetCase.processingStatus = 'Aktion durch mich erforderlich';
    targetCase.responsibility = 'Mensch';
    targetCase.waitingSince = undefined;
  }

  targetCase.version += 1;
  targetCase.updatedAt = now;

  targetCase.events.unshift({
    id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    caseId: targetCase.id,
    type: params.isExplicitCorrection ? 'correction.applied' : 'workflow.advanced',
    timestamp: now,
    eventOccurredAt: params.eventOccurredAt ?? now,
    actor: params.actor === 'MCP' ? 'Hermes' : params.actor,
    title: params.isExplicitCorrection
      ? `Korrektur: ${prevLabel} → ${nextLabel}`
      : `Prozessphase: ${prevLabel} → ${nextLabel}`,
    detail: params.note?.trim() || `Status erfolgreich auf „${nextLabel}“ aktualisiert.`,
    previousValue: prevLabel,
    newValue: nextLabel,
    idempotencyKey: params.idempotencyKey,
  });

  appendAudit(next, {
    actor: params.actor,
    action: actionType,
    targetType: 'case',
    targetId: targetCase.caseNumber,
    summary: `${targetCase.caseNumber}: ${prevLabel} → ${nextLabel}`,
    tier: auth.tier,
    outcome: 'allowed',
  });

  return { ok: true, state: next, data: targetCase };
}

export function confirmRefund(
  state: HermesDatabaseState,
  params: { caseId: string; confirmedAmountCents: number; note?: string }
): EngineResult<CaseRecord> {
  const next = cloneState(state);
  const targetCase = next.cases.find((c) => c.id === params.caseId || c.caseNumber === params.caseId);
  if (!targetCase || targetCase.caseTypeId !== 'return') {
    return { ok: false, state, error: 'Retourenvorgang nicht gefunden.' };
  }

  const now = new Date().toISOString();
  const expected = targetCase.metadata.expectedRefundCents ?? 0;
  const diff = expected - params.confirmedAmountCents;
  const isPartial = diff > 0;

  targetCase.metadata.confirmedRefundCents = params.confirmedAmountCents;
  targetCase.metadata.refundDate = now;
  targetCase.metadata.paymentStatus = isPartial ? 'teilerstattet' : 'erstattet';

  if (isPartial) {
    targetCase.processingStatus = 'Prüfung erforderlich';
    targetCase.responsibility = 'Mensch';
    targetCase.urgency = 'Hoch';
    targetCase.nextStep = `Differenz von ${formatEuroCents(diff)} beim Händler reklamieren`;
  } else {
    targetCase.workflowState = 'refund_confirmed';
    targetCase.processingStatus = 'Aktion durch mich erforderlich';
    targetCase.responsibility = 'Mensch';
    targetCase.waitingSince = undefined;
    targetCase.nextStep = 'Retourenvorgang abschließen';
  }

  targetCase.version += 1;
  targetCase.updatedAt = now;
  targetCase.events.unshift({
    id: `ev-${Date.now()}`,
    caseId: targetCase.id,
    type: 'refund.confirmed',
    timestamp: now,
    eventOccurredAt: now,
    actor: 'Mensch',
    title: isPartial
      ? `Teilerstattung bestätigt (${formatEuroCents(params.confirmedAmountCents)} von ${formatEuroCents(expected)})`
      : `Erstattung bestätigt (${formatEuroCents(params.confirmedAmountCents)})`,
    detail:
      params.note?.trim() ||
      (isPartial
        ? `Abweichung erkannt: Es fehlen ${formatEuroCents(diff)}. Vorgang bleibt zur Klärung offen.`
        : 'Geldeingang manuell bestätigt.'),
  });

  return { ok: true, state: next, data: targetCase };
}

/**
 * Robust Vikunja Sync Adapter:
 * - Idempotent via idempotencyKey (never creates duplicate tasks)
 * - Respects manual Vikunja edits
 * - Queues retry job cleanly when Vikunja is offline (no data loss)
 * - Marking a Vikunja task completed NEVER falsely closes the parent case
 */
export function syncVikunjaTask(
  state: HermesDatabaseState,
  params: {
    caseId: string;
    title: string;
    actionRequired: string;
    dueAt?: string;
    priority?: 1 | 2 | 3 | 4;
    idempotencyKey: string;
    toggleCompletedExternalId?: string;
    simulateManualEditTitle?: string;
  }
): EngineResult<VikunjaTaskLink> {
  const next = cloneState(state);
  const targetCase = next.cases.find((c) => c.id === params.caseId || c.caseNumber === params.caseId);
  if (!targetCase) {
    return { ok: false, state, error: 'Vorgang nicht gefunden.' };
  }

  const now = new Date().toISOString();

  // Case 1: Toggling completion of an existing Vikunja task
  if (params.toggleCompletedExternalId) {
    const existing = targetCase.taskLinks.find((t) => t.externalTaskId === params.toggleCompletedExternalId);
    if (!existing) return { ok: false, state, error: 'Vikunja-Aufgabe nicht gefunden.' };

    existing.completed = !existing.completed;
    existing.lastSyncedAt = now;

    // IMPORTANT RULE: Completing a Vikunja task does NOT automatically close the case!
    targetCase.events.unshift({
      id: `ev-${Date.now()}`,
      caseId: targetCase.id,
      type: 'task.synced',
      timestamp: now,
      eventOccurredAt: now,
      actor: 'Vikunja',
      title: existing.completed
        ? `Vikunja-Aufgabe erledigt: „${existing.title}“`
        : `Vikunja-Aufgabe wieder geöffnet: „${existing.title}“`,
      detail: existing.completed
        ? 'Aufgabe abgeschlossen. Vorgang bleibt gemäß Workflow-Regeln offen, bis das Gesamtergebnis bestätigt ist.'
        : 'Status mit Vikunja synchronisiert.',
    });
    targetCase.updatedAt = now;
    return { ok: true, state: next, data: existing };
  }

  // Case 2: Simulate manual edit in Vikunja
  const existingByKey = targetCase.taskLinks.find((t) => t.idempotencyKey === params.idempotencyKey);
  if (params.simulateManualEditTitle && existingByKey) {
    existingByKey.title = params.simulateManualEditTitle;
    existingByKey.manuallyEditedInVikunja = true;
    existingByKey.lastSyncedAt = now;
    return { ok: true, state: next, data: existingByKey };
  }

  // Case 3: Existing task found via idempotency key -> update only if not manually edited
  if (existingByKey) {
    if (!existingByKey.manuallyEditedInVikunja) {
      existingByKey.title = params.title;
      existingByKey.actionRequired = params.actionRequired;
      existingByKey.dueAt = params.dueAt;
    }
    existingByKey.lastSyncedAt = now;
    return { ok: true, state: next, data: existingByKey };
  }

  // Case 4: Vikunja temporarily unreachable -> create pending link & enqueue retry job
  const externalId = `VIK-${Math.floor(1000 + Math.random() * 9000)}`;
  const isOffline = !next.settings.vikunjaOnline;

  const taskLink: VikunjaTaskLink = {
    id: `tl-${Date.now()}`,
    caseId: targetCase.id,
    externalTaskId: isOffline ? `PENDING-${Date.now()}` : externalId,
    projectTitle: 'Hermes – Handlungsbedarf',
    title: params.title,
    actionRequired: params.actionRequired,
    dueAt: params.dueAt,
    priority: params.priority ?? 2,
    completed: false,
    manuallyEditedInVikunja: false,
    syncStatus: isOffline ? 'pending_retry' : 'synced',
    lastSyncedAt: now,
    idempotencyKey: params.idempotencyKey,
  };

  targetCase.taskLinks.unshift(taskLink);

  if (isOffline) {
    next.jobs.unshift({
      id: `job-${Date.now()}`,
      kind: 'vikunja_sync',
      status: 'queued',
      attempts: 1,
      maxAttempts: 5,
      payloadSummary: `Vikunja-Sync für ${targetCase.caseNumber}: „${params.title}“`,
      lastError: 'Vikunja vorübergehend nicht erreichbar – exponentielles Backoff aktiv.',
      createdAt: now,
      updatedAt: now,
    });
  }

  targetCase.events.unshift({
    id: `ev-${Date.now()}`,
    caseId: targetCase.id,
    type: 'task.synced',
    timestamp: now,
    eventOccurredAt: now,
    actor: 'System',
    title: isOffline
      ? `Vikunja-Aufgabe in Outbox zwischengespeichert`
      : `Vikunja-Aufgabe verknüpft (${taskLink.externalTaskId})`,
    detail: `„${params.title}“ im Projekt „${taskLink.projectTitle}“.`,
  });

  targetCase.updatedAt = now;
  return { ok: true, state: next, data: taskLink };
}

export function decideApproval(
  state: HermesDatabaseState,
  params: { approvalId: string; decision: 'approved' | 'rejected'; note?: string }
): EngineResult<ApprovalRequest> {
  const next = cloneState(state);
  const approval = next.approvals.find((a) => a.id === params.approvalId);
  if (!approval) {
    return { ok: false, state, error: 'Freigabeanfrage nicht gefunden.' };
  }

  const now = new Date().toISOString();
  if (new Date(approval.expiresAt).getTime() < Date.now()) {
    approval.status = 'expired';
    return { ok: false, state: next, error: 'Freigabe ist abgelaufen und muss neu angefordert werden.' };
  }

  approval.status = params.decision;
  approval.decidedAt = now;
  approval.decisionNote = params.note;

  if (approval.caseId) {
    const linkedCase = next.cases.find((c) => c.id === approval.caseId);
    if (linkedCase) {
      linkedCase.events.unshift({
        id: `ev-${Date.now()}`,
        caseId: linkedCase.id,
        type: params.decision === 'approved' ? 'approval.granted' : 'approval.rejected',
        timestamp: now,
        eventOccurredAt: now,
        actor: 'Mensch',
        title:
          params.decision === 'approved'
            ? `Freigabe erteilt: ${approval.title}`
            : `Freigabe abgelehnt: ${approval.title}`,
        detail: params.note?.trim() || `Aktion ${approval.actionType} (${approval.parameterHash}).`,
      });
      if (params.decision === 'approved' && linkedCase.caseTypeId === 'home_energy' && linkedCase.workflowState === 'recorded') {
        linkedCase.workflowState = 'approved_for_submission';
        linkedCase.processingStatus = 'Aktion durch Hermes erforderlich';
        linkedCase.responsibility = 'Hermes';
      } else if (params.decision === 'approved' && linkedCase.caseTypeId === 'invoice' && linkedCase.workflowState === 'in_review') {
        linkedCase.workflowState = 'approved';
        linkedCase.nextStep = 'Überweisung im Banking ausführen (Stufe 3 – manuell)';
      }
      linkedCase.version += 1;
      linkedCase.updatedAt = now;
    }
  }

  appendAudit(next, {
    actor: 'Mensch',
    action: `approval.${params.decision}`,
    targetType: 'approval',
    targetId: approval.id,
    summary: `${approval.title}: ${params.decision === 'approved' ? 'Freigegeben' : 'Abgelehnt'}`,
    tier: approval.tier,
    outcome: 'allowed',
  });

  return { ok: true, state: next, data: approval };
}

export function ingestEmailIntoInbox(
  state: HermesDatabaseState,
  payload: IncomingEmailPayload
): EngineResult<{
  deduplicated: boolean;
  proposalId?: string;
  jobId?: string;
  autoApplied?: boolean;
  reason: string;
  queuedOffline?: boolean;
}> {
  const next = cloneState(state);

  // Deduplication check BEFORE queueing offline so repeated emails never spam the queue
  if (next.processedMessageIds.includes(payload.messageId)) {
    return {
      ok: true,
      state,
      data: {
        deduplicated: true,
        reason: `Dublettenprüfung: Nachricht ${payload.messageId} wurde bereits verarbeitet.`,
      },
    };
  }

  // Check Local-First AI provider availability for non-rule steps
  const aiCheck = resolveAiProvider(next.settings, 'classification');
  if (!aiCheck.allowed && !payload.rawLlmJsonOverride && !payload.llmExtraction) {
    const now = new Date().toISOString();
    const jobId = `job-email-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const idempotencyKey = `ollama_extract:${payload.messageId}`;
    const existingQueued = next.jobs.find((j) => j.idempotencyKey === idempotencyKey);
    if (existingQueued) {
      return {
        ok: true,
        state: next,
        data: {
          deduplicated: true,
          jobId: existingQueued.id,
          reason: `Nachricht ${payload.messageId} befindet sich bereits in der dauerhaften Warteschlange.`,
          queuedOffline: true,
        },
      };
    }

    // Store FULL persistent payload so the background worker can execute real processing after restart/recovery!
    next.jobs.unshift({
      id: jobId,
      kind: 'ollama_extract',
      status: 'queued',
      idempotencyKey,
      attempts: 0,
      maxAttempts: 5,
      payloadSummary: `E-Mail „${payload.subject}“ wartet auf lokale KI (${next.settings.aiOperatingMode})`,
      payloadJson: {
        messageId: payload.messageId,
        threadId: payload.threadId ?? null,
        inReplyTo: payload.inReplyTo ?? null,
        references: payload.references ?? [],
        sender: payload.sender,
        subject: payload.subject,
        body: payload.body,
        receivedAt: payload.receivedAt,
        sourceChannel: payload.sourceChannel ?? 'api',
      },
      sourceRef: `email:${payload.messageId}`,
      nextRunAt: now,
      lastError: aiCheck.reason,
      createdAt: now,
      updatedAt: now,
    });
    appendAudit(next, {
      actor: 'System',
      action: 'ai.queue_offline',
      targetType: 'integration',
      targetId: 'ollama',
      summary: aiCheck.reason,
      tier: 1,
      outcome: 'queued',
    });
    return {
      ok: true,
      state: next,
      data: { deduplicated: false, jobId, reason: aiCheck.reason, queuedOffline: true },
    };
  }

  const outcome = runEmailPipeline(next, payload);
  if (outcome.deduplicated) {
    return {
      ok: true,
      state,
      data: { deduplicated: true, reason: outcome.reason },
    };
  }

  next.processedMessageIds.push(payload.messageId);
  let workingState = next;
  let autoApplied = false;

  if (outcome.proposal) {
    workingState.aiInbox.unshift(outcome.proposal);
    appendAudit(workingState, {
      actor: 'Hermes',
      action: outcome.proposal.validationStatus === 'prompt_injection_blocked' ? 'security.quarantine' : 'email.ingest',
      targetType: outcome.proposal.validationStatus === 'prompt_injection_blocked' ? 'security' : 'case',
      targetId: outcome.proposal.targetCaseNumber ?? payload.messageId,
      summary: `${outcome.proposal.classification}: ${payload.subject}`,
      tier: 1,
      outcome: outcome.proposal.validationStatus === 'prompt_injection_blocked' ? 'blocked' : 'allowed',
    });

    // Controlled opt-in auto-apply ONLY when Shadow Mode is OFF AND autoApplyLowRiskUpdates is explicitly ON
    const lowRiskEligible = Boolean(outcome.proposal.extractedJson.low_risk_auto_apply_eligible);
    if (
      !workingState.settings.shadowModeEnabled &&
      workingState.settings.autoApplyLowRiskUpdates &&
      workingState.settings.aiWritesEnabled &&
      lowRiskEligible &&
      outcome.proposal.validationStatus === 'valid'
    ) {
      const applied = decideAiProposal(workingState, {
        proposalId: outcome.proposal.id,
        decision: 'accepted',
        actor: 'Hermes',
        decidedBy: 'hermes:auto_low_risk',
      });
      if (applied.ok) {
        workingState = applied.state;
        autoApplied = true;
      }
    }
  }

  return {
    ok: true,
    state: workingState,
    data: {
      deduplicated: false,
      proposalId: outcome.proposal?.id,
      autoApplied,
      reason: autoApplied
        ? `${outcome.reason} (Risikoarme Änderung automatisch über zentrale Geschäftslogik übernommen.)`
        : outcome.reason,
    },
  };
}

function applyItemAndShipmentUpdates(
  target: CaseRecord,
  proposedStatus: string | null,
  trackingNumber: string | null
): void {
  if (trackingNumber) {
    target.metadata.trackingNumbers = Array.from(
      new Set([...(target.metadata.trackingNumbers ?? []), trackingNumber])
    );
  }
  if (!proposedStatus || target.items.length === 0) return;

  if (proposedStatus === 'shipped') {
    for (const item of target.items) {
      if (item.status === 'ordered') {
        item.status = 'shipped';
        if (trackingNumber && !item.shipmentRef) item.shipmentRef = trackingNumber;
      }
    }
  } else if (proposedStatus === 'partially_shipped') {
    const firstOrdered = target.items.find((i) => i.status === 'ordered');
    if (firstOrdered) {
      firstOrdered.status = 'shipped';
      if (trackingNumber) firstOrdered.shipmentRef = trackingNumber;
    }
  } else if (proposedStatus === 'delivered') {
    for (const item of target.items) {
      if (item.status !== 'returned' && item.status !== 'complaint') {
        item.status = 'delivered';
        item.deliveredQuantity = item.quantity;
        if (trackingNumber && !item.shipmentRef) item.shipmentRef = trackingNumber;
      }
    }
  } else if (proposedStatus === 'partially_delivered') {
    const matching =
      (trackingNumber && target.items.find((i) => i.shipmentRef === trackingNumber && i.deliveredQuantity < i.quantity)) ||
      target.items.find((i) => i.deliveredQuantity < i.quantity);
    if (matching) {
      matching.status = 'delivered';
      matching.deliveredQuantity = matching.quantity;
      if (trackingNumber && !matching.shipmentRef) matching.shipmentRef = trackingNumber;
    }
  }
}

function buildDeadlinesFromObligations(
  obligations: string[],
  detectedDeadline: string | undefined,
  sourceMessageId: string
): Array<Omit<CaseDeadline, 'id'>> {
  const defaultDue = detectedDeadline ?? new Date(Date.now() + 7 * 86400_000).toISOString();
  if (obligations.length === 0) {
    if (!detectedDeadline) return [];
    return [
      {
        title: 'Erkannte Frist aus E-Mail',
        dueAt: detectedDeadline,
        kind: 'general',
        completed: false,
        confirmedByHuman: false,
        sourceId: sourceMessageId,
      },
    ];
  }
  return obligations.slice(0, 6).map((ob) => ({
    title: ob.length > 140 ? `${ob.slice(0, 137)}…` : ob,
    dueAt: defaultDue,
    kind: /überweis|zahl|rechnung/i.test(ob)
      ? 'payment'
      : /anmeld|einverständnis|unterschreib/i.test(ob)
      ? 'registration'
      : /zählerstand/i.test(ob)
      ? 'meter'
      : 'general',
    completed: false,
    confirmedByHuman: false,
    sourceId: sourceMessageId,
  }));
}

/**
 * Unified, idempotent AI proposal acceptance.
 * CRITICAL P0 #4:
 * - NEVER mutates workflowState directly; ALWAYS routes state transitions through advanceCaseWorkflow()!
 * - Blocks repeated acceptance of an already-decided proposal.
 * - Handles simultaneous confirmation emails for a not-yet-created order without creating duplicates.
 * - Updates items, shipments, deadlines for multiple obligations, and full audit/event trail.
 */
export function decideAiProposal(
  state: HermesDatabaseState,
  params: {
    proposalId: string;
    decision: 'accepted' | 'rejected';
    actor?: 'Mensch' | 'Hermes' | 'MCP';
    decidedBy?: string;
  }
): EngineResult {
  const actor = params.actor ?? 'Mensch';
  let working = cloneState(state);
  const proposal = working.aiInbox.find((p) => p.id === params.proposalId);
  if (!proposal) return { ok: false, state, error: 'KI-Vorschlag nicht gefunden.' };

  // Strict protection against repeated acceptance/rejection
  if (proposal.status === 'accepted' || proposal.status === 'rejected') {
    return {
      ok: false,
      state,
      error: `KI-Vorschlag „${proposal.subject}“ wurde bereits entschieden (Status: ${proposal.status}). Wiederholte Verarbeitung blockiert.`,
    };
  }

  if (proposal.validationStatus === 'prompt_injection_blocked' && params.decision === 'accepted') {
    return {
      ok: false,
      state,
      error: 'Quarantäne-Nachricht mit Prompt-Injection-Verdacht darf nicht automatisch übernommen werden.',
    };
  }

  const now = new Date().toISOString();
  proposal.status = params.decision;
  proposal.decidedAt = now;
  proposal.decidedBy = params.decidedBy ?? actor;

  if (params.decision === 'rejected') {
    appendAudit(working, {
      actor,
      action: 'ai_proposal.rejected',
      targetType: 'case',
      targetId: proposal.targetCaseNumber ?? proposal.id,
      summary: `KI-Vorschlag abgelehnt: ${proposal.subject}`,
      tier: 1,
      outcome: 'allowed',
    });
    return { ok: true, state: working, data: proposal };
  }

  const ext = proposal.extractedJson;
  const proposedStatus = typeof ext.proposed_status === 'string' && ext.proposed_status ? ext.proposed_status : null;
  const trackingNumber = typeof ext.tracking_number === 'string' && ext.tracking_number ? ext.tracking_number : null;
  const merchant = typeof ext.merchant === 'string' && ext.merchant ? ext.merchant : undefined;
  const externalRef = typeof ext.external_reference === 'string' && ext.external_reference ? ext.external_reference : undefined;
  const obligations = Array.isArray(ext.obligations)
    ? ext.obligations.filter((o): o is string => typeof o === 'string' && o.trim().length > 0)
    : [];
  const detectedDeadline = typeof ext.detected_deadline === 'string' ? ext.detected_deadline : undefined;
  const extractionMethod = (
    ext.extraction_method === 'local_llm_stage1' || ext.extraction_method === 'local_llm_stage2'
      ? ext.extraction_method
      : 'deterministic'
  ) as SourceEvidence['extractionMethod'];

  // Resolve target case: either explicitly matched OR deduplicated against a case created by a simultaneous confirmation email!
  let targetCaseId = proposal.proposedAction === 'update_case' ? proposal.targetCaseId : undefined;
  if (!targetCaseId && proposal.proposedAction === 'create_case' && externalRef) {
    const concurrentExisting = working.cases.find((c) => {
      if (c.caseTypeId !== proposal.caseTypeId) return false;
      const sameRef =
        c.metadata.orderNumber?.toLowerCase() === externalRef.toLowerCase() ||
        c.metadata.invoiceNumber?.toLowerCase() === externalRef.toLowerCase();
      if (!sameRef) return false;
      const cMerchant = (c.metadata.merchant ?? c.metadata.invoiceIssuer ?? '').toLowerCase();
      const pMerchant = (merchant ?? '').toLowerCase();
      return Boolean(cMerchant && pMerchant && (cMerchant.includes(pMerchant) || pMerchant.includes(cMerchant)));
    });
    if (concurrentExisting) {
      targetCaseId = concurrentExisting.id;
      proposal.targetCaseId = concurrentExisting.id;
      proposal.targetCaseNumber = concurrentExisting.caseNumber;
    }
  }

  if (targetCaseId) {
    const target = working.cases.find((c) => c.id === targetCaseId);
    if (!target) {
      return { ok: false, state, error: `Zielvorgang ${targetCaseId} nicht gefunden.` };
    }

    // Attach source evidence & email link event (idempotency-protected)
    const linkIdemKey = `email-link:${proposal.messageId}:${target.id}`;
    if (!target.events.some((e) => e.idempotencyKey === linkIdemKey)) {
      target.sources.unshift({
        id: `src-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        sourceId: proposal.id,
        sourceType: 'email',
        messageId: proposal.messageId,
        receivedAt: proposal.receivedAt,
        excerpt: proposal.evidenceExcerpt,
        extractedField: 'proposed_status',
        extractedValue: String(proposedStatus ?? proposal.classification),
        extractionMethod,
        modelName: extractionMethod === 'deterministic' ? undefined : proposal.modelUsed,
        promptVersion: 'v2.0',
        validated: true,
      });
      target.events.unshift({
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        caseId: target.id,
        type: proposedStatus === 'refund_announced' ? 'refund.announced' : 'email.linked',
        timestamp: now,
        eventOccurredAt: proposal.receivedAt,
        actor: actor === 'MCP' ? 'Hermes' : actor,
        title: `E-Mail übernommen: ${proposal.subject}`,
        detail: proposal.evidenceExcerpt,
        sourceId: proposal.messageId,
        idempotencyKey: linkIdemKey,
      });
    }

    applyItemAndShipmentUpdates(target, proposedStatus, trackingNumber);

    // Add extracted deadlines from multiple obligations without duplicates
    const newDeadlines = buildDeadlinesFromObligations(obligations, detectedDeadline, proposal.messageId);
    for (let i = 0; i < newDeadlines.length; i++) {
      const nd = newDeadlines[i];
      if (!target.deadlines.some((d) => d.sourceId === nd.sourceId && d.title === nd.title)) {
        target.deadlines.push({
          ...nd,
          id: `dl-${target.id}-${Date.now()}-${i + 1}`,
        });
      }
    }

    target.updatedAt = now;

    // Route workflow state transition STRICTLY through central advanceCaseWorkflow()!
    if (proposedStatus && proposedStatus !== target.workflowState) {
      const transitionRes = advanceCaseWorkflow(working, {
        caseId: target.id,
        targetState: proposedStatus,
        actor,
        eventOccurredAt: proposal.receivedAt,
        idempotencyKey: `email-transition:${proposal.messageId}:${proposedStatus}`,
        note: `Automatisch geprüft aus E-Mail „${proposal.subject}“ (${proposal.messageId}).`,
      });
      // Whether transition succeeded OR was blocked as a late regression (recording late_event_ignored!),
      // adopt the returned state so late_event_ignored is persisted while workflowState stays protected!
      working = transitionRes.state;
    } else {
      target.version += 1;
      appendAudit(working, {
        actor,
        action: 'ai_proposal.accepted',
        targetType: 'case',
        targetId: target.caseNumber,
        summary: `E-Mail „${proposal.subject}“ an ${target.caseNumber} verknüpft.`,
        tier: 1,
        outcome: 'allowed',
      });
    }

    working = recomputeOverdueFlags(working);
    return {
      ok: true,
      state: working,
      data: working.cases.find((c) => c.id === targetCaseId),
    };
  }

  if (proposal.proposedAction === 'create_case') {
    const derivedDeadlines = buildDeadlinesFromObligations(obligations, detectedDeadline, proposal.messageId);
    const created = createCase(working, {
      caseTypeId: proposal.caseTypeId,
      title: proposal.subject,
      description: proposal.evidenceExcerpt,
      metadata: {
        merchant,
        orderNumber: proposal.caseTypeId === 'order' || proposal.caseTypeId === 'return' ? externalRef : undefined,
        invoiceNumber: proposal.caseTypeId === 'invoice' ? externalRef : undefined,
        trackingNumbers: trackingNumber ? [trackingNumber] : undefined,
      },
      deadlines: derivedDeadlines,
      nextStep:
        obligations.length > 0
          ? `${obligations.length} Pflicht(en) aus E-Mail bearbeiten: ${obligations[0]}`
          : undefined,
      actor,
    });
    if (!created.ok || !created.data) {
      return { ok: false, state, error: created.error ?? 'Vorgang konnte nicht erstellt werden.' };
    }

    working = created.state;
    const updatedProp = working.aiInbox.find((p) => p.id === proposal.id);
    if (updatedProp) {
      updatedProp.targetCaseId = created.data.id;
      updatedProp.targetCaseNumber = created.data.caseNumber;
    }

    // If email already indicates a state beyond initial (e.g., confirmed / shipped), advance via central engine!
    if (proposedStatus && proposedStatus !== created.data.workflowState) {
      const adv = advanceCaseWorkflow(working, {
        caseId: created.data.id,
        targetState: proposedStatus,
        actor,
        eventOccurredAt: proposal.receivedAt,
        idempotencyKey: `email-initial-transition:${proposal.messageId}:${proposedStatus}`,
        note: `Initialstatus aus E-Mail „${proposal.subject}“ übernommen.`,
      });
      if (adv.ok) {
        working = adv.state;
      }
    }

    working = recomputeOverdueFlags(working);
    return {
      ok: true,
      state: working,
      data: working.cases.find((c) => c.id === created.data!.id),
    };
  }

  // info_only accepted: acknowledged without creating unnecessary tasks
  appendAudit(working, {
    actor,
    action: 'ai_proposal.acknowledged_info',
    targetType: 'case',
    targetId: proposal.id,
    summary: `Reine Information zur Kenntnis genommen: ${proposal.subject}`,
    tier: 1,
    outcome: 'allowed',
  });
  return { ok: true, state: working, data: proposal };
}

export function addCaseComment(
  state: HermesDatabaseState,
  params: { caseId: string; text: string }
): EngineResult<CaseEvent> {
  const next = cloneState(state);
  const target = next.cases.find((c) => c.id === params.caseId);
  if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
  const now = new Date().toISOString();
  const ev: CaseEvent = {
    id: `ev-${Date.now()}`,
    caseId: target.id,
    type: 'comment.added',
    timestamp: now,
    eventOccurredAt: now,
    actor: 'Mensch',
    title: 'Notiz hinzugefügt',
    detail: params.text.trim(),
  };
  target.events.unshift(ev);
  target.updatedAt = now;
  target.version += 1;
  return { ok: true, state: next, data: ev };
}

export function updateProjectMilestone(
  state: HermesDatabaseState,
  params: { projectId: string; milestoneId: string; completed: boolean; proofReference?: string; verifiedByHuman?: boolean }
): EngineResult {
  const next = cloneState(state);
  const project = next.projects.find((p) => p.id === params.projectId);
  if (!project) return { ok: false, state, error: 'Projekt nicht gefunden.' };

  const ms = project.milestones.find((m) => m.id === params.milestoneId);
  if (!ms) return { ok: false, state, error: 'Meilenstein nicht gefunden.' };

  ms.completed = params.completed;
  ms.completedAt = params.completed ? new Date().toISOString() : undefined;
  if (params.proofReference !== undefined) ms.proofReference = params.proofReference;
  if (params.verifiedByHuman !== undefined) ms.verifiedByHuman = params.verifiedByHuman;
  project.updatedAt = new Date().toISOString();

  return { ok: true, state: next, data: project };
}

export function completeProject(
  state: HermesDatabaseState,
  params: { projectId: string; actor: 'Mensch' | 'Hermes' | 'MCP' }
): EngineResult {
  const next = cloneState(state);
  const project = next.projects.find((p) => p.id === params.projectId);
  if (!project) return { ok: false, state, error: 'Projekt nicht gefunden.' };

  const progress = evaluateProjectProgress(project);
  if (!progress.canCompleteProject) {
    appendAudit(next, {
      actor: params.actor,
      action: 'project.complete',
      targetType: 'project',
      targetId: project.id,
      summary: `Projektabschluss blockiert: ${progress.blockReason}`,
      tier: 2,
      outcome: 'blocked',
    });
    return { ok: false, state: next, error: progress.blockReason };
  }

  project.status = 'Abgeschlossen';
  project.verifiedVersion = project.productionVersion;
  project.updatedAt = new Date().toISOString();
  appendAudit(next, {
    actor: params.actor,
    action: 'project.complete',
    targetType: 'project',
    targetId: project.id,
    summary: `Projekt „${project.title}“ mit Version ${project.verifiedVersion} abgenommen.`,
    tier: 1,
    outcome: 'allowed',
  });
  return { ok: true, state: next, data: project };
}

export function recordGoalProgress(
  state: HermesDatabaseState,
  params: { goalId: string; periodKey: string; delta: number; note?: string }
): EngineResult {
  const next = cloneState(state);
  const goal = next.goals.find((g) => g.id === params.goalId);
  if (!goal) return { ok: false, state, error: 'Ziel nicht gefunden.' };

  const period = goal.periods.find((p) => p.periodKey === params.periodKey);
  if (!period) return { ok: false, state, error: `Periode ${params.periodKey} nicht gefunden.` };

  period.actualValue = Math.max(0, period.actualValue + params.delta);
  period.completed = period.actualValue >= period.targetValue;
  if (params.note) period.note = params.note;

  return { ok: true, state: next, data: { goal, stats: evaluateGoal(goal) } };
}

export interface EveningBriefingSection {
  index: number;
  title: string;
  items: string[];
}

/**
 * Generates the 9-section 19:00 Europe/Berlin daily briefing (Section 18).
 */
export function generateEveningBriefing(state: HermesDatabaseState): {
  generatedAtBerlin: string;
  sections: EveningBriefingSection[];
} {
  const myTasks = state.cases.filter((c) => c.processingStatus === 'Aktion durch mich erforderlich');
  const pendingApprovals = state.approvals.filter((a) => a.status === 'pending');
  const upcomingDeadlines = state.cases
    .flatMap((c) => c.deadlines.filter((d) => !d.completed).map((d) => ({ caseNumber: c.caseNumber, title: c.title, deadline: d })))
    .sort((a, b) => new Date(a.deadline.dueAt).getTime() - new Date(b.deadline.dueAt).getTime())
    .slice(0, 5);
  const hermesToday = state.auditLog.filter((a) => a.actor === 'Hermes' && a.outcome === 'allowed').slice(0, 4);
  const openOrdersReturns = state.cases.filter(
    (c) => (c.caseTypeId === 'order' || c.caseTypeId === 'return') && c.processingStatus !== 'Abgeschlossen'
  );
  const waitingCases = state.cases.filter((c) => c.processingStatus === 'Warte auf Dritte');
  const activeProjects = state.projects.filter((p) => p.status !== 'Abgeschlossen');
  const degradedIntegrations = state.integrations.filter((i) => i.status === 'degraded' || i.status === 'offline');

  return {
    generatedAtBerlin: `${formatBerlinDate(new Date().toISOString(), true)} (Europe/Berlin)`,
    sections: [
      {
        index: 1,
        title: 'Meine nächsten Aufgaben',
        items:
          myTasks.length > 0
            ? myTasks.slice(0, 4).map((c) => `${c.caseNumber}: ${c.title} — ${c.nextStep}`)
            : ['Keine offenen Pflichtaufgaben für heute.'],
      },
      {
        index: 2,
        title: 'Dringende Entscheidungen',
        items:
          pendingApprovals.length > 0
            ? pendingApprovals.map((a) => `${a.title} (Stufe ${a.tier}, gültig bis ${formatBerlinDate(a.expiresAt)})`)
            : ['Keine ausstehenden Freigaben.'],
      },
      {
        index: 3,
        title: 'Bevorstehende Fristen',
        items:
          upcomingDeadlines.length > 0
            ? upcomingDeadlines.map(
                (u) => `${formatBerlinDate(u.deadline.dueAt)} · ${u.caseNumber} (${u.deadline.title})`
              )
            : ['Keine kurzfristigen Fristen.'],
      },
      {
        index: 4,
        title: 'Heute automatisch erledigte Vorgänge',
        items:
          hermesToday.length > 0
            ? hermesToday.map((a) => `${a.targetId}: ${a.summary}`)
            : ['Keine automatischen Buchungen im aktuellen Intervall.'],
      },
      {
        index: 5,
        title: 'Offene Bestellungen und Retouren',
        items: openOrdersReturns.map(
          (c) =>
            `${c.caseNumber}: ${c.title} · ${getWorkflowStateLabel(c.caseTypeId, c.workflowState)}${
              c.caseTypeId === 'return' && c.metadata.expectedRefundCents
                ? ` (${formatEuroCents(c.metadata.expectedRefundCents)} ausstehend)`
                : ''
            }`
        ),
      },
      {
        index: 6,
        title: 'Ausstehende Rückmeldungen',
        items: waitingCases.map(
          (c) => `${c.caseNumber}: Warte auf ${c.waitingOnParty ?? 'Dritte'} (seit ${formatBerlinDate(c.waitingSince)})`
        ),
      },
      {
        index: 7,
        title: 'Projektfortschritte',
        items: activeProjects.map((p) => {
          const prog = evaluateProjectProgress(p);
          return `${p.title} (${p.status}): ${prog.completedCount}/${prog.totalCount} Meilensteine · Nächster Schritt: ${p.nextStep}`;
        }),
      },
      {
        index: 8,
        title: 'Persönliche Ziele',
        items: state.goals.map((g) => {
          const s = evaluateGoal(g);
          return `${g.title}: ${s.totalActual}/${g.totalTarget} ${g.unit} (${s.statusLabel}, Serie: ${s.currentStreak})`;
        }),
      },
      {
        index: 9,
        title: 'Relevante Systemprobleme',
        items:
          degradedIntegrations.length > 0
            ? degradedIntegrations.map((i) => `${i.name}: ${i.detail}`)
            : ['Alle Kernkomponenten betriebsbereit (externe Tower-Integrationen im dokumentierten Mock-Modus).'],
      },
    ],
  };
}

export interface McpToolSpec {
  name: string;
  mode: 'read' | 'write';
  tier: PermissionTier;
  description: string;
}

export const MCP_TOOL_CATALOG: McpToolSpec[] = [
  // Read tools
  { name: 'case_search', mode: 'read', tier: 1, description: 'Durchsucht Vorgänge nach Stichwort, Nummer oder Händler.' },
  { name: 'case_get', mode: 'read', tier: 1, description: 'Lädt vollständige Details, Ereignisse, Fristen und Quellen zu einem Vorgang.' },
  { name: 'case_list_waiting', mode: 'read', tier: 1, description: 'Listet alle Vorgänge im Status „Warte auf Dritte“.' },
  { name: 'case_list_overdue', mode: 'read', tier: 1, description: 'Listet überfällige Bestellungen, Fristen und Retouren.' },
  { name: 'dashboard_summary', mode: 'read', tier: 1, description: 'Liefert komprimierte Cockpit-Kennzahlen.' },
  { name: 'project_list', mode: 'read', tier: 1, description: 'Listet aktive Projekte inklusive Meilenstein-Status.' },
  { name: 'goal_list', mode: 'read', tier: 1, description: 'Liefert Zielperioden, Serien und Rückstände.' },
  { name: 'integration_health', mode: 'read', tier: 1, description: 'Prüft Erreichbarkeit von Datenbank, Vikunja, Ollama, Paperless und n8n.' },
  // Write tools (routed through Case Engine + security tier validation!)
  { name: 'case_create', mode: 'write', tier: 1, description: 'Legt einen neuen Vorgang über die Case Engine an.' },
  { name: 'case_propose_status', mode: 'write', tier: 1, description: 'Führt einen erlaubten Statusübergang mit Regressionsschutz aus.' },
  { name: 'case_add_event', mode: 'write', tier: 1, description: 'Protokolliert ein nachvollziehbares Ereignis oder eine Notiz an einem Vorgang.' },
  { name: 'case_link_source', mode: 'write', tier: 1, description: 'Verknüpft eine Quellenreferenz (E-Mail, Webhook, ImmoDock) mit Quellenbeleg.' },
  { name: 'case_link_document', mode: 'write', tier: 1, description: 'Verknüpft ein Paperless-ngx-Dokument mit einem Vorgang.' },
  { name: 'case_set_deadline', mode: 'write', tier: 1, description: 'Setzt eine Frist an einem Vorgang und aktualisiert die Überfälligkeitsprüfung.' },
  { name: 'case_schedule_followup', mode: 'write', tier: 1, description: 'Plant eine Wiedervorlage (nextFollowUpAt) mit Handlungsempfehlung.' },
  { name: 'case_create_human_task', mode: 'write', tier: 1, description: 'Erstellt idempotent eine menschliche Aufgabe (Vikunja-Link + Outbox).' },
  { name: 'case_propose_completion', mode: 'write', tier: 2, description: 'Prüft Abschlusskriterien und legt ggf. eine Stufe-2-Abschlussfreigabe an.' },
  { name: 'case_request_approval', mode: 'write', tier: 2, description: 'Erstellt eine parametergebundene Stufe-2-Freigabeanfrage.' },
  { name: 'project_update_milestone', mode: 'write', tier: 1, description: 'Aktualisiert einen Projekt-Meilenstein inkl. optionalem Nachweislink.' },
  { name: 'goal_record_progress', mode: 'write', tier: 1, description: 'Verbucht Fortschritt für eine Zielperiode.' },
  { name: 'finance_execute_payment', mode: 'write', tier: 3, description: 'Stufe-3-Test: Direktzahlung (für KI technisch gesperrt).' },
];

export function executeMcpTool(
  state: HermesDatabaseState,
  toolName: string,
  args: Record<string, unknown> = {},
  options: { actor?: 'Mensch' | 'Hermes' | 'MCP' } = {}
): EngineResult {
  const actor = options.actor ?? 'MCP';
  const spec = MCP_TOOL_CATALOG.find((t) => t.name === toolName);
  if (!spec) {
    return { ok: false, state, error: `Unbekanntes MCP-Werkzeug: ${toolName}` };
  }

  const findCase = (s: HermesDatabaseState, ref: unknown) => {
    const key = String(ref ?? '').trim();
    return s.cases.find((c) => c.id === key || c.caseNumber === key);
  };

  switch (toolName) {
    case 'case_search': {
      const q = String(args.query ?? '').toLowerCase();
      const matches = state.cases.filter(
        (c) =>
          c.title.toLowerCase().includes(q) ||
          c.caseNumber.toLowerCase().includes(q) ||
          (c.metadata.merchant ?? '').toLowerCase().includes(q) ||
          (c.metadata.orderNumber ?? '').toLowerCase().includes(q)
      );
      return {
        ok: true,
        state,
        data: matches.map((c) => ({
          id: c.id,
          caseNumber: c.caseNumber,
          caseTypeId: c.caseTypeId,
          title: c.title,
          workflowState: c.workflowState,
          workflowStateLabel: getWorkflowStateLabel(c.caseTypeId, c.workflowState),
          processingStatus: c.processingStatus,
          isOverdue: c.isOverdue,
        })),
      };
    }
    case 'case_get': {
      const found = findCase(state, args.caseId ?? args.caseNumber);
      if (!found) return { ok: false, state, error: `Vorgang ${String(args.caseId ?? '')} nicht gefunden.` };
      return { ok: true, state, data: found };
    }
    case 'case_list_waiting':
      return {
        ok: true,
        state,
        data: state.cases
          .filter((c) => c.processingStatus === 'Warte auf Dritte')
          .map((c) => ({
            id: c.id,
            caseNumber: c.caseNumber,
            title: c.title,
            waitingOnParty: c.waitingOnParty,
            waitingSince: c.waitingSince,
            suggestedDelayAction: c.suggestedDelayAction,
          })),
      };
    case 'case_list_overdue':
      return {
        ok: true,
        state,
        data: state.cases
          .filter((c) => c.isOverdue)
          .map((c) => ({
            id: c.id,
            caseNumber: c.caseNumber,
            title: c.title,
            workflowState: getWorkflowStateLabel(c.caseTypeId, c.workflowState),
            urgency: c.urgency,
          })),
      };
    case 'dashboard_summary':
      return {
        ok: true,
        state,
        data: {
          totalOpenCases: state.cases.filter((c) => c.processingStatus !== 'Abgeschlossen').length,
          myActionRequired: state.cases.filter((c) => c.processingStatus === 'Aktion durch mich erforderlich').length,
          waitingOnThirdParty: state.cases.filter((c) => c.processingStatus === 'Warte auf Dritte').length,
          overdueCount: state.cases.filter((c) => c.isOverdue).length,
          pendingApprovals: state.approvals.filter((a) => a.status === 'pending').length,
          aiInboxPending: state.aiInbox.filter((p) => p.status === 'pending').length,
        },
      };
    case 'project_list':
      return {
        ok: true,
        state,
        data: state.projects.map((p) => ({
          id: p.id,
          title: p.title,
          status: p.status,
          ...evaluateProjectProgress(p),
        })),
      };
    case 'goal_list':
      return {
        ok: true,
        state,
        data: state.goals.map((g) => ({ id: g.id, title: g.title, ...evaluateGoal(g) })),
      };
    case 'integration_health':
      return { ok: true, state, data: state.integrations };
    case 'case_create':
      return createCase(state, {
        caseTypeId: (args.caseTypeId as CaseTypeId) || 'general',
        title: String(args.title || 'Neuer MCP-Vorgang'),
        description: String(args.description || 'Über MCP-Schnittstelle angelegt.'),
        metadata: (args.metadata as CaseRecord['metadata']) || undefined,
        relatedCaseIds: Array.isArray(args.relatedCaseIds) ? (args.relatedCaseIds as string[]) : undefined,
        actor,
      });
    case 'case_propose_status':
      return advanceCaseWorkflow(state, {
        caseId: String(args.caseId ?? ''),
        targetState: String(args.targetState ?? ''),
        actor,
        expectedVersion: typeof args.expectedVersion === 'number' ? args.expectedVersion : undefined,
        note: String(args.note ?? 'Statusübergang via MCP'),
      });
    case 'case_add_event': {
      const auth = authorizeAction({ actor, actionType: 'case.add_event', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      const next = cloneState(state);
      const target = findCase(next, args.caseId);
      if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
      const now = new Date().toISOString();
      const idemKey = typeof args.idempotencyKey === 'string' ? args.idempotencyKey : undefined;
      if (idemKey && target.events.some((e) => e.idempotencyKey === idemKey)) {
        return { ok: true, state, data: target.events.find((e) => e.idempotencyKey === idemKey) };
      }
      const ev: CaseEvent = {
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        caseId: target.id,
        type: 'comment.added',
        timestamp: now,
        eventOccurredAt: typeof args.eventOccurredAt === 'string' ? args.eventOccurredAt : now,
        actor: actor === 'MCP' ? 'Hermes' : actor,
        title: String(args.title || 'Ereignis via MCP'),
        detail: String(args.detail || args.text || ''),
        idempotencyKey: idemKey,
      };
      target.events.unshift(ev);
      target.version += 1;
      target.updatedAt = now;
      appendAudit(next, {
        actor,
        action: 'case_add_event',
        targetType: 'case',
        targetId: target.caseNumber,
        summary: `Ereignis „${ev.title}“ protokolliert.`,
        tier: 1,
        outcome: 'allowed',
      });
      return { ok: true, state: next, data: ev };
    }
    case 'case_link_source': {
      const auth = authorizeAction({ actor, actionType: 'case.add_event', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      const next = cloneState(state);
      const target = findCase(next, args.caseId);
      if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
      const now = new Date().toISOString();
      const src: SourceEvidence = {
        id: `src-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        sourceId: String(args.sourceId || `src-${Date.now()}`),
        sourceType: (args.sourceType as SourceEvidence['sourceType']) || 'webhook',
        messageId: typeof args.messageId === 'string' ? args.messageId : undefined,
        receivedAt: typeof args.receivedAt === 'string' ? args.receivedAt : now,
        excerpt: String(args.excerpt || ''),
        extractedField: String(args.extractedField || 'reference'),
        extractedValue: String(args.extractedValue || ''),
        extractionMethod: 'deterministic',
        validated: true,
      };
      target.sources.unshift(src);
      target.version += 1;
      target.updatedAt = now;
      return { ok: true, state: next, data: src };
    }
    case 'case_link_document': {
      const auth = authorizeAction({ actor, actionType: 'case.link_document', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      const next = cloneState(state);
      const target = findCase(next, args.caseId);
      if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
      const now = new Date().toISOString();
      const doc: PaperlessDocLink = {
        id: `doc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        documentId: Number(args.documentId || 0),
        title: String(args.title || 'Verknüpftes Dokument'),
        correspondent: String(args.correspondent || 'Unbekannt'),
        documentType: String(args.documentType || 'Dokument'),
        archiveSerialNumber: typeof args.archiveSerialNumber === 'string' ? args.archiveSerialNumber : undefined,
        createdDate: typeof args.createdDate === 'string' ? args.createdDate : now,
        secureUrl: String(args.secureUrl || ''),
      };
      target.documentLinks.unshift(doc);
      target.events.unshift({
        id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        caseId: target.id,
        type: 'document.linked',
        timestamp: now,
        eventOccurredAt: now,
        actor: actor === 'MCP' ? 'Hermes' : actor,
        title: `Dokument verknüpft: ${doc.title}`,
        detail: `Paperless-ID #${doc.documentId} (${doc.correspondent})`,
      });
      target.version += 1;
      target.updatedAt = now;
      return { ok: true, state: next, data: doc };
    }
    case 'case_set_deadline': {
      const auth = authorizeAction({ actor, actionType: 'case.set_deadline', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      const next = cloneState(state);
      const target = findCase(next, args.caseId);
      if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
      const dueAt = String(args.dueAt || '');
      if (!dueAt || Number.isNaN(new Date(dueAt).getTime())) {
        return { ok: false, state, error: 'Gültiges ISO-Datum (dueAt) erforderlich.' };
      }
      const dl: CaseDeadline = {
        id: `dl-${target.id}-${Date.now()}`,
        title: String(args.title || 'Frist'),
        dueAt: new Date(dueAt).toISOString(),
        kind: (args.kind as CaseDeadline['kind']) || 'general',
        completed: false,
        confirmedByHuman: actor === 'Mensch',
        sourceId: typeof args.sourceId === 'string' ? args.sourceId : 'mcp',
      };
      target.deadlines.push(dl);
      target.version += 1;
      target.updatedAt = new Date().toISOString();
      return { ok: true, state: recomputeOverdueFlags(next), data: dl };
    }
    case 'case_schedule_followup': {
      const auth = authorizeAction({ actor, actionType: 'case.schedule_followup', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      const next = cloneState(state);
      const target = findCase(next, args.caseId);
      if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
      const followUpAt = String(args.nextFollowUpAt || '');
      if (!followUpAt || Number.isNaN(new Date(followUpAt).getTime())) {
        return { ok: false, state, error: 'Gültiges ISO-Datum (nextFollowUpAt) erforderlich.' };
      }
      target.nextFollowUpAt = new Date(followUpAt).toISOString();
      if (typeof args.suggestedDelayAction === 'string' && args.suggestedDelayAction.trim()) {
        target.suggestedDelayAction = args.suggestedDelayAction.trim();
      }
      target.version += 1;
      target.updatedAt = new Date().toISOString();
      return { ok: true, state: next, data: { caseNumber: target.caseNumber, nextFollowUpAt: target.nextFollowUpAt } };
    }
    case 'case_create_human_task': {
      const auth = authorizeAction({ actor, actionType: 'case.create', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      return syncVikunjaTask(state, {
        caseId: String(args.caseId ?? ''),
        title: String(args.title || 'Aufgabe aus Hermes MCP'),
        actionRequired: String(args.actionRequired || 'Handlung erforderlich'),
        dueAt: typeof args.dueAt === 'string' ? args.dueAt : undefined,
        priority: (typeof args.priority === 'number' ? args.priority : 2) as 1 | 2 | 3 | 4,
        idempotencyKey: String(args.idempotencyKey || `mcp-task-${String(args.caseId)}-${String(args.title)}`),
      });
    }
    case 'case_propose_completion': {
      const auth = authorizeAction({ actor, actionType: 'case.create', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      const target = findCase(state, args.caseId);
      if (!target) return { ok: false, state, error: 'Vorgang nicht gefunden.' };
      const check = validateWorkflowTransition(target, 'completed');
      if (!check.allowed) {
        return { ok: false, state, error: `Abschlussvorschlag abgelehnt: ${check.reason}` };
      }
      const next = cloneState(state);
      const reqParams = { caseId: target.id, caseNumber: target.caseNumber, targetState: 'completed' };
      const approval: ApprovalRequest = {
        id: `apr-complete-${Date.now()}`,
        caseId: target.id,
        caseNumber: target.caseNumber,
        actionType: 'case.complete_confirmed',
        tier: 2,
        title: `Abschluss prüfen: ${target.caseNumber} (${target.title})`,
        description: String(args.reason || 'Alle Vorbedingungen erfüllt – menschliche Abschlussfreigabe angefordert.'),
        parameters: reqParams,
        parameterHash: computeParameterHash(reqParams),
        requestedBy: 'Hermes',
        assignedTo: 'Inhaber',
        status: 'pending',
        expiresAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
        createdAt: new Date().toISOString(),
      };
      next.approvals.unshift(approval);
      appendAudit(next, {
        actor,
        action: 'case_propose_completion',
        targetType: 'approval',
        targetId: approval.id,
        summary: `Abschlussfreigabe für ${target.caseNumber} angefordert.`,
        tier: 2,
        outcome: 'allowed',
      });
      return { ok: true, state: next, data: approval };
    }
    case 'project_update_milestone': {
      const auth = authorizeAction({ actor, actionType: 'case.create', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      return updateProjectMilestone(state, {
        projectId: String(args.projectId ?? ''),
        milestoneId: String(args.milestoneId ?? ''),
        completed: Boolean(args.completed),
        proofReference: typeof args.proofReference === 'string' ? args.proofReference : undefined,
        // AI/MCP may NEVER self-verify human quality gates!
        verifiedByHuman: actor === 'Mensch' ? Boolean(args.verifiedByHuman) : false,
      });
    }
    case 'goal_record_progress': {
      const auth = authorizeAction({ actor, actionType: 'case.create', settings: state.settings });
      if (!auth.allowed) return { ok: false, state, error: auth.reason };
      return recordGoalProgress(state, {
        goalId: String(args.goalId ?? ''),
        periodKey: String(args.periodKey ?? ''),
        delta: Number(args.delta ?? 0),
        note: typeof args.note === 'string' ? args.note : undefined,
      });
    }
    case 'case_request_approval': {
      const next = cloneState(state);
      const auth = authorizeAction({ actor, actionType: 'case.create', settings: next.settings });
      if (!auth.allowed) return { ok: false, state: next, error: auth.reason };

      const reqParams = {
        caseId: String(args.caseId ?? 'general'),
        action: String(args.action ?? 'external.send_email'),
      };
      const approval: ApprovalRequest = {
        id: `apr-${Date.now()}`,
        caseId: String(args.caseId ?? ''),
        actionType: reqParams.action,
        tier: 2,
        title: String(args.title ?? 'Externe Rückfrage freigeben'),
        description: String(args.description ?? 'Durch Hermes MCP vorgeschlagene Stufe-2-Aktion.'),
        parameters: reqParams,
        parameterHash: computeParameterHash(reqParams),
        requestedBy: 'Hermes',
        assignedTo: 'Inhaber',
        status: 'pending',
        expiresAt: new Date(Date.now() + 48 * 3600_000).toISOString(),
        createdAt: new Date().toISOString(),
      };
      next.approvals.unshift(approval);
      appendAudit(next, {
        actor,
        action: 'case_request_approval',
        targetType: 'approval',
        targetId: approval.id,
        summary: `Freigabeanfrage „${approval.title}“ erstellt.`,
        tier: 2,
        outcome: 'allowed',
      });
      return { ok: true, state: next, data: approval };
    }
    case 'finance_execute_payment': {
      const next = cloneState(state);
      const auth = authorizeAction({
        actor,
        actionType: 'finance.execute_payment',
        settings: next.settings,
      });
      appendAudit(next, {
        actor,
        action: 'finance.execute_payment',
        targetType: 'security',
        targetId: 'tier-3-guard',
        summary: auth.reason,
        tier: 3,
        outcome: 'blocked',
      });
      return { ok: false, state: next, error: auth.reason };
    }
    default:
      return { ok: false, state, error: `Werkzeug ${toolName} nicht implementiert.` };
  }
}

export function createBackupSnapshot(state: HermesDatabaseState): string {
  const snapshot = {
    exportedAt: new Date().toISOString(),
    app: 'Hermes Cockpit',
    schemaVersion: state.schemaVersion,
    state,
  };
  return JSON.stringify(snapshot, null, 2);
}

export function restoreBackupSnapshot(rawJson: string): { ok: boolean; state?: HermesDatabaseState; error?: string } {
  try {
    const parsed = JSON.parse(rawJson) as { state?: HermesDatabaseState; schemaVersion?: string };
    if (!parsed.state || !Array.isArray(parsed.state.cases) || !parsed.state.settings) {
      return { ok: false, error: 'Ungültiges Backup-Format: Erwartete Hermes-Cockpit-Struktur fehlt.' };
    }
    const restored = cloneState(parsed.state);
    restored.lastBackupAt = new Date().toISOString();
    return { ok: true, state: restored };
  } catch {
    return { ok: false, error: 'Backup konnte nicht gelesen werden (ungültiges JSON).' };
  }
}
