export type CaseTypeId =
  | 'order'
  | 'return'
  | 'invoice'
  | 'family_school'
  | 'home_energy'
  | 'real_estate'
  | 'contract'
  | 'it_tech'
  | 'general';

export type ProcessingStatus =
  | 'Neu'
  | 'Prüfung erforderlich'
  | 'Aktion durch mich erforderlich'
  | 'Aktion durch Hermes erforderlich'
  | 'Warte auf Dritte'
  | 'Geplant'
  | 'In Bearbeitung'
  | 'Blockiert'
  | 'Abgeschlossen'
  | 'Storniert'
  | 'Archiviert';

export type Responsibility = 'Mensch' | 'Hermes' | 'Dritte';

export type Urgency = 'Niedrig' | 'Normal' | 'Hoch' | 'Kritisch';

export type AiOperatingMode = 'LOCAL_ONLY' | 'HYBRID' | 'CLOUD';

export type PermissionTier = 1 | 2 | 3;

export type AuthRole =
  | 'admin'
  | 'user'
  | 'hermes_agent'
  | 'n8n_service'
  | 'readonly_integration';

export interface AuthIdentity {
  subject: string;
  username: string;
  displayName: string;
  role: AuthRole;
  authMethod: 'session' | 'service_token' | 'env_token';
}

export interface WorkflowStateDef {
  id: string;
  label: string;
  order: number;
  isTerminal?: boolean;
  requiresApproval?: boolean;
  defaultResponsibility?: Responsibility;
}

export interface WorkflowDefinition {
  id: CaseTypeId;
  version: string;
  name: string;
  shortName: string;
  description: string;
  category: string;
  requiredFields: string[];
  states: WorkflowStateDef[];
  allowedTransitions: Record<string, string[]>;
  defaultFollowUpDays: number;
  escalationDays: number;
  views: Array<'table' | 'cards' | 'kanban' | 'timeline' | 'calendar'>;
}

export interface CaseItem {
  id: string;
  name: string;
  quantity: number;
  deliveredQuantity: number;
  returnedQuantity: number;
  unitPriceCents: number;
  shipmentRef?: string;
  status: 'ordered' | 'shipped' | 'delivered' | 'returned' | 'complaint';
}

export interface CaseDeadline {
  id: string;
  title: string;
  dueAt: string; // ISO UTC
  kind: 'payment' | 'return_window' | 'cancellation' | 'registration' | 'delivery' | 'meter' | 'general';
  completed: boolean;
  confirmedByHuman: boolean;
  sourceId?: string;
}

export interface SourceEvidence {
  id: string;
  sourceId: string;
  sourceType: 'email' | 'paperless' | 'manual' | 'webhook' | 'immodock';
  messageId?: string;
  receivedAt: string;
  excerpt: string;
  extractedField: string;
  extractedValue: string;
  extractionMethod: 'deterministic' | 'local_llm_stage1' | 'local_llm_stage2' | 'manual';
  modelName?: string;
  promptVersion?: string;
  validated: boolean;
}

export interface CaseEvent {
  id: string;
  caseId: string;
  type:
    | 'case.created'
    | 'status.changed'
    | 'workflow.advanced'
    | 'late_event_ignored'
    | 'email.linked'
    | 'task.synced'
    | 'document.linked'
    | 'approval.requested'
    | 'approval.granted'
    | 'approval.rejected'
    | 'comment.added'
    | 'refund.announced'
    | 'refund.confirmed'
    | 'correction.applied'
    | 'security.blocked';
  timestamp: string; // ISO UTC
  eventOccurredAt: string; // ISO UTC (for late-event ordering)
  actor: 'Mensch' | 'Hermes' | 'System' | 'Vikunja' | 'n8n';
  title: string;
  detail: string;
  sourceId?: string;
  idempotencyKey?: string;
  previousValue?: string;
  newValue?: string;
}

export interface VikunjaTaskLink {
  id: string;
  caseId: string;
  externalTaskId: string;
  externalProjectId?: number;
  projectTitle: string;
  title: string;
  actionRequired: string;
  dueAt?: string;
  priority: 1 | 2 | 3 | 4;
  completed: boolean;
  manuallyEditedInVikunja: boolean;
  syncStatus: 'synced' | 'pending_retry' | 'conflict';
  lastSyncedAt: string;
  idempotencyKey: string;
}

