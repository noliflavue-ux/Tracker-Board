/**
 * Direct Paperless-ngx REST API client (read, search, metadata, optional upload).
 * SAFETY INVARIANT: Strictly NO document delete operations are implemented or permitted.
 */

export interface PaperlessConfig {
  baseUrl?: string;
  apiToken?: string;
  timeoutMs?: number;
}

export interface PaperlessDocumentSummary {
  id: number;
  title: string;
  correspondentName: string;
  documentTypeName: string;
  archiveSerialNumber?: string;
  created: string;
  secureUrl: string;
}

export class PaperlessRestClient {
  private readonly baseUrl: string;
  private readonly apiToken: string;
  private readonly timeoutMs: number;

  constructor(config: PaperlessConfig = {}) {
    this.baseUrl = (config.baseUrl ?? process.env.PAPERLESS_BASE_URL ?? '').trim().replace(/\/+$/, '');
    this.apiToken = (config.apiToken ?? process.env.PAPERLESS_API_TOKEN ?? '').trim();
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    return this.baseUrl.length > 0 && this.apiToken.length > 0;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Token ${this.apiToken}`,
      Accept: 'application/json; version=5',
    };
  }

  async testConnection(): Promise<{
    configured: boolean;
    reachable: boolean;
    baseUrl: string;
    documentCount?: number;
    latencyMs: number;
    error?: string;
  }> {
    const started = Date.now();
    if (!this.isConfigured()) {
      return {
        configured: false,
        reachable: false,
        baseUrl: this.baseUrl,
        latencyMs: 0,
        error: 'PAPERLESS_BASE_URL oder PAPERLESS_API_TOKEN fehlt.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/api/documents/?page_size=1`, {
        headers: this.headers(),
        signal: controller.signal,
      });
      if (!res.ok) {
        return {
          configured: true,
          reachable: false,
          baseUrl: this.baseUrl,
          latencyMs: Date.now() - started,
          error: `HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as { count?: number };
      return {
        configured: true,
        reachable: true,
        baseUrl: this.baseUrl,
        documentCount: Number(data.count ?? 0),
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        configured: true,
        reachable: false,
        baseUrl: this.baseUrl,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Paperless-ngx nicht erreichbar',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async searchDocuments(query: string, limit = 10): Promise<PaperlessDocumentSummary[]> {
    if (!this.isConfigured()) return [];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const url = `${this.baseUrl}/api/documents/?query=${encodeURIComponent(query)}&page_size=${Math.min(50, Math.max(1, limit))}`;
      const res = await fetch(url, { headers: this.headers(), signal: controller.signal });
      if (!res.ok) throw new Error(`Paperless-Suche fehlgeschlagen (HTTP ${res.status})`);
      const data = (await res.json()) as {
        results?: Array<{
          id: number;
          title?: string;
          correspondent_name?: string;
          correspondent?: number | null;
          document_type_name?: string;
          archive_serial_number?: number | string | null;
          created?: string;
        }>;
      };
      return (data.results ?? []).map((doc) => ({
        id: doc.id,
        title: doc.title || `Dokument #${doc.id}`,
        correspondentName: doc.correspondent_name || (doc.correspondent ? `Korrespondent #${doc.correspondent}` : 'Unbekannt'),
        documentTypeName: doc.document_type_name || 'Dokument',
        archiveSerialNumber: doc.archive_serial_number != null ? String(doc.archive_serial_number) : undefined,
        created: doc.created || new Date().toISOString(),
        secureUrl: `${this.baseUrl}/documents/${doc.id}/details`,
      }));
    } finally {
      clearTimeout(timer);
    }
  }

  async getDocumentMetadata(documentId: number): Promise<PaperlessDocumentSummary | null> {
    if (!this.isConfigured()) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}/api/documents/${encodeURIComponent(String(documentId))}/`, {
        headers: this.headers(),
        signal: controller.signal,
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Paperless-Dokument #${documentId} konnte nicht geladen werden (HTTP ${res.status})`);
      const doc = (await res.json()) as {
        id: number;
        title?: string;
        correspondent_name?: string;
        document_type_name?: string;
        archive_serial_number?: number | string | null;
        created?: string;
      };
      return {
        id: doc.id,
        title: doc.title || `Dokument #${doc.id}`,
        correspondentName: doc.correspondent_name || 'Unbekannt',
        documentTypeName: doc.document_type_name || 'Dokument',
        archiveSerialNumber: doc.archive_serial_number != null ? String(doc.archive_serial_number) : undefined,
        created: doc.created || new Date().toISOString(),
        secureUrl: `${this.baseUrl}/documents/${doc.id}/details`,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
