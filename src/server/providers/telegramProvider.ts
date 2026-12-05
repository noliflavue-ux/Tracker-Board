import type { EveningBriefingSection } from '../../engine/caseEngine';
import type { ApprovalRequest, GoalRecord, ProjectRecord } from '../../engine/types';

export interface TelegramConfig {
  botToken?: string;
  chatId?: string;
  apiBaseUrl?: string; // defaults to https://api.telegram.org; overridable for isolated HTTP test servers
  timeoutMs?: number;
}

export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  chatId?: string;
  error?: string;
}

export interface TelegramTestResult {
  configured: boolean;
  reachable: boolean;
  botUsername?: string;
  latencyMs: number;
  error?: string;
}

export class TelegramBotClient {
  private readonly botToken: string;
  private readonly chatId: string;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;

  constructor(config: TelegramConfig = {}) {
    this.botToken = (config.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
    this.chatId = (config.chatId ?? process.env.TELEGRAM_CHAT_ID ?? '').trim();
    this.apiBaseUrl = (config.apiBaseUrl ?? process.env.TELEGRAM_API_BASE_URL ?? 'https://api.telegram.org')
      .trim()
      .replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? 10_000;
  }

  isConfigured(): boolean {
    return this.botToken.length > 0 && this.chatId.length > 0;
  }

  private endpoint(method: string): string {
    return `${this.apiBaseUrl}/bot${this.botToken}/${method}`;
  }

  async testConnection(): Promise<TelegramTestResult> {
    const started = Date.now();
    if (!this.botToken) {
      return {
        configured: false,
        reachable: false,
        latencyMs: 0,
        error: 'TELEGRAM_BOT_TOKEN fehlt in .env.',
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.endpoint('getMe'), { signal: controller.signal });
      const data = (await res.json()) as { ok?: boolean; result?: { username?: string }; description?: string };
      if (!res.ok || !data.ok) {
        return {
          configured: this.isConfigured(),
          reachable: false,
          latencyMs: Date.now() - started,
          error: data.description || `HTTP ${res.status}`,
        };
      }
      return {
        configured: this.isConfigured(),
        reachable: true,
        botUsername: data.result?.username,
        latencyMs: Date.now() - started,
      };
    } catch (err) {
      return {
        configured: this.isConfigured(),
        reachable: false,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : 'Telegram nicht erreichbar',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async sendMessage(
    text: string,
    options: { chatId?: string; replyMarkup?: Record<string, unknown> } = {}
  ): Promise<TelegramSendResult> {
    const targetChatId = (options.chatId ?? this.chatId).trim();
    if (!this.botToken || !targetChatId) {
      return { ok: false, error: 'Telegram nicht konfiguriert (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID).' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await fetch(this.endpoint('sendMessage'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: targetChatId,
          text,
          disable_web_page_preview: true,
          ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
        }),
        signal: controller.signal,
      });
      const data = (await res.json()) as {
        ok?: boolean;
        result?: { message_id?: number };
        description?: string;
      };
      if (!res.ok || !data.ok) {
        return { ok: false, chatId: targetChatId, error: data.description || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        messageId: data.result?.message_id,
        chatId: targetChatId,
      };
    } catch (err) {
      return {
        ok: false,
        chatId: targetChatId,
        error: err instanceof Error ? err.message : 'Telegram-Versand fehlgeschlagen',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async sendEveningBriefing(
    briefing: { generatedAtBerlin: string; sections: EveningBriefingSection[] },
    chatId?: string
  ): Promise<TelegramSendResult> {
    const lines: string[] = [
      `Hermes Cockpit – Abendbriefing (${briefing.generatedAtBerlin})`,
      '',
    ];
    for (const sec of briefing.sections) {
      lines.push(`• ${sec.title} (${sec.items.length})`);
      for (const item of sec.items.slice(0, 5)) {
        lines.push(`  – ${item}`);
      }
      if (sec.items.length === 0) {
        lines.push('  – Keine offenen Einträge');
      }
      lines.push('');
    }
    return this.sendMessage(lines.join('\n').trim(), { chatId });
  }

  async sendWeeklySummary(
    projects: ProjectRecord[],
    goals: GoalRecord[],
    chatId?: string
  ): Promise<TelegramSendResult> {
    const activeProjects = projects.filter((p) => p.status !== 'Abgeschlossen');
    const lines: string[] = [
      'Hermes Cockpit – Wöchentliche Projekt- & Zielübersicht',
      '',
      `Aktive Projekte (${activeProjects.length}):`,
    ];
    for (const p of activeProjects.slice(0, 6)) {
      const doneMs = p.milestones.filter((m) => m.completed).length;
      lines.push(`• ${p.title} [${p.status}] – ${doneMs}/${p.milestones.length} Meilensteine · Nächster Schritt: ${p.nextStep || '—'}`);
    }
    lines.push('', `Persönliche Ziele (${goals.length}):`);
    for (const g of goals.slice(0, 6)) {
      const latest = g.periods[g.periods.length - 1];
      lines.push(
        `• ${g.title}: ${latest ? `${latest.actualValue}/${latest.targetValue} ${g.unit} (${latest.label})` : `${g.totalTarget} ${g.unit}`}`
      );
    }
    return this.sendMessage(lines.join('\n').trim(), { chatId });
  }

  async sendApprovalRequest(approval: ApprovalRequest, chatId?: string): Promise<TelegramSendResult> {
    const text = [
      `Freigabe erforderlich (Stufe ${approval.tier})`,
      approval.title,
      approval.caseNumber ? `Vorgang: ${approval.caseNumber}` : '',
      approval.description,
      `Freigabe-ID: ${approval.id}`,
    ]
      .filter(Boolean)
      .join('\n');

    return this.sendMessage(text, {
      chatId,
      replyMarkup: {
        inline_keyboard: [
          [
            { text: 'Freigeben', callback_data: `approve:${approval.id}` },
            { text: 'Ablehnen', callback_data: `reject:${approval.id}` },
          ],
        ],
      },
    });
  }
}

export function verifyTelegramAuthorizedChat(incomingChatId: string | number, allowedChatId?: string): boolean {
  const configured = (allowedChatId ?? process.env.TELEGRAM_CHAT_ID ?? '').trim();
  if (!configured) return false;
  return String(incomingChatId).trim() === configured;
}
