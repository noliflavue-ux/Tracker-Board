import type {
  CaseTypeId,
  HermesDatabaseState,
  ProjectRecord,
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

async function apiFetch<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `API-Fehler (${res.status})`);
  }
  return data as T;
}

export const hermesApi = {
  fetchState: () => apiFetch<AppBootstrapResponse>('/api/state'),

  createCase: (payload: {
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

  completeProject: (projectId: string, actor: 'Mensch' | 'Hermes' = 'Mensch') =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/projects/${projectId}/complete`, {
      method: 'POST',
      body: JSON.stringify({ actor }),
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

  retryJob: (jobId: string) =>
    apiFetch<{ state: HermesDatabaseState }>(`/api/jobs/${jobId}/retry`, { method: 'POST' }),

  callMcpTool: async (toolName: string, args: Record<string, unknown> = {}) => {
    const res = await fetch('/api/mcp/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    const res = await fetch('/api/backup');
    return res.text();
  },

  restoreBackup: (rawJson: string) =>
    apiFetch<{ ok: boolean; state: HermesDatabaseState }>('/api/restore', {
      method: 'POST',
      body: JSON.stringify({ rawJson }),
    }),

  resetDemo: () => apiFetch<{ ok: boolean; state: HermesDatabaseState }>('/api/reset-demo', { method: 'POST' }),
};
