export interface VikunjaProject {
  id: number;
  title: string;
  description?: string;
}

export interface VikunjaRemoteTask {
  id: number;
  project_id: number;
  title: string;
  description?: string;
  done: boolean;
  due_date?: string | null;
  priority?: number;
  updated?: string;
}

export interface VikunjaConnectionStatus {
  configured: boolean;
  reachable: boolean;
  baseUrl: string;
  version?: string;
  latencyMs: number;
  error?: string;
}

function normalizeUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export class VikunjaRestClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly timeoutMs: number;

  constructor(options?: { baseUrl?: string; apiToken?: string; timeoutMs?: number }) {
    this.baseUrl = normalizeUrl(options?.baseUrl || process.env.VIKUNJA_BASE_URL || '');
    this.apiToken = (options?.apiToken ?? process.env.VIKUNJA_API_TOKEN ?? '').trim();
    this.timeoutMs = options?.timeoutMs ?? Number(process.env.VIKUNJA_TIMEOUT_MS ?? 8000);
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiToken);
  }

  getBaseUrl(): string {
    return this.baseUrl;
  }

  private headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiToken}`,
    };
  }

  async testConnection(): Promise<VikunjaConnectionStatus> {
    const start = Date.now();
    if (!this.isConfigured()) {
      return {
        configured: false,
        reachable: false,
        baseUrl: this.baseUrl || '(nicht konfiguriert)',
        latencyMs: 0,
        error: 'VIKUNJA_BASE_URL oder VIKUNJA_API_TOKEN ist nicht gesetzt.',
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/v1/info`, {
        method: 'GET',
        headers: this.headers(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const latencyMs = Date.now() - start;
      if (!res.ok) {
        return {
          configured: true,
          reachable: false,
          baseUrl: this.baseUrl,
          latencyMs,
          error: `Vikunja HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as { version?: string };
      return {
        configured: true,
        reachable: true,
        baseUrl: this.baseUrl,
        version: data.version,
        latencyMs,
      };
    } catch (err) {
      return {
        configured: true,
        reachable: false,
        baseUrl: this.baseUrl,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : 'Verbindung zu Vikunja fehlgeschlagen',
      };
    }
  }

  async listProjects(): Promise<VikunjaProject[]> {
    if (!this.isConfigured()) {
      throw new Error('Vikunja ist nicht konfiguriert (VIKUNJA_BASE_URL / VIKUNJA_API_TOKEN fehlen).');
    }
    const res = await fetch(`${this.baseUrl}/api/v1/projects`, {
      method: 'GET',
      headers: this.headers(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Vikunja Projektabruf fehlgeschlagen (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as VikunjaProject[];
    return Array.isArray(data) ? data : [];
  }

  async createTask(
    projectId: number,
    input: { title: string; description: string; dueAt?: string; priority?: number }
  ): Promise<VikunjaRemoteTask> {
    if (!this.isConfigured()) {
      throw new Error('Vikunja ist nicht konfiguriert.');
    }
    const res = await fetch(`${this.baseUrl}/api/v1/projects/${projectId}/tasks`, {
      method: 'PUT',
      headers: this.headers(),
      signal: AbortSignal.timeout(this.timeoutMs),
      body: JSON.stringify({
        title: input.title,
        description: input.description,
        due_date: input.dueAt ?? null,
        priority: input.priority ?? 2,
      }),
    });
    if (!res.ok) {
      throw new Error(`Vikunja Aufgabenerstellung fehlgeschlagen (HTTP ${res.status}).`);
    }
    return (await res.json()) as VikunjaRemoteTask;
  }

  async updateTask(
    externalTaskId: number | string,
    input: { title?: string; description?: string; dueAt?: string; done?: boolean; priority?: number }
  ): Promise<VikunjaRemoteTask> {
    if (!this.isConfigured()) {
      throw new Error('Vikunja ist nicht konfiguriert.');
    }
    const numericId = String(externalTaskId).replace(/^VIK-/, '');
    const res = await fetch(`${this.baseUrl}/api/v1/tasks/${encodeURIComponent(numericId)}`, {
      method: 'POST',
      headers: this.headers(),
      signal: AbortSignal.timeout(this.timeoutMs),
      body: JSON.stringify({
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.dueAt !== undefined ? { due_date: input.dueAt } : {}),
        ...(input.done !== undefined ? { done: input.done } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`Vikunja Aufgabenaktualisierung fehlgeschlagen (HTTP ${res.status}).`);
    }
    return (await res.json()) as VikunjaRemoteTask;
  }

  async getTask(externalTaskId: number | string): Promise<VikunjaRemoteTask> {
    if (!this.isConfigured()) {
      throw new Error('Vikunja ist nicht konfiguriert.');
    }
    const numericId = String(externalTaskId).replace(/^VIK-/, '');
    const res = await fetch(`${this.baseUrl}/api/v1/tasks/${encodeURIComponent(numericId)}`, {
      method: 'GET',
      headers: this.headers(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`Vikunja Aufgabenabruf fehlgeschlagen (HTTP ${res.status}).`);
    }
    return (await res.json()) as VikunjaRemoteTask;
  }
}
