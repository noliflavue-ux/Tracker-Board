import type { Express, Request, Response } from 'express';
import type { HermesDatabaseHandle } from '../db/client';
import { loadStateFromDb, persistStateTransactionally } from '../db/repository';
import { decideApproval, generateEveningBriefing } from '../engine/caseEngine';
import type { AuthIdentity, AuditLogEntry, HermesDatabaseState } from '../engine/types';
import { deriveEngineActor, type AuthenticatedRequest, type HermesAuthService } from './auth';
import { resolveAccountPassword } from './mail/crypto';
import { syncMailAccount, testImapConnection } from './mail/imapConnector';
import {
  createMailAccount,
  deleteMailAccount,
  getMailAccountInternal,
  listMailAccountsSafe,
  listOutboundEmails,
  listRawEmails,
  rotateMailAccountCredentials,
  syncOutboundApprovalStatus,
  updateMailAccount,
} from './mail/mailRepository';
import { draftOutboundEmailWithApproval, executeOutboundEmailSend, testSmtpConnection } from './mail/smtpConnector';
import { GitHubRestClient } from './providers/githubProvider';
import { ImmoDockClient } from './providers/immodockProvider';
import { PaperlessRestClient } from './providers/paperlessProvider';
import { TelegramBotClient, verifyTelegramAuthorizedChat } from './providers/telegramProvider';
import {
  listScheduledAutomations,
  triggerAutomationManually,
  updateScheduledAutomation,
  type AutomationExecutionOptions,
} from './scheduler';
import {
  claimWorkOrderSchema,
  completeWorkOrderSchema,
  createMailAccountSchema,
  createWorkOrderSchema,
  draftOutboundEmailSchema,
  rotateMailSecretSchema,
  testMailConnectionSchema,
  updateAutomationSchema,
  updateMailAccountSchema,
} from './validation';
import {
  claimNextAgentWorkOrder,
  completeAgentWorkOrder,
  createAgentWorkOrder,
  listAgentWorkOrders,
} from './workOrders';

export interface RegisterV03RoutesOptions {
  credentialsKeyOverride?: string;
  telegramBotTokenOverride?: string;
  telegramChatIdOverride?: string;
  telegramApiBaseUrlOverride?: string;
  paperlessBaseUrlOverride?: string;
  paperlessApiTokenOverride?: string;
  githubApiBaseUrlOverride?: string;
}

