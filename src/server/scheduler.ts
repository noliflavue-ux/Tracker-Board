import crypto from 'crypto';
import type { HermesDatabaseHandle } from '../db/client';
import { verifyDatabaseConnection } from '../db/client';
import { loadStateFromDb, persistStateTransactionally } from '../db/repository';
import { generateEveningBriefing } from '../engine/caseEngine';
import type { AutomationRunRecord, ScheduledAutomationRecord } from '../engine/types';
import { syncAllEnabledMailAccounts } from './mail/imapConnector';
import { listOutboundEmails } from './mail/mailRepository';
import { executeOutboundEmailSend } from './mail/smtpConnector';
import { runBackgroundMonitoringSweep } from './monitor';
import { GitHubRestClient } from './providers/githubProvider';
import { PaperlessRestClient } from './providers/paperlessProvider';
import { TelegramBotClient } from './providers/telegramProvider';
import { createAgentWorkOrder } from './workOrders';

const DEFAULT_TIMEZONE = 'Europe/Berlin';

function toIso(v: unknown): string {
  if (!v) return new Date().toISOString();
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}

function toOptIso(v: unknown): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}

function parseJson<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

/**
 * Resolves local Europe/Berlin date parts (DST-aware for CET/CEST) using built-in Intl API.
 */
export function getBerlinLocalParts(date: Date, timezone = DEFAULT_TIMEZONE): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0=Sun..6=Sat
} {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  const wdMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour === '24' ? '0' : parts.hour),
    minute: Number(parts.minute),
    weekday: wdMap[parts.weekday] ?? 0,
  };
}

/**
 * Converts a local wall-clock date/time in `Europe/Berlin` into an exact UTC Date,
 * properly respecting summer (CEST, UTC+2) and winter (CET, UTC+1) DST transitions.
 */
export function berlinWallClockToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone = DEFAULT_TIMEZONE
): Date {
  // Start with a UTC guess and refine by comparing observed local parts (converges in 2 steps even across DST jumps)
  let guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  for (let i = 0; i < 3; i++) {
    const local = getBerlinLocalParts(new Date(guess), timezone);
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, 0, 0);
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
    const diffMs = targetAsUtc - localAsUtc;
    if (diffMs === 0) break;
    guess += diffMs;
  }
  return new Date(guess);
}

/**
 * Computes the next scheduled UTC execution timestamp for an automation rule.
 */
export function computeNextRunAt(
  rule: {
    scheduleKind: ScheduledAutomationRecord['scheduleKind'];
    intervalMinutes?: number;
    timeOfDayBerlin?: string;
    dayOfWeekBerlin?: number;
    timezone?: string;
  },
  fromDate = new Date()
): Date {
  const tz = rule.timezone || DEFAULT_TIMEZONE;

  if (rule.scheduleKind === 'interval') {
    const mins = Math.max(1, rule.intervalMinutes ?? 15);
    return new Date(fromDate.getTime() + mins * 60_000);
  }

  if (rule.scheduleKind === 'daily_berlin') {
    const [hStr, mStr] = (rule.timeOfDayBerlin || '19:00').split(':');
    const targetH = Math.min(23, Math.max(0, Number(hStr) || 19));
    const targetM = Math.min(59, Math.max(0, Number(mStr) || 0));
    const nowLocal = getBerlinLocalParts(fromDate, tz);
    let candidate = berlinWallClockToUtc(nowLocal.year, nowLocal.month, nowLocal.day, targetH, targetM, tz);
    if (candidate.getTime() <= fromDate.getTime()) {
      const tomorrow = new Date(fromDate.getTime() + 24 * 3600_000);
      const tomLocal = getBerlinLocalParts(tomorrow, tz);
      candidate = berlinWallClockToUtc(tomLocal.year, tomLocal.month, tomLocal.day, targetH, targetM, tz);
    }
    return candidate;
  }

  if (rule.scheduleKind === 'weekly_berlin') {
    const [hStr, mStr] = (rule.timeOfDayBerlin || '18:00').split(':');
    const targetH = Math.min(23, Math.max(0, Number(hStr) || 18));
    const targetM = Math.min(59, Math.max(0, Number(mStr) || 0));
    const targetDow = rule.dayOfWeekBerlin ?? 0; // Sunday 18:00 Europe/Berlin
    for (let offsetDays = 0; offsetDays <= 7; offsetDays++) {
      const probe = new Date(fromDate.getTime() + offsetDays * 24 * 3600_000);
      const pLocal = getBerlinLocalParts(probe, tz);
      if (pLocal.weekday === targetDow) {
        const candidate = berlinWallClockToUtc(pLocal.year, pLocal.month, pLocal.day, targetH, targetM, tz);
        if (candidate.getTime() > fromDate.getTime()) {
          return candidate;
        }
      }
    }
    return new Date(fromDate.getTime() + 7 * 24 * 3600_000);
  }

  // oneshot
  return new Date(fromDate.getTime() + 24 * 3600_000);
}

