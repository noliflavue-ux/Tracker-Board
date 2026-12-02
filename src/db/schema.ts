import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const schemaMigrations = pgTable('schema_migrations', {
  version: text('version').primaryKey(),
  name: text('name').notNull(),
  appliedAt: timestamp('applied_at', { withTimezone: true }).notNull().defaultNow(),
});

export const systemStateMeta = pgTable(
  'system_state_meta',
  {
    id: integer('id').primaryKey(),
    schemaVersion: text('schema_version').notNull(),
    dataMode: text('data_mode').notNull().default('production'),
    nextCaseSequence: integer('next_case_sequence').notNull().default(1),
    lastBackupAt: timestamp('last_backup_at', { withTimezone: true }).notNull().defaultNow(),
    settingsJson: jsonb('settings_json').notNull(),
    integrationsJson: jsonb('integrations_json').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check('system_state_meta_singleton', sql`${table.id} = 1`),
    check('system_state_meta_data_mode_chk', sql`${table.dataMode} IN ('production', 'demo')`),
  ]
);

export const cases = pgTable(
  'cases',
  {
    id: text('id').primaryKey(),
    caseNumber: text('case_number').notNull(),
    caseTypeId: text('case_type_id').notNull(),
    workflowVersion: text('workflow_version').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    processingStatus: text('processing_status').notNull(),
    workflowState: text('workflow_state').notNull(),
    responsibility: text('responsibility').notNull(),
    urgency: text('urgency').notNull(),
    isOverdue: boolean('is_overdue').notNull().default(false),
    nextStep: text('next_step').notNull().default(''),
    waitingSince: timestamp('waiting_since', { withTimezone: true }),
    waitingOnParty: text('waiting_on_party'),
    nextFollowUpAt: timestamp('next_follow_up_at', { withTimezone: true }),
    suggestedDelayAction: text('suggested_delay_action'),
    metadataJson: jsonb('metadata_json').notNull().default({}),
    itemsJson: jsonb('items_json').notNull().default([]),
    documentLinksJson: jsonb('document_links_json').notNull().default([]),
    relatedCaseIdsJson: jsonb('related_case_ids_json').notNull().default([]),
    projectId: text('project_id'),
    version: integer('version').notNull().default(1),
    isTestData: boolean('is_test_data').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('cases_case_number_uq').on(table.caseNumber),
    check('cases_version_positive_chk', sql`${table.version} >= 1`),
  ]
);

