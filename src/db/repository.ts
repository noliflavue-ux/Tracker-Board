import fs from 'fs';
import { createEmptyProductionState, createInitialSeedState } from '../engine/seedData';
import type {
  AiInboxProposal,
  ApprovalRequest,
  AuditLogEntry,
  CaseDeadline,
  CaseEvent,
  CaseRecord,
  GoalRecord,
  HermesDatabaseState,
  IntegrationHealth,
  ProcessingJob,
  ProjectRecord,
  SourceEvidence,
  SystemSettings,
  VikunjaTaskLink,
} from '../engine/types';
import type { HermesDatabaseHandle, SqlExecutor } from './client';

export class DatabasePersistenceError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DatabasePersistenceError';
  }
}

export class OptimisticLockConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OptimisticLockConflictError';
  }
}

export interface OutboxEventInput {
  id: string;
  aggregateType: string;
  aggregateId: string;
  eventType: string;
  idempotencyKey: string;
  payloadJson: Record<string, unknown>;
}

export interface PersistOptions {
  expectedCaseVersion?: { caseId: string; version: number };
  outboxEvents?: OutboxEventInput[];
  processedMessageMeta?: {
    messageId: string;
    threadId?: string;
    inReplyTo?: string;
    sender?: string;
    subject?: string;
    sourceChannel?: string;
    receivedAt?: string;
  };
}

export interface PersistentJobRow {
  id: string;
  kind: ProcessingJob['kind'];
  status: ProcessingJob['status'];
  idempotencyKey: string;
  payloadSummary: string;
  payloadJson: Record<string, unknown>;
  sourceRef?: string;
  attempts: number;
  maxAttempts: number;
  deferredCount: number;
  waitingReason?: string;
  nextRunAt: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  resultProof?: Record<string, unknown>;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

function toIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Date) return val.toISOString();
  return new Date(String(val)).toISOString();
}

function toOptionalIso(val: unknown): string | undefined {
  if (!val) return undefined;
  if (val instanceof Date) return val.toISOString();
  return new Date(String(val)).toISOString();
}

function parseJson<T>(val: unknown, fallback: T): T {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'string') {
    try {
      return JSON.parse(val) as T;
    } catch {
      return fallback;
    }
  }
  return val as T;
}

function mergeDefaultSettings(raw: Partial<SystemSettings> | undefined): SystemSettings {
  const defaults = createEmptyProductionState().settings;
  return {
    ...defaults,
    ...(raw ?? {}),
    hiddenNavModules: Array.isArray(raw?.hiddenNavModules) ? raw.hiddenNavModules : defaults.hiddenNavModules,
  };
}

/**
 * Ensures initial metadata row exists without EVER silently overwriting data or swallowing DB errors.
 * Demo data is strictly isolated to explicit demo mode (never initialized in production).
 */
export async function initializeDatabaseState(
  db: HermesDatabaseHandle,
  options: { dataMode: 'production' | 'demo' }
): Promise<HermesDatabaseState> {
  try {
    const existingMeta = await db.sql.query<{ id: number; data_mode: string }>(
      'SELECT id, data_mode FROM system_state_meta WHERE id = 1'
    );
    if (existingMeta.rows.length > 0) {
      return await loadStateFromDb(db);
    }

    const initial =
      options.dataMode === 'demo' ? createInitialSeedState() : createEmptyProductionState();
    initial.dataMode = options.dataMode;

    await persistStateTransactionally(db, initial);
    return await loadStateFromDb(db);
  } catch (err) {
    // CRITICAL P0 RULE: NEVER silently initialize demo data on read/write error!
    throw new DatabasePersistenceError(
      `Datenbank-Initialisierung fehlgeschlagen (${err instanceof Error ? err.message : 'Unbekannter Fehler'})`,
      { cause: err }
    );
  }
}