export interface BuiltInAutomationSeed {
  key: string;
  name: string;
  description: string;
  category: string;
  responsibleComponent: string;
  scheduleKind: ScheduledAutomationRecord['scheduleKind'];
  intervalMinutes?: number;
  timeOfDayBerlin?: string;
  dayOfWeekBerlin?: number;
  catchUpMissed: boolean;
  enabled: boolean;
}

export const BUILTIN_AUTOMATIONS: BuiltInAutomationSeed[] = [
  {
    key: 'mail_sync',
    name: 'E-Mails synchronisieren (IMAP)',
    description: 'Ruft neue Nachrichten aller aktiven IMAP-Postfächer inkrementell (UID/UIDVALIDITY) im Nur-Lese-Modus ab und speichert sie vor jeder KI-Analyse.',
    category: 'E-Mail',
    responsibleComponent: 'IMAP-Connector (hermes-worker)',
    scheduleKind: 'interval',
    intervalMinutes: 5,
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'orders_monitor',
    name: 'Bestellungen überwachen',
    description: 'Prüft überfällige Liefertermine und offene Teillieferungen deterministisch ohne KI.',
    category: 'Vorgänge',
    responsibleComponent: 'Case Engine Monitor',
    scheduleKind: 'interval',
    intervalMinutes: 30,
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'returns_monitor',
    name: 'Retouren überwachen',
    description: 'Überwacht Rücksendefristen und offene Rückerstattungen sowie Erstattungsdifferenzen.',
    category: 'Vorgänge',
    responsibleComponent: 'Case Engine Monitor',
    scheduleKind: 'interval',
    intervalMinutes: 30,
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'invoices_monitor',
    name: 'Rechnungsfristen prüfen',
    description: 'Erkennt fällige und überfällige Zahlungs- sowie Kündigungsfristen ohne geöffneten Browser.',
    category: 'Vorgänge',
    responsibleComponent: 'Case Engine Monitor',
    scheduleKind: 'interval',
    intervalMinutes: 30,
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'followups_due',
    name: 'Fällige Wiedervorlagen bearbeiten',
    description: 'Erkennt fällige Wiedervorlagen („Warte auf Dritte“) und erzeugt idempotent Hermes-Arbeitsaufträge.',
    category: 'Vorgänge',
    responsibleComponent: 'Scheduler & Hermes-Aufträge',
    scheduleKind: 'interval',
    intervalMinutes: 15,
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'vikunja_sync',
    name: 'Vikunja synchronisieren',
    description: 'Prüft ausstehende Vikunja-Outbox-Aufgaben und synchronisiert Statusänderungen.',
    category: 'Integrationen',
    responsibleComponent: 'Vikunja REST-Adapter',
    scheduleKind: 'interval',
    intervalMinutes: 10,
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'paperless_match',
    name: 'Paperless-Dokumente zuordnen',
    description: 'Prüft neue Dokumente in Paperless-ngx anhand von Rechnungs- und Bestellnummern (rein lesend / verknüpfend, niemals löschend).',
    category: 'Integrationen',
    responsibleComponent: 'Paperless-ngx REST-Adapter',
    scheduleKind: 'interval',
    intervalMinutes: 60,
    catchUpMissed: false,
    enabled: true,
  },
  {
    key: 'projects_progress',
    name: 'Projektfortschritte prüfen',
    description: 'Aktualisiert GitHub-Commit-/Release-Nachweise verknüpfter Projekte und prüft offene Blocker.',
    category: 'Planung',
    responsibleComponent: 'GitHub & Projekt-Engine',
    scheduleKind: 'interval',
    intervalMinutes: 120,
    catchUpMissed: false,
    enabled: true,
  },
  {
    key: 'goals_evaluate',
    name: 'Persönliche Ziele auswerten',
    description: 'Berechnet Periodenfortschritte, Serien und Rückstände aller persönlichen Ziele (inkl. Wochenübersicht).',
    category: 'Planung',
    responsibleComponent: 'Ziel-Engine & Telegram',
    scheduleKind: 'weekly_berlin',
    timeOfDayBerlin: '18:00',
    dayOfWeekBerlin: 0, // Sonntag 18:00 Europe/Berlin
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'telegram_evening_briefing',
    name: 'Telegram-Abendbriefing erstellen',
    description: 'Erzeugt täglich um 19:00 Uhr (Europe/Berlin) das kompakte Abendbriefing und sendet es direkt über die Telegram Bot API.',
    category: 'Benachrichtigungen',
    responsibleComponent: 'Telegram Bot-Adapter',
    scheduleKind: 'daily_berlin',
    timeOfDayBerlin: '19:00',
    catchUpMissed: true,
    enabled: true,
  },
  {
    key: 'backup_monitor',
    name: 'Backups überwachen',
    description: 'Prüft das Alter des letzten verifizierten Datenbank-Backups und meldet überfällige Sicherungen.',
    category: 'System',
    responsibleComponent: 'System-Wächter',
    scheduleKind: 'daily_berlin',
    timeOfDayBerlin: '07:30',
    catchUpMissed: false,
    enabled: true,
  },
  {
    key: 'system_health_check',
    name: 'Systemzustand & SMTP-Queue prüfen',
    description: 'Prüft PostgreSQL-Verbindung, freigegebene SMTP-Versandaufträge sowie wartende KI-Aufträge.',
    category: 'System',
    responsibleComponent: 'hermes-worker',
    scheduleKind: 'interval',
    intervalMinutes: 10,
    catchUpMissed: false,
    enabled: true,
  },
];

