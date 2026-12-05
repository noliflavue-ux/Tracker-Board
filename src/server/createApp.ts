import crypto from 'crypto';
import express, { type Express, type Request, type Response } from 'express';
import type { HermesDatabaseHandle } from '../db/client';
import { verifyDatabaseConnection } from '../db/client';
import {
  DatabasePersistenceError,
  OptimisticLockConflictError,
  enqueuePersistentJob,
  loadStateFromDb,
  persistStateTransactionally,
  recordWebhookDeliveryIfNew,
  replaceAllDataTransactionally,
  requeueJobForManualRetry,
} from '../db/repository';
import {
  MCP_TOOL_CATALOG,
  addCaseComment,
  advanceCaseWorkflow,
  completeProject,
  confirmRefund,
  createBackupSnapshot,
  createCase,
  decideAiProposal,
  decideApproval,
  executeMcpTool,
  generateEveningBriefing,
  ingestEmailIntoInbox,
  recomputeOverdueFlags,
  recordGoalProgress,
  restoreBackupSnapshot,
  syncVikunjaTask,
  updateProjectMilestone,
} from '../engine/caseEngine';
import { createMilestonesFromTemplate } from '../engine/projectsGoals';
import { createInitialSeedState } from '../engine/seedData';
import type {
  AuthIdentity,
  AuditLogEntry,
  EnvSecretStatus,
  HermesDatabaseState,
  ProjectRecord,
} from '../engine/types';
import { WORKFLOW_DEFINITIONS } from '../engine/workflows';
import { handleMcpHttpRequest } from '../mcp/mcpServer';
import {
  HermesAuthService,
  deriveEngineActor,
  type AuthenticatedRequest,
} from './auth';
import { runBackgroundMonitoringSweep } from './monitor';
import { checkOllamaHealth, extractEmailWithOllama } from './providers/ollamaProvider';
import { VikunjaRestClient } from './providers/vikunjaProvider';
import {
  aiProposalDecideSchema,
  approvalDecideSchema,
  commentSchema,
  createCaseSchema,
  createProjectSchema,
  createServiceTokenSchema,
  createUserSchema,
  emailIngestSchema,
  goalProgressSchema,
  loginSchema,
  mcpCallSchema,
  refundSchema,
  restoreBackupSchema,
  settingsPatchSchema,
  setupAdminSchema,
  transitionCaseSchema,
  updateMilestoneSchema,
  vikunjaSyncSchema,
} from './validation';
import { isCredentialsMasterKeyConfigured } from './mail/crypto';
import { storeRawEmailIdempotently, syncOutboundApprovalStatus } from './mail/mailRepository';
import { registerV03StandaloneRoutes, type RegisterV03RoutesOptions } from './v03Routes';
import { processNextDueJob } from './worker';

export interface CreateHermesAppOptions {
  nodeEnv?: string;
  dataMode?: 'production' | 'demo';
  vikunjaApiTokenOverride?: string;
  vikunjaWebhookSecretOverride?: string;
  v03?: RegisterV03RoutesOptions;
}

function timingSafeCompare(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function stampAuditActor(state: HermesDatabaseState, identity: AuthIdentity): void {
  const latest = state.auditLog[0];
  if (latest && !latest.actorRole) {
    latest.actorRole = identity.role;
    latest.actorSubject = identity.subject;
  }
}

function pushSecurityAudit(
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

function syncIntegrationStatuses(
  state: HermesDatabaseState,
  db: HermesDatabaseHandle,
  vikunjaConfigured: boolean
): HermesDatabaseState {
  const next: HermesDatabaseState = {
    ...state,
    integrations: state.integrations.map((i) => ({ ...i })),
  };

  const dbInteg = next.integrations.find((i) => i.id === 'database');
  if (dbInteg) {
    dbInteg.status = db.isProductionDatabase ? 'operational' : 'degraded';
    dbInteg.modeLabel = db.label;
    dbInteg.endpoint = db.endpointDisplay;
    dbInteg.detail = db.isProductionDatabase
      ? 'Echte PostgreSQL-Datenbank mit Transaktionen, Constraints, Optimistic Locking & Outbox.'
      : 'Entwicklungs-/Vorschauadapter (PGlite). Im Produktivbetrieb (NODE_ENV=production) gesperrt.';
  }

  const ollama = next.integrations.find((i) => i.id === 'ollama');
  if (ollama) {
    ollama.endpoint = next.settings.ollamaBaseUrl;
    ollama.status = next.settings.ollamaOnline ? 'operational' : 'offline';
    ollama.modeLabel = next.settings.ollamaOnline
      ? `Konfiguriert (${next.settings.aiOperatingMode})`
      : 'Offline (Warteschlange aktiv)';
    ollama.detail = next.settings.ollamaOnline
      ? `Endpunkt: ${next.settings.ollamaBaseUrl} · Modelle: ${next.settings.preferredStage1Model} / ${next.settings.preferredStage2Model}.`
      : 'Lokaler Ollama-Server offline. E-Mails werden mit vollständigem Payload persistent zwischengespeichert.';
  }

  const vikunja = next.integrations.find((i) => i.id === 'vikunja');
  if (vikunja) {
    vikunja.endpoint = next.settings.vikunjaBaseUrl || process.env.VIKUNJA_BASE_URL || '(nicht konfiguriert)';
    if (!vikunjaConfigured) {
      vikunja.status = 'degraded';
      vikunja.modeLabel = 'Nicht konfiguriert (Token fehlt)';
      vikunja.detail = 'Setze VIKUNJA_BASE_URL und VIKUNJA_API_TOKEN in .env für echten REST-Sync.';
    } else if (!next.settings.vikunjaOnline) {
      vikunja.status = 'offline';
      vikunja.modeLabel = 'Offline (Outbox-Retry aktiv)';
      vikunja.detail = 'Vikunja als offline markiert. Aufgaben werden verlustfrei in der Outbox gepuffert.';
    } else {
      vikunja.status = 'operational';
      vikunja.modeLabel = 'REST-API bereit';
      vikunja.detail = `Verbindung zu ${vikunja.endpoint} konfiguriert (Standard-Projekt #${next.settings.vikunjaDefaultProjectId}).`;
    }
  }

  const mcp = next.integrations.find((i) => i.id === 'hermes');
  if (mcp) {
    mcp.status = 'operational';
    mcp.modeLabel = 'Standard MCP (SDK)';
    mcp.endpoint = '/mcp (Streamable HTTP) & stdio';
    mcp.detail = `${MCP_TOOL_CATALOG.length} Werkzeuge über @modelcontextprotocol/sdk + autonome Arbeitsaufträge (RBAC).`;
  }

  const paperless = next.integrations.find((i) => i.id === 'paperless');
  if (paperless) {
    paperless.endpoint = next.settings.paperlessBaseUrl || process.env.PAPERLESS_BASE_URL || '(nicht konfiguriert)';
    const hasPaperless = Boolean(
      (next.settings.paperlessBaseUrl || process.env.PAPERLESS_BASE_URL) && process.env.PAPERLESS_API_TOKEN
    );
    paperless.status = hasPaperless ? 'operational' : 'degraded';
    paperless.modeLabel = hasPaperless ? 'Direkt-REST bereit' : 'Nicht konfiguriert';
  }

  const immodock = next.integrations.find((i) => i.id === 'immodock');
  if (immodock) {
    immodock.endpoint = next.settings.immodockBaseUrl || process.env.IMMODOCK_BASE_URL || '(nicht konfiguriert)';
    const hasImmo = Boolean(next.settings.immodockBaseUrl || process.env.IMMODOCK_BASE_URL);
    immodock.status = hasImmo ? 'operational' : 'degraded';
    immodock.modeLabel = hasImmo ? 'Verknüpfung aktiv' : 'Nicht konfiguriert';
  }

  const telegram = next.integrations.find((i) => i.id === 'telegram');
  if (telegram) {
    const hasTelegram = Boolean(process.env.TELEGRAM_BOT_TOKEN && (next.settings.telegramChatId || process.env.TELEGRAM_CHAT_ID));
    telegram.status = hasTelegram ? 'operational' : 'degraded';
    telegram.modeLabel = hasTelegram ? 'Bot-API bereit' : 'Nicht konfiguriert';
  }

  const github = next.integrations.find((i) => i.id === 'github');
  if (github) {
    const hasGithub = Boolean(process.env.GITHUB_TOKEN?.trim());
    github.status = hasGithub ? 'operational' : 'degraded';
    github.modeLabel = hasGithub ? 'REST-API authentifiziert' : 'Öffentliche API (ohne Token)';
  }

  return next;
}

function handleRouteError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof OptimisticLockConflictError) {
    res.status(409).json({ error: err.message });
    return;
  }
  if (err instanceof DatabasePersistenceError) {
    res.status(503).json({
      error: err.message,
      code: 'DB_PERSISTENCE_ERROR',
    });
    return;
  }
  console.error('[Hermes API] Unbehandelter Fehler:', err);
  res.status(500).json({
    error: err instanceof Error ? err.message : fallbackMessage,
  });
}