export const caseDeadlines = pgTable('case_deadlines', {
  id: text('id').primaryKey(),
  caseId: text('case_id')
    .notNull()
    .references(() => cases.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  kind: text('kind').notNull(),
  completed: boolean('completed').notNull().default(false),
  confirmedByHuman: boolean('confirmed_by_human').notNull().default(false),
  sourceId: text('source_id'),
});

export const caseEvents = pgTable(
  'case_events',
  {
    id: text('id').primaryKey(),
    caseId: text('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    timestamp: timestamp('timestamp', { withTimezone: true }).notNull(),
    eventOccurredAt: timestamp('event_occurred_at', { withTimezone: true }).notNull(),
    actor: text('actor').notNull(),
    title: text('title').notNull(),
    detail: text('detail').notNull().default(''),
    sourceId: text('source_id'),
    idempotencyKey: text('idempotency_key'),
    previousValue: text('previous_value'),
    newValue: text('new_value'),
  },
  (table) => [uniqueIndex('case_events_idempotency_uq').on(table.idempotencyKey)]
);

export const caseSources = pgTable('case_sources', {
  id: text('id').primaryKey(),
  caseId: text('case_id')
    .notNull()
    .references(() => cases.id, { onDelete: 'cascade' }),
  sourceId: text('source_id').notNull(),
  sourceType: text('source_type').notNull(),
  messageId: text('message_id'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  excerpt: text('excerpt').notNull().default(''),
  extractedField: text('extracted_field').notNull(),
  extractedValue: text('extracted_value').notNull(),
  extractionMethod: text('extraction_method').notNull(),
  modelName: text('model_name'),
  promptVersion: text('prompt_version'),
  validated: boolean('validated').notNull().default(false),
});

export const vikunjaTaskLinks = pgTable(
  'vikunja_task_links',
  {
    id: text('id').primaryKey(),
    caseId: text('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    externalTaskId: text('external_task_id').notNull(),
    externalProjectId: integer('external_project_id'),
    projectTitle: text('project_title').notNull(),
    title: text('title').notNull(),
    actionRequired: text('action_required').notNull().default(''),
    dueAt: timestamp('due_at', { withTimezone: true }),
    priority: integer('priority').notNull().default(2),
    completed: boolean('completed').notNull().default(false),
    manuallyEditedInVikunja: boolean('manually_edited_in_vikunja').notNull().default(false),
    syncStatus: text('sync_status').notNull().default('synced'),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }).notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
  },
  (table) => [
    uniqueIndex('vikunja_task_links_idempotency_uq').on(table.idempotencyKey),
    check('vikunja_task_priority_chk', sql`${table.priority} BETWEEN 1 AND 5`),
  ]
);

export const approvals = pgTable(
  'approvals',
  {
    id: text('id').primaryKey(),
    caseId: text('case_id').references(() => cases.id, { onDelete: 'set null' }),
    caseNumber: text('case_number'),
    actionType: text('action_type').notNull(),
    tier: integer('tier').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    parametersJson: jsonb('parameters_json').notNull().default({}),
    parameterHash: text('parameter_hash').notNull(),
    requestedBy: text('requested_by').notNull(),
    assignedTo: text('assigned_to').notNull(),
    status: text('status').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: text('decided_by'),
    decisionNote: text('decision_note'),
  },
  (table) => [
    check('approvals_tier_chk', sql`${table.tier} IN (1, 2, 3)`),
    check('approvals_status_chk', sql`${table.status} IN ('pending', 'approved', 'rejected', 'expired')`),
  ]
);

export const aiInboxProposals = pgTable(
  'ai_inbox_proposals',
  {
    id: text('id').primaryKey(),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    messageId: text('message_id').notNull(),
    sender: text('sender').notNull(),
    subject: text('subject').notNull(),
    classification: text('classification').notNull(),
    routingStage: text('routing_stage').notNull(),
    modelUsed: text('model_used').notNull(),
    proposedAction: text('proposed_action').notNull(),
    targetCaseId: text('target_case_id').references(() => cases.id, { onDelete: 'set null' }),
    targetCaseNumber: text('target_case_number'),
    caseTypeId: text('case_type_id').notNull(),
    extractedJson: jsonb('extracted_json').notNull().default({}),
    evidenceExcerpt: text('evidence_excerpt').notNull().default(''),
    validationStatus: text('validation_status').notNull(),
    validationMessage: text('validation_message').notNull().default(''),
    status: text('status').notNull(),
    isShadowMode: boolean('is_shadow_mode').notNull().default(true),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decidedBy: text('decided_by'),
  },
  (table) => [
    uniqueIndex('ai_inbox_proposals_message_id_uq').on(table.messageId),
    check('ai_inbox_status_chk', sql`${table.status} IN ('pending', 'accepted', 'rejected', 'quarantined')`),
  ]
);

export const processedMessages = pgTable('processed_messages', {
  messageId: text('message_id').primaryKey(),
  threadId: text('thread_id'),
  inReplyTo: text('in_reply_to'),
  sender: text('sender'),
  subject: text('subject'),
  sourceChannel: text('source_channel').notNull().default('api'),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
});

export const projects = pgTable('projects', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  templateType: text('template_type').notNull(),
  status: text('status').notNull(),
  description: text('description').notNull().default(''),
  productionVersion: text('production_version').notNull().default('v0.1.0'),
  verifiedVersion: text('verified_version'),
  githubRepo: text('github_repo'),
  localPath: text('local_path'),
  blockerNote: text('blocker_note'),
  riskNote: text('risk_note'),
  nextStep: text('next_step').notNull().default(''),
  milestonesJson: jsonb('milestones_json').notNull().default([]),
  linkedCaseIdsJson: jsonb('linked_case_ids_json').notNull().default([]),
  linkedGoalId: text('linked_goal_id'),
  isTestData: boolean('is_test_data').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const goals = pgTable('goals', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  description: text('description').notNull().default(''),
  cadence: text('cadence').notNull(),
  calculationMode: text('calculation_mode').notNull(),
  successCriterion: text('success_criterion').notNull().default(''),
  unit: text('unit').notNull().default(''),
  targetPerPeriod: integer('target_per_period').notNull().default(1),
  totalTarget: integer('total_target').notNull().default(1),
  periodsJson: jsonb('periods_json').notNull().default([]),
  linkedProjectIdsJson: jsonb('linked_project_ids_json').notNull().default([]),
  hermesSuggestion: text('hermes_suggestion'),
  isTestData: boolean('is_test_data').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const jobs = pgTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    status: text('status').notNull().default('queued'),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadSummary: text('payload_summary').notNull(),
    payloadJson: jsonb('payload_json').notNull().default({}),
    sourceRef: text('source_ref'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(5),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull().defaultNow(),
    leaseOwner: text('lease_owner'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    resultProofJson: jsonb('result_proof_json'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('jobs_idempotency_key_uq').on(table.idempotencyKey),
    check('jobs_status_chk', sql`${table.status} IN ('queued', 'running', 'completed', 'failed', 'dead_letter')`),
    check('jobs_attempts_chk', sql`${table.attempts} >= 0 AND ${table.maxAttempts} >= 1`),
  ]
);

export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: text('id').primaryKey(),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: text('aggregate_id').notNull(),
    eventType: text('event_type').notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    payloadJson: jsonb('payload_json').notNull().default({}),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('outbox_events_idempotency_uq').on(table.idempotencyKey),
    check('outbox_status_chk', sql`${table.status} IN ('pending', 'dispatched', 'failed', 'dead_letter')`),
  ]
);

export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    deliveryKey: text('delivery_key').notNull(),
    eventType: text('event_type').notNull(),
    payloadJson: jsonb('payload_json').notNull().default({}),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [uniqueIndex('webhook_deliveries_key_uq').on(table.provider, table.deliveryKey)]
);

export const auditLog = pgTable('audit_log', {
  id: text('id').primaryKey(),
  timestamp: timestamp('timestamp', { withTimezone: true }).notNull().defaultNow(),
  actor: text('actor').notNull(),
  actorRole: text('actor_role').notNull().default('system'),
  actorSubject: text('actor_subject').notNull().default('system'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  summary: text('summary').notNull(),
  tier: integer('tier').notNull().default(1),
  outcome: text('outcome').notNull(),
});

export const authUsers = pgTable(
  'auth_users',
  {
    id: text('id').primaryKey(),
    username: text('username').notNull(),
    displayName: text('display_name').notNull(),
    role: text('role').notNull(),
    passwordHash: text('password_hash').notNull(),
    passwordSalt: text('password_salt').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('auth_users_username_uq').on(table.username),
    check(
      'auth_users_role_chk',
      sql`${table.role} IN ('admin', 'user', 'hermes_agent', 'n8n_service', 'readonly_integration')`
    ),
  ]
);

export const authSessions = pgTable('auth_sessions', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => authUsers.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull().defaultNow(),
});

export const serviceTokens = pgTable(
  'service_tokens',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull(),
    tokenPrefix: text('token_prefix').notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('service_tokens_hash_uq').on(table.tokenHash),
    check(
      'service_tokens_role_chk',
      sql`${table.role} IN ('admin', 'user', 'hermes_agent', 'n8n_service', 'readonly_integration')`
    ),
  ]
);