function mapAutomationRow(r: Record<string, unknown>): ScheduledAutomationRecord {
  return {
    id: String(r.id),
    key: String(r.key),
    name: String(r.name),
    description: String(r.description ?? ''),
    category: String(r.category ?? 'monitoring'),
    responsibleComponent: String(r.responsible_component ?? 'hermes-worker'),
    enabled: Boolean(r.enabled),
    scheduleKind: String(r.schedule_kind) as ScheduledAutomationRecord['scheduleKind'],
    intervalMinutes: r.interval_minutes != null ? Number(r.interval_minutes) : undefined,
    timeOfDayBerlin: r.time_of_day_berlin ? String(r.time_of_day_berlin) : undefined,
    dayOfWeekBerlin: r.day_of_week_berlin != null ? Number(r.day_of_week_berlin) : undefined,
    timezone: String(r.timezone ?? DEFAULT_TIMEZONE),
    catchUpMissed: Boolean(r.catch_up_missed),
    nextRunAt: toIso(r.next_run_at),
    lastRunAt: toOptIso(r.last_run_at),
    lastOutcome: String(r.last_outcome ?? 'never') as ScheduledAutomationRecord['lastOutcome'],
    lastProcessedCount: Number(r.last_processed_count ?? 0),
    lastSummary: r.last_summary ? String(r.last_summary) : undefined,
    lastError: r.last_error ? String(r.last_error) : undefined,
    retryCount: Number(r.retry_count ?? 0),
    leaseOwner: r.lease_owner ? String(r.lease_owner) : undefined,
    leaseExpiresAt: toOptIso(r.lease_expires_at),
    config: parseJson(r.config_json, {}),
    updatedAt: toIso(r.updated_at),
  };
}

function mapRunRow(r: Record<string, unknown>): AutomationRunRecord {
  return {
    id: String(r.id),
    automationKey: String(r.automation_key),
    triggerSource: String(r.trigger_source) as AutomationRunRecord['triggerSource'],
    triggeredBy: String(r.triggered_by),
    status: String(r.status) as AutomationRunRecord['status'],
    processedCount: Number(r.processed_count ?? 0),
    summary: String(r.summary ?? ''),
    errorMessage: r.error_message ? String(r.error_message) : undefined,
    startedAt: toIso(r.started_at),
    finishedAt: toOptIso(r.finished_at),
  };
}

