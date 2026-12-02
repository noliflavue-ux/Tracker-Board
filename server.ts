import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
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
} from './src/engine/caseEngine';
import { createMilestonesFromTemplate } from './src/engine/projectsGoals';
import { createInitialSeedState } from './src/engine/seedData';
import type { HermesDatabaseState, ProjectRecord, SystemSettings } from './src/engine/types';
import { WORKFLOW_DEFINITIONS } from './src/engine/workflows';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'hermes-state.json');

function loadState(): HermesDatabaseState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as HermesDatabaseState;
      if (parsed && Array.isArray(parsed.cases) && parsed.settings) {
        return recomputeOverdueFlags(parsed);
      }
    }
  } catch (err) {
    console.warn('[Hermes] Konnte gespeicherten Zustand nicht laden, initialisiere Seed:', err);
  }
  const seed = createInitialSeedState();
  saveState(seed);
  return seed;
}

function saveState(state: HermesDatabaseState): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[Hermes] Persistenz-Hinweis (In-Memory-Fallback):', err);
  }
}

let dbState: HermesDatabaseState = loadState();

function syncIntegrationStatuses(state: HermesDatabaseState): HermesDatabaseState {
  const next = { ...state, integrations: state.integrations.map((i) => ({ ...i })) };
  const ollama = next.integrations.find((i) => i.id === 'ollama');
  if (ollama) {
    ollama.status = next.settings.ollamaOnline ? 'simulated_mock' : 'offline';
    ollama.modeLabel = next.settings.ollamaOnline
      ? `Simuliert (${next.settings.aiOperatingMode})`
      : 'Offline (Warteschlange aktiv)';
    ollama.detail = next.settings.ollamaOnline
      ? `Aktive Modelle: ${next.settings.preferredStage1Model} / ${next.settings.preferredStage2Model}. Modus: ${next.settings.aiOperatingMode}.`
      : 'Lokaler KI-Server nicht erreichbar. Aufträge werden dauerhaft zwischengespeichert.';
  }
  const vikunja = next.integrations.find((i) => i.id === 'vikunja');
  if (vikunja) {
    vikunja.status = next.settings.vikunjaOnline ? 'simulated_mock' : 'degraded';
    vikunja.modeLabel = next.settings.vikunjaOnline ? 'Simuliert (Mock-Adapter)' : 'Offline (Outbox-Retry aktiv)';
  }
  return next;
}

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);
  const PORT = 3000;

  app.use(express.json({ limit: '2mb' }));

  // Health & full state
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      app: 'Hermes Cockpit',
      schemaVersion: dbState.schemaVersion,
      casesCount: dbState.cases.length,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/state', (_req, res) => {
    dbState = syncIntegrationStatuses(recomputeOverdueFlags(dbState));
    res.json({
      state: dbState,
      workflows: WORKFLOW_DEFINITIONS,
      mcpTools: MCP_TOOL_CATALOG,
      briefing: generateEveningBriefing(dbState),
    });
  });

  // Cases CRUD & Workflow transitions
  app.post('/api/cases', (req, res) => {
    const { caseTypeId, title, description, urgency, nextStep, waitingOnParty, metadata, deadlines } = req.body ?? {};
    if (!title || typeof title !== 'string' || !title.trim()) {
      res.status(400).json({ error: 'Ein Vorgangstitel ist erforderlich.' });
      return;
    }
    const result = createCase(dbState, {
      caseTypeId: caseTypeId || 'general',
      title,
      description: description || '',
      urgency,
      nextStep,
      waitingOnParty,
      metadata,
      deadlines,
      actor: 'Mensch',
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    dbState = syncIntegrationStatuses(result.state);
    saveState(dbState);
    res.status(201).json({ case: result.data, state: dbState });
  });

  app.post('/api/cases/:id/transition', (req, res) => {
    const { targetState, expectedVersion, note, isExplicitCorrection } = req.body ?? {};
    if (!targetState) {
      res.status(400).json({ error: 'Zielstatus fehlt.' });
      return;
    }
    const result = advanceCaseWorkflow(dbState, {
      caseId: req.params.id,
      targetState,
      actor: 'Mensch',
      expectedVersion,
      note,
      isExplicitCorrection: Boolean(isExplicitCorrection),
    });
    dbState = syncIntegrationStatuses(result.state);
    saveState(dbState);
    if (!result.ok) {
      res.status(409).json({ error: result.error, state: dbState });
      return;
    }
    res.json({ case: result.data, state: dbState });
  });

  app.post('/api/cases/:id/comments', (req, res) => {
    const { text } = req.body ?? {};
    if (!text || !String(text).trim()) {
      res.status(400).json({ error: 'Kommentartext fehlt.' });
      return;
    }
    const result = addCaseComment(dbState, { caseId: req.params.id, text: String(text) });
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    dbState = result.state;
    saveState(dbState);
    res.json({ event: result.data, state: dbState });
  });

  app.post('/api/cases/:id/refund', (req, res) => {
    const { confirmedAmountCents, note } = req.body ?? {};
    if (typeof confirmedAmountCents !== 'number' || confirmedAmountCents < 0) {
      res.status(400).json({ error: 'Gültiger Erstattungsbetrag in Cent erforderlich.' });
      return;
    }
    const result = confirmRefund(dbState, {
      caseId: req.params.id,
      confirmedAmountCents,
      note,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    dbState = result.state;
    saveState(dbState);
    res.json({ case: result.data, state: dbState });
  });

  app.post('/api/cases/:id/vikunja-sync', (req, res) => {
    const { title, actionRequired, dueAt, priority, idempotencyKey, toggleCompletedExternalId } = req.body ?? {};
    const result = syncVikunjaTask(dbState, {
      caseId: req.params.id,
      title: title || 'Aufgabe aus Hermes Cockpit',
      actionRequired: actionRequired || 'Vorgang bearbeiten',
      dueAt,
      priority,
      idempotencyKey: idempotencyKey || `manual-${req.params.id}-${Date.now()}`,
      toggleCompletedExternalId,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    dbState = syncIntegrationStatuses(result.state);
    saveState(dbState);
    res.json({ task: result.data, state: dbState });
  });

  app.post('/api/cases/:id/deadlines/:deadlineId/toggle', (req, res) => {
    const targetCase = dbState.cases.find((c) => c.id === req.params.id);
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
    dbState = recomputeOverdueFlags(dbState);
    saveState(dbState);
    res.json({ state: dbState });
  });

  // Approvals (Stufe 2)
  app.post('/api/approvals/:id/decide', (req, res) => {
    const { decision, note } = req.body ?? {};
    if (decision !== 'approved' && decision !== 'rejected') {
      res.status(400).json({ error: 'Entscheidung muss approved oder rejected sein.' });
      return;
    }
    const result = decideApproval(dbState, {
      approvalId: req.params.id,
      decision,
      note,
    });
    dbState = result.state;
    saveState(dbState);
    if (!result.ok) {
      res.status(400).json({ error: result.error, state: dbState });
      return;
    }
    res.json({ approval: result.data, state: dbState });
  });

  // AI Inbox & E-Mail Pipeline
  app.post('/api/ai-inbox/ingest', (req, res) => {
    const { messageId, sender, subject, body, rawLlmJsonOverride } = req.body ?? {};
    if (!sender || !subject || !body) {
      res.status(400).json({ error: 'Absender, Betreff und Inhalt sind erforderlich.' });
      return;
    }
    const result = ingestEmailIntoInbox(dbState, {
      messageId: messageId || `msg-sim-${Date.now()}`,
      sender,
      subject,
      body,
      receivedAt: new Date().toISOString(),
      rawLlmJsonOverride,
    });
    dbState = result.state;
    saveState(dbState);
    res.json({ result: result.data, state: dbState });
  });

  app.post('/api/ai-inbox/:id/decide', (req, res) => {
    const { decision } = req.body ?? {};
    if (decision !== 'accepted' && decision !== 'rejected') {
      res.status(400).json({ error: 'Ungültige Entscheidung.' });
      return;
    }
    const result = decideAiProposal(dbState, { proposalId: req.params.id, decision });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    dbState = recomputeOverdueFlags(result.state);
    saveState(dbState);
    res.json({ state: dbState });
  });

  // Projects
  app.post('/api/projects', (req, res) => {
    const { title, templateType, description, githubRepo } = req.body ?? {};
    if (!title || !String(title).trim()) {
      res.status(400).json({ error: 'Projekttitel ist erforderlich.' });
      return;
    }
    const tpl = (templateType || 'personal') as ProjectRecord['templateType'];
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      id: `proj-${Date.now()}`,
      title: String(title).trim(),
      templateType: tpl,
      status: 'Aktiv',
      description: String(description || '').trim(),
      productionVersion: 'v0.1.0',
      githubRepo: githubRepo ? String(githubRepo).trim() : undefined,
      nextStep: 'Ersten Meilenstein bearbeiten',
      milestones: createMilestonesFromTemplate(tpl),
      linkedCaseIds: [],
      createdAt: now,
      updatedAt: now,
      isTestData: false,
    };
    dbState = { ...dbState, projects: [project, ...dbState.projects] };
    saveState(dbState);
    res.status(201).json({ project, state: dbState });
  });

  app.post('/api/projects/:id/milestones/:milestoneId', (req, res) => {
    const { completed, proofReference, verifiedByHuman } = req.body ?? {};
    const result = updateProjectMilestone(dbState, {
      projectId: req.params.id,
      milestoneId: req.params.milestoneId,
      completed: Boolean(completed),
      proofReference,
      verifiedByHuman,
    });
    if (!result.ok) {
      res.status(404).json({ error: result.error });
      return;
    }
    dbState = result.state;
    saveState(dbState);
    res.json({ project: result.data, state: dbState });
  });

  app.post('/api/projects/:id/complete', (req, res) => {
    const result = completeProject(dbState, {
      projectId: req.params.id,
      actor: req.body?.actor === 'Hermes' ? 'Hermes' : 'Mensch',
    });
    dbState = result.state;
    saveState(dbState);
    if (!result.ok) {
      res.status(409).json({ error: result.error, state: dbState });
      return;
    }
    res.json({ project: result.data, state: dbState });
  });

  // Goals
  app.post('/api/goals/:id/progress', (req, res) => {
    const { periodKey, delta, note } = req.body ?? {};
    if (!periodKey || typeof delta !== 'number') {
      res.status(400).json({ error: 'periodKey und numerisches delta erforderlich.' });
      return;
    }
    const result = recordGoalProgress(dbState, {
      goalId: req.params.id,
      periodKey,
      delta,
      note,
    });
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    dbState = result.state;
    saveState(dbState);
    res.json({ result: result.data, state: dbState });
  });

  // Settings & System
  app.patch('/api/settings', (req, res) => {
    const patch = (req.body ?? {}) as Partial<SystemSettings>;
    dbState = syncIntegrationStatuses({
      ...dbState,
      settings: {
        ...dbState.settings,
        ...patch,
      },
    });
    saveState(dbState);
    res.json({ state: dbState });
  });

  app.post('/api/jobs/:id/retry', (req, res) => {
    const job = dbState.jobs.find((j) => j.id === req.params.id);
    if (!job) {
      res.status(404).json({ error: 'Auftrag nicht gefunden.' });
      return;
    }
    job.attempts += 1;
    job.status = 'completed';
    job.lastError = undefined;
    job.updatedAt = new Date().toISOString();
    saveState(dbState);
    res.json({ state: dbState });
  });

  // MCP Endpoint (same business logic & security tiers as UI/REST)
  app.post('/api/mcp/call', (req, res) => {
    const { toolName, args } = req.body ?? {};
    if (!toolName) {
      res.status(400).json({ error: 'toolName erforderlich.' });
      return;
    }
    const result = executeMcpTool(dbState, String(toolName), args ?? {});
    dbState = syncIntegrationStatuses(result.state);
    saveState(dbState);
    res.status(result.ok ? 200 : 403).json({
      ok: result.ok,
      toolName,
      data: result.data,
      error: result.error,
      state: dbState,
    });
  });

  // Backup, Restore & Reset
  app.get('/api/backup', (_req, res) => {
    const snapshot = createBackupSnapshot(dbState);
    dbState = { ...dbState, lastBackupAt: new Date().toISOString() };
    saveState(dbState);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(snapshot);
  });

  app.post('/api/restore', (req, res) => {
    const { rawJson } = req.body ?? {};
    if (!rawJson || typeof rawJson !== 'string') {
      res.status(400).json({ error: 'Backup-JSON erforderlich.' });
      return;
    }
    const restored = restoreBackupSnapshot(rawJson);
    if (!restored.ok || !restored.state) {
      res.status(400).json({ error: restored.error });
      return;
    }
    dbState = syncIntegrationStatuses(recomputeOverdueFlags(restored.state));
    saveState(dbState);
    res.json({ ok: true, state: dbState });
  });

  app.post('/api/reset-demo', (_req, res) => {
    dbState = syncIntegrationStatuses(createInitialSeedState());
    saveState(dbState);
    res.json({ ok: true, state: dbState });
  });

  // Vite middleware (dev) or static bundle (prod)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[Hermes Cockpit] Server läuft auf http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[Hermes Cockpit] Startfehler:', err);
  process.exit(1);
});