export async function loadStateFromDb(db: HermesDatabaseHandle): Promise<HermesDatabaseState> {
  try {
    const metaRes = await db.sql.query<Record<string, unknown>>(
      'SELECT * FROM system_state_meta WHERE id = 1'
    );
    if (metaRes.rows.length === 0) {
      throw new DatabasePersistenceError('Datenbank enthält keinen initialisierten Systemzustand (system_state_meta).');
    }
    const meta = metaRes.rows[0];

    const [
      casesRes,
      deadlinesRes,
      eventsRes,
      sourcesRes,
      vikunjaRes,
      approvalsRes,
      inboxRes,
      processedRes,
      projectsRes,
      goalsRes,
      jobsRes,
      auditRes,
    ] = await Promise.all([
      db.sql.query<Record<string, unknown>>('SELECT * FROM cases ORDER BY updated_at DESC, created_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM case_deadlines ORDER BY due_at ASC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM case_events ORDER BY timestamp DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM case_sources ORDER BY received_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM vikunja_task_links ORDER BY last_synced_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM approvals ORDER BY created_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM ai_inbox_proposals ORDER BY received_at DESC'),
      db.sql.query<{ message_id: string }>('SELECT message_id FROM processed_messages ORDER BY processed_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM projects ORDER BY updated_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM goals ORDER BY created_at DESC'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 200'),
      db.sql.query<Record<string, unknown>>('SELECT * FROM audit_log ORDER BY timestamp DESC LIMIT 250'),
    ]);

    const deadlinesByCase = new Map<string, CaseDeadline[]>();
    for (const r of deadlinesRes.rows) {
      const caseId = String(r.case_id);
      const list = deadlinesByCase.get(caseId) ?? [];
      list.push({
        id: String(r.id),
        title: String(r.title),
        dueAt: toIso(r.due_at),
        kind: String(r.kind) as CaseDeadline['kind'],
        completed: Boolean(r.completed),
        confirmedByHuman: Boolean(r.confirmed_by_human),
        sourceId: r.source_id ? String(r.source_id) : undefined,
      });
      deadlinesByCase.set(caseId, list);
    }

    const eventsByCase = new Map<string, CaseEvent[]>();
    for (const r of eventsRes.rows) {
      const caseId = String(r.case_id);
      const list = eventsByCase.get(caseId) ?? [];
      list.push({
        id: String(r.id),
        caseId,
        type: String(r.type) as CaseEvent['type'],
        timestamp: toIso(r.timestamp),
        eventOccurredAt: toIso(r.event_occurred_at),
        actor: String(r.actor) as CaseEvent['actor'],
        title: String(r.title),
        detail: String(r.detail ?? ''),
        sourceId: r.source_id ? String(r.source_id) : undefined,
        idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : undefined,
        previousValue: r.previous_value ? String(r.previous_value) : undefined,
        newValue: r.new_value ? String(r.new_value) : undefined,
      });
      eventsByCase.set(caseId, list);
    }

    const sourcesByCase = new Map<string, SourceEvidence[]>();
    for (const r of sourcesRes.rows) {
      const caseId = String(r.case_id);
      const list = sourcesByCase.get(caseId) ?? [];
      list.push({
        id: String(r.id),
        sourceId: String(r.source_id),
        sourceType: String(r.source_type) as SourceEvidence['sourceType'],
        messageId: r.message_id ? String(r.message_id) : undefined,
        receivedAt: toIso(r.received_at),
        excerpt: String(r.excerpt ?? ''),
        extractedField: String(r.extracted_field),
        extractedValue: String(r.extracted_value),
        extractionMethod: String(r.extraction_method) as SourceEvidence['extractionMethod'],
        modelName: r.model_name ? String(r.model_name) : undefined,
        promptVersion: r.prompt_version ? String(r.prompt_version) : undefined,
        validated: Boolean(r.validated),
      });
      sourcesByCase.set(caseId, list);
    }

    const vikunjaByCase = new Map<string, VikunjaTaskLink[]>();
    for (const r of vikunjaRes.rows) {
      const caseId = String(r.case_id);
      const list = vikunjaByCase.get(caseId) ?? [];
      list.push({
        id: String(r.id),
        caseId,
        externalTaskId: String(r.external_task_id),
        externalProjectId: r.external_project_id != null ? Number(r.external_project_id) : undefined,
        projectTitle: String(r.project_title),
        title: String(r.title),
        actionRequired: String(r.action_required ?? ''),
        dueAt: toOptionalIso(r.due_at),
        priority: Number(r.priority) as VikunjaTaskLink['priority'],
        completed: Boolean(r.completed),
        manuallyEditedInVikunja: Boolean(r.manually_edited_in_vikunja),
        syncStatus: String(r.sync_status) as VikunjaTaskLink['syncStatus'],
        lastSyncedAt: toIso(r.last_synced_at),
        idempotencyKey: String(r.idempotency_key),
      });
      vikunjaByCase.set(caseId, list);
    }

    const loadedCases: CaseRecord[] = casesRes.rows.map((r) => {
      const id = String(r.id);
      return {
        id,
        caseNumber: String(r.case_number),
        caseTypeId: String(r.case_type_id) as CaseRecord['caseTypeId'],
        workflowVersion: String(r.workflow_version),
        title: String(r.title),
        description: String(r.description ?? ''),
        processingStatus: String(r.processing_status) as CaseRecord['processingStatus'],
        workflowState: String(r.workflow_state),
        responsibility: String(r.responsibility) as CaseRecord['responsibility'],
        urgency: String(r.urgency) as CaseRecord['urgency'],
        isOverdue: Boolean(r.is_overdue),
        nextStep: String(r.next_step ?? ''),
        waitingSince: toOptionalIso(r.waiting_since),
        waitingOnParty: r.waiting_on_party ? String(r.waiting_on_party) : undefined,
        nextFollowUpAt: toOptionalIso(r.next_follow_up_at),
        suggestedDelayAction: r.suggested_delay_action ? String(r.suggested_delay_action) : undefined,
        metadata: parseJson(r.metadata_json, {}),
        items: parseJson(r.items_json, []),
        deadlines: deadlinesByCase.get(id) ?? [],
        events: eventsByCase.get(id) ?? [],
        sources: sourcesByCase.get(id) ?? [],
        taskLinks: vikunjaByCase.get(id) ?? [],
        documentLinks: parseJson(r.document_links_json, []),
        relatedCaseIds: parseJson(r.related_case_ids_json, []),
        projectId: r.project_id ? String(r.project_id) : undefined,
        version: Number(r.version),
        createdAt: toIso(r.created_at),
        updatedAt: toIso(r.updated_at),
        isTestData: Boolean(r.is_test_data),
      };
    });

    const loadedApprovals: ApprovalRequest[] = approvalsRes.rows.map((r) => ({
      id: String(r.id),
      caseId: r.case_id ? String(r.case_id) : undefined,
      caseNumber: r.case_number ? String(r.case_number) : undefined,
      actionType: String(r.action_type),
      tier: Number(r.tier) as ApprovalRequest['tier'],
      title: String(r.title),
      description: String(r.description ?? ''),
      parameters: parseJson(r.parameters_json, {}),
      parameterHash: String(r.parameter_hash),
      requestedBy: String(r.requested_by) as ApprovalRequest['requestedBy'],
      assignedTo: String(r.assigned_to),
      status: String(r.status) as ApprovalRequest['status'],
      expiresAt: toIso(r.expires_at),
      createdAt: toIso(r.created_at),
      decidedAt: toOptionalIso(r.decided_at),
      decisionNote: r.decision_note ? String(r.decision_note) : undefined,
    }));

    const loadedInbox: AiInboxProposal[] = inboxRes.rows.map((r) => ({
      id: String(r.id),
      receivedAt: toIso(r.received_at),
      messageId: String(r.message_id),
      sender: String(r.sender),
      subject: String(r.subject),
      classification: String(r.classification),
      routingStage: String(r.routing_stage) as AiInboxProposal['routingStage'],
      modelUsed: String(r.model_used),
      proposedAction: String(r.proposed_action) as AiInboxProposal['proposedAction'],
      targetCaseId: r.target_case_id ? String(r.target_case_id) : undefined,
      targetCaseNumber: r.target_case_number ? String(r.target_case_number) : undefined,
      caseTypeId: String(r.case_type_id) as AiInboxProposal['caseTypeId'],
      extractedJson: parseJson(r.extracted_json, {}),
      evidenceExcerpt: String(r.evidence_excerpt ?? ''),
      validationStatus: String(r.validation_status) as AiInboxProposal['validationStatus'],
      validationMessage: String(r.validation_message ?? ''),
      status: String(r.status) as AiInboxProposal['status'],
      isShadowMode: Boolean(r.is_shadow_mode),
      decidedAt: toOptionalIso(r.decided_at),
      decidedBy: r.decided_by ? String(r.decided_by) : undefined,
    }));

    const loadedProjects: ProjectRecord[] = projectsRes.rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      templateType: String(r.template_type) as ProjectRecord['templateType'],
      status: String(r.status) as ProjectRecord['status'],
      description: String(r.description ?? ''),
      productionVersion: String(r.production_version ?? 'v0.1.0'),
      verifiedVersion: r.verified_version ? String(r.verified_version) : undefined,
      githubRepo: r.github_repo ? String(r.github_repo) : undefined,
      localPath: r.local_path ? String(r.local_path) : undefined,
      blockerNote: r.blocker_note ? String(r.blocker_note) : undefined,
      riskNote: r.risk_note ? String(r.risk_note) : undefined,
      nextStep: String(r.next_step ?? ''),
      milestones: parseJson(r.milestones_json, []),
      linkedCaseIds: parseJson(r.linked_case_ids_json, []),
      linkedGoalId: r.linked_goal_id ? String(r.linked_goal_id) : undefined,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
      isTestData: Boolean(r.is_test_data),
    }));

    const loadedGoals: GoalRecord[] = goalsRes.rows.map((r) => ({
      id: String(r.id),
      title: String(r.title),
      description: String(r.description ?? ''),
      cadence: String(r.cadence) as GoalRecord['cadence'],
      calculationMode: String(r.calculation_mode) as GoalRecord['calculationMode'],
      successCriterion: String(r.success_criterion ?? ''),
      unit: String(r.unit ?? ''),
      targetPerPeriod: Number(r.target_per_period),
      totalTarget: Number(r.total_target),
      periods: parseJson(r.periods_json, []),
      linkedProjectIds: parseJson(r.linked_project_ids_json, []),
      hermesSuggestion: r.hermes_suggestion ? String(r.hermes_suggestion) : undefined,
      createdAt: toIso(r.created_at),
      isTestData: Boolean(r.is_test_data),
    }));

    const loadedJobs: ProcessingJob[] = jobsRes.rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind) as ProcessingJob['kind'],
      status: String(r.status) as ProcessingJob['status'],
      idempotencyKey: String(r.idempotency_key),
      attempts: Number(r.attempts),
      maxAttempts: Number(r.max_attempts),
      deferredCount: Number(r.deferred_count ?? 0),
      waitingReason: r.waiting_reason ? String(r.waiting_reason) : undefined,
      payloadSummary: String(r.payload_summary),
      payloadJson: parseJson(r.payload_json, {}),
      sourceRef: r.source_ref ? String(r.source_ref) : undefined,
      nextRunAt: toOptionalIso(r.next_run_at),
      leaseOwner: r.lease_owner ? String(r.lease_owner) : undefined,
      leaseExpiresAt: toOptionalIso(r.lease_expires_at),
      resultProof: r.result_proof_json ? parseJson(r.result_proof_json, undefined) : undefined,
      lastError: r.last_error ? String(r.last_error) : undefined,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    }));

    const loadedAudit: AuditLogEntry[] = auditRes.rows.map((r) => ({
      id: String(r.id),
      timestamp: toIso(r.timestamp),
      actor: String(r.actor) as AuditLogEntry['actor'],
      actorRole: r.actor_role ? (String(r.actor_role) as AuditLogEntry['actorRole']) : undefined,
      actorSubject: r.actor_subject ? String(r.actor_subject) : undefined,
      action: String(r.action),
      targetType: String(r.target_type) as AuditLogEntry['targetType'],
      targetId: String(r.target_id),
      summary: String(r.summary),
      tier: Number(r.tier) as AuditLogEntry['tier'],
      outcome: String(r.outcome) as AuditLogEntry['outcome'],
    }));

    return {
      schemaVersion: String(meta.schema_version),
      dataMode: (String(meta.data_mode) as 'production' | 'demo') || 'production',
      nextCaseSequence: Number(meta.next_case_sequence),
      lastBackupAt: toIso(meta.last_backup_at),
      settings: mergeDefaultSettings(parseJson(meta.settings_json, {})),
      integrations: parseJson<IntegrationHealth[]>(meta.integrations_json, []),
      cases: loadedCases,
      approvals: loadedApprovals,
      aiInbox: loadedInbox,
      projects: loadedProjects,
      goals: loadedGoals,
      jobs: loadedJobs,
      auditLog: loadedAudit,
      processedMessageIds: processedRes.rows.map((r) => r.message_id),
    };
  } catch (err) {
    if (err instanceof DatabasePersistenceError) throw err;
    throw new DatabasePersistenceError(
      `Datenbank-Lesevorgang fehlgeschlagen: ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
      { cause: err }
    );
  }
}

async function upsertStateInsideTx(
  tx: SqlExecutor,
  state: HermesDatabaseState,
  options: PersistOptions = {}
): Promise<void> {
  // Enforce SQL-level Optimistic Locking when expectedCaseVersion is supplied
  if (options.expectedCaseVersion) {
    const lockRes = await tx.query<{ version: number }>(
      'SELECT version FROM cases WHERE id = $1 FOR UPDATE',
      [options.expectedCaseVersion.caseId]
    );
    if (lockRes.rows.length > 0 && Number(lockRes.rows[0].version) !== options.expectedCaseVersion.version) {
      throw new OptimisticLockConflictError(
        `Datenbank-Versionskonflikt (Optimistic Locking): Erwartet v${options.expectedCaseVersion.version}, gespeichert v${lockRes.rows[0].version}.`
      );
    }
  }

  // Upsert singleton meta
  await tx.query(
    `INSERT INTO system_state_meta
      (id, schema_version, data_mode, next_case_sequence, last_backup_at, settings_json, integrations_json, updated_at)
     VALUES (1, $1, $2, $3, $4, $5::jsonb, $6::jsonb, NOW())
     ON CONFLICT (id) DO UPDATE SET
      schema_version = EXCLUDED.schema_version,
      data_mode = EXCLUDED.data_mode,
      next_case_sequence = EXCLUDED.next_case_sequence,
      last_backup_at = EXCLUDED.last_backup_at,
      settings_json = EXCLUDED.settings_json,
      integrations_json = EXCLUDED.integrations_json,
      updated_at = NOW()`,
    [
      state.schemaVersion || '2.0.0',
      state.dataMode ?? 'production',
      Math.max(1, state.nextCaseSequence),
      state.lastBackupAt || new Date().toISOString(),
      JSON.stringify(state.settings),
      JSON.stringify(state.integrations),
    ]
  );

  // Upsert cases + normalized children
  for (const c of state.cases) {
    await tx.query(
      `INSERT INTO cases
        (id, case_number, case_type_id, workflow_version, title, description, processing_status, workflow_state,
         responsibility, urgency, is_overdue, next_step, waiting_since, waiting_on_party, next_follow_up_at,
         suggested_delay_action, metadata_json, items_json, document_links_json, related_case_ids_json,
         project_id, version, is_test_data, created_at, updated_at)
       VALUES
        ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21,$22,$23,$24,$25)
       ON CONFLICT (id) DO UPDATE SET
        case_number = EXCLUDED.case_number,
        case_type_id = EXCLUDED.case_type_id,
        workflow_version = EXCLUDED.workflow_version,
        title = EXCLUDED.title,
        description = EXCLUDED.description,
        processing_status = EXCLUDED.processing_status,
        workflow_state = EXCLUDED.workflow_state,
        responsibility = EXCLUDED.responsibility,
        urgency = EXCLUDED.urgency,
        is_overdue = EXCLUDED.is_overdue,
        next_step = EXCLUDED.next_step,
        waiting_since = EXCLUDED.waiting_since,
        waiting_on_party = EXCLUDED.waiting_on_party,
        next_follow_up_at = EXCLUDED.next_follow_up_at,
        suggested_delay_action = EXCLUDED.suggested_delay_action,
        metadata_json = EXCLUDED.metadata_json,
        items_json = EXCLUDED.items_json,
        document_links_json = EXCLUDED.document_links_json,
        related_case_ids_json = EXCLUDED.related_case_ids_json,
        project_id = EXCLUDED.project_id,
        version = EXCLUDED.version,
        is_test_data = EXCLUDED.is_test_data,
        updated_at = EXCLUDED.updated_at`,
      [
        c.id,
        c.caseNumber,
        c.caseTypeId,
        c.workflowVersion,
        c.title,
        c.description,
        c.processingStatus,
        c.workflowState,
        c.responsibility,
        c.urgency,
        c.isOverdue,
        c.nextStep,
        c.waitingSince ?? null,
        c.waitingOnParty ?? null,
        c.nextFollowUpAt ?? null,
        c.suggestedDelayAction ?? null,
        JSON.stringify(c.metadata ?? {}),
        JSON.stringify(c.items ?? []),
        JSON.stringify(c.documentLinks ?? []),
        JSON.stringify(c.relatedCaseIds ?? []),
        c.projectId ?? null,
        c.version,
        Boolean(c.isTestData),
        c.createdAt,
        c.updatedAt,
      ]
    );

    for (const d of c.deadlines) {
      await tx.query(
        `INSERT INTO case_deadlines (id, case_id, title, due_at, kind, completed, confirmed_by_human, source_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           due_at = EXCLUDED.due_at,
           kind = EXCLUDED.kind,
           completed = EXCLUDED.completed,
           confirmed_by_human = EXCLUDED.confirmed_by_human,
           source_id = EXCLUDED.source_id`,
        [d.id, c.id, d.title, d.dueAt, d.kind, d.completed, d.confirmedByHuman, d.sourceId ?? null]
      );
    }

    for (const ev of c.events) {
      await tx.query(
        `INSERT INTO case_events
          (id, case_id, type, timestamp, event_occurred_at, actor, title, detail, source_id, idempotency_key, previous_value, new_value)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO NOTHING`,
        [
          ev.id,
          c.id,
          ev.type,
          ev.timestamp,
          ev.eventOccurredAt || ev.timestamp,
          ev.actor,
          ev.title,
          ev.detail,
          ev.sourceId ?? null,
          ev.idempotencyKey ?? null,
          ev.previousValue ?? null,
          ev.newValue ?? null,
        ]
      );
    }

    for (const src of c.sources) {
      await tx.query(
        `INSERT INTO case_sources
          (id, case_id, source_id, source_type, message_id, received_at, excerpt, extracted_field, extracted_value, extraction_method, model_name, prompt_version, validated)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO NOTHING`,
        [
          src.id,
          c.id,
          src.sourceId,
          src.sourceType,
          src.messageId ?? null,
          src.receivedAt,
          src.excerpt,
          src.extractedField,
          src.extractedValue,
          src.extractionMethod,
          src.modelName ?? null,
          src.promptVersion ?? null,
          src.validated,
        ]
      );
    }

    for (const link of c.taskLinks) {
      await tx.query(
        `INSERT INTO vikunja_task_links
          (id, case_id, external_task_id, external_project_id, project_title, title, action_required, due_at, priority,
           completed, manually_edited_in_vikunja, sync_status, last_synced_at, idempotency_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (idempotency_key) DO UPDATE SET
           external_task_id = EXCLUDED.external_task_id,
           external_project_id = EXCLUDED.external_project_id,
           project_title = EXCLUDED.project_title,
           title = EXCLUDED.title,
           action_required = EXCLUDED.action_required,
           due_at = EXCLUDED.due_at,
           priority = EXCLUDED.priority,
           completed = EXCLUDED.completed,
           manually_edited_in_vikunja = EXCLUDED.manually_edited_in_vikunja,
           sync_status = EXCLUDED.sync_status,
           last_synced_at = EXCLUDED.last_synced_at`,
        [
          link.id,
          c.id,
          link.externalTaskId,
          link.externalProjectId ?? null,
          link.projectTitle,
          link.title,
          link.actionRequired,
          link.dueAt ?? null,
          link.priority,
          link.completed,
          link.manuallyEditedInVikunja,
          link.syncStatus,
          link.lastSyncedAt,
          link.idempotencyKey,
        ]
      );
    }
  }

  for (const apr of state.approvals) {
    await tx.query(
      `INSERT INTO approvals
        (id, case_id, case_number, action_type, tier, title, description, parameters_json, parameter_hash,
         requested_by, assigned_to, status, expires_at, created_at, decided_at, decision_note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        decided_at = EXCLUDED.decided_at,
        decision_note = EXCLUDED.decision_note`,
      [
        apr.id,
        apr.caseId && state.cases.some((c) => c.id === apr.caseId) ? apr.caseId : null,
        apr.caseNumber ?? null,
        apr.actionType,
        apr.tier,
        apr.title,
        apr.description,
        JSON.stringify(apr.parameters ?? {}),
        apr.parameterHash,
        apr.requestedBy,
        apr.assignedTo,
        apr.status,
        apr.expiresAt,
        apr.createdAt,
        apr.decidedAt ?? null,
        apr.decisionNote ?? null,
      ]
    );
  }

  for (const prop of state.aiInbox) {
    const safeTargetCaseId =
      prop.targetCaseId && state.cases.some((c) => c.id === prop.targetCaseId) ? prop.targetCaseId : null;
    await tx.query(
      `INSERT INTO ai_inbox_proposals
        (id, received_at, message_id, sender, subject, classification, routing_stage, model_used,
         proposed_action, target_case_id, target_case_number, case_type_id, extracted_json,
         evidence_excerpt, validation_status, validation_message, status, is_shadow_mode, decided_at, decided_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20)
       ON CONFLICT (message_id) DO UPDATE SET
        status = EXCLUDED.status,
        target_case_id = EXCLUDED.target_case_id,
        target_case_number = EXCLUDED.target_case_number,
        decided_at = EXCLUDED.decided_at,
        decided_by = EXCLUDED.decided_by`,
      [
        prop.id,
        prop.receivedAt,
        prop.messageId,
        prop.sender,
        prop.subject,
        prop.classification,
        prop.routingStage,
        prop.modelUsed,
        prop.proposedAction,
        safeTargetCaseId,
        prop.targetCaseNumber ?? null,
        prop.caseTypeId,
        JSON.stringify(prop.extractedJson ?? {}),
        prop.evidenceExcerpt,
        prop.validationStatus,
        prop.validationMessage,
        prop.status,
        prop.isShadowMode,
        prop.decidedAt ?? null,
        prop.decidedBy ?? null,
      ]
    );
  }

  for (const msgId of state.processedMessageIds) {
    const meta = options.processedMessageMeta?.messageId === msgId ? options.processedMessageMeta : undefined;
    await tx.query(
      `INSERT INTO processed_messages (message_id, thread_id, in_reply_to, sender, subject, source_channel, received_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (message_id) DO NOTHING`,
      [
        msgId,
        meta?.threadId ?? null,
        meta?.inReplyTo ?? null,
        meta?.sender ?? null,
        meta?.subject ?? null,
        meta?.sourceChannel ?? 'api',
        meta?.receivedAt ?? new Date().toISOString(),
      ]
    );
  }

  for (const p of state.projects) {
    await tx.query(
      `INSERT INTO projects
        (id, title, template_type, status, description, production_version, verified_version, github_repo, local_path,
         blocker_note, risk_note, next_step, milestones_json, linked_case_ids_json, linked_goal_id, is_test_data, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16,$17,$18)
       ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        verified_version = EXCLUDED.verified_version,
        blocker_note = EXCLUDED.blocker_note,
        next_step = EXCLUDED.next_step,
        milestones_json = EXCLUDED.milestones_json,
        linked_case_ids_json = EXCLUDED.linked_case_ids_json,
        updated_at = EXCLUDED.updated_at`,
      [
        p.id,
        p.title,
        p.templateType,
        p.status,
        p.description,
        p.productionVersion,
        p.verifiedVersion ?? null,
        p.githubRepo ?? null,
        p.localPath ?? null,
        p.blockerNote ?? null,
        p.riskNote ?? null,
        p.nextStep,
        JSON.stringify(p.milestones ?? []),
        JSON.stringify(p.linkedCaseIds ?? []),
        p.linkedGoalId ?? null,
        Boolean(p.isTestData),
        p.createdAt,
        p.updatedAt,
      ]
    );
  }

  for (const g of state.goals) {
    await tx.query(
      `INSERT INTO goals
        (id, title, description, cadence, calculation_mode, success_criterion, unit, target_per_period, total_target,
         periods_json, linked_project_ids_json, hermes_suggestion, is_test_data, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14)
       ON CONFLICT (id) DO UPDATE SET
        periods_json = EXCLUDED.periods_json,
        hermes_suggestion = EXCLUDED.hermes_suggestion`,
      [
        g.id,
        g.title,
        g.description,
        g.cadence,
        g.calculationMode,
        g.successCriterion,
        g.unit,
        g.targetPerPeriod,
        g.totalTarget,
        JSON.stringify(g.periods ?? []),
        JSON.stringify(g.linkedProjectIds ?? []),
        g.hermesSuggestion ?? null,
        Boolean(g.isTestData),
        g.createdAt,
      ]
    );
  }

  for (const j of state.jobs) {
    const idem = j.idempotencyKey || j.id;
    await tx.query(
      `INSERT INTO jobs
        (id, kind, status, idempotency_key, payload_summary, payload_json, source_ref, attempts, max_attempts,
         next_run_at, lease_owner, lease_expires_at, result_proof_json, last_error, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)
       ON CONFLICT (idempotency_key) DO UPDATE SET
        status = EXCLUDED.status,
        attempts = EXCLUDED.attempts,
        next_run_at = EXCLUDED.next_run_at,
        lease_owner = EXCLUDED.lease_owner,
        lease_expires_at = EXCLUDED.lease_expires_at,
        result_proof_json = COALESCE(EXCLUDED.result_proof_json, jobs.result_proof_json),
        last_error = EXCLUDED.last_error,
        updated_at = EXCLUDED.updated_at`,
      [
        j.id,
        j.kind,
        j.status,
        idem,
        j.payloadSummary,
        JSON.stringify(j.payloadJson ?? {}),
        j.sourceRef ?? null,
        j.attempts,
        j.maxAttempts,
        j.nextRunAt ?? j.createdAt,
        j.leaseOwner ?? null,
        j.leaseExpiresAt ?? null,
        j.resultProof ? JSON.stringify(j.resultProof) : null,
        j.lastError ?? null,
        j.createdAt,
        j.updatedAt,
      ]
    );
  }

  for (const a of state.auditLog) {
    await tx.query(
      `INSERT INTO audit_log
        (id, timestamp, actor, actor_role, actor_subject, action, target_type, target_id, summary, tier, outcome)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       ON CONFLICT (id) DO NOTHING`,
      [
        a.id,
        a.timestamp,
        a.actor,
        a.actorRole ?? 'system',
        a.actorSubject ?? 'system',
        a.action,
        a.targetType,
        a.targetId,
        a.summary,
        a.tier,
        a.outcome,
      ]
    );
  }

  // Transactional Outbox events written inside the SAME PostgreSQL transaction
  for (const ob of options.outboxEvents ?? []) {
    await tx.query(
      `INSERT INTO outbox_events
        (id, aggregate_type, aggregate_id, event_type, idempotency_key, payload_json, status, attempts, next_run_at)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,'pending',0,NOW())
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [ob.id, ob.aggregateType, ob.aggregateId, ob.eventType, ob.idempotencyKey, JSON.stringify(ob.payloadJson)]
    );
  }
}

export async function persistStateTransactionally(
  db: HermesDatabaseHandle,
  state: HermesDatabaseState,
  options: PersistOptions = {}
): Promise<void> {
  try {
    await db.sql.transaction(async (tx) => {
      await upsertStateInsideTx(tx, state, options);
    });
  } catch (err) {
    if (err instanceof OptimisticLockConflictError) throw err;
    throw new DatabasePersistenceError(
      `Speichern in PostgreSQL fehlgeschlagen (Transaktion zurückgerollt): ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
      { cause: err }
    );
  }
}

export async function replaceAllDataTransactionally(
  db: HermesDatabaseHandle,
  state: HermesDatabaseState
): Promise<void> {
  try {
    await db.sql.transaction(async (tx) => {
      await tx.exec(`
        DELETE FROM case_deadlines;
        DELETE FROM case_events;
        DELETE FROM case_sources;
        DELETE FROM vikunja_task_links;
        DELETE FROM approvals;
        DELETE FROM ai_inbox_proposals;
        DELETE FROM processed_messages;
        DELETE FROM cases;
        DELETE FROM projects;
        DELETE FROM goals;
        DELETE FROM jobs;
        DELETE FROM outbox_events;
        DELETE FROM audit_log;
      `);
      await upsertStateInsideTx(tx, state);
    });
  } catch (err) {
    throw new DatabasePersistenceError(
      `Vollständige Datenübernahme fehlgeschlagen (Transaktion zurückgerollt): ${err instanceof Error ? err.message : 'Unbekannter Fehler'}`,
      { cause: err }
    );
  }
}

// ============================================================================
// Persistent Job Queue Operations (Atomic Claim, Leases, Backoff, DLQ, Proof)
// ============================================================================

export async function enqueuePersistentJob(
  db: HermesDatabaseHandle,
  input: {
    id: string;
    kind: ProcessingJob['kind'];
    idempotencyKey: string;
    payloadSummary: string;
    payloadJson: Record<string, unknown>;
    sourceRef?: string;
    maxAttempts?: number;
    nextRunAt?: string;
  }
): Promise<{ inserted: boolean; jobId: string }> {
  const now = new Date().toISOString();
  const res = await db.sql.query<{ id: string }>(
    `INSERT INTO jobs
      (id, kind, status, idempotency_key, payload_summary, payload_json, source_ref, attempts, max_attempts, next_run_at, created_at, updated_at)
     VALUES ($1,$2,'queued',$3,$4,$5::jsonb,$6,0,$7,$8,$9,$9)
     ON CONFLICT (idempotency_key) DO NOTHING
     RETURNING id`,
    [
      input.id,
      input.kind,
      input.idempotencyKey,
      input.payloadSummary,
      JSON.stringify(input.payloadJson),
      input.sourceRef ?? null,
      input.maxAttempts ?? 5,
      input.nextRunAt ?? now,
      now,
    ]
  );
  return { inserted: res.rows.length > 0, jobId: res.rows[0]?.id ?? input.id };
}

export async function claimNextDueJob(
  db: HermesDatabaseHandle,
  leaseOwner: string,
  leaseDurationMs = 60_000
): Promise<PersistentJobRow | null> {
  return db.sql.transaction(async (tx) => {
    const nowIso = new Date().toISOString();
    const leaseUntilIso = new Date(Date.now() + leaseDurationMs).toISOString();

    // Recover expired leases from crashed workers back to queued (if attempts < max_attempts)
    await tx.query(
      `UPDATE jobs
       SET status = CASE WHEN attempts >= max_attempts THEN 'dead_letter' ELSE 'queued' END,
           lease_owner = NULL,
           lease_expires_at = NULL,
           last_error = COALESCE(last_error, 'Worker-Lease abgelaufen – automatisch zur Wiederaufnahme freigegeben.'),
           updated_at = $1
       WHERE status = 'running' AND lease_expires_at IS NOT NULL AND lease_expires_at < $1`,
      [nowIso]
    );

    const candidate = await tx.query<Record<string, unknown>>(
      `SELECT * FROM jobs
       WHERE status IN ('queued', 'waiting_for_service') AND next_run_at <= $1
       ORDER BY next_run_at ASC, created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`,
      [nowIso]
    );

    if (candidate.rows.length === 0) return null;
    const row = candidate.rows[0];
    const claimed = await tx.query<Record<string, unknown>>(
      `UPDATE jobs
       SET status = 'running',
           attempts = attempts + 1,
           lease_owner = $2,
           lease_expires_at = $3,
           updated_at = $4
       WHERE id = $1
       RETURNING *`,
      [row.id, leaseOwner, leaseUntilIso, nowIso]
    );

    const r = claimed.rows[0];
    return {
      id: String(r.id),
      kind: String(r.kind) as ProcessingJob['kind'],
      status: String(r.status) as ProcessingJob['status'],
      idempotencyKey: String(r.idempotency_key),
      payloadSummary: String(r.payload_summary),
      payloadJson: parseJson(r.payload_json, {}),
      sourceRef: r.source_ref ? String(r.source_ref) : undefined,
      attempts: Number(r.attempts),
      maxAttempts: Number(r.max_attempts),
      deferredCount: Number(r.deferred_count ?? 0),
      waitingReason: r.waiting_reason ? String(r.waiting_reason) : undefined,
      nextRunAt: toIso(r.next_run_at),
      leaseOwner: r.lease_owner ? String(r.lease_owner) : undefined,
      leaseExpiresAt: toOptionalIso(r.lease_expires_at),
      resultProof: r.result_proof_json ? parseJson(r.result_proof_json, undefined) : undefined,
      lastError: r.last_error ? String(r.last_error) : undefined,
      createdAt: toIso(r.created_at),
      updatedAt: toIso(r.updated_at),
    };
  });
}

export async function markJobCompletedWithProof(
  db: HermesDatabaseHandle,
  jobId: string,
  proof: Record<string, unknown>
): Promise<void> {
  if (!proof || Object.keys(proof).length === 0) {
    throw new Error('Auftrag darf nicht ohne konkreten Verarbeitungsnachweis als completed markiert werden.');
  }
  await db.sql.query(
    `UPDATE jobs
     SET status = 'completed',
         lease_owner = NULL,
         lease_expires_at = NULL,
         result_proof_json = $2::jsonb,
         last_error = NULL,
         updated_at = NOW()
     WHERE id = $1`,
    [jobId, JSON.stringify({ ...proof, verifiedAt: new Date().toISOString() })]
  );
}

export async function markJobFailedWithBackoff(
  db: HermesDatabaseHandle,
  jobId: string,
  errorMessage: string,
  baseBackoffMs = 5_000
): Promise<{ status: 'queued' | 'dead_letter'; nextRunAt: string }> {
  const res = await db.sql.query<{ attempts: number; max_attempts: number }>(
    'SELECT attempts, max_attempts FROM jobs WHERE id = $1',
    [jobId]
  );
  if (res.rows.length === 0) {
    throw new Error(`Auftrag ${jobId} nicht gefunden.`);
  }
  const attempts = Number(res.rows[0].attempts);
  const maxAttempts = Number(res.rows[0].max_attempts);
  const exhausted = attempts >= maxAttempts;
  const delayMs = Math.min(300_000, baseBackoffMs * Math.pow(2, Math.max(0, attempts - 1)));
  const nextRunAt = new Date(Date.now() + delayMs).toISOString();
  const nextStatus: 'queued' | 'dead_letter' = exhausted ? 'dead_letter' : 'queued';

  await db.sql.query(
    `UPDATE jobs
     SET status = $2,
         lease_owner = NULL,
         lease_expires_at = NULL,
         next_run_at = $3,
         last_error = $4,
         updated_at = NOW()
     WHERE id = $1`,
    [jobId, nextStatus, nextRunAt, errorMessage]
  );
  return { status: nextStatus, nextRunAt };
}

/**
 * Defers a job when an external/local service (e.g. Mac mini Ollama server powered off for days)
 * is temporarily unreachable WITHOUT consuming permanent error attempts or moving to dead_letter!
 */
export async function deferJobForServiceOutage(
  db: HermesDatabaseHandle,
  jobId: string,
  reason: string,
  retryDelayMs = 60_000
): Promise<{ status: 'waiting_for_service'; deferredCount: number; nextRunAt: string }> {
  const nextRunAt = new Date(Date.now() + Math.max(50, retryDelayMs)).toISOString();
  const res = await db.sql.query<{ deferred_count: number }>(
    `UPDATE jobs
     SET status = 'waiting_for_service',
         attempts = GREATEST(0, attempts - 1),
         deferred_count = deferred_count + 1,
         waiting_reason = $2,
         last_error = $2,
         lease_owner = NULL,
         lease_expires_at = NULL,
         next_run_at = $3,
         updated_at = NOW()
     WHERE id = $1
     RETURNING deferred_count`,
    [jobId, reason, nextRunAt]
  );
  return {
    status: 'waiting_for_service',
    deferredCount: Number(res.rows[0]?.deferred_count ?? 1),
    nextRunAt,
  };
}

export async function requeueJobForManualRetry(
  db: HermesDatabaseHandle,
  jobId: string
): Promise<boolean> {
  const nowIso = new Date().toISOString();
  const res = await db.sql.query(
    `UPDATE jobs
     SET status = 'queued',
         attempts = CASE WHEN status = 'dead_letter' THEN 0 ELSE attempts END,
         next_run_at = $2,
         lease_owner = NULL,
         lease_expires_at = NULL,
         updated_at = $2
     WHERE id = $1 AND status <> 'completed'`,
    [jobId, nowIso]
  );
  return res.rowCount > 0;
}

export async function recordWebhookDeliveryIfNew(
  db: HermesDatabaseHandle,
  provider: string,
  deliveryKey: string,
  eventType: string,
  payloadJson: Record<string, unknown>
): Promise<{ duplicate: boolean; id: string }> {
  const id = `wh-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const res = await db.sql.query<{ id: string }>(
    `INSERT INTO webhook_deliveries (id, provider, delivery_key, event_type, payload_json, processed_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,NOW())
     ON CONFLICT (provider, delivery_key) DO NOTHING
     RETURNING id`,
    [id, provider, deliveryKey, eventType, JSON.stringify(payloadJson)]
  );
  return { duplicate: res.rows.length === 0, id: res.rows[0]?.id ?? deliveryKey };
}

// ============================================================================
// Validated Legacy JSON Import (hermes-state.json -> PostgreSQL)
// ============================================================================

export async function importLegacyJsonFile(
  db: HermesDatabaseHandle,
  jsonFilePath: string
): Promise<{ importedCases: number; importedProjects: number; importedGoals: number }> {
  if (!fs.existsSync(jsonFilePath)) {
    throw new Error(`JSON-Datei nicht gefunden: ${jsonFilePath}`);
  }
  const raw = fs.readFileSync(jsonFilePath, 'utf-8');
  let parsed: HermesDatabaseState;
  try {
    const candidate = JSON.parse(raw) as HermesDatabaseState & { state?: HermesDatabaseState };
    parsed = candidate.state && Array.isArray(candidate.state.cases) ? candidate.state : candidate;
  } catch {
    throw new Error('Ungültiges JSON-Format in der Importdatei.');
  }

  if (!parsed || !Array.isArray(parsed.cases) || !parsed.settings) {
    throw new Error('Importdatei entspricht nicht dem Hermes-Cockpit-Datenformat.');
  }

  parsed.settings = mergeDefaultSettings(parsed.settings);
  parsed.schemaVersion = '2.0.0';

  await replaceAllDataTransactionally(db, parsed);
  return {
    importedCases: parsed.cases.length,
    importedProjects: (parsed.projects ?? []).length,
    importedGoals: (parsed.goals ?? []).length,
  };
}