export interface PaperlessDocLink {
  id: string;
  documentId: number;
  title: string;
  correspondent: string;
  documentType: string;
  archiveSerialNumber?: string;
  createdDate: string;
  secureUrl: string;
}

export interface CaseMetadata {
  merchant?: string;
  orderNumber?: string;
  orderDate?: string;
  totalCents?: number;
  paymentStatus?: 'offen' | 'freigegeben' | 'bezahlt' | 'erstattet' | 'teilerstattet';
  expectedDeliveryAt?: string;
  carrier?: string;
  trackingNumbers?: string[];
  hasOpenComplaint?: boolean;
  linkedOrderCaseId?: string;
  returnReason?: string;
  returnLabelReceived?: boolean;
  expectedRefundCents?: number;
  confirmedRefundCents?: number;
  refundDate?: string;
  invoiceIssuer?: string;
  invoiceNumber?: string;
  invoiceDate?: string;
  paymentMethod?: string;
  familyMember?: string;
  institution?: string;
  eventDate?: string;
  consentRequired?: boolean;
  materialNeeded?: string;
  costCents?: number;
  meterNumber?: string;
  meterReading?: string;
  propertyRef?: string;
  tenantName?: string;
  contractProvider?: string;
  contractNumber?: string;
  noticePeriodDays?: number;
  deviceOrSystem?: string;
  ticketNumber?: string;
}

export interface CaseRecord {
  id: string;
  caseNumber: string; // e.g. H-2026-0042
  caseTypeId: CaseTypeId;
  workflowVersion: string;
  title: string;
  description: string;
  processingStatus: ProcessingStatus;
  workflowState: string;
  responsibility: Responsibility;
  urgency: Urgency;
  isOverdue: boolean;
  nextStep: string;
  waitingSince?: string;
  waitingOnParty?: string;
  nextFollowUpAt?: string;
  suggestedDelayAction?: string;
  metadata: CaseMetadata;
  items: CaseItem[];
  deadlines: CaseDeadline[];
  events: CaseEvent[];
  sources: SourceEvidence[];
  taskLinks: VikunjaTaskLink[];
  documentLinks: PaperlessDocLink[];
  relatedCaseIds: string[];
  projectId?: string;
  version: number; // Optimistic locking
  createdAt: string;
  updatedAt: string;
  isTestData: boolean;
}

export interface ApprovalRequest {
  id: string;
  caseId?: string;
  caseNumber?: string;
  actionType: string;
  tier: PermissionTier;
  title: string;
  description: string;
  parameters: Record<string, string | number | boolean>;
  parameterHash: string;
  requestedBy: 'Hermes' | 'System';
  assignedTo: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  expiresAt: string;
  createdAt: string;
  decidedAt?: string;
  decisionNote?: string;
}

export interface AiInboxProposal {
  id: string;
  receivedAt: string;
  messageId: string;
  sender: string;
  subject: string;
  classification: string;
  routingStage: 'Stufe 0 (Regeln)' | 'Stufe 1 (Lokales Kleines Modell)' | 'Stufe 2 (Lokales Modell)' | 'Stufe 3 (Menschliche Prüfung)';
  modelUsed: string;
  proposedAction: 'create_case' | 'update_case' | 'info_only' | 'quarantine_injection' | 'manual_review';
  targetCaseId?: string;
  targetCaseNumber?: string;
  caseTypeId: CaseTypeId;
  extractedJson: Record<string, unknown>;
  evidenceExcerpt: string;
  validationStatus: 'valid' | 'invalid_json' | 'ungrounded_value' | 'ambiguous_match' | 'prompt_injection_blocked';
  validationMessage: string;
  status: 'pending' | 'accepted' | 'rejected' | 'quarantined';
  isShadowMode: boolean;
  decidedAt?: string;
  decidedBy?: string;
}

export interface ProjectMilestone {
  id: string;
  order: number;
  title: string;
  completed: boolean;
  completedAt?: string;
  requiresProof: boolean;
  proofReference?: string;
  verifiedByHuman?: boolean;
}

