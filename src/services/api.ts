import type {
  AgentWorkOrderRecord,
  AuthIdentity,
  AuthRole,
  AutomationRunRecord,
  CaseTypeId,
  EnvSecretStatus,
  HermesDatabaseState,
  MailAccountSummary,
  OutboundEmailRecord,
  ProjectRecord,
  RawEmailRecord,
  ScheduledAutomationRecord,
  SystemSettings,
  Urgency,
  WorkflowDefinition,
} from '../engine/types';
import type { EveningBriefingSection, McpToolSpec } from '../engine/caseEngine';

export interface AppBootstrapResponse {
  state: HermesDatabaseState;
  workflows: Record<CaseTypeId, WorkflowDefinition>;
  mcpTools: McpToolSpec[];
  briefing: {
    generatedAtBerlin: string;
    sections: EveningBriefingSection[];
  };
}

export interface AuthStatusResponse {
  needsInitialAdminSetup: boolean;
  envAdminConfigured: boolean;
  hasUsers: boolean;
  environment: string;
  databaseLabel: string;
  isProductionDatabase: boolean;
}

// Keep auth token strictly in memory — NEVER persist in localStorage or sessionStorage!
let inMemoryAuthToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  inMemoryAuthToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryAuthToken;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

function buildHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryAuthToken) {
    headers.set('Authorization', `Bearer ${inMemoryAuthToken}`);
  }
  return headers;
}

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: buildHeaders(options?.headers),
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { error: text || `API-Fehler (${res.status})` };
  }
  if (res.status === 401 && inMemoryAuthToken) {
    inMemoryAuthToken = null;
    onUnauthorizedHandler?.();
  }
  if (!res.ok) {
    throw new Error(String(data.error || `API-Fehler (${res.status})`));
  }
  return data as T;
}