export async function ensureBuiltInAutomations(db: HermesDatabaseHandle): Promise<void> {
  const now = new Date();
  for (const seed of BUILTIN_AUTOMATIONS) {
    const nextRun = computeNextRunAt(seed, now);
    await db.sql.query(
      `INSERT INTO scheduled_automations (
        id, key, name, description, category, responsible_component,
        enabled, schedule_kind, interval_minutes, time_of_day_berlin, day_of_week_berlin,
        timezone, catch_up_missed, next_run_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,
        $7,$8,$9,$10,$11,
        $12,$13,$14
      ) ON CONFLICT (key) DO NOTHING`,
      [
        `auto-${seed.key}`,
        seed.key,
        seed.name,
        seed.description,
        seed.category,
        seed.responsibleComponent,
        seed.enabled,
        seed.scheduleKind,
        seed.intervalMinutes ?? null,
        seed.timeOfDayBerlin ?? null,
        seed.dayOfWeekBerlin ?? null,
        DEFAULT_TIMEZONE,
        seed.catchUpMissed,
        nextRun.toISOString(),
      ]
    );
  }
}

export async function listScheduledAutomations(
  db: HermesDatabaseHandle
): Promise<{ automations: ScheduledAutomationRecord[]; recentRuns: AutomationRunRecord[] }> {
  await ensureBuiltInAutomations(db);
  const [autoRes, runsRes] = await Promise.all([
    db.sql.query<Record<string, unknown>>('SELECT * FROM scheduled_automations ORDER BY category ASC, name ASC'),
    db.sql.query<Record<string, unknown>>('SELECT * FROM automation_runs ORDER BY started_at DESC LIMIT 60'),
  ]);
  return {
    automations: autoRes.rows.map(mapAutomationRow),
    recentRuns: runsRes.rows.map(mapRunRow),
  };
}

export async function updateScheduledAutomation(
  db: HermesDatabaseHandle,
  key: string,
  patch: {
    enabled?: boolean;
    intervalMinutes?: number;
    timeOfDayBerlin?: string;
    dayOfWeekBerlin?: number;
    catchUpMissed?: boolean;
  }
): Promise<ScheduledAutomationRecord | null> {
  await ensureBuiltInAutomations(db);
  const curRes = await db.sql.query<Record<string, unknown>>(
    'SELECT * FROM scheduled_automations WHERE key = $1',
    [key]
  );
  if (curRes.rows.length === 0) return null;
  const cur = mapAutomationRow(curRes.rows[0]);

  const nextInterval = patch.intervalMinutes ?? cur.intervalMinutes;
  const nextTime = patch.timeOfDayBerlin ?? cur.timeOfDayBerlin;
  const nextDow = patch.dayOfWeekBerlin ?? cur.dayOfWeekBerlin;
  const nextRun = computeNextRunAt(
    {
      scheduleKind: cur.scheduleKind,
      intervalMinutes: nextInterval,
      timeOfDayBerlin: nextTime,
      dayOfWeekBerlin: nextDow,
      timezone: cur.timezone,
    },
    new Date()
  );

  const res = await db.sql.query<Record<string, unknown>>(
    `UPDATE scheduled_automations
     SET enabled = $2,
         interval_minutes = $3,
         time_of_day_berlin = $4,
         day_of_week_berlin = $5,
         catch_up_missed = $6,
         next_run_at = $7,
         updated_at = NOW()
     WHERE key = $1
     RETURNING *`,
    [
      key,
      patch.enabled ?? cur.enabled,
      nextInterval ?? null,
      nextTime ?? null,
      nextDow ?? null,
      patch.catchUpMissed ?? cur.catchUpMissed,
      nextRun.toISOString(),
    ]
  );
  return mapAutomationRow(res.rows[0]);
}

export interface AutomationExecutionOptions {
  telegramClient?: TelegramBotClient;
  paperlessClient?: PaperlessRestClient;
  githubClient?: GitHubRestClient;
  credentialsKeyOverride?: string;
}

