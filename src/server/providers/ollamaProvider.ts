import { z } from 'zod';
import type { IncomingEmailPayload, LlmVerifiedExtraction } from '../../engine/emailPipeline';

export interface OllamaHealthResult {
  reachable: boolean;
  baseUrl: string;
  models: string[];
  latencyMs: number;
  error?: string;
}

export const ollamaExtractionSchema = z.object({
  case_type: z
    .enum([
      'order',
      'return',
      'invoice',
      'family_school',
      'home_energy',
      'real_estate',
      'contract',
      'it_tech',
      'general',
    ])
    .optional(),
  merchant: z.string().nullable().optional(),
  external_reference: z.string().nullable().optional(),
  tracking_number: z.string().nullable().optional(),
  proposed_status: z.string().nullable().optional(),
  detected_deadline: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
});

function buildHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const token = process.env.OLLAMA_API_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

function normalizeBaseUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '');
}

export async function checkOllamaHealth(
  baseUrl: string,
  timeoutMs = Number(process.env.OLLAMA_HEALTH_TIMEOUT_MS ?? 3500)
): Promise<OllamaHealthResult> {
  const cleanUrl = normalizeBaseUrl(baseUrl);
  const start = Date.now();
  try {
    const res = await fetch(`${cleanUrl}/api/tags`, {
      method: 'GET',
      headers: buildHeaders(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Date.now() - start;
    if (!res.ok) {
      return {
        reachable: false,
        baseUrl: cleanUrl,
        models: [],
        latencyMs,
        error: `Ollama HTTP ${res.status}`,
      };
    }
    const json = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const models = (json.models ?? [])
      .map((m) => m.name || m.model || '')
      .filter((n) => n.length > 0);
    return {
      reachable: true,
      baseUrl: cleanUrl,
      models,
      latencyMs,
    };
  } catch (err) {
    return {
      reachable: false,
      baseUrl: cleanUrl,
      models: [],
      latencyMs: Date.now() - start,
      error: err instanceof Error ? err.message : 'Verbindung zu Ollama fehlgeschlagen',
    };
  }
}

export async function extractEmailWithOllama(options: {
  baseUrl: string;
  model: string;
  stage?: 'local_llm_stage1' | 'local_llm_stage2';
  email: IncomingEmailPayload;
  timeoutMs?: number;
  maxRetries?: number;
}): Promise<{ ok: true; extraction: LlmVerifiedExtraction } | { ok: false; error: string; retryable: boolean }> {
  const cleanUrl = normalizeBaseUrl(options.baseUrl);
  const timeoutMs = options.timeoutMs ?? Number(process.env.OLLAMA_TIMEOUT_MS ?? 15_000);
  const maxRetries = Math.max(0, Math.min(options.maxRetries ?? 2, 3));
  const stage = options.stage ?? 'local_llm_stage1';

  const systemPrompt = [
    'Du bist ein deterministischer Extraktions-Parser für Hermes Cockpit.',
    'Antworte ausschließlich mit einem gültigen JSON-Objekt ohne Markdown.',
    'Erfinde niemals Bestell-, Rechnungs- oder Sendungsnummern, die nicht wörtlich im Text vorkommen.',
    'Schema: {"case_type":"order|return|invoice|family_school|home_energy|real_estate|contract|it_tech|general","merchant":string|null,"external_reference":string|null,"tracking_number":string|null,"proposed_status":string|null,"detected_deadline":string|null,"summary":string|null}',
  ].join(' ');

  const userPrompt = `Absender: ${options.email.sender}\nBetreff: ${options.email.subject}\nInhalt:\n${options.email.body.slice(0, 6000)}`;

  let lastError = 'Unbekannter Ollama-Fehler';
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const start = Date.now();
    try {
      const res = await fetch(`${cleanUrl}/api/chat`, {
        method: 'POST',
        headers: buildHeaders(),
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: options.model,
          stream: false,
          format: 'json',
          options: { temperature: 0 },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
        }),
      });

      const latencyMs = Date.now() - start;
      if (!res.ok) {
        lastError = `Ollama /api/chat HTTP ${res.status}`;
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          return { ok: false, error: lastError, retryable: false };
        }
        continue;
      }

      const payload = (await res.json()) as {
        model?: string;
        message?: { content?: string };
        response?: string;
      };
      const rawText = (payload.message?.content ?? payload.response ?? '').trim();
      if (!rawText) {
        lastError = 'Ollama lieferte eine leere Antwort.';
        continue;
      }

      // Strict JSON & Zod schema validation before accepting model output
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return {
          ok: true,
          extraction: {
            modelName: payload.model || options.model,
            stage,
            rawJson: rawText, // pipeline will detect invalid_json and route to manual_review
            latencyMs,
          },
        };
      }

      const validated = ollamaExtractionSchema.safeParse(parsedJson);
      if (!validated.success) {
        return {
          ok: false,
          error: `Ollama-JSON entspricht nicht dem Extraktionsschema: ${validated.error.issues[0]?.message ?? 'ungültig'}`,
          retryable: false,
        };
      }

      return {
        ok: true,
        extraction: {
          modelName: payload.model || options.model,
          stage,
          rawJson: JSON.stringify(validated.data),
          latencyMs,
        },
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Ollama Netzwerk-/Timeout-Fehler';
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
      }
    }
  }

  return { ok: false, error: lastError, retryable: true };
}