export const hermesApi = {
  // Authentication & RBAC
  getAuthStatus: () => apiFetch<AuthStatusResponse>('/api/auth/status'),

  setupInitialAdmin: (payload: { username: string; displayName?: string; password: string }) =>
    apiFetch<{ user: { id: string; username: string; displayName: string; role: AuthRole }; token: string; expiresAt: string }>(
      '/api/auth/setup',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  login: (payload: { username: string; password: string }) =>
    apiFetch<{ identity: AuthIdentity; token: string; expiresAt: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  getMe: () => apiFetch<{ identity: AuthIdentity }>('/api/auth/me'),

  listUsersAndTokens: () =>
    apiFetch<{
      users: Array<{ id: string; username: string; displayName: string; role: AuthRole; active: boolean }>;
      tokens: Array<{ id: string; name: string; role: AuthRole; tokenPrefix: string; active: boolean; lastUsedAt?: string }>;
    }>('/api/auth/users'),

  createUser: (payload: { username: string; displayName: string; role: AuthRole; password: string }) =>
    apiFetch<{ user: { id: string; username: string; displayName: string; role: AuthRole } }>('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createServiceToken: (payload: { name: string; role: AuthRole }) =>
    apiFetch<{ id: string; name: string; role: AuthRole; token: string; tokenPrefix: string }>('/api/auth/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  revokeServiceToken: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/auth/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  fetchEnvStatus: () => apiFetch<EnvSecretStatus>('/api/env-status'),

  // Core State & Case Engine
  fetchState: () => apiFetch<AppBootstrapResponse>('/api/state'),

  createCase: (payload: {
    caseTypeId: CaseTypeId;
    title: string;
    description: string;
    urgency: Urgency;
    nextStep?: string;
    waitingOnParty?: string;
    metadata?: Record<string, unknown>;
    relatedCaseIds?: string[];
    deadlines?: Array<{
      title: string;
      dueAt: string;
      kind: 'general' | 'payment' | 'return_window' | 'delivery' | 'registration' | 'meter' | 'cancellation';
      completed: boolean;
      confirmedByHuman: boolean;
    }>;
  }) => apiFetch<{ state: HermesDatabaseState }>('/api/cases', { method: 'POST', body: JSON.stringify(payload) }),

  transitionCase: (
    caseId: string,
    payload: { targetState: string; expectedVersion?: number; note?: string; isExplicitCorrection?: boolean }
  ) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/cases/${caseId}/transition`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addComment: (caseId: string, text: string) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/cases/${caseId}/comments`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  confirmRefund: (caseId: string, confirmedAmountCents: number, note?: string) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/cases/${caseId}/refund`, {
      method: 'POST',
      body: JSON.stringify({ confirmedAmountCents, note }),
    }),

  syncVikunja: (
    caseId: string,
    payload: {
      title?: string;
      actionRequired?: string;
      dueAt?: string;
      projectId?: number;
      idempotencyKey?: string;
      toggleCompletedExternalId?: string;
    }
  ) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/cases/${caseId}/vikunja-sync`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleDeadline: (caseId: string, deadlineId: string, field: 'completed' | 'confirmedByHuman' = 'completed') =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/cases/${caseId}/deadlines/${deadlineId}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ field }),
    }),

  decideApproval: (approvalId: string, decision: 'approved' | 'rejected', note?: string) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/approvals/${approvalId}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, note }),
    }),

  ingestEmail: (payload: {
    sender: string;
    subject: string;
    body: string;
    messageId?: string;
    rawLlmJsonOverride?: string;
  }) =>
    apiFetch<{
      result: { deduplicated: boolean; proposalId?: string; reason: string; queuedOffline?: boolean };
      state: HermesDatabaseState;
    }>('/api/ai-inbox/ingest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  decideAiProposal: (proposalId: string, decision: 'accepted' | 'rejected') =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/ai-inbox/${proposalId}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    }),

  createProject: (payload: {
    title: string;
    templateType: ProjectRecord['templateType'];
    description: string;
    githubRepo?: string;
  }) => apiFetch<{ state: HermesDatabaseState }>('/api/projects', { method: 'POST', body: JSON.stringify(payload) }),

  updateMilestone: (
    projectId: string,
    milestoneId: string,
    payload: { completed: boolean; proofReference?: string; verifiedByHuman?: boolean }
  ) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/projects/${projectId}/milestones/${milestoneId}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  completeProject: (projectId: string) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/projects/${projectId}/complete`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  recordGoalProgress: (goalId: string, periodKey: string, delta: number, note?: string) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/goals/${goalId}/progress`, {
      method: 'POST',
      body: JSON.stringify({ periodKey, delta, note }),
    }),

  updateSettings: (patch: Partial<SystemSettings>) =>
    apiFetch<{ state: HermesDatabaseState }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  testOllama: (baseUrl?: string) =>
    apiFetch<{ reachable: boolean; baseUrl: string; models: string[]; latencyMs: number; error?: string }>(
      '/api/integrations/ollama/test',
      { method: 'POST', body: JSON.stringify({ baseUrl }) }
    ),

  testVikunja: (baseUrl?: string) =>
    apiFetch<{
      configured: boolean;
      reachable: boolean;
      baseUrl: string;
      version?: string;
      latencyMs: number;
      error?: string;
      projects?: Array<{ id: number; title: string }>;
    }>('/api/integrations/vikunja/test', { method: 'POST', body: JSON.stringify({ baseUrl }) }),

  runMonitorSweep: () =>
    apiFetch<{
      report: { executedAt: string; changedCaseCount: number; findings: Array<{ category: string; message: string; severity: string }> };
      state: HermesDatabaseState;
    }>('/api/monitor/sweep', { method: 'POST' }),

  retryJob: (jobId: string) =>
    apiFetch<{ state: HermesDatabaseState; execution?: unknown }>(`/api/jobs/${jobId}/retry`, { method: 'POST' }),

  callMcpTool: async (toolName: string, args: Record<string, unknown> = {}) => {
    const res = await fetch('/api/mcp/call', {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({ toolName, args }),
    });
    return (await res.json()) as {
      ok: boolean;
      toolName: string;
      data?: unknown;
      error?: string;
      state: HermesDatabaseState;
    };
  },

  downloadBackup: async () => {
    const res = await fetch('/api/backup', {
      headers: buildHeaders(),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Backup fehlgeschlagen.' }));
      throw new Error(String((err as { error?: string }).error || 'Backup fehlgeschlagen.'));
    }
    return res.text();
  },

  restoreBackup: (rawJson: string) =>
    apiFetch<{ ok: boolean; state: HermesDatabaseState }>('/api/restore', {
      method: 'POST',
      body: JSON.stringify({ rawJson }),
    }),

  resetDemo: () => apiFetch<{ ok: boolean; state: HermesDatabaseState }>('/api/reset-demo', { method: 'POST' }),

  // V0.3 Standalone IMAP / SMTP Mail Accounts
  listMailAccounts: () => apiFetch<{ accounts: MailAccountSummary[] }>('/api/mail-accounts'),

  createMailAccount: (payload: {
    name: string;
    providerPreset: 'icloud' | 'standard_imap';
    emailAddress: string;
    imapHost: string;
    imapPort: number;
    imapTls: boolean;
    smtpHost?: string;
    smtpPort?: number;
    smtpTls?: boolean;
    smtpEnabled?: boolean;
    username: string;
    password?: string;
    secretEnvRef?: string;
    folders: string[];
    syncIntervalMinutes: number;
    idleEnabled: boolean;
    readOnlyMode: boolean;
    initialSyncSince?: string;
    enabled: boolean;
  }) =>
    apiFetch<{ account: MailAccountSummary }>('/api/mail-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMailAccount: (
    id: string,
    patch: Partial<{
      name: string;
      imapHost: string;
      imapPort: number;
      imapTls: boolean;
      smtpHost: string;
      smtpPort: number;
      smtpTls: boolean;
      smtpEnabled: boolean;
      folders: string[];
      syncIntervalMinutes: number;
      idleEnabled: boolean;
      readOnlyMode: boolean;
      initialSyncSince: string;
      enabled: boolean;
      password: string;
      secretEnvRef: string;
    }>
  ) =>
    apiFetch<{ account: MailAccountSummary }>(`/api/mail-accounts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteMailAccount: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/mail-accounts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  rotateMailSecret: (id: string, newPassword?: string) =>
    apiFetch<{ account: MailAccountSummary }>(`/api/mail-accounts/${encodeURIComponent(id)}/rotate-secret`, {
      method: 'POST',
      body: JSON.stringify({ newPassword }),
    }),

  testMailConnection: (payload: {
    imapHost: string;
    imapPort: number;
    imapTls: boolean;
    smtpHost?: string;
    smtpPort?: number;
    smtpTls?: boolean;
    username: string;
    password: string;
  }) =>
    apiFetch<{
      imap: { reachable: boolean; latencyMs: number; folders?: string[]; error?: string };
      smtp?: { reachable: boolean; latencyMs: number; error?: string };
    }>('/api/mail-accounts/test', { method: 'POST', body: JSON.stringify(payload) }),

  testSavedMailAccount: (id: string) =>
    apiFetch<{
      imap: { reachable: boolean; latencyMs: number; folders?: string[]; error?: string };
      smtp?: { reachable: boolean; latencyMs: number; error?: string };
    }>(`/api/mail-accounts/${encodeURIComponent(id)}/test`, { method: 'POST' }),

  syncMailAccountNow: (id: string) =>
    apiFetch<{
      report: {
        ok: boolean;
        totalNewMessages: number;
        totalQueuedJobs: number;
        folders: Array<{ folderPath: string; fetchedCount: number; storedNewCount: number; duplicateCount: number }>;
        error?: string;
      };
      accounts: MailAccountSummary[];
    }>(`/api/mail-accounts/${encodeURIComponent(id)}/sync`, { method: 'POST' }),

  listRawEmails: (limit = 40) =>
    apiFetch<{ emails: RawEmailRecord[] }>(`/api/mail/raw-emails?limit=${limit}`),

  listOutboundEmails: () => apiFetch<{ outbound: OutboundEmailRecord[] }>('/api/mail/outbound'),

  draftOutboundEmail: (payload: {
    accountId: string;
    caseId?: string;
    toAddresses: string[];
    ccAddresses?: string[];
    subject: string;
    bodyText: string;
    inReplyTo?: string;
  }) =>
    apiFetch<{ outbound: OutboundEmailRecord; approvalId: string | null }>('/api/mail/outbound/draft', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sendOutboundEmail: (id: string) =>
    apiFetch<{ ok: boolean; record: OutboundEmailRecord; error?: string }>(
      `/api/mail/outbound/${encodeURIComponent(id)}/send`,
      { method: 'POST' }
    ),

  // V0.3 Built-in PostgreSQL Scheduler & Automations
  listAutomations: () =>
    apiFetch<{ automations: ScheduledAutomationRecord[]; recentRuns: AutomationRunRecord[] }>('/api/automations'),

  updateAutomation: (
    key: string,
    patch: { enabled?: boolean; intervalMinutes?: number; timeOfDayBerlin?: string }
  ) =>
    apiFetch<{
      automation: ScheduledAutomationRecord;
      automations: ScheduledAutomationRecord[];
      recentRuns: AutomationRunRecord[];
    }>(`/api/automations/${encodeURIComponent(key)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  runAutomationNow: (key: string) =>
    apiFetch<{
      run: AutomationRunRecord;
      automations: ScheduledAutomationRecord[];
      recentRuns: AutomationRunRecord[];
    }>(`/api/automations/${encodeURIComponent(key)}/run`, { method: 'POST' }),

  // V0.3 Autonomous Hermes Agent Work Orders
  listWorkOrders: () => apiFetch<{ workOrders: AgentWorkOrderRecord[] }>('/api/agent-work-orders'),

  createWorkOrder: (payload: {
    caseId?: string;
    title: string;
    description: string;
    permissionScope?: AgentWorkOrderRecord['permissionScope'];
    priority?: Urgency;
  }) =>
    apiFetch<{ workOrder: AgentWorkOrderRecord; created: boolean }>('/api/agent-work-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // V0.3 Direct Native Integrations (Telegram, Paperless, ImmoDock, GitHub)
  testTelegram: () =>
    apiFetch<{ configured: boolean; reachable: boolean; botUsername?: string; latencyMs: number; error?: string }>(
      '/api/integrations/telegram/test',
      { method: 'POST' }
    ),

  sendTelegramBriefing: () =>
    apiFetch<{ telegram: { ok: boolean; messageId?: number; error?: string } }>(
      '/api/integrations/telegram/briefing',
      { method: 'POST' }
    ),

  testPaperless: (baseUrl?: string) =>
    apiFetch<{ configured: boolean; reachable: boolean; baseUrl: string; documentCount?: number; latencyMs: number; error?: string }>(
      '/api/integrations/paperless/test',
      { method: 'POST', body: JSON.stringify({ baseUrl }) }
    ),

  testImmodock: (baseUrl?: string) =>
    apiFetch<{ configured: boolean; reachable: boolean; baseUrl: string; latencyMs: number; error?: string }>(
      '/api/integrations/immodock/test',
      { method: 'POST', body: JSON.stringify({ baseUrl }) }
    ),
};