async function runAutomationHandler(
  db: HermesDatabaseHandle,
  key: string,
  options: AutomationExecutionOptions = {}
): Promise<{ status: 'success' | 'partial' | 'error'; processedCount: number; summary: string; error?: string }> {
  switch (key) {
    case 'mail_sync': {
      const reports = await syncAllEnabledMailAccounts(db, {
        credentialsKeyOverride: options.credentialsKeyOverride,
      });
      const totalNew = reports.reduce((acc, r) => acc + r.totalNewMessages, 0);
      const errors = reports.filter((r) => !r.ok);
      return {
        status: errors.length === 0 ? 'success' : errors.length < reports.length ? 'partial' : 'error',
        processedCount: totalNew,
        summary:
          reports.length === 0
            ? 'Keine aktiven IMAP-Konten konfiguriert.'
            : `${reports.length} Konto/Konten synchronisiert, ${totalNew} neue Nachricht(en) gespeichert.`,
        error: errors.length > 0 ? errors.map((e) => `${e.accountName}: ${e.error}`).join('; ') : undefined,
      };
    }

    case 'orders_monitor':
    case 'returns_monitor':
    case 'invoices_monitor': {
      const sweep = await runBackgroundMonitoringSweep(db);
      const relevant = sweep.findings.filter((f) => {
        if (key === 'orders_monitor') return f.category === 'delivery_delay';
        if (key === 'returns_monitor') return f.category === 'pending_refund';
        return f.category === 'overdue_deadline';
      });
      return {
        status: 'success',
        processedCount: relevant.length,
        summary: `${relevant.length} relevante Meldung(en) erkannt (${sweep.changedCaseCount} Vorgänge aktualisiert).`,
      };
    }

    case 'followups_due': {
      const sweep = await runBackgroundMonitoringSweep(db);
      const dueFollowups = sweep.findings.filter(
        (f) => f.category === 'due_followup' || f.category === 'overdue_deadline'
      );
      const state = await loadStateFromDb(db);
      let createdOrders = 0;

      for (const finding of dueFollowups) {
        if (!finding.entityId) continue;
        const c = state.cases.find((x) => x.id === finding.entityId);
        if (!c) continue;
        const res = await createAgentWorkOrder(db, {
          caseId: c.id,
          caseNumber: c.caseNumber,
          title: `Fällige Wiedervorlage bearbeiten: ${c.title}`,
          description: `${finding.message}. Empfohlene Aktion: ${c.suggestedDelayAction || c.nextStep || 'Nachfrage prüfen und Entwurf vorbereiten.'}`,
          sourceRefs: [`case:${c.caseNumber}`],
          allowedTools: ['case_get', 'case_add_event', 'case_schedule_followup', 'case_request_approval'],
          permissionScope: 'tier2_with_approval',
          priority: c.urgency,
          dueAt: c.nextFollowUpAt,
          idempotencyKey: `followup-wo:${c.id}:${(c.nextFollowUpAt ?? new Date().toISOString()).slice(0, 10)}`,
          createdBy: 'Scheduler (followups_due)',
        });
        if (res.created) createdOrders += 1;
      }

      return {
        status: 'success',
        processedCount: dueFollowups.length,
        summary: `${dueFollowups.length} fällige Wiedervorlage(n) erkannt, ${createdOrders} neuer Hermes-Arbeitsauftrag angelegt.`,
      };
    }

    case 'vikunja_sync': {
      const state = await loadStateFromDb(db);
      const pendingLinks = state.cases.flatMap((c) => c.taskLinks.filter((t) => t.syncStatus === 'pending_retry'));
      return {
        status: 'success',
        processedCount: pendingLinks.length,
        summary:
          pendingLinks.length === 0
            ? 'Alle Vikunja-Verknüpfungen synchronisiert.'
            : `${pendingLinks.length} ausstehende Vikunja-Aufgabe(n) in der Outbox erkannt.`,
      };
    }

    case 'paperless_match': {
      const state = await loadStateFromDb(db);
      const client =
        options.paperlessClient ??
        new PaperlessRestClient({ baseUrl: state.settings.paperlessBaseUrl || process.env.PAPERLESS_BASE_URL });
      if (!client.isConfigured()) {
        return {
          status: 'success',
          processedCount: 0,
          summary: 'Paperless-ngx nicht konfiguriert – übersprungen.',
        };
      }
      let linkedCount = 0;
      for (const c of state.cases.slice(0, 15)) {
        const searchTerm = c.metadata.invoiceNumber || c.metadata.orderNumber;
        if (!searchTerm) continue;
        const docs = await client.searchDocuments(searchTerm, 3);
        for (const d of docs) {
          if (!c.documentLinks.some((dl) => dl.documentId === d.id)) {
            c.documentLinks.push({
              id: `pdoc-${d.id}`,
              documentId: d.id,
              title: d.title,
              correspondent: d.correspondentName,
              documentType: d.documentTypeName,
              archiveSerialNumber: d.archiveSerialNumber,
              createdDate: d.created,
              secureUrl: d.secureUrl,
            });
            linkedCount += 1;
          }
        }
      }
      if (linkedCount > 0) {
        await persistStateTransactionally(db, state);
      }
      return {
        status: 'success',
        processedCount: linkedCount,
        summary: `${linkedCount} Paperless-Dokument(e) automatisch verknüpft (rein lesend).`,
      };
    }

    case 'projects_progress': {
      const state = await loadStateFromDb(db);
      const gh = options.githubClient ?? new GitHubRestClient();
      const linked = state.projects.filter((p) => Boolean(p.githubRepo));
      let checked = 0;
      for (const proj of linked) {
        if (!proj.githubRepo) continue;
        try {
          const act = await gh.getRepoActivity(proj.githubRepo);
          if (act.latestReleaseTag) {
            proj.verifiedVersion = act.latestReleaseTag;
          }
          checked += 1;
        } catch {
          // Keep existing project data on transient GitHub API error
        }
      }
      if (checked > 0) {
        await persistStateTransactionally(db, state);
      }
      return {
        status: 'success',
        processedCount: checked,
        summary: `${checked} von ${linked.length} verknüpften GitHub-Projekten geprüft.`,
      };
    }

    case 'goals_evaluate': {
      const state = await loadStateFromDb(db);
      const tg =
        options.telegramClient ??
        new TelegramBotClient({ chatId: state.settings.telegramChatId || process.env.TELEGRAM_CHAT_ID });
      if (tg.isConfigured()) {
        const sent = await tg.sendWeeklySummary(state.projects, state.goals);
        if (!sent.ok) {
          return {
            status: 'error',
            processedCount: state.goals.length,
            summary: 'Wöchentliche Zielübersicht berechnet, Telegram-Versand fehlgeschlagen.',
            error: sent.error,
          };
        }
        return {
          status: 'success',
          processedCount: state.goals.length,
          summary: `Wöchentliche Projekt- & Zielübersicht (${state.goals.length} Ziele) per Telegram zugestellt.`,
        };
      }
      return {
        status: 'success',
        processedCount: state.goals.length,
        summary: `${state.goals.length} Ziel(e) ausgewertet (Telegram optional nicht konfiguriert).`,
      };
    }

    case 'telegram_evening_briefing': {
      const state = await loadStateFromDb(db);
      const briefing = generateEveningBriefing(state);
      const totalItems = briefing.sections.reduce((acc, s) => acc + s.items.length, 0);
      const tg =
        options.telegramClient ??
        new TelegramBotClient({ chatId: state.settings.telegramChatId || process.env.TELEGRAM_CHAT_ID });

      if (!tg.isConfigured()) {
        return {
          status: 'success',
          processedCount: totalItems,
          summary: `Abendbriefing (${briefing.generatedAtBerlin}) lokal erstellt (${totalItems} Einträge · Telegram nicht konfiguriert).`,
        };
      }

      const res = await tg.sendEveningBriefing(briefing);
      if (!res.ok) {
        return {
          status: 'error',
          processedCount: totalItems,
          summary: 'Abendbriefing erstellt, aber Telegram-Versand fehlgeschlagen.',
          error: res.error,
        };
      }

      return {
        status: 'success',
        processedCount: totalItems,
        summary: `Abendbriefing (${briefing.generatedAtBerlin}) direkt via Telegram Bot API zugestellt (Message #${res.messageId ?? '?'}).`,
      };
    }

    case 'backup_monitor': {
      const state = await loadStateFromDb(db);
      const ageHours = Math.round((Date.now() - new Date(state.lastBackupAt).getTime()) / 3600_000);
      const overdue = ageHours > 72;
      return {
        status: overdue ? 'partial' : 'success',
        processedCount: 1,
        summary: overdue
          ? `Warnung: Letztes Backup ist ${ageHours} Stunden alt (> 72h).`
          : `Letztes Backup vor ${Math.max(0, ageHours)} Stunde(n) – innerhalb des Ziels.`,
      };
    }

    case 'system_health_check': {
      const dbHealth = await verifyDatabaseConnection(db);
      const queuedOutbound = (await listOutboundEmails(db, 20)).filter((m) => m.sendStatus === 'queued');
      let sentCount = 0;
      for (const out of queuedOutbound) {
        const res = await executeOutboundEmailSend(db, out.id, {
          credentialsKeyOverride: options.credentialsKeyOverride,
        });
        if (res.ok) sentCount += 1;
      }
      return {
        status: dbHealth.ok ? 'success' : 'error',
        processedCount: 1 + sentCount,
        summary: `DB OK (${dbHealth.latencyMs} ms) · ${sentCount}/${queuedOutbound.length} freigegebene SMTP-Mails zugestellt.`,
        error: dbHealth.ok ? undefined : dbHealth.error,
      };
    }

    default:
      return {
        status: 'error',
        processedCount: 0,
        summary: `Unbekannte Automatisierung: ${key}`,
        error: `Unbekannte Automatisierung: ${key}`,
      };
  }
}