function appendAudit(
  state: HermesDatabaseState,
  identity: AuthIdentity,
  action: string,
  targetType: AuditLogEntry['targetType'],
  targetId: string,
  summary: string,
  tier: 1 | 2 | 3 = 1,
  outcome: 'allowed' | 'blocked' | 'queued' = 'allowed'
): void {
  state.auditLog.unshift({
    id: `aud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    actor: deriveEngineActor(identity),
    actorRole: identity.role,
    actorSubject: identity.subject,
    action,
    targetType,
    targetId,
    summary,
    tier,
    outcome,
  });
}

export function registerV03StandaloneRoutes(
  app: Express,
  db: HermesDatabaseHandle,
  authService: HermesAuthService,
  options: RegisterV03RoutesOptions = {}
): void {
  const buildTelegramClient = (state?: HermesDatabaseState) =>
    new TelegramBotClient({
      botToken: options.telegramBotTokenOverride ?? process.env.TELEGRAM_BOT_TOKEN,
      chatId: options.telegramChatIdOverride ?? state?.settings.telegramChatId ?? process.env.TELEGRAM_CHAT_ID,
      apiBaseUrl: options.telegramApiBaseUrlOverride ?? process.env.TELEGRAM_API_BASE_URL,
    });

  const buildPaperlessClient = (state?: HermesDatabaseState) =>
    new PaperlessRestClient({
      baseUrl: options.paperlessBaseUrlOverride ?? state?.settings.paperlessBaseUrl ?? process.env.PAPERLESS_BASE_URL,
      apiToken: options.paperlessApiTokenOverride ?? process.env.PAPERLESS_API_TOKEN,
    });

  const buildAutomationOptions = (state?: HermesDatabaseState): AutomationExecutionOptions => ({
    telegramClient: buildTelegramClient(state),
    paperlessClient: buildPaperlessClient(state),
    githubClient: new GitHubRestClient({ apiBaseUrl: options.githubApiBaseUrlOverride }),
    credentialsKeyOverride: options.credentialsKeyOverride,
  });

  // ============================================================================
  // 1. Mail Accounts (IMAP & SMTP) — Strictly Admin for mutations, NEVER exposes passwords
  // ============================================================================

  app.get('/api/mail-accounts', authService.requireAuth(['admin', 'user']), async (_req, res) => {
    try {
      const accounts = await listMailAccountsSafe(db);
      res.json({ accounts });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'E-Mail-Konten nicht ladbar.' });
    }
  });

  app.post('/api/mail-accounts', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    const parsed = createMailAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige E-Mail-Kontodaten.' });
      return;
    }
    try {
      const account = await createMailAccount(db, parsed.data, {
        credentialsKeyOverride: options.credentialsKeyOverride,
      });
      const state = await loadStateFromDb(db);
      appendAudit(
        state,
        req.auth!,
        'mail.account_created',
        'mail',
        account.id,
        `E-Mail-Konto „${account.name}“ (${account.imapHost}:${account.imapPort}) angelegt.`,
        2
      );
      await persistStateTransactionally(db, state);
      res.status(201).json({ account });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'E-Mail-Konto konnte nicht angelegt werden.' });
    }
  });

  app.patch('/api/mail-accounts/:id', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    const parsed = updateMailAccountSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Änderungen.' });
      return;
    }
    try {
      const updated = await updateMailAccount(db, req.params.id, parsed.data, {
        credentialsKeyOverride: options.credentialsKeyOverride,
      });
      if (!updated) {
        res.status(404).json({ error: 'E-Mail-Konto nicht gefunden.' });
        return;
      }
      const state = await loadStateFromDb(db);
      appendAudit(
        state,
        req.auth!,
        'mail.account_updated',
        'mail',
        updated.id,
        `E-Mail-Konto „${updated.name}“ aktualisiert (aktiv=${updated.enabled}).`,
        2
      );
      await persistStateTransactionally(db, state);
      res.json({ account: updated });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Konto konnte nicht aktualisiert werden.' });
    }
  });

  app.delete('/api/mail-accounts/:id', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = await deleteMailAccount(db, req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'E-Mail-Konto nicht gefunden.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Löschen fehlgeschlagen.' });
    }
  });

  app.post(
    '/api/mail-accounts/:id/rotate-secret',
    authService.requireAuth(['admin']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = rotateMailSecretSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Rotationsdaten.' });
        return;
      }
      try {
        const rotated = await rotateMailAccountCredentials(db, req.params.id, parsed.data.newPassword, {
          newKeyOverride: options.credentialsKeyOverride,
        });
        if (!rotated) {
          res.status(404).json({ error: 'E-Mail-Konto nicht gefunden.' });
          return;
        }
        const state = await loadStateFromDb(db);
        appendAudit(
          state,
          req.auth!,
          'mail.credentials_rotated',
          'security',
          rotated.id,
          `Zugangsdaten für E-Mail-Konto „${rotated.name}“ rotiert (Key-Version v${rotated.credentialKeyVersion}).`,
          2
        );
        await persistStateTransactionally(db, state);
        res.json({ account: rotated });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Rotation fehlgeschlagen.' });
      }
    }
  );

  app.post('/api/mail-accounts/test', authService.requireAuth(['admin']), async (req, res) => {
    const parsed = testMailConnectionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Verbindungsdaten unvollständig.' });
      return;
    }
    const imap = await testImapConnection({
      host: parsed.data.imapHost,
      port: parsed.data.imapPort,
      tls: parsed.data.imapTls,
      username: parsed.data.username,
      password: parsed.data.password,
    });
    const smtp = parsed.data.smtpHost
      ? await testSmtpConnection({
          host: parsed.data.smtpHost,
          port: parsed.data.smtpPort ?? 587,
          tls: parsed.data.smtpTls ?? true,
          username: parsed.data.username,
          password: parsed.data.password,
        })
      : undefined;
    res.json({ imap, smtp });
  });

  app.post('/api/mail-accounts/:id/test', authService.requireAuth(['admin', 'user']), async (req, res) => {
    try {
      const account = await getMailAccountInternal(db, req.params.id);
      if (!account) {
        res.status(404).json({ error: 'E-Mail-Konto nicht gefunden.' });
        return;
      }
      const password = resolveAccountPassword(account, { overrideKey: options.credentialsKeyOverride });
      if (!password) {
        res.status(400).json({ error: 'Kein Passwort oder .env-Secret für dieses Konto konfiguriert.' });
        return;
      }
      const imap = await testImapConnection({
        host: account.imapHost,
        port: account.imapPort,
        tls: account.imapTls,
        username: account.username,
        password,
      });
      const smtp =
        account.smtpEnabled && account.smtpHost
          ? await testSmtpConnection({
              host: account.smtpHost,
              port: account.smtpPort ?? 587,
              tls: account.smtpTls,
              username: account.username,
              password,
            })
          : undefined;
      res.json({ imap, smtp });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Verbindungstest fehlgeschlagen.' });
    }
  });

  app.post('/api/mail-accounts/:id/sync', authService.requireAuth(['admin', 'user']), async (req, res) => {
    try {
      const report = await syncMailAccount(db, req.params.id, {
        credentialsKeyOverride: options.credentialsKeyOverride,
      });
      const accounts = await listMailAccountsSafe(db);
      res.json({ report, accounts });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Synchronisation fehlgeschlagen.' });
    }
  });

  app.get('/api/mail/raw-emails', authService.requireAuth(['admin', 'user', 'hermes_agent']), async (req, res) => {
    try {
      const emails = await listRawEmails(db, {
        limit: Number(req.query.limit ?? 50),
        accountId: typeof req.query.accountId === 'string' ? req.query.accountId : undefined,
        status: typeof req.query.status === 'string' ? req.query.status : undefined,
      });
      res.json({ emails });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'E-Mail-Eingang nicht ladbar.' });
    }
  });

  // ============================================================================
  // 2. Outbound SMTP Queue (Human Approval Gate & Ambiguous Send Protection)
  // ============================================================================

  app.get('/api/mail/outbound', authService.requireAuth(['admin', 'user', 'hermes_agent']), async (_req, res) => {
    try {
      const outbound = await listOutboundEmails(db, 60);
      res.json({ outbound });
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : 'Postausgang nicht ladbar.' });
    }
  });

  app.post(
    '/api/mail/outbound/draft',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = draftOutboundEmailSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültiger E-Mail-Entwurf.' });
        return;
      }
      // Agents may NEVER set autoSendRuleId unilaterally
      if (parsed.data.autoSendRuleId && req.auth!.role !== 'admin') {
        res.status(403).json({ error: 'Nur Administratoren dürfen eng begrenzte Auto-Versandregeln setzen.' });
        return;
      }
      try {
        const result = await draftOutboundEmailWithApproval(db, {
          ...parsed.data,
          draftedBy: deriveEngineActor(req.auth!) === 'Mensch' ? req.auth!.displayName : 'Hermes',
        });
        res.status(201).json(result);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Entwurf konnte nicht erstellt werden.' });
      }
    }
  );

  app.post(
    '/api/mail/outbound/:id/send',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const outcome = await executeOutboundEmailSend(db, req.params.id, {
          credentialsKeyOverride: options.credentialsKeyOverride,
        });
        const statusCode = outcome.ok
          ? 200
          : outcome.record.sendStatus === 'blocked'
            ? 403
            : outcome.record.sendStatus === 'uncertain_manual_check'
              ? 409
              : 502;
        res.status(statusCode).json(outcome);
      } catch (err) {
        res.status(404).json({ error: err instanceof Error ? err.message : 'Versand fehlgeschlagen.' });
      }
    }
  );

  // ============================================================================
  // 3. Built-in PostgreSQL Scheduler & Automations View (No n8n, No Redis)
  // ============================================================================

  app.get(
    '/api/automations',
    authService.requireAuth(['admin', 'user', 'hermes_agent', 'readonly_integration']),
    async (_req, res) => {
      try {
        const data = await listScheduledAutomations(db);
        res.json(data);
      } catch (err) {
        res.status(503).json({ error: err instanceof Error ? err.message : 'Automatisierungen nicht ladbar.' });
      }
    }
  );

  app.patch(
    '/api/automations/:key',
    authService.requireAuth(['admin']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = updateAutomationSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Automatisierungsdaten.' });
        return;
      }
      try {
        const updated = await updateScheduledAutomation(db, req.params.key, parsed.data);
        if (!updated) {
          res.status(404).json({ error: 'Automatisierung nicht gefunden.' });
          return;
        }
        const state = await loadStateFromDb(db);
        appendAudit(
          state,
          req.auth!,
          'automation.updated',
          'automation',
          updated.key,
          `Automatisierung „${updated.name}“ angepasst (aktiv=${updated.enabled}).`,
          2
        );
        await persistStateTransactionally(db, state);
        const full = await listScheduledAutomations(db);
        res.json({ automation: updated, ...full });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Aktualisierung fehlgeschlagen.' });
      }
    }
  );

  app.post(
    '/api/automations/:key/run',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const state = await loadStateFromDb(db);
        const run = await triggerAutomationManually(
          db,
          req.params.key,
          req.auth!.username,
          buildAutomationOptions(state)
        );
        const full = await listScheduledAutomations(db);
        res.json({ run, ...full });
      } catch (err) {
        res.status(409).json({ error: err instanceof Error ? err.message : 'Manuelle Ausführung fehlgeschlagen.' });
      }
    }
  );

  // ============================================================================
  // 4. Autonomous Hermes Agent Work Orders (Atomic Pull/Claim with Lease Lock)
  // ============================================================================

  app.get(
    '/api/agent-work-orders',
    authService.requireAuth(['admin', 'user', 'hermes_agent', 'readonly_integration']),
    async (req, res) => {
      try {
        const workOrders = await listAgentWorkOrders(db, {
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          caseId: typeof req.query.caseId === 'string' ? req.query.caseId : undefined,
          limit: Number(req.query.limit ?? 50),
        });
        res.json({ workOrders });
      } catch (err) {
        res.status(503).json({ error: err instanceof Error ? err.message : 'Arbeitsaufträge nicht ladbar.' });
      }
    }
  );

  app.post(
    '/api/agent-work-orders',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = createWorkOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültiger Arbeitsauftrag.' });
        return;
      }
      try {
        const created = await createAgentWorkOrder(db, {
          ...parsed.data,
          createdBy: req.auth!.displayName,
        });
        res.status(created.created ? 201 : 200).json(created);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Arbeitsauftrag fehlgeschlagen.' });
      }
    }
  );

  app.post(
    '/api/agent-work-orders/claim',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = claimWorkOrderSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: 'Ungültige Claim-Parameter.' });
        return;
      }
      try {
        const leaseOwner = parsed.data.leaseOwner || `agent:${req.auth!.subject}`;
        const claimed = await claimNextAgentWorkOrder(db, leaseOwner, {
          leaseDurationMs: parsed.data.leaseDurationMs,
          specificWorkOrderId: parsed.data.specificWorkOrderId,
        });
        res.json({ workOrder: claimed });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Claim fehlgeschlagen.' });
      }
    }
  );

  app.post(
    '/api/agent-work-orders/:id/complete',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = completeWorkOrderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültiges Ergebnis.' });
        return;
      }
      try {
        const updated = await completeAgentWorkOrder(db, req.params.id, {
          ...parsed.data,
          leaseOwner: parsed.data.leaseOwner,
        });
        if (!updated) {
          res.status(404).json({ error: 'Arbeitsauftrag nicht gefunden.' });
          return;
        }
        res.json({ workOrder: updated });
      } catch (err) {
        res.status(409).json({ error: err instanceof Error ? err.message : 'Abschluss fehlgeschlagen.' });
      }
    }
  );

  // ============================================================================
  // 5. Direct Native Integrations (Telegram, Paperless-ngx, ImmoDock, GitHub)
  // ============================================================================

  app.post('/api/integrations/telegram/test', authService.requireAuth(['admin', 'user']), async (_req, res) => {
    const state = await loadStateFromDb(db);
    const tg = buildTelegramClient(state);
    res.json(await tg.testConnection());
  });

  app.post('/api/integrations/telegram/notify', authService.requireAuth(['admin', 'user']), async (req, res) => {
    const message = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!message) {
      res.status(400).json({ error: 'Nachrichtentext fehlt.' });
      return;
    }
    const state = await loadStateFromDb(db);
    const tg = buildTelegramClient(state);
    const result = await tg.sendMessage(message);
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.post('/api/integrations/telegram/briefing', authService.requireAuth(['admin', 'user']), async (_req, res) => {
    const state = await loadStateFromDb(db);
    const briefing = generateEveningBriefing(state);
    const tg = buildTelegramClient(state);
    const sent = await tg.sendEveningBriefing(briefing);
    res.status(sent.ok ? 200 : 502).json({ briefing, telegram: sent });
  });

  // Authenticated Telegram Webhook Callback for Stufe-2 Approvals (strictly verifies chat_id + optional secret header)
  app.post('/api/webhooks/telegram', async (req: Request, res: Response) => {
    try {
      const secretToken = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
      if (secretToken && req.headers['x-telegram-bot-api-secret-token'] !== secretToken) {
        res.status(401).json({ error: 'Ungültiges Telegram-Webhook-Secret.' });
        return;
      }

      const callback = req.body?.callback_query as
        | { data?: string; message?: { chat?: { id?: string | number } }; from?: { username?: string } }
        | undefined;
      if (!callback?.data || !callback.message?.chat?.id) {
        res.json({ ok: true, ignored: true });
        return;
      }

      const state = await loadStateFromDb(db);
      const allowedChat =
        options.telegramChatIdOverride ?? state.settings.telegramChatId ?? process.env.TELEGRAM_CHAT_ID;
      if (!verifyTelegramAuthorizedChat(callback.message.chat.id, allowedChat)) {
        res.status(403).json({ error: 'Unautorisierte Telegram Chat-ID.' });
        return;
      }

      const [verb, approvalId] = callback.data.split(':');
      if ((verb !== 'approve' && verb !== 'reject') || !approvalId) {
        res.json({ ok: true, ignored: true });
        return;
      }

      const decision = verb === 'approve' ? 'approved' : 'rejected';
      const decided = decideApproval(state, {
        approvalId,
        decision,
        note: `Via authentifiziertem Telegram-Callback (${callback.from?.username ?? 'Chat-Besitzer'}).`,
      });
      await persistStateTransactionally(db, decided.state);
      if (decided.ok) {
        await syncOutboundApprovalStatus(db, approvalId, decision);
      }
      res.json({ ok: decided.ok, approval: decided.data, error: decided.error });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Telegram-Webhook fehlgeschlagen.' });
    }
  });

  app.post('/api/integrations/paperless/test', authService.requireAuth(['admin', 'user']), async (req, res) => {
    const state = await loadStateFromDb(db);
    const client = new PaperlessRestClient({
      baseUrl:
        typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()
          ? req.body.baseUrl.trim()
          : options.paperlessBaseUrlOverride ?? state.settings.paperlessBaseUrl ?? process.env.PAPERLESS_BASE_URL,
      apiToken: options.paperlessApiTokenOverride ?? process.env.PAPERLESS_API_TOKEN,
    });
    res.json(await client.testConnection());
  });

  app.get(
    '/api/integrations/paperless/search',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req, res) => {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (!q) {
        res.json({ documents: [] });
        return;
      }
      try {
        const state = await loadStateFromDb(db);
        const client = buildPaperlessClient(state);
        const documents = await client.searchDocuments(q, 10);
        res.json({ documents });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'Paperless-Suche fehlgeschlagen.' });
      }
    }
  );

  app.post('/api/integrations/immodock/test', authService.requireAuth(['admin', 'user']), async (req, res) => {
    const state = await loadStateFromDb(db);
    const client = new ImmoDockClient({
      baseUrl:
        typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()
          ? req.body.baseUrl.trim()
          : state.settings.immodockBaseUrl ?? process.env.IMMODOCK_BASE_URL,
    });
    res.json(await client.testConnection());
  });

  app.get(
    '/api/integrations/immodock/properties',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (_req, res) => {
      const state = await loadStateFromDb(db);
      const client = new ImmoDockClient({
        baseUrl: state.settings.immodockBaseUrl ?? process.env.IMMODOCK_BASE_URL,
      });
      res.json({ properties: await client.listProperties() });
    }
  );

  app.get(
    '/api/integrations/github/activity',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req, res) => {
      const state = await loadStateFromDb(db);
      const repo =
        typeof req.query.repo === 'string' && req.query.repo.trim()
          ? req.query.repo.trim()
          : state.settings.githubDefaultRepo || 'noliflavue-ux/Tracker-Board';
      try {
        const gh = new GitHubRestClient({ apiBaseUrl: options.githubApiBaseUrlOverride });
        const activity = await gh.getRepoActivity(repo);
        res.json({ activity });
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : 'GitHub-Abruf fehlgeschlagen.' });
      }
    }
  );
}