export interface ProjectRecord {
  id: string;
  title: string;
  templateType:
    | 'book'
    | 'software'
    | 'website'
    | 'youtube'
    | 'real_estate'
    | 'renovation'
    | 'personal';
  status: 'Aktiv' | 'Blockiert' | 'Pausiert' | 'Abgeschlossen';
  description: string;
  productionVersion: string;
  verifiedVersion?: string;
  githubRepo?: string;
  localPath?: string;
  blockerNote?: string;
  riskNote?: string;
  nextStep: string;
  milestones: ProjectMilestone[];
  linkedCaseIds: string[];
  linkedGoalId?: string;
  createdAt: string;
  updatedAt: string;
  isTestData: boolean;
}

export type GoalCalculationMode = 'per_period' | 'catch_up' | 'cumulative' | 'milestone';

export interface GoalPeriodEntry {
  periodKey: string; // e.g. "2026-W44"
  label: string; // e.g. "KW 44"
  targetValue: number;
  actualValue: number;
  completed: boolean;
  linkedProjectId?: string;
  note?: string;
}

export interface GoalRecord {
  id: string;
  title: string;
  description: string;
  cadence: 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly';
  calculationMode: GoalCalculationMode;
  successCriterion: string;
  unit: string;
  targetPerPeriod: number;
  totalTarget: number;
  periods: GoalPeriodEntry[];
  linkedProjectIds: string[];
  hermesSuggestion?: string;
  createdAt: string;
  isTestData: boolean;
}

export interface ProcessingJob {
  id: string;
  kind: 'email_classify' | 'vikunja_sync' | 'paperless_link' | 'daily_briefing' | 'ollama_extract';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'dead_letter';
  idempotencyKey?: string;
  attempts: number;
  maxAttempts: number;
  payloadSummary: string;
  payloadJson?: Record<string, unknown>;
  sourceRef?: string;
  nextRunAt?: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  resultProof?: Record<string, unknown>;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  actor: 'Mensch' | 'Hermes' | 'System' | 'MCP';
  actorRole?: AuthRole | 'system';
  actorSubject?: string;
  action: string;
  targetType: 'case' | 'project' | 'goal' | 'approval' | 'security' | 'integration' | 'mcp';
  targetId: string;
  summary: string;
  tier: PermissionTier;
  outcome: 'allowed' | 'blocked' | 'queued';
}

export interface IntegrationHealth {
  id: 'backend' | 'database' | 'vikunja' | 'n8n' | 'paperless' | 'immodock' | 'hermes' | 'ollama' | 'telegram';
  name: string;
  role: string;
  status: 'operational' | 'simulated_mock' | 'degraded' | 'offline';
  modeLabel: string;
  endpoint: string;
  lastSyncAt: string;
  latencyMs?: number;
  detail: string;
}

export interface SystemSettings {
  aiOperatingMode: AiOperatingMode;
  aiWritesEnabled: boolean; // Global Kill-Switch
  shadowModeEnabled: boolean;
  autoApplyLowRiskUpdates: boolean;
  ollamaOnline: boolean;
  vikunjaOnline: boolean;
  ollamaBaseUrl: string;
  preferredStage1Model: string;
  preferredStage2Model: string;
  cloudBaseUrl: string;
  cloudModel: string;
  vikunjaBaseUrl: string;
  vikunjaDefaultProjectId: number;
  eveningBriefingTime: string; // "19:00"
  timezone: string; // "Europe/Berlin"
  quietHoursStart: string;
  quietHoursEnd: string;
  hiddenNavModules: string[];
}

export interface EnvSecretStatus {
  databaseDriver: 'postgresql' | 'pglite_dev';
  databaseLabel: string;
  isProductionDatabase: boolean;
  ollamaTokenConfigured: boolean;
  cloudApiKeyConfigured: boolean;
  vikunjaTokenConfigured: boolean;
  vikunjaWebhookSecretConfigured: boolean;
  paperlessTokenConfigured: boolean;
  n8nTokenConfigured: boolean;
  hermesAgentTokenConfigured: boolean;
  readonlyTokenConfigured: boolean;
}

export interface HermesDatabaseState {
  schemaVersion: string;
  dataMode?: 'production' | 'demo';
  nextCaseSequence: number;
  settings: SystemSettings;
  cases: CaseRecord[];
  approvals: ApprovalRequest[];
  aiInbox: AiInboxProposal[];
  projects: ProjectRecord[];
  goals: GoalRecord[];
  jobs: ProcessingJob[];
  auditLog: AuditLogEntry[];
  integrations: IntegrationHealth[];
  processedMessageIds: string[];
  lastBackupAt: string;
}