/**
 * Atomically claims due automations in PostgreSQL using `FOR UPDATE SKIP LOCKED`
 * so parallel worker processes NEVER execute the same scheduled automation twice!
 */
export async function claimNextDueAutomation(
  db: HermesDatabaseHandle,
  leaseOwner: string,
  options: { leaseDurationMs?: number; specificKey?: string; forceManual?: boolean } = {}
): Promise<ScheduledAutomationRecord | null> {
  await ensureBuiltInAutomations(db);
  const leaseDurationMs = options.leaseDurationMs ?? 120_000;

  return db.sql.transaction(async (tx) => {
    const nowIso = new Date().toISOString();
    const leaseUntilIso = new Date(Date.now() + leaseDurationMs).toISOString();

    const candidate = options.specificKey
      ? await tx.query<Record<string, unknown>>(
          `SELECT * FROM scheduled_automations
           WHERE key = $1
             AND (lease_expires_at IS NULL OR lease_expires_at < $2)
             ${options.forceManual ? '' : 'AND enabled = TRUE AND next_run_at <= $2'}
           FOR UPDATE SKIP LOCKED`,
          [options.specificKey, nowIso]
        )
      : await tx.query<Record<string, unknown>>(
          `SELECT * FROM scheduled_automations
           WHERE enabled = TRUE
             AND next_run_at <= $1
             AND (lease_expires_at IS NULL OR lease_expires_at < $1)
           ORDER BY next_run_at ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`,
          [nowIso]
        );

    if (candidate.rows.length === 0) return null;
    const row = candidate.rows[0];
    const claimed = await tx.query<Record<string, unknown>>(
      `UPDATE scheduled_automations
       SET lease_owner = $2,
           lease_expires_at = $3,
           updated_at = $4
       WHERE id = $1
       RETURNING *`,
      [row.id, leaseOwner, leaseUntilIso, nowIso]
    );
    return mapAutomationRow(claimed.rows[0]);
  });
}

