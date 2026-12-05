/**
 * Direct ImmoDock REST/MCP Adapter.
 * Links real-estate cases to ImmoDock master data (properties, units, tenants)
 * WITHOUT duplicating ImmoDock's authoritative real-estate ledger inside Hermes Cockpit.
 */

export interface ImmoDockConfig {
  baseUrl?: string;
  apiToken?: string;
  timeoutMs?: number;
}

export interface ImmoDockPropertyRef {
  id: string;
  code: string;
  name: string;
  address?: string;
  unitCount?: number;
  url?: string;
}

export class ImmoDockClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly timeoutMs: number;

  constructor(config: ImmoDockConfig = {}) {
    this.baseUrl = (config.baseUrl ?? process.env.IMMODOCK_BASE_URL ?? '').trim().replace(/\/+$/, '');
    this.apiToken = (config.apiToken ?? process.env.IMMODOCK_API_TOKEN ?? '').trim();
    this.timeoutMs = config.timeoutMs ?? 8_000;
  }

  isConfigured(): boolean {
    return this.baseUrl.length > 0;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/json' };
    if (this.apiToken) h.Authorization = `Bearer ${this.apiToken}`;
    return h;
  }

  async testConnection(): Promise<{
    configured: boolean;
    reachable: boolean;
    baseUrl: string;
    latencyMs: number;
    error?: string;
  }> {
    const started = Date.now();
    if (!this.isConfigured()) {
      return {
        configured: false,
        reachable: false,
        baseUrl: '',
        latencyMs: 0,
        error: 'IMMODOCK_BASE_URL ist noch nicht konfiguriert.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/api/health`, {
        headers: this.headers(),
        signal: controller.signal,
      });
      return {
        configured: true,
        reachable: res.ok,
        baseUrl: this.baseUrl,
        latencyMs: Date.now() - started,
        error: res.ok ? undefined : `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        configured: true,
        reachable: false,
        baseUrl: this.baseUrl,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'ImmoDock nicht erreichbar',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async listProperties(): Promise<ImmoDockPropertyRef[]> {
    if (!this.isConfigured()) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/api/properties`, {
        headers: this.headers(),
        signal: controller.signal,
      });
      if (!res.ok) return [];
      const data = (await res.json()) as {
        properties?: Array<{ id: string | number; code?: string; name?: string; address?: string; units?: number }>;
      };
      return (data.properties ?? []).map((p) => ({
        id: String(p.id),
        code: p.code || `OBJ-${p.id}`,
        name: p.name || `Objekt #${p.id}`,
        address: p.address,
        unitCount: p.units,
        url: `${this.baseUrl}/properties/${p.id}`,
      }));
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }
}