export function createHermesApp(
  db: HermesDatabaseHandle,
  options: CreateHermesAppOptions = {}
): { app: Express; authService: HermesAuthService } {
  const app = express();
  const authService = new HermesAuthService(db);
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';

  app.use(express.json({ limit: '5mb' }));

  const getVikunjaClient = (state: HermesDatabaseState): VikunjaRestClient =>
    new VikunjaRestClient({
      baseUrl: state.settings.vikunjaBaseUrl || process.env.VIKUNJA_BASE_URL,
      apiToken: options.vikunjaApiTokenOverride ?? process.env.VIKUNJA_API_TOKEN,
    });

  // ============================================================================
  // Public Health & Auth Bootstrap / Login
  // ============================================================================

  app.get('/api/health', async (_req, res) => {
    const dbCheck = await verifyDatabaseConnection(db);
    if (!dbCheck.ok) {
      res.status(503).json({
        ok: false,
        app: 'Hermes Cockpit',
        version: '0.3.0',
        database: {
          ok: false,
          driver: db.driver,
          label: db.label,
          error: dbCheck.error,
        },
        timestamp: new Date().toISOString(),
      });
      return;
    }

    try {
      const state = await loadStateFromDb(db);
      res.json({
        ok: true,
        app: 'Hermes Cockpit',
        version: '0.3.0',
        standaloneWithoutN8n: true,
        schemaVersion: state.schemaVersion,
        dataMode: state.dataMode,
        database: {
          ok: true,
          driver: db.driver,
          isProductionDatabase: db.isProductionDatabase,
          label: db.label,
          latencyMs: dbCheck.latencyMs,
        },
        casesCount: state.cases.length,
        timestamp: new Date().toISOString(),
      });
    } catch (err) {
      handleRouteError(res, err, 'Gesundheitsprüfung fehlgeschlagen.');
    }
  });

  app.get('/api/auth/status', async (_req, res) => {
    try {
      const setup = await authService.getSetupStatus();
      res.json({
        ...setup,
        environment: nodeEnv,
        databaseLabel: db.label,
        isProductionDatabase: db.isProductionDatabase,
      });
    } catch (err) {
      handleRouteError(res, err, 'Auth-Status konnte nicht geladen werden.');
    }
  });

  app.post('/api/auth/setup', async (req, res) => {
    const parsed = setupAdminSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Eingaben.' });
      return;
    }
    try {
      const created = await authService.claimInitialAdmin(parsed.data);
      res.status(201).json({
        user: created.user,
        token: created.token,
        expiresAt: created.expiresAt,
      });
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : 'Ersteinrichtung nicht möglich.',
      });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Benutzername und Passwort sind erforderlich.' });
      return;
    }
    try {
      const result = await authService.loginWithPassword(parsed.data.username, parsed.data.password);
      if (!result) {
        res.status(401).json({ error: 'Ungültiger Benutzername oder falsches Passwort.' });
        return;
      }
      res.json({
        identity: result.identity,
        token: result.token,
        expiresAt: result.expiresAt,
      });
    } catch (err) {
      handleRouteError(res, err, 'Anmeldung fehlgeschlagen.');
    }
  });

  app.post('/api/auth/logout', authService.requireAuth(), async (req: AuthenticatedRequest, res) => {
    const authHeader = req.headers.authorization;
    const rawToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (rawToken) {
      await authService.revokeSession(rawToken);
    }
    res.json({ ok: true });
  });

  app.get('/api/auth/me', authService.requireAuth(), (req: AuthenticatedRequest, res) => {
    res.json({ identity: req.auth });
  });

  // Admin-only User & Service-Token Management
  app.get('/api/auth/users', authService.requireAuth(['admin']), async (_req, res) => {
    try {
      const data = await authService.listUsersAndTokens();
      res.json(data);
    } catch (err) {
      handleRouteError(res, err, 'Benutzerliste konnte nicht geladen werden.');
    }
  });

  app.post('/api/auth/users', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Benutzerdaten.' });
      return;
    }
    try {
      const user = await authService.createUser(parsed.data);
      const state = await loadStateFromDb(db);
      pushSecurityAudit(
        state,
        req.auth!,
        'auth.create_user',
        'security',
        user.id,
        `Benutzer „${user.username}“ mit Rolle ${user.role} angelegt.`,
        2,
        'allowed'
      );
      await persistStateTransactionally(db, state);
      res.status(201).json({ user });
    } catch (err) {
      res.status(409).json({
        error: err instanceof Error ? err.message : 'Benutzer konnte nicht angelegt werden.',
      });
    }
  });

  app.post('/api/auth/tokens', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    const parsed = createServiceTokenSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Token-Daten.' });
      return;
    }
    try {
      const created = await authService.createServiceToken(parsed.data);
      const state = await loadStateFromDb(db);
      pushSecurityAudit(
        state,
        req.auth!,
        'auth.create_service_token',
        'security',
        created.id,
        `Service-Token „${created.name}“ (${created.role}) ausgestellt.`,
        2,
        'allowed'
      );
      await persistStateTransactionally(db, state);
      res.status(201).json(created);
    } catch (err) {
      handleRouteError(res, err, 'Service-Token konnte nicht erstellt werden.');
    }
  });

  app.delete('/api/auth/tokens/:id', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const ok = await authService.revokeServiceToken(req.params.id);
      if (!ok) {
        res.status(404).json({ error: 'Token nicht gefunden.' });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      handleRouteError(res, err, 'Token konnte nicht widerrufen werden.');
    }
  });

  // Read-only server-side secret status (never exposes secret values!)
  app.get('/api/env-status', authService.requireAuth(['admin', 'user']), async (_req, res) => {
    const status: EnvSecretStatus = {
      databaseDriver: db.driver,
      databaseLabel: db.label,
      isProductionDatabase: db.isProductionDatabase,
      credentialsKeyConfigured: isCredentialsMasterKeyConfigured(options.v03?.credentialsKeyOverride),
      ollamaTokenConfigured: Boolean(process.env.OLLAMA_API_TOKEN?.trim()),
      cloudApiKeyConfigured: Boolean(process.env.CLOUD_LLM_API_KEY?.trim() || process.env.OPENAI_API_KEY?.trim()),
      vikunjaTokenConfigured: Boolean((options.vikunjaApiTokenOverride ?? process.env.VIKUNJA_API_TOKEN)?.trim()),
      vikunjaWebhookSecretConfigured: Boolean(
        (options.vikunjaWebhookSecretOverride ?? process.env.VIKUNJA_WEBHOOK_SECRET)?.trim()
      ),
      paperlessTokenConfigured: Boolean((options.v03?.paperlessApiTokenOverride ?? process.env.PAPERLESS_API_TOKEN)?.trim()),
      immodockTokenConfigured: Boolean(process.env.IMMODOCK_API_TOKEN?.trim()),
      telegramBotTokenConfigured: Boolean((options.v03?.telegramBotTokenOverride ?? process.env.TELEGRAM_BOT_TOKEN)?.trim()),
      githubTokenConfigured: Boolean(process.env.GITHUB_TOKEN?.trim()),
      n8nTokenConfigured: Boolean(process.env.N8N_SERVICE_TOKEN?.trim()),
      hermesAgentTokenConfigured: Boolean(process.env.HERMES_AGENT_TOKEN?.trim()),
      readonlyTokenConfigured: Boolean(process.env.READONLY_INTEGRATION_TOKEN?.trim()),
    };
    res.json(status);
  });

  // ============================================================================
  // Authenticated State & Cases Endpoints
  // ============================================================================

  app.get(
    '/api/state',
    authService.requireAuth(['admin', 'user', 'hermes_agent', 'readonly_integration']),
    async (_req, res) => {
      try {
        const rawState = await loadStateFromDb(db);
        const vikClient = getVikunjaClient(rawState);
        const state = syncIntegrationStatuses(recomputeOverdueFlags(rawState), db, vikClient.isConfigured());
        res.json({
          state,
          workflows: WORKFLOW_DEFINITIONS,
          mcpTools: MCP_TOOL_CATALOG,
          briefing: generateEveningBriefing(state),
        });
      } catch (err) {
        handleRouteError(res, err, 'Systemzustand konnte nicht geladen werden.');
      }
    }
  );

  app.post(
    '/api/cases',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = createCaseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Vorgangsdaten.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const actor = deriveEngineActor(req.auth!);
        const result = createCase(current, {
          ...parsed.data,
          actor,
        });
        if (!result.ok || !result.data) {
          res.status(400).json({ error: result.error });
          return;
        }
        stampAuditActor(result.state, req.auth!);
        const nextState = syncIntegrationStatuses(result.state, db, getVikunjaClient(result.state).isConfigured());
        await persistStateTransactionally(db, nextState, {
          outboxEvents: [
            {
              id: `ob-case-create-${result.data.id}`,
              aggregateType: 'case',
              aggregateId: result.data.id,
              eventType: 'case.created',
              idempotencyKey: `case.created:${result.data.id}`,
              payloadJson: {
                caseId: result.data.id,
                caseNumber: result.data.caseNumber,
                caseTypeId: result.data.caseTypeId,
                actorRole: req.auth!.role,
              },
            },
          ],
        });
        const reloaded = await loadStateFromDb(db);
        res.status(201).json({ case: result.data, state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()) });
      } catch (err) {
        handleRouteError(res, err, 'Vorgang konnte nicht gespeichert werden.');
      }
    }
  );

  app.post(
    '/api/cases/:id/transition',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = transitionCaseSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Übergangsdaten.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const actor = deriveEngineActor(req.auth!);
        const result = advanceCaseWorkflow(current, {
          caseId: req.params.id,
          targetState: parsed.data.targetState,
          actor,
          expectedVersion: parsed.data.expectedVersion,
          eventOccurredAt: parsed.data.eventOccurredAt,
          idempotencyKey: parsed.data.idempotencyKey,
          note: parsed.data.note,
          isExplicitCorrection: Boolean(parsed.data.isExplicitCorrection),
        });
        stampAuditActor(result.state, req.auth!);
        const nextState = syncIntegrationStatuses(result.state, db, getVikunjaClient(result.state).isConfigured());

        await persistStateTransactionally(db, nextState, {
          expectedCaseVersion:
            parsed.data.expectedVersion !== undefined
              ? { caseId: req.params.id, version: parsed.data.expectedVersion }
              : undefined,
          outboxEvents: result.ok && result.data
            ? [
                {
                  id: `ob-trans-${req.params.id}-v${result.data.version}`,
                  aggregateType: 'case',
                  aggregateId: req.params.id,
                  eventType: 'case.transitioned',
                  idempotencyKey: `case.transitioned:${req.params.id}:v${result.data.version}:${result.data.workflowState}`,
                  payloadJson: {
                    caseId: req.params.id,
                    workflowState: result.data.workflowState,
                    version: result.data.version,
                  },
                },
              ]
            : undefined,
        });

        const reloaded = await loadStateFromDb(db);
        if (!result.ok) {
          res.status(409).json({
            error: result.error,
            state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
          });
          return;
        }
        res.json({
          case: result.data,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Statusübergang fehlgeschlagen.');
      }
    }
  );

  app.post(
    '/api/cases/:id/comments',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = commentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Kommentartext fehlt.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const result = addCaseComment(current, {
          caseId: req.params.id,
          text: parsed.data.text,
        });
        if (!result.ok) {
          res.status(404).json({ error: result.error });
          return;
        }
        await persistStateTransactionally(db, result.state);
        const reloaded = await loadStateFromDb(db);
        res.json({ event: result.data, state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()) });
      } catch (err) {
        handleRouteError(res, err, 'Kommentar konnte nicht gespeichert werden.');
      }
    }
  );

  app.post(
    '/api/cases/:id/refund',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = refundSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültiger Betrag.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const result = confirmRefund(current, {
          caseId: req.params.id,
          confirmedAmountCents: parsed.data.confirmedAmountCents,
          note: parsed.data.note,
        });
        if (!result.ok) {
          res.status(400).json({ error: result.error });
          return;
        }
        stampAuditActor(result.state, req.auth!);
        await persistStateTransactionally(db, result.state);
        const reloaded = await loadStateFromDb(db);
        res.json({ case: result.data, state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()) });
      } catch (err) {
        handleRouteError(res, err, 'Erstattung konnte nicht verbucht werden.');
      }
    }
  );

  app.post(
    '/api/cases/:id/deadlines/:deadlineId/toggle',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const current = await loadStateFromDb(db);
        const targetCase = current.cases.find((c) => c.id === req.params.id);
        if (!targetCase) {
          res.status(404).json({ error: 'Vorgang nicht gefunden.' });
          return;
        }
        const dl = targetCase.deadlines.find((d) => d.id === req.params.deadlineId);
        if (!dl) {
          res.status(404).json({ error: 'Frist nicht gefunden.' });
          return;
        }
        if (req.body?.field === 'confirmedByHuman') {
          dl.confirmedByHuman = !dl.confirmedByHuman;
        } else {
          dl.completed = !dl.completed;
        }
        const updated = recomputeOverdueFlags(current);
        await persistStateTransactionally(db, updated);
        const reloaded = await loadStateFromDb(db);
        res.json({ state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()) });
      } catch (err) {
        handleRouteError(res, err, 'Frist konnte nicht aktualisiert werden.');
      }
    }
  );

  // ============================================================================
  // Vikunja Live REST Sync & Authenticated Idempotent Webhook
  // ============================================================================

  app.post(
    '/api/cases/:id/vikunja-sync',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = vikunjaSyncSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Vikunja-Synchronisationsdaten.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const targetCase = current.cases.find((c) => c.id === req.params.id);
        if (!targetCase) {
          res.status(404).json({ error: 'Vorgang nicht gefunden.' });
          return;
        }

        const vikClient = getVikunjaClient(current);
        const idempotencyKey = parsed.data.idempotencyKey || `manual-${req.params.id}-${Date.now()}`;
        const projectId = parsed.data.projectId ?? current.settings.vikunjaDefaultProjectId ?? 1;

        // Live REST API path when Vikunja is configured & online
        if (vikClient.isConfigured() && current.settings.vikunjaOnline) {
          const now = new Date().toISOString();

          // Toggle existing linked task in Vikunja
          if (parsed.data.toggleCompletedExternalId) {
            const existingLink = targetCase.taskLinks.find(
              (l) => l.externalTaskId === parsed.data.toggleCompletedExternalId
            );
            if (!existingLink) {
              res.status(404).json({ error: 'Vikunja-Verknüpfung nicht gefunden.' });
              return;
            }
            const nextDone = !existingLink.completed;
            try {
              const remote = await vikClient.updateTask(existingLink.externalTaskId, {
                done: nextDone,
                // Respect manual title edits in Vikunja
                title: existingLink.manuallyEditedInVikunja ? undefined : existingLink.title,
              });
              existingLink.completed = Boolean(remote.done ?? nextDone);
              existingLink.syncStatus = 'synced';
              existingLink.lastSyncedAt = now;
              targetCase.events.unshift({
                id: `evt-vik-live-${Date.now()}`,
                caseId: targetCase.id,
                type: 'task.synced',
                timestamp: now,
                eventOccurredAt: now,
                actor: deriveEngineActor(req.auth!) === 'MCP' ? 'Hermes' : (deriveEngineActor(req.auth!) as 'Mensch' | 'Hermes'),
                title: `Vikunja-Aufgabe #${existingLink.externalTaskId} aktualisiert`,
                detail: `Status in Vikunja auf „${existingLink.completed ? 'Erledigt' : 'Offen'}“ gesetzt.`,
              });
              pushSecurityAudit(
                current,
                req.auth!,
                'vikunja.update_task',
                'integration',
                existingLink.externalTaskId,
                `Vikunja-Task #${existingLink.externalTaskId} live synchronisiert.`,
                1,
                'allowed'
              );
              await persistStateTransactionally(db, current);
              const reloaded = await loadStateFromDb(db);
              res.json({
                task: existingLink,
                mode: 'live_rest',
                state: syncIntegrationStatuses(reloaded, db, true),
              });
              return;
            } catch (err) {
              existingLink.completed = nextDone;
              existingLink.syncStatus = 'pending_retry';
              await persistStateTransactionally(db, current);
              await enqueuePersistentJob(db, {
                id: `job-vik-${Date.now()}`,
                kind: 'vikunja_sync',
                idempotencyKey: `vik-update:${existingLink.id}:${now}`,
                payloadSummary: `Vikunja-Update Retry: ${existingLink.title}`,
                payloadJson: {
                  caseId: targetCase.id,
                  taskLinkId: existingLink.id,
                  idempotencyKey: existingLink.idempotencyKey,
                  projectId,
                },
                sourceRef: targetCase.caseNumber,
              });
              const reloaded = await loadStateFromDb(db);
              res.status(202).json({
                task: existingLink,
                queuedForRetry: true,
                warning: err instanceof Error ? err.message : 'Vikunja nicht erreichbar – in Outbox eingereiht.',
                state: syncIntegrationStatuses(reloaded, db, true),
              });
              return;
            }
          }

          // Idempotency check BEFORE creating a new remote Vikunja task
          const existingByIdem = targetCase.taskLinks.find((l) => l.idempotencyKey === idempotencyKey);
          if (existingByIdem) {
            res.json({
              task: existingByIdem,
              deduplicated: true,
              mode: 'live_rest',
              state: syncIntegrationStatuses(current, db, true),
            });
            return;
          }

          const taskTitle = parsed.data.title || `Aufgabe zu ${targetCase.caseNumber}`;
          const actionReq = parsed.data.actionRequired || targetCase.nextStep || 'Vorgang bearbeiten';
          const priority = parsed.data.priority ?? 2;

          try {
            const remote = await vikClient.createTask(projectId, {
              title: taskTitle,
              description: `${actionReq}\n\nHermes-Vorgang: ${targetCase.caseNumber}`,
              dueAt: parsed.data.dueAt,
              priority,
            });
            const newLink = {
              id: `vlink-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              caseId: targetCase.id,
              externalTaskId: String(remote.id),
              externalProjectId: remote.project_id ?? projectId,
              projectTitle: `Projekt #${remote.project_id ?? projectId}`,
              title: remote.title || taskTitle,
              actionRequired: actionReq,
              dueAt: parsed.data.dueAt,
              priority,
              completed: Boolean(remote.done),
              manuallyEditedInVikunja: false,
              syncStatus: 'synced' as const,
              lastSyncedAt: now,
              idempotencyKey,
            };
            targetCase.taskLinks.unshift(newLink);
            targetCase.events.unshift({
              id: `evt-vik-live-${Date.now()}`,
              caseId: targetCase.id,
              type: 'task.synced',
              timestamp: now,
              eventOccurredAt: now,
              actor: deriveEngineActor(req.auth!) === 'MCP' ? 'Hermes' : (deriveEngineActor(req.auth!) as 'Mensch' | 'Hermes'),
              title: `Vikunja-Aufgabe #${remote.id} live erstellt`,
              detail: `${newLink.title} (Projekt #${newLink.externalProjectId}).`,
              idempotencyKey,
            });
            pushSecurityAudit(
              current,
              req.auth!,
              'vikunja.create_task',
              'integration',
              String(remote.id),
              `Vikunja-Aufgabe #${remote.id} für ${targetCase.caseNumber} über REST-API angelegt.`,
              1,
              'allowed'
            );
            await persistStateTransactionally(db, current);
            const reloaded = await loadStateFromDb(db);
            res.status(201).json({
              task: newLink,
              mode: 'live_rest',
              state: syncIntegrationStatuses(reloaded, db, true),
            });
            return;
          } catch (err) {
            // Vikunja REST failed -> create pending link + real persistent retry job!
            const pendingLink = {
              id: `vlink-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              caseId: targetCase.id,
              externalTaskId: `PENDING-${Date.now()}`,
              externalProjectId: projectId,
              projectTitle: `Projekt #${projectId}`,
              title: taskTitle,
              actionRequired: actionReq,
              dueAt: parsed.data.dueAt,
              priority,
              completed: false,
              manuallyEditedInVikunja: false,
              syncStatus: 'pending_retry' as const,
              lastSyncedAt: now,
              idempotencyKey,
            };
            targetCase.taskLinks.unshift(pendingLink);
            await persistStateTransactionally(db, current, {
              outboxEvents: [
                {
                  id: `ob-vik-${pendingLink.id}`,
                  aggregateType: 'vikunja_task',
                  aggregateId: pendingLink.id,
                  eventType: 'vikunja.create_task',
                  idempotencyKey: `vik-create:${idempotencyKey}`,
                  payloadJson: { caseId: targetCase.id, taskLinkId: pendingLink.id, projectId },
                },
              ],
            });
            await enqueuePersistentJob(db, {
              id: `job-vik-${Date.now()}`,
              kind: 'vikunja_sync',
              idempotencyKey: `vik-create:${idempotencyKey}`,
              payloadSummary: `Vikunja-Sync Retry: ${taskTitle}`,
              payloadJson: {
                caseId: targetCase.id,
                taskLinkId: pendingLink.id,
                idempotencyKey,
                projectId,
              },
              sourceRef: targetCase.caseNumber,
            });
            const reloaded = await loadStateFromDb(db);
            res.status(202).json({
              task: pendingLink,
              queuedForRetry: true,
              warning: err instanceof Error ? err.message : 'Vikunja nicht erreichbar – Aufgabe in Warteschlange.',
              state: syncIntegrationStatuses(reloaded, db, true),
            });
            return;
          }
        }

        // Offline or unconfigured path: queue in production, or clearly labeled dev mock fallback
        if (isProd && !vikClient.isConfigured()) {
          res.status(503).json({
            error: 'Vikunja ist im Produktivmodus nicht konfiguriert (VIKUNJA_BASE_URL / VIKUNJA_API_TOKEN fehlen).',
          });
          return;
        }

        const fallbackResult = syncVikunjaTask(current, {
          caseId: req.params.id,
          title: parsed.data.title || `Aufgabe zu ${targetCase.caseNumber}`,
          actionRequired: parsed.data.actionRequired || targetCase.nextStep || 'Vorgang bearbeiten',
          dueAt: parsed.data.dueAt,
          priority: parsed.data.priority,
          idempotencyKey,
          toggleCompletedExternalId: parsed.data.toggleCompletedExternalId,
        });
        if (!fallbackResult.ok || !fallbackResult.data) {
          res.status(400).json({ error: fallbackResult.error });
          return;
        }

        // Mark mock/offline link honestly and enqueue real worker job if offline
        if (!current.settings.vikunjaOnline || !vikClient.isConfigured()) {
          const linkInState = fallbackResult.state.cases
            .find((c) => c.id === req.params.id)
            ?.taskLinks.find((l) => l.id === fallbackResult.data!.id);
          if (linkInState) {
            linkInState.externalProjectId = projectId;
            if (!vikClient.isConfigured() && !linkInState.externalTaskId.startsWith('VIK-MOCK-')) {
              linkInState.externalTaskId = `VIK-MOCK-${linkInState.externalTaskId}`;
            }
          }
        }

        await persistStateTransactionally(db, fallbackResult.state);
        if (!current.settings.vikunjaOnline && vikClient.isConfigured()) {
          await enqueuePersistentJob(db, {
            id: `job-vik-off-${Date.now()}`,
            kind: 'vikunja_sync',
            idempotencyKey: `vik-offline:${idempotencyKey}`,
            payloadSummary: `Vikunja-Outbox (Offline): ${fallbackResult.data.title}`,
            payloadJson: {
              caseId: targetCase.id,
              taskLinkId: fallbackResult.data.id,
              idempotencyKey,
              projectId,
            },
            sourceRef: targetCase.caseNumber,
          });
        }
        const reloaded = await loadStateFromDb(db);
        res.json({
          task: fallbackResult.data,
          mode: vikClient.isConfigured() ? 'queued_offline' : 'dev_unconfigured_mock',
          state: syncIntegrationStatuses(reloaded, db, vikClient.isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Vikunja-Synchronisation fehlgeschlagen.');
      }
    }
  );

  // Authenticated, idempotent Vikunja Webhook receiver
  app.post('/api/webhooks/vikunja', async (req: Request, res: Response) => {
    try {
      const configuredSecret = (options.vikunjaWebhookSecretOverride ?? process.env.VIKUNJA_WEBHOOK_SECRET ?? '').trim();
      const authHeader = req.headers.authorization;
      const providedSecret = String(req.headers['x-hermes-webhook-secret'] ?? '');
      const providedSig = String(req.headers['x-vikunja-signature'] ?? '');

      let authenticated = false;
      if (configuredSecret) {
        if (providedSecret && timingSafeCompare(providedSecret, configuredSecret)) {
          authenticated = true;
        } else if (providedSig) {
          const expectedHmac = crypto
            .createHmac('sha256', configuredSecret)
            .update(JSON.stringify(req.body ?? {}))
            .digest('hex');
          const cleanSig = providedSig.replace(/^sha256=/, '');
          if (timingSafeCompare(cleanSig, expectedHmac)) {
            authenticated = true;
          }
        }
      }
      if (!authenticated && typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        const identity = await authService.verifyBearerToken(authHeader.slice(7).trim());
        if (identity && (identity.role === 'admin' || identity.role === 'n8n_service')) {
          authenticated = true;
        }
      }

      if (!authenticated) {
        res.status(401).json({ error: 'Webhook-Authentifizierung fehlgeschlagen (Signatur/Secret oder Service-Token erforderlich).' });
        return;
      }

      const body = (req.body ?? {}) as {
        event_name?: string;
        data?: {
          task?: {
            id?: number | string;
            title?: string;
            description?: string;
            done?: boolean;
            updated?: string;
          };
        };
        task?: {
          id?: number | string;
          title?: string;
          description?: string;
          done?: boolean;
          updated?: string;
        };
      };

      const eventName = String(body.event_name ?? 'task.updated');
      const task = body.data?.task ?? body.task;
      if (!task || task.id === undefined || task.id === null) {
        res.status(400).json({ error: 'Webhook-Payload enthält keine gültige Vikunja-Task-ID.' });
        return;
      }

      const explicitDeliveryId = String(req.headers['x-vikunja-delivery'] ?? req.headers['x-delivery-id'] ?? '').trim();
      const deliveryKey =
        explicitDeliveryId ||
        crypto
          .createHash('sha256')
          .update(`${eventName}|${task.id}|${task.updated ?? ''}|${Boolean(task.done)}|${task.title ?? ''}`)
          .digest('hex');

      const delivery = await recordWebhookDeliveryIfNew(
        db,
        'vikunja',
        deliveryKey,
        eventName,
        body as unknown as Record<string, unknown>
      );
      if (delivery.duplicate) {
        res.json({ ok: true, duplicate: true, deliveryKey });
        return;
      }

      const state = await loadStateFromDb(db);
      const extId = String(task.id);
      let matchedCaseId: string | null = null;
      let matchedLinkId: string | null = null;

      for (const c of state.cases) {
        const link = c.taskLinks.find((l) => l.externalTaskId === extId);
        if (link) {
          matchedCaseId = c.id;
          matchedLinkId = link.id;
          const now = new Date().toISOString();
          const titleChangedManually = Boolean(task.title && task.title.trim() && task.title.trim() !== link.title);
          if (titleChangedManually) {
            link.title = task.title!.trim();
            link.manuallyEditedInVikunja = true;
          }
          if (typeof task.done === 'boolean') {
            link.completed = task.done;
          }
          link.syncStatus = 'synced';
          link.lastSyncedAt = now;

          c.events.unshift({
            id: `evt-vik-wh-${Date.now()}`,
            caseId: c.id,
            type: 'task.synced',
            timestamp: now,
            eventOccurredAt: task.updated || now,
            actor: 'Vikunja',
            title: `Vikunja-Webhook (${eventName}) verarbeitet`,
            detail: `Aufgabe #${extId}: ${link.completed ? 'Erledigt' : 'Offen'}${
              titleChangedManually ? ' · Manuelle Titeländerung in Vikunja respektiert' : ''
            }.`,
            idempotencyKey: `wh:vikunja:${deliveryKey}`,
          });
          state.auditLog.unshift({
            id: `aud-vik-wh-${Date.now()}`,
            timestamp: now,
            actor: 'System',
            actorRole: 'n8n_service',
            actorSubject: 'webhook:vikunja',
            action: 'webhook.vikunja_processed',
            targetType: 'integration',
            targetId: extId,
            summary: `Vikunja-Webhook ${eventName} für Task #${extId} (${c.caseNumber}) idempotent verbucht.`,
            tier: 1,
            outcome: 'allowed',
          });
          break;
        }
      }

      if (matchedCaseId) {
        await persistStateTransactionally(db, state);
      }

      res.json({
        ok: true,
        duplicate: false,
        deliveryKey,
        matchedCaseId,
        matchedLinkId,
      });
    } catch (err) {
      handleRouteError(res, err, 'Vikunja-Webhook-Verarbeitung fehlgeschlagen.');
    }
  });

  // Integration Test Endpoints (Live Ollama & Live Vikunja)
  app.post(
    '/api/integrations/ollama/test',
    authService.requireAuth(['admin', 'user']),
    async (req, res) => {
      try {
        const state = await loadStateFromDb(db);
        const targetUrl =
          typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()
            ? req.body.baseUrl.trim()
            : state.settings.ollamaBaseUrl;
        const result = await checkOllamaHealth(targetUrl);
        res.json(result);
      } catch (err) {
        handleRouteError(res, err, 'Ollama-Verbindungstest fehlgeschlagen.');
      }
    }
  );

  app.post(
    '/api/integrations/vikunja/test',
    authService.requireAuth(['admin', 'user']),
    async (req, res) => {
      try {
        const state = await loadStateFromDb(db);
        const client = new VikunjaRestClient({
          baseUrl:
            typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim()
              ? req.body.baseUrl.trim()
              : state.settings.vikunjaBaseUrl || process.env.VIKUNJA_BASE_URL,
          apiToken: options.vikunjaApiTokenOverride ?? process.env.VIKUNJA_API_TOKEN,
        });
        const status = await client.testConnection();
        let projects: Array<{ id: number; title: string }> = [];
        if (status.reachable) {
          try {
            projects = await client.listProjects();
          } catch {
            // Keep connection status even if project listing requires extra permission
          }
        }
        res.json({ ...status, projects });
      } catch (err) {
        handleRouteError(res, err, 'Vikunja-Verbindungstest fehlgeschlagen.');
      }
    }
  );

  app.get(
    '/api/integrations/vikunja/projects',
    authService.requireAuth(['admin', 'user']),
    async (_req, res) => {
      try {
        const state = await loadStateFromDb(db);
        const client = getVikunjaClient(state);
        const projects = await client.listProjects();
        res.json({ projects });
      } catch (err) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Vikunja-Projekte konnten nicht abgerufen werden.',
        });
      }
    }
  );

  // ============================================================================
  // Approvals (Stufe 2 – Strictly Admin & User, NEVER Agent/n8n/Readonly!)
  // ============================================================================

  app.post(
    '/api/approvals/:id/decide',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = approvalDecideSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Entscheidung muss approved oder rejected sein.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const result = decideApproval(current, {
          approvalId: req.params.id,
          decision: parsed.data.decision,
          note: parsed.data.note,
        });
        stampAuditActor(result.state, req.auth!);
        await persistStateTransactionally(db, result.state);
        if (result.ok) {
          await syncOutboundApprovalStatus(db, req.params.id, parsed.data.decision);
        }
        const reloaded = await loadStateFromDb(db);
        if (!result.ok) {
          res.status(400).json({
            error: result.error,
            state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
          });
          return;
        }
        res.json({
          approval: result.data,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Freigabeentscheidung fehlgeschlagen.');
      }
    }
  );

  // ============================================================================
  // Unified E-Mail Ingestion (/api/ingest/email for n8n + /api/ai-inbox/ingest for UI)
  // ============================================================================

  const handleEmailIngest = async (req: AuthenticatedRequest, res: Response, defaultChannel: 'ui' | 'n8n') => {
    const parsed = emailIngestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige E-Mail-Daten.' });
      return;
    }

    // Disallow rawLlmJsonOverride in production mode (test-only hook)
    if (isProd && parsed.data.rawLlmJsonOverride) {
      res.status(403).json({ error: 'Test-Override rawLlmJsonOverride ist im Produktivbetrieb deaktiviert.' });
      return;
    }

    try {
      const current = await loadStateFromDb(db);
      const messageId = parsed.data.messageId || `msg-${defaultChannel}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      const receivedAt = parsed.data.receivedAt || new Date().toISOString();
      const emailPayload = {
        messageId,
        threadId: parsed.data.threadId,
        inReplyTo: parsed.data.inReplyTo,
        references: parsed.data.references,
        sender: parsed.data.sender,
        subject: parsed.data.subject,
        body: parsed.data.body,
        receivedAt,
        sourceChannel: parsed.data.sourceChannel ?? defaultChannel,
        rawLlmJsonOverride: parsed.data.rawLlmJsonOverride,
      };

      // Canonical cross-channel & cross-account deduplication (prevents duplicates between IMAP Connector, REST API & Hermes Agent)
      const rawRecord = await storeRawEmailIdempotently(db, {
        messageId,
        threadId: parsed.data.threadId,
        inReplyTo: parsed.data.inReplyTo,
        references: parsed.data.references,
        sender: parsed.data.sender,
        subject: parsed.data.subject,
        bodyText: parsed.data.body,
        receivedAt,
        sourceOrigin: req.auth?.role === 'hermes_agent' ? 'hermes_agent' : 'rest_api',
      });

      if (!rawRecord.inserted || current.processedMessageIds.includes(messageId)) {
        res.json({
          result: {
            deduplicated: true,
            canonicalMessageKey: rawRecord.record.canonicalMessageKey,
            reason: `E-Mail ${messageId} wurde bereits verarbeitet (kanonischer Kanal- & Konten-Idempotenzschutz).`,
          },
          state: syncIntegrationStatuses(current, db, getVikunjaClient(current).isConfigured()),
        });
        return;
      }

      // If Ollama is disabled/offline OR unreachable in LOCAL_ONLY mode (and no test override):
      // Persist FULL payload in durable PostgreSQL job queue (NEVER fall back to cloud!).
      let llmExtraction = undefined;
      let shouldQueueOffline = !current.settings.ollamaOnline;

      if (!shouldQueueOffline && !emailPayload.rawLlmJsonOverride) {
        const health = await checkOllamaHealth(current.settings.ollamaBaseUrl, 2000);
        if (health.reachable) {
          const ext = await extractEmailWithOllama({
            baseUrl: current.settings.ollamaBaseUrl,
            model: current.settings.preferredStage1Model,
            stage: 'local_llm_stage1',
            email: emailPayload,
            maxRetries: 1,
          });
          if (ext.ok) {
            llmExtraction = ext.extraction;
          } else {
            shouldQueueOffline = true;
          }
        } else if (current.settings.aiOperatingMode === 'LOCAL_ONLY') {
          // Strict LOCAL_ONLY guarantee: never call cloud; queue durably for worker recovery
          shouldQueueOffline = true;
        }
      }

      const workingState: HermesDatabaseState = shouldQueueOffline
        ? { ...current, settings: { ...current.settings, ollamaOnline: false } }
        : current;

      const result = ingestEmailIntoInbox(workingState, {
        ...emailPayload,
        llmExtraction,
      });

      // Preserve the configured ollamaOnline toggle on system_state_meta if it was an automatic transient outage
      result.state.settings.ollamaOnline = current.settings.ollamaOnline;
      stampAuditActor(result.state, req.auth!);

      await persistStateTransactionally(db, result.state, {
        processedMessageMeta: result.data?.queuedOffline
          ? undefined
          : {
              messageId,
              threadId: emailPayload.threadId,
              inReplyTo: emailPayload.inReplyTo,
              sender: emailPayload.sender,
              subject: emailPayload.subject,
              sourceChannel: emailPayload.sourceChannel,
              receivedAt,
            },
      });

      const reloaded = await loadStateFromDb(db);
      res.status(result.data?.queuedOffline ? 202 : 200).json({
        result: result.data,
        state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
      });
    } catch (err) {
      handleRouteError(res, err, 'E-Mail-Verarbeitung fehlgeschlagen.');
    }
  };

  app.post(
    '/api/ingest/email',
    authService.requireAuth(['admin', 'user', 'n8n_service', 'hermes_agent']),
    (req: AuthenticatedRequest, res) => void handleEmailIngest(req, res, 'n8n')
  );

  app.post(
    '/api/ai-inbox/ingest',
    authService.requireAuth(['admin', 'user', 'n8n_service', 'hermes_agent']),
    (req: AuthenticatedRequest, res) => void handleEmailIngest(req, res, 'ui')
  );

  app.post(
    '/api/ai-inbox/:id/decide',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = aiProposalDecideSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Entscheidung muss accepted oder rejected sein.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const result = decideAiProposal(current, {
          proposalId: req.params.id,
          decision: parsed.data.decision,
          decidedBy: req.auth!.username,
        });
        if (!result.ok) {
          res.status(409).json({ error: result.error });
          return;
        }
        stampAuditActor(result.state, req.auth!);
        const next = recomputeOverdueFlags(result.state);
        await persistStateTransactionally(db, next);
        const reloaded = await loadStateFromDb(db);
        res.json({
          data: result.data,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Vorschlagsentscheidung fehlgeschlagen.');
      }
    }
  );

  // ============================================================================
  // Projects & Goals
  // ============================================================================

  app.post(
    '/api/projects',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = createProjectSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Projekttitel fehlt.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const now = new Date().toISOString();
        const project: ProjectRecord = {
          id: `proj-${Date.now()}`,
          title: parsed.data.title,
          templateType: parsed.data.templateType,
          status: 'Aktiv',
          description: parsed.data.description,
          productionVersion: 'v0.1.0',
          githubRepo: parsed.data.githubRepo,
          nextStep: 'Ersten Meilenstein bearbeiten',
          milestones: createMilestonesFromTemplate(parsed.data.templateType),
          linkedCaseIds: [],
          createdAt: now,
          updatedAt: now,
          isTestData: false,
        };
        const nextState = { ...current, projects: [project, ...current.projects] };
        pushSecurityAudit(
          nextState,
          req.auth!,
          'project.create',
          'project',
          project.id,
          `Projekt „${project.title}“ angelegt.`,
          1,
          'allowed'
        );
        await persistStateTransactionally(db, nextState);
        const reloaded = await loadStateFromDb(db);
        res.status(201).json({
          project,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Projekt konnte nicht erstellt werden.');
      }
    }
  );

  app.post(
    '/api/projects/:id/milestones/:milestoneId',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = updateMilestoneSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Meilenstein-Daten.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const isHuman = req.auth!.role === 'admin' || req.auth!.role === 'user';
        const result = updateProjectMilestone(current, {
          projectId: req.params.id,
          milestoneId: req.params.milestoneId,
          completed: parsed.data.completed,
          proofReference: parsed.data.proofReference,
          // Strictly forbid non-human callers from setting verifiedByHuman=true
          verifiedByHuman: isHuman ? parsed.data.verifiedByHuman : false,
        });
        if (!result.ok) {
          res.status(404).json({ error: result.error });
          return;
        }
        await persistStateTransactionally(db, result.state);
        const reloaded = await loadStateFromDb(db);
        res.json({
          project: result.data,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Meilenstein konnte nicht aktualisiert werden.');
      }
    }
  );

  app.post(
    '/api/projects/:id/complete',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const current = await loadStateFromDb(db);
        // Actor ALWAYS derived from server identity — never trust req.body.actor!
        const actor = req.auth!.role === 'admin' || req.auth!.role === 'user' ? 'Mensch' : 'Hermes';
        const result = completeProject(current, {
          projectId: req.params.id,
          actor,
        });
        stampAuditActor(result.state, req.auth!);
        await persistStateTransactionally(db, result.state);
        const reloaded = await loadStateFromDb(db);
        if (!result.ok) {
          res.status(409).json({
            error: result.error,
            state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
          });
          return;
        }
        res.json({
          project: result.data,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Projektabschluss fehlgeschlagen.');
      }
    }
  );

  app.post(
    '/api/goals/:id/progress',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = goalProgressSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Fortschrittsdaten.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const result = recordGoalProgress(current, {
          goalId: req.params.id,
          periodKey: parsed.data.periodKey,
          delta: parsed.data.delta,
          note: parsed.data.note,
        });
        if (!result.ok) {
          res.status(400).json({ error: result.error });
          return;
        }
        await persistStateTransactionally(db, result.state);
        const reloaded = await loadStateFromDb(db);
        res.json({
          result: result.data,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Zielfortschritt konnte nicht gespeichert werden.');
      }
    }
  );

  // ============================================================================
  // Settings, Real Job Queue Retry & Background Monitoring Sweep (Admin Protected)
  // ============================================================================

  app.patch(
    '/api/settings',
    authService.requireAuth(['admin']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = settingsPatchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Ungültige Einstellungen.' });
        return;
      }
      try {
        const current = await loadStateFromDb(db);
        const next: HermesDatabaseState = {
          ...current,
          settings: {
            ...current.settings,
            ...parsed.data,
          },
        };
        pushSecurityAudit(
          next,
          req.auth!,
          'settings.update',
          'security',
          'system-settings',
          `Systemeinstellungen geändert: ${Object.keys(parsed.data).join(', ')}.`,
          2,
          'allowed'
        );
        const synced = syncIntegrationStatuses(next, db, getVikunjaClient(next).isConfigured());
        await persistStateTransactionally(db, synced);
        const reloaded = await loadStateFromDb(db);
        res.json({ state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()) });
      } catch (err) {
        handleRouteError(res, err, 'Einstellungen konnten nicht gespeichert werden.');
      }
    }
  );

  // Real Retry: Re-queues job and genuinely executes it through the worker (NEVER fakes completed!)
  app.post(
    '/api/jobs/:id/retry',
    authService.requireAuth(['admin', 'user']),
    async (req: AuthenticatedRequest, res) => {
      try {
        const requeued = await requeueJobForManualRetry(db, req.params.id);
        if (!requeued) {
          res.status(404).json({ error: 'Auftrag nicht gefunden oder bereits abgeschlossen.' });
          return;
        }
        const execution = await processNextDueJob(db, `manual-retry:${req.auth!.username}`, {
          baseBackoffMs: 1_000,
        });
        const reloaded = await loadStateFromDb(db);
        res.json({
          execution,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Auftragswiederholung fehlgeschlagen.');
      }
    }
  );

  app.post(
    '/api/monitor/sweep',
    authService.requireAuth(['admin', 'user', 'hermes_agent']),
    async (_req, res) => {
      try {
        const report = await runBackgroundMonitoringSweep(db);
        const reloaded = await loadStateFromDb(db);
        res.json({
          report,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'Überwachungslauf fehlgeschlagen.');
      }
    }
  );

  // ============================================================================
  // Standard MCP Streamable HTTP Endpoint (/mcp) + Authenticated Legacy /api/mcp/call
  // ============================================================================

  app.post(
    '/mcp',
    authService.requireAuth(['admin', 'user', 'hermes_agent', 'readonly_integration']),
    async (req: AuthenticatedRequest, res) => {
      try {
        await handleMcpHttpRequest(req, res, db, req.auth!);
      } catch (err) {
        if (!res.headersSent) {
          handleRouteError(res, err, 'MCP-Anfrage fehlgeschlagen.');
        }
      }
    }
  );

  app.post(
    '/api/mcp/call',
    authService.requireAuth(['admin', 'user', 'hermes_agent', 'readonly_integration']),
    async (req: AuthenticatedRequest, res) => {
      const parsed = mcpCallSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'toolName erforderlich.' });
        return;
      }
      try {
        const toolSpec = MCP_TOOL_CATALOG.find((t) => t.name === parsed.data.toolName);
        if (toolSpec && toolSpec.mode === 'write' && req.auth!.role === 'readonly_integration') {
          res.status(403).json({
            ok: false,
            error: `Rolle „${req.auth!.role}“ besitzt keinen Schreibzugriff auf ${parsed.data.toolName}.`,
          });
          return;
        }
        const current = await loadStateFromDb(db);
        const actor = deriveEngineActor(req.auth!);
        const result = executeMcpTool(current, parsed.data.toolName, parsed.data.args, { actor });
        stampAuditActor(result.state, req.auth!);
        const synced = syncIntegrationStatuses(result.state, db, getVikunjaClient(result.state).isConfigured());
        if (toolSpec?.mode === 'write' || !result.ok) {
          await persistStateTransactionally(db, synced);
        }
        const reloaded = await loadStateFromDb(db);
        res.status(result.ok ? 200 : 403).json({
          ok: result.ok,
          toolName: parsed.data.toolName,
          data: result.data,
          error: result.error,
          state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
        });
      } catch (err) {
        handleRouteError(res, err, 'MCP-Aufruf fehlgeschlagen.');
      }
    }
  );

  // ============================================================================
  // Backup, Restore & Production-Locked Demo Reset (Strictly Admin Only)
  // ============================================================================

  app.get('/api/backup', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    try {
      const current = await loadStateFromDb(db);
      const now = new Date().toISOString();
      const updated = { ...current, lastBackupAt: now };
      pushSecurityAudit(
        updated,
        req.auth!,
        'system.backup_export',
        'security',
        'backup',
        `Vollständiges JSON-Backup durch ${req.auth!.username} exportiert.`,
        2,
        'allowed'
      );
      await persistStateTransactionally(db, updated);
      const snapshot = createBackupSnapshot(updated);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(snapshot);
    } catch (err) {
      handleRouteError(res, err, 'Backup konnte nicht erstellt werden.');
    }
  });

  app.post('/api/restore', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    const parsed = restoreBackupSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Backup-JSON erforderlich.' });
      return;
    }
    try {
      const restored = restoreBackupSnapshot(parsed.data.rawJson);
      if (!restored.ok || !restored.state) {
        res.status(400).json({ error: restored.error });
        return;
      }
      const next = syncIntegrationStatuses(
        recomputeOverdueFlags(restored.state),
        db,
        getVikunjaClient(restored.state).isConfigured()
      );
      pushSecurityAudit(
        next,
        req.auth!,
        'system.backup_restore',
        'security',
        'restore',
        `Datenbankbestand aus Backup durch ${req.auth!.username} wiederhergestellt (${next.cases.length} Vorgänge).`,
        2,
        'allowed'
      );
      await replaceAllDataTransactionally(db, next);
      const reloaded = await loadStateFromDb(db);
      res.json({
        ok: true,
        state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
      });
    } catch (err) {
      handleRouteError(res, err, 'Wiederherstellung fehlgeschlagen.');
    }
  });

  app.post('/api/reset-demo', authService.requireAuth(['admin']), async (req: AuthenticatedRequest, res) => {
    // STRICT P0 PRODUCTION GUARD: Disable Demo-Reset completely in production mode!
    if (isProd || options.dataMode === 'production') {
      res.status(403).json({
        error: 'Demo-Reset ist im Produktivmodus aus Sicherheitsgründen deaktiviert.',
      });
      return;
    }
    try {
      const current = await loadStateFromDb(db);
      if (current.dataMode === 'production') {
        res.status(403).json({
          error: 'Demo-Reset ist für eine Produktiv-Datenbank gesperrt.',
        });
        return;
      }
      const seed = createInitialSeedState();
      seed.dataMode = 'demo';
      pushSecurityAudit(
        seed,
        req.auth!,
        'system.reset_demo',
        'security',
        'demo-reset',
        `Demo-Datenbestand durch ${req.auth!.username} zurückgesetzt.`,
        2,
        'allowed'
      );
      await replaceAllDataTransactionally(db, seed);
      const reloaded = await loadStateFromDb(db);
      res.json({
        ok: true,
        state: syncIntegrationStatuses(reloaded, db, getVikunjaClient(reloaded).isConfigured()),
      });
    } catch (err) {
      handleRouteError(res, err, 'Demo-Reset fehlgeschlagen.');
    }
  });

  // V0.3 Standalone Routes: IMAP/SMTP Mail Connectors, Scheduler, Work Orders, Direct Integrations
  registerV03StandaloneRoutes(app, db, authService, options.v03);

  return { app, authService };
}