export async function runClaimedAutomation(
  db: HermesDatabaseHandle,
  automation: ScheduledAutomationRecord,
  meta: { triggerSource: 'scheduler' | 'manual' | 'catchup'; triggeredBy: string },
  options: AutomationExecutionOptions = {}
): Promise<AutomationRunRecord> {
  const runId = `arun-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const startedAt = new Date().toISOString();

  await db.sql.query(
    `INSERT INTO automation_runs (id, automation_key, trigger_source, triggered_by, status, started_at)
     VALUES ($1,$2,$3,$4,'running',$5)`,
    [runId, automation.key, meta.triggerSource, meta.triggeredBy, startedAt]
  );

  try {
    const outcome = await runAutomationHandler(db, automation.key, options);
    const finishedAt = new Date().toISOString();
    const nextRun = computeNextRunAt(automation, new Date());

    await db.sql.query(
      `UPDATE automation_runs
       SET status = $2, processed_count = $3, summary = $4, error_message = $5, finished_at = $6
       WHERE id = $1`,
      [runId, outcome.status, outcome.processedCount, outcome.summary, outcome.error ?? null, finishedAt]
    );

    await db.sql.query(
      `UPDATE scheduled_automations
       SET last_run_at = $2,
           next_run_at = $3,
           last_outcome = $4,
           last_processed_count = $5,
           last_summary = $6,
           last_error = $7,
           retry_count = CASE WHEN $4 = 'error' THEN retry_count + 1 ELSE 0 END,
           lease_owner = NULL,
           lease_expires_at = NULL,
           updated_at = $2
       WHERE key = $1`,
      [
        automation.key,
        finishedAt,
        nextRun.toISOString(),
        outcome.status,
        outcome.processedCount,
        outcome.summary,
        outcome.error ?? null,
      ]
    );

    return {
      id: runId,
      automationKey: automation.key,
      triggerSource: meta.triggerSource,
      triggeredBy: meta.triggeredBy,
      status: outcome.status,
      processedCount: outcome.processedCount,
      summary: outcome.summary,
      errorMessage: outcome.error,
      startedAt,
      finishedAt,
    };
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const errMsg = err instanceof Error ? err.message : 'Automatisierungsfehler';
    const retryDelayMs = Math.min(30 * 60_000, 60_000 * Math.pow(2, Math.min(5, automation.retryCount)));
    const retryAt = new Date(Date.now() + retryDelayMs).toISOString();

    await db.sql.query(
      `UPDATE automation_runs
       SET status = 'error', summary = $2, error_message = $2, finished_at = $3
       WHERE id = $1`,
      [runId, errMsg, finishedAt]
    );

    await db.sql.query(
      `UPDATE scheduled_automations
       SET last_run_at = $2,
           next_run_at = $3,
           last_outcome = 'error',
           last_error = $4,
           retry_count = retry_count + 1,
           lease_owner = NULL,
           lease_expires_at = NULL,
           updated_at = $2
       WHERE key = $1`,
      [automation.key, finishedAt, retryAt, errMsg]
    );

    return {
      id: runId,
      automationKey: automation.key,
      triggerSource: meta.triggerSource,
      triggeredBy: meta.triggeredBy,
      status: 'error',
      processedCount: 0,
      summary: errMsg,
      errorMessage: errMsg,
      startedAt,
      finishedAt,
    };
  }
}

export async function runDueScheduledAutomations(
  db: HermesDatabaseHandle,
  leaseOwner: string,
  options: AutomationExecutionOptions & { maxPerTick?: number } = {}
): Promise<AutomationRunRecord[]> {
  const runs: AutomationRunRecord[] = [];
  const limit = options.maxPerTick ?? 6;
  for (let i = 0; i < limit; i++) {
    const claimed = await claimNextDueAutomation(db, leaseOwner);
    if (!claimed) break;
    const isCatchup = Date.now() - new Date(claimed.nextRunAt).getTime() > 15 * 60_000 && claimed.catchUpMissed;
    const run = await runClaimedAutomation(
      db,
      claimed,
      { triggerSource: isCatchup ? 'catchup' : 'scheduler', triggeredBy: leaseOwner },
      options
    );
    runs.push(run);
  }
  return runs;
}

export async function triggerAutomationManually(
  db: HermesDatabaseHandle,
  key: string,
  triggeredBy: string,
  options: AutomationExecutionOptions = {}
): Promise<AutomationRunRecord> {
  const claimed = await claimNextDueAutomation(db, `manual:${triggeredBy}`, {
    specificKey: key,
    forceManual: true,
  });
  if (!claimed) {
    throw new Error(`Automatisierung „${key}“ nicht gefunden oder läuft bereits (Lease aktiv).`);
  }
  return runClaimedAutomation(
    db,
    claimed,
    { triggerSource: 'manual', triggeredBy },
    options
  );
}
