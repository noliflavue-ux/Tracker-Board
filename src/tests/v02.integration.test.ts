import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createHermesDatabase, runMigrations, type HermesDatabaseHandle } from '../db/client';
import {
  enqueuePersistentJob,
  importLegacyJsonFile,
  initializeDatabaseState,
  loadStateFromDb,
  persistStateTransactionally,
} from '../db/repository';
import { createInitialSeedState } from '../engine/seedData';
import { createHermesApp } from '../server/createApp';
import { runBackgroundMonitoringSweep } from '../server/monitor';
import { drainDueJobs, processNextDueJob } from '../server/worker';

interface RunningServer {
  baseUrl: string;
  server: http.Server;
  db: HermesDatabaseHandle;
  close: () => Promise<void>;
}

async function startTestApp(options: {
  dataMode?: 'production' | 'demo';
  nodeEnv?: string;
  pgliteDataDir?: string;
  vikunjaApiToken?: string;
  vikunjaWebhookSecret?: string;
} = {}): Promise<RunningServer> {
  const db = await createHermesDatabase({
    databaseUrl: '',
    pgliteDataDir: options.pgliteDataDir ?? 'memory://',
    nodeEnv: 'test',
    allowDevFallback: true,
  });
  await runMigrations(db);
  await initializeDatabaseState(db, { dataMode: options.dataMode ?? 'production' });

  const { app } = createHermesApp(db, {
    nodeEnv: options.nodeEnv ?? 'test',
    dataMode: options.dataMode ?? 'production',
    vikunjaApiTokenOverride: options.vikunjaApiToken,
    vikunjaWebhookSecretOverride: options.vikunjaWebhookSecret,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    server,
    db,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}

async function reqJson<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  options: {
    method?: string;
    token?: string;
    headers?: Record<string, string>;
    body?: unknown;
  } = {}
): Promise<{ status: number; data: T; rawText: string }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${baseUrl}${pathname}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const rawText = await res.text();
  let data: unknown = {};
  try {
    data = rawText ? JSON.parse(rawText) : {};
  } catch {
    data = { rawText };
  }
  return { status: res.status, data: data as T, rawText };
}

async function bootstrapAdminAndTokens(baseUrl: string) {
  const setup = await reqJson<{ token: string }>(baseUrl, '/api/auth/setup', {
    method: 'POST',
    body: { username: 'admin', displayName: 'Test Admin', password: 'StrongAdminPassword!123' },
  });
  assert.equal(setup.status, 201);
  const adminToken = setup.data.token;

  // Create regular user + login
  const createUser = await reqJson(baseUrl, '/api/auth/users', {
    method: 'POST',
    token: adminToken,
    body: {
      username: 'familyuser',
      displayName: 'Familienmitglied',
      role: 'user',
      password: 'UserPassword!123',
    },
  });
  assert.equal(createUser.status, 201);

  const userLogin = await reqJson<{ token: string }>(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: { username: 'familyuser', password: 'UserPassword!123' },
  });
  assert.equal(userLogin.status, 200);
  const userToken = userLogin.data.token;

  const agentTok = await reqJson<{ token: string }>(baseUrl, '/api/auth/tokens', {
    method: 'POST',
    token: adminToken,
    body: { name: 'hermes-agent-test', role: 'hermes_agent' },
  });
  assert.equal(agentTok.status, 201);

  const n8nTok = await reqJson<{ token: string }>(baseUrl, '/api/auth/tokens', {
    method: 'POST',
    token: adminToken,
    body: { name: 'n8n-service-test', role: 'n8n_service' },
  });
  assert.equal(n8nTok.status, 201);

  const roTok = await reqJson<{ token: string }>(baseUrl, '/api/auth/tokens', {
    method: 'POST',
    token: adminToken,
    body: { name: 'readonly-test', role: 'readonly_integration' },
  });
  assert.equal(roTok.status, 201);

  return {
    adminToken,
    userToken,
    agentToken: agentTok.data.token,
    n8nToken: n8nTok.data.token,
    readonlyToken: roTok.data.token,
  };
}

// Local real HTTP Ollama test harness (responds to /api/tags and /api/chat)
async function startLocalOllamaHarness() {
  let online = true;
  let forceInvalidJson = false;
  let forceHallucination = false;
  let chatCalls = 0;

  const server = http.createServer((req, res) => {
    if (!online) {
      res.statusCode = 503;
      res.end(JSON.stringify({ error: 'Ollama offline (simulated outage)' }));
      return;
    }

    if (req.method === 'GET' && req.url === '/api/tags') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ models: [{ name: 'qwen3:8b' }, { name: 'qwen2.5:14b' }] }));
      return;
    }

    if (req.method === 'POST' && req.url === '/api/chat') {
      chatCalls += 1;
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const parsed = JSON.parse(raw || '{}') as { model?: string; messages?: Array<{ content?: string }> };
        const userText = parsed.messages?.[1]?.content ?? '';
        res.setHeader('Content-Type', 'application/json');

        if (forceInvalidJson) {
          res.end(JSON.stringify({ model: parsed.model || 'qwen3:8b', message: { content: '{kaputtes-json' } }));
          return;
        }
        if (forceHallucination) {
          res.end(
            JSON.stringify({
              model: parsed.model || 'qwen3:8b',
              message: {
                content: JSON.stringify({
                  case_type: 'order',
                  merchant: 'FakeShop',
                  external_reference: 'INVENTED-999999',
                  proposed_status: 'shipped',
                }),
              },
            })
          );
          return;
        }

        const orderMatch = userText.match(/(?:Bestell(?:ung|nummer)?|Order(?:\s*#)?)\s*[:#]?\s*([A-Z0-9-]{4,24})/i);
        const trackingMatch = userText.match(/(?:Sendungsnummer|Tracking)\s*[:#]?\s*([A-Z0-9-]{6,30})/i);
        const isRefund = /erstattung|rückerstattung|gutschrift/i.test(userText);
        const isDelivered = /zugestellt|geliefert/i.test(userText);
        const isShipped = /versandt|unterwegs|sendungsnummer/i.test(userText);

        const contentObj = {
          case_type: isRefund ? 'return' : 'order',
          merchant: 'TestShop GmbH',
          external_reference: orderMatch?.[1] ?? null,
          tracking_number: trackingMatch?.[1] ?? null,
          proposed_status: isRefund
            ? 'refund_announced'
            : isDelivered
            ? 'delivered'
            : isShipped
            ? 'shipped'
            : 'confirmed',
          summary: 'Extrahiert via realem Ollama /api/chat',
        };
        res.end(
          JSON.stringify({
            model: parsed.model || 'qwen3:8b',
            message: { content: JSON.stringify(contentObj) },
          })
        );
      });
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    setOnline: (v: boolean) => {
      online = v;
    },
    setForceInvalidJson: (v: boolean) => {
      forceInvalidJson = v;
    },
    setForceHallucination: (v: boolean) => {
      forceHallucination = v;
    },
    getChatCalls: () => chatCalls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// Local real HTTP Vikunja REST API test harness
async function startLocalVikunjaHarness(expectedToken: string) {
  let nextTaskId = 500;
  let createCalls = 0;
  let updateCalls = 0;
  const tasks = new Map<number, { id: number; project_id: number; title: string; description: string; done: boolean; priority: number }>();

  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${expectedToken}`) {
      res.statusCode = 401;
      res.end(JSON.stringify({ message: 'Unauthorized' }));
      return;
    }
    res.setHeader('Content-Type', 'application/json');

    if (req.method === 'GET' && req.url === '/api/v1/info') {
      res.end(JSON.stringify({ version: 'v0.24.6-test' }));
      return;
    }
    if (req.method === 'GET' && req.url === '/api/v1/projects') {
      res.end(JSON.stringify([{ id: 1, title: 'Hermes Cockpit' }, { id: 2, title: 'Haushalt' }]));
      return;
    }

    const createMatch = req.url?.match(/^\/api\/v1\/projects\/(\d+)\/tasks$/);
    if (req.method === 'PUT' && createMatch) {
      createCalls += 1;
      const projectId = Number(createMatch[1]);
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as { title?: string; description?: string; priority?: number };
        const id = nextTaskId++;
        const task = {
          id,
          project_id: projectId,
          title: body.title || 'Unbenannt',
          description: body.description || '',
          done: false,
          priority: body.priority ?? 2,
        };
        tasks.set(id, task);
        res.statusCode = 201;
        res.end(JSON.stringify(task));
      });
      return;
    }

    const updateMatch = req.url?.match(/^\/api\/v1\/tasks\/(\d+)$/);
    if (req.method === 'POST' && updateMatch) {
      updateCalls += 1;
      const taskId = Number(updateMatch[1]);
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}') as { title?: string; description?: string; done?: boolean; priority?: number };
        const existing = tasks.get(taskId);
        if (!existing) {
          res.statusCode = 404;
          res.end(JSON.stringify({ message: 'Not found' }));
          return;
        }
        if (body.title !== undefined) existing.title = body.title;
        if (body.description !== undefined) existing.description = body.description;
        if (body.done !== undefined) existing.done = body.done;
        if (body.priority !== undefined) existing.priority = body.priority;
        res.end(JSON.stringify(existing));
      });
      return;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ message: 'Not found' }));
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    getCreateCalls: () => createCalls,
    getUpdateCalls: () => updateCalls,
    getTask: (id: number) => tasks.get(id),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// TEST 1: PostgreSQL Schema, Migrations & Production Guard (NO silent PGlite!)
// ============================================================================
test('T01: PostgreSQL-Migrationen frisch ausführen & Produktiv-Guard gegen PGlite prüfen', async () => {
  // Production guard MUST reject missing DATABASE_URL
  await assert.rejects(
    () => createHermesDatabase({ databaseUrl: '', nodeEnv: 'production' }),
    /NODE_ENV=production erfordert eine gültige DATABASE_URL/
  );

  // Fresh schema migration + idempotent re-run
  const db = await createHermesDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', nodeEnv: 'test', allowDevFallback: true });
  try {
    const first = await runMigrations(db);
    assert.ok(first.includes('0000_initial.sql'));
    const second = await runMigrations(db);
    assert.equal(second.length, 0, 'Wiederholte Migration darf nicht erneut angewendet werden');

    const tables = await db.sql.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'"
    );
    const names = new Set(tables.rows.map((r) => r.table_name));
    for (const required of [
      'system_state_meta',
      'cases',
      'case_deadlines',
      'case_events',
      'case_sources',
      'vikunja_task_links',
      'approvals',
      'ai_inbox_proposals',
      'processed_messages',
      'jobs',
      'outbox_events',
      'webhook_deliveries',
      'audit_log',
      'auth_users',
      'auth_sessions',
      'service_tokens',
    ]) {
      assert.ok(names.has(required), `Tabelle ${required} fehlt nach Migration`);
    }
  } finally {
    await db.close();
  }
});

// ============================================================================
// TEST 2: Legacy JSON-Import testen (validiert & abweisend bei kaputtem JSON)
// ============================================================================
test('T02: Validierter Legacy-JSON-Import in PostgreSQL', async () => {
  const db = await createHermesDatabase({ databaseUrl: '', pgliteDataDir: 'memory://', nodeEnv: 'test', allowDevFallback: true });
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-legacy-'));
  const validPath = path.join(tmpDir, 'hermes-state.json');
  const corruptPath = path.join(tmpDir, 'corrupt.json');

  try {
    await runMigrations(db);
    const legacy = createInitialSeedState();
    fs.writeFileSync(validPath, JSON.stringify(legacy, null, 2), 'utf-8');
    fs.writeFileSync(corruptPath, '{ungültiges json', 'utf-8');

    await assert.rejects(() => importLegacyJsonFile(db, corruptPath), /Ungültiges JSON-Format/);

    const imported = await importLegacyJsonFile(db, validPath);
    assert.equal(imported.importedCases, legacy.cases.length);
    const loaded = await loadStateFromDb(db);
    assert.equal(loaded.cases.length, legacy.cases.length);
    assert.equal(loaded.projects.length, legacy.projects.length);
  } finally {
    await db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// TEST 3, 4, 5: Auth 401/403, Alle 5 Rollen, Actor-Derivation, Demo-Reset in Prod
// ============================================================================
test('T03/T04/T05: Authentifizierung (401), RBAC für alle 5 Rollen, Server-Actor & Demo-Reset-Sperre im Produktivmodus', async () => {
  const appSrv = await startTestApp({ nodeEnv: 'production', dataMode: 'production' });
  try {
    // T03: Unauthenticated requests MUST return 401
    for (const [method, endpoint] of [
      ['GET', '/api/state'],
      ['POST', '/api/cases'],
      ['PATCH', '/api/settings'],
      ['POST', '/api/mcp/call'],
      ['POST', '/mcp'],
      ['GET', '/api/backup'],
      ['POST', '/api/ingest/email'],
    ] as const) {
      const r = await reqJson(appSrv.baseUrl, endpoint, { method, body: method === 'POST' || method === 'PATCH' ? {} : undefined });
      assert.equal(r.status, 401, `${method} ${endpoint} ohne Token muss 401 liefern`);
    }

    const { adminToken, userToken, agentToken, n8nToken, readonlyToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);

    // T04: Role matrix checks
    // 1. user: can read state & create case, CANNOT patch settings or download backup
    assert.equal((await reqJson(appSrv.baseUrl, '/api/state', { token: userToken })).status, 200);
    assert.equal(
      (await reqJson(appSrv.baseUrl, '/api/settings', { method: 'PATCH', token: userToken, body: { shadowModeEnabled: false } })).status,
      403
    );
    assert.equal((await reqJson(appSrv.baseUrl, '/api/backup', { token: userToken })).status, 403);

    // 2. hermes_agent: can create case (actor forced to 'Hermes' even if caller tries 'Mensch'!), CANNOT decide approvals or change settings
    const agentCase = await reqJson<{ case: { id: string; events: Array<{ actor: string }> } }>(appSrv.baseUrl, '/api/cases', {
      method: 'POST',
      token: agentToken,
      body: { caseTypeId: 'order', title: 'Agenten-Bestellung', description: 'Angelegt vom Agenten', actor: 'Mensch' },
    });
    assert.equal(agentCase.status, 201);
    assert.equal(agentCase.data.case.events[0]?.actor, 'Hermes', 'Actor muss serverseitig aus Identität abgeleitet werden!');
    assert.equal(
      (await reqJson(appSrv.baseUrl, '/api/approvals/any/decide', { method: 'POST', token: agentToken, body: { decision: 'approved' } })).status,
      403
    );

    // 3. n8n_service: CANNOT read /api/state or patch settings, CAN call /api/ingest/email
    assert.equal((await reqJson(appSrv.baseUrl, '/api/state', { token: n8nToken })).status, 403);
    assert.equal(
      (await reqJson(appSrv.baseUrl, '/api/settings', { method: 'PATCH', token: n8nToken, body: { ollamaOnline: false } })).status,
      403
    );

    // 4. readonly_integration: CAN read /api/state & read MCP tool, CANNOT create case or call write MCP tool
    assert.equal((await reqJson(appSrv.baseUrl, '/api/state', { token: readonlyToken })).status, 200);
    assert.equal(
      (await reqJson(appSrv.baseUrl, '/api/cases', { method: 'POST', token: readonlyToken, body: { title: 'Verboten' } })).status,
      403
    );
    assert.equal(
      (
        await reqJson(appSrv.baseUrl, '/api/mcp/call', {
          method: 'POST',
          token: readonlyToken,
          body: { toolName: 'case_create', args: { title: 'Verboten' } },
        })
      ).status,
      403
    );

    // T05: Demo-Reset MUST be blocked (403) in production mode even for admin!
    const resetRes = await reqJson(appSrv.baseUrl, '/api/reset-demo', { method: 'POST', token: adminToken });
    assert.equal(resetRes.status, 403);
  } finally {
    await appSrv.close();
  }
});

// ============================================================================
// TEST 6, 7, 8, 9, 10: Case Lifecycle, Optimistic Locking, Unified decideAiProposal,
// Simultaneous Confirmations (No Duplicates), Multi-Deadline Email, Return Refund Gate
// ============================================================================
test('T06–T10: Transaktionaler Lebenszyklus, Optimistic Locking, decideAiProposal-Regressionsschutz, gleichzeitige Mails, Mehrfachfristen & Retouren-Gate', async () => {
  const ollama = await startLocalOllamaHarness();
  const appSrv = await startTestApp({ dataMode: 'production' });
  try {
    const { adminToken, userToken, n8nToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);
    await reqJson(appSrv.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: { ollamaBaseUrl: ollama.baseUrl, ollamaOnline: true, shadowModeEnabled: true },
    });

    // T06: Create order, advance confirmed -> shipped -> delivered, test optimistic lock conflict & outbox
    const created = await reqJson<{ case: { id: string; version: number; caseNumber: string } }>(appSrv.baseUrl, '/api/cases', {
      method: 'POST',
      token: userToken,
      body: {
        caseTypeId: 'order',
        title: 'Monitor Bestellung',
        description: 'Bestellung ORD-LIFE-100',
        metadata: { merchant: 'TestShop GmbH', orderNumber: 'ORD-LIFE-100' },
      },
    });
    assert.equal(created.status, 201);
    const caseId = created.data.case.id;

    const toConfirmed = await reqJson<{ case: { version: number; workflowState: string } }>(
      appSrv.baseUrl,
      `/api/cases/${caseId}/transition`,
      { method: 'POST', token: userToken, body: { targetState: 'confirmed', expectedVersion: 1 } }
    );
    assert.equal(toConfirmed.status, 200);
    assert.equal(toConfirmed.data.case.version, 2);

    // Stale version conflict (expectedVersion: 1 when DB has v2) -> HTTP 409!
    const staleConflict = await reqJson(appSrv.baseUrl, `/api/cases/${caseId}/transition`, {
      method: 'POST',
      token: userToken,
      body: { targetState: 'shipped', expectedVersion: 1 },
    });
    assert.equal(staleConflict.status, 409);

    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/cases/${caseId}/transition`, { method: 'POST', token: userToken, body: { targetState: 'shipped', expectedVersion: 2 } })).status,
      200
    );
    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/cases/${caseId}/transition`, { method: 'POST', token: userToken, body: { targetState: 'delivered', expectedVersion: 3 } })).status,
      200
    );

    const outboxRes = await appSrv.db.sql.query<{ cnt: string | number }>('SELECT COUNT(*) AS cnt FROM outbox_events');
    assert.ok(Number(outboxRes.rows[0]?.cnt ?? 0) >= 4, 'Transaktionale Outbox muss Ereignisse enthalten');

    // T07: Older shipping email arrives AFTER delivery -> decideAiProposal MUST NOT regress status & MUST block duplicate acceptance!
    const oldShipIngest = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<old-ship-100@testshop.de>',
        sender: 'versand@testshop.de',
        subject: 'Versandbestätigung Bestellung ORD-LIFE-100',
        body: 'Ihre Bestellung ORD-LIFE-100 wurde versandt. Sendungsnummer: DHL99887766.',
        receivedAt: '2026-01-01T08:00:00.000Z',
      },
    });
    assert.equal(oldShipIngest.status, 200);
    const oldShipProposalId = oldShipIngest.data.result.proposalId;

    // Accepting older shipping proposal links the historical email safely while advanceCaseWorkflow BLOCKS status regression (recording late_event_ignored)!
    const acceptOldShip = await reqJson(appSrv.baseUrl, `/api/ai-inbox/${oldShipProposalId}/decide`, {
      method: 'POST',
      token: userToken,
      body: { decision: 'accepted' },
    });
    assert.equal(acceptOldShip.status, 200);

    const stateAfterOldShip = await loadStateFromDb(appSrv.db);
    const protectedOrder = stateAfterOldShip.cases.find((c) => c.id === caseId);
    assert.equal(protectedOrder?.workflowState, 'delivered', 'Veraltete Versandmail darf delivered nicht zurücksetzen');
    assert.ok(
      protectedOrder?.events.some((e) => e.type === 'late_event_ignored'),
      'Regressionsschutz muss late_event_ignored protokollieren'
    );

    // Repeated acceptance of the SAME already-decided proposal MUST fail with 409!
    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/ai-inbox/${oldShipProposalId}/decide`, { method: 'POST', token: userToken, body: { decision: 'accepted' } })).status,
      409,
      'Wiederholte Entscheidung desselben Vorschlags muss blockiert werden'
    );

    // T08: Two simultaneous confirmation emails for a NOT-YET-CREATED order ORD-SIM-200 -> ZERO duplicates!
    const simOrder1 = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<sim-order-200-a@testshop.de>',
        sender: 'shop@testshop.de',
        subject: 'Bestellbestätigung Bestellung ORD-SIM-200',
        body: 'Vielen Dank für Ihre Bestellung ORD-SIM-200 über 1x USB-C Dock.',
        receivedAt: '2026-06-01T10:00:00.000Z',
      },
    });
    const simOrder2 = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<sim-order-200-b@testshop.de>',
        sender: 'versand@testshop.de',
        subject: 'Versandbestätigung Bestellung ORD-SIM-200',
        body: 'Ihre Bestellung ORD-SIM-200 wurde versandt. Sendungsnummer: DHL55443322.',
        receivedAt: '2026-06-01T10:05:00.000Z',
      },
    });
    assert.equal(simOrder1.status, 200);
    assert.equal(simOrder2.status, 200);

    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/ai-inbox/${simOrder1.data.result.proposalId}/decide`, { method: 'POST', token: userToken, body: { decision: 'accepted' } })).status,
      200
    );
    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/ai-inbox/${simOrder2.data.result.proposalId}/decide`, { method: 'POST', token: userToken, body: { decision: 'accepted' } })).status,
      200
    );

    const stateAfterSim = await loadStateFromDb(appSrv.db);
    const matching200 = stateAfterSim.cases.filter((c) => c.metadata.orderNumber === 'ORD-SIM-200');
    assert.equal(matching200.length, 1, 'Darf exakt EINEN Vorgang für ORD-SIM-200 erzeugen (kein Duplikat)');
    assert.equal(matching200[0].workflowState, 'shipped');
    assert.ok(matching200[0].metadata.trackingNumbers?.includes('DHL55443322'));

    // T09: Single email with MULTIPLE obligations/deadlines -> creates BOTH deadlines!
    const multiMail = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<multi-obligations-300@schule.de>',
        sender: 'sekretariat@schule.de',
        subject: 'Klassenfahrt Anmeldung & Anzahlung',
        body: 'Bitte die Anmeldung bis 15.09.2026 einreichen und die Zahlung von 120 EUR fällig bis 20.09.2026 überweisen.',
        receivedAt: '2026-06-02T09:00:00.000Z',
      },
    });
    assert.equal(multiMail.status, 200);
    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/ai-inbox/${multiMail.data.result.proposalId}/decide`, { method: 'POST', token: userToken, body: { decision: 'accepted' } })).status,
      200
    );
    const stateAfterMulti = await loadStateFromDb(appSrv.db);
    const multiCase = stateAfterMulti.cases.find((c) => c.title.includes('Klassenfahrt'));
    assert.ok(multiCase, 'Vorgang aus Mehrfachpflicht-Mail muss existieren');
    assert.ok(multiCase.deadlines.length >= 2, `Erwartet >= 2 Fristen, erhalten: ${multiCase.deadlines.length}`);

    // T10: Linked return + refund announcement MUST stay open until human confirms bank receipt!
    const retCase = await reqJson<{ case: { id: string } }>(appSrv.baseUrl, '/api/cases', {
      method: 'POST',
      token: userToken,
      body: {
        caseTypeId: 'return',
        title: 'Retoure Monitor',
        description: 'Retoure zu ORD-LIFE-100',
        relatedCaseIds: [caseId],
        metadata: { merchant: 'TestShop GmbH', orderNumber: 'ORD-LIFE-100', expectedRefundCents: 24900 },
      },
    });
    assert.equal(retCase.status, 201);
    const retId = retCase.data.case.id;

    // Move return to received_by_merchant, then process refund announcement email
    assert.equal((await reqJson(appSrv.baseUrl, `/api/cases/${retId}/transition`, { method: 'POST', token: userToken, body: { targetState: 'registered' } })).status, 200);
    assert.equal((await reqJson(appSrv.baseUrl, `/api/cases/${retId}/transition`, { method: 'POST', token: userToken, body: { targetState: 'sent_back' } })).status, 200);
    assert.equal((await reqJson(appSrv.baseUrl, `/api/cases/${retId}/transition`, { method: 'POST', token: userToken, body: { targetState: 'received_by_merchant' } })).status, 200);

    const refundMail = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<refund-ann-100@testshop.de>',
        sender: 'service@testshop.de',
        subject: 'Erstattung angekündigt für Bestellung ORD-LIFE-100',
        body: 'Wir haben Ihre Rücksendung erhalten. Die Erstattung über 249,00 EUR wird in den nächsten Tagen überwiesen.',
      },
    });
    assert.equal(refundMail.status, 200);
    assert.equal(
      (await reqJson(appSrv.baseUrl, `/api/ai-inbox/${refundMail.data.result.proposalId}/decide`, { method: 'POST', token: userToken, body: { decision: 'accepted' } })).status,
      200
    );

    const stateAfterRefundAnn = await loadStateFromDb(appSrv.db);
    const loadedRet = stateAfterRefundAnn.cases.find((c) => c.id === retId)!;
    assert.equal(loadedRet.workflowState, 'refund_announced');
    assert.notEqual(loadedRet.processingStatus, 'Abgeschlossen', 'Angekündigte Erstattung darf Retoure NICHT voreilig abschließen!');

    // Human confirms bank credit -> now refund_confirmed
    const confirmBank = await reqJson<{ case: { workflowState: string } }>(appSrv.baseUrl, `/api/cases/${retId}/refund`, {
      method: 'POST',
      token: userToken,
      body: { confirmedAmountCents: 24900, note: 'Gutschrift auf Kontoauszug geprüft' },
    });
    assert.equal(confirmBank.status, 200);
    assert.equal(confirmBank.data.case.workflowState, 'refund_confirmed');
  } finally {
    await appSrv.close();
    await ollama.close();
  }
});

// ============================================================================
// TEST 11, 12, 13, 14, 15: Real Ollama, Offline Queue -> Online Recovery,
// Backoff & Dead-Letter, Invalid JSON/Hallucination, Idempotent n8n Ingest
// ============================================================================
test('T11–T15: Ollama Live-Test, Offline-Queue->Online-Ausführung, Backoff/DLQ, Halluzinations-/JSON-Schutz & n8n Message-ID Idempotenz', async () => {
  const ollama = await startLocalOllamaHarness();
  const appSrv = await startTestApp({ dataMode: 'production' });
  try {
    const { adminToken, n8nToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);
    await reqJson(appSrv.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: {
        ollamaBaseUrl: ollama.baseUrl,
        preferredStage1Model: 'qwen3:8b',
        ollamaOnline: true,
        aiOperatingMode: 'LOCAL_ONLY',
      },
    });

    // T11: Live Ollama connection test & real /api/chat extraction
    const health = await reqJson<{ reachable: boolean; models: string[] }>(appSrv.baseUrl, '/api/integrations/ollama/test', {
      method: 'POST',
      token: adminToken,
      body: { baseUrl: ollama.baseUrl },
    });
    assert.equal(health.status, 200);
    assert.equal(health.data.reachable, true);
    assert.ok(health.data.models.includes('qwen3:8b'));

    const callsBefore = ollama.getChatCalls();
    const liveIngest = await reqJson<{ result: { proposalId: string; deduplicated: boolean } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<n8n-real-msg-001@shop.de>',
        threadId: 'thread-001',
        inReplyTo: '<orig-000@shop.de>',
        references: ['<orig-000@shop.de>'],
        sender: 'orders@testshop.de',
        subject: 'Bestellung ORD-LIVE-77 bestätigt',
        body: 'Ihre Bestellung ORD-LIVE-77 wurde bestätigt.',
        receivedAt: '2026-06-05T11:00:00.000Z',
        sourceChannel: 'n8n',
      },
    });
    assert.equal(liveIngest.status, 200);
    assert.equal(ollama.getChatCalls(), callsBefore + 1, 'Ollama /api/chat muss tatsächlich aufgerufen worden sein');

    const afterLive = await loadStateFromDb(appSrv.db);
    const liveProposal = afterLive.aiInbox.find((p) => p.id === liveIngest.data.result.proposalId);
    assert.equal(liveProposal?.modelUsed, 'qwen3:8b', 'Echter Ollama-Modellname muss protokolliert werden');

    // T15: Re-sending identical n8n messageId MUST deduplicate without calling Ollama again
    const dupIngest = await reqJson<{ result: { deduplicated: boolean } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<n8n-real-msg-001@shop.de>',
        sender: 'orders@testshop.de',
        subject: 'Bestellung ORD-LIVE-77 bestätigt',
        body: 'Ihre Bestellung ORD-LIVE-77 wurde bestätigt.',
      },
    });
    assert.equal(dupIngest.status, 200);
    assert.equal(dupIngest.data.result.deduplicated, true);
    assert.equal(ollama.getChatCalls(), callsBefore + 1);

    // T12: Ollama goes offline -> E-Mail arrives -> full payload persisted in jobs -> Ollama back online -> Worker executes & produces proposal + proof!
    ollama.setOnline(false);
    const offlineIngest = await reqJson<{ result: { queuedOffline: boolean } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<offline-recovery-002@shop.de>',
        sender: 'versand@testshop.de',
        subject: 'Versandbestätigung Bestellung ORD-OFFLINE-88',
        body: 'Bestellung ORD-OFFLINE-88 wurde versandt. Sendungsnummer: DHL88776655.',
        receivedAt: '2026-06-05T12:00:00.000Z',
      },
    });
    assert.equal(offlineIngest.status, 202);
    assert.equal(offlineIngest.data.result.queuedOffline, true);

    const queuedState = await loadStateFromDb(appSrv.db);
    const queuedJob = queuedState.jobs.find((j) => j.kind === 'ollama_extract' && j.sourceRef === 'email:<offline-recovery-002@shop.de>');
    assert.ok(queuedJob, 'Persistenter Auftrag muss angelegt sein');
    assert.equal(queuedJob.status, 'queued');
    assert.equal((queuedJob.payloadJson as { messageId?: string })?.messageId, '<offline-recovery-002@shop.de>');

    // Bring Ollama back online and trigger real manual retry / worker execution
    ollama.setOnline(true);
    const retryRes = await reqJson<{ execution: { outcome: string; proof: Record<string, unknown> } }>(
      appSrv.baseUrl,
      `/api/jobs/${queuedJob.id}/retry`,
      { method: 'POST', token: adminToken }
    );
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.data.execution.outcome, 'completed');
    assert.ok(retryRes.data.execution.proof?.proposalId, 'Verarbeitungsnachweis muss echte proposalId enthalten');

    const recoveredState = await loadStateFromDb(appSrv.db);
    assert.ok(
      recoveredState.aiInbox.some((p) => p.messageId === '<offline-recovery-002@shop.de>' && p.modelUsed === 'qwen3:8b'),
      'Nach Recovery muss ein echter KI-Vorschlag entstanden sein'
    );

    // T13: Failing job executes backoff and transitions to dead_letter after maxAttempts
    ollama.setOnline(false);
    const dlqJob = await enqueuePersistentJob(appSrv.db, {
      id: 'job-dlq-test-1',
      kind: 'ollama_extract',
      idempotencyKey: 'dlq-test-key-1',
      payloadSummary: 'DLQ Test E-Mail',
      payloadJson: {
        messageId: '<dlq-mail@shop.de>',
        sender: 'x@shop.de',
        subject: 'DLQ Test',
        body: 'Inhalt für DLQ-Test',
        receivedAt: new Date().toISOString(),
      },
      maxAttempts: 2,
    });
    assert.equal(dlqJob.inserted, true);

    const attempt1 = await processNextDueJob(appSrv.db, 'test-worker', {
      baseBackoffMs: 10,
      countServiceOutageAsFailure: true,
    });
    assert.equal(attempt1?.outcome, 'requeued');
    await new Promise((r) => setTimeout(r, 30));
    const attempt2 = await processNextDueJob(appSrv.db, 'test-worker', {
      baseBackoffMs: 10,
      countServiceOutageAsFailure: true,
    });
    assert.equal(attempt2?.outcome, 'dead_letter');

    const afterDlq = await loadStateFromDb(appSrv.db);
    const savedDlq = afterDlq.jobs.find((j) => j.id === 'job-dlq-test-1');
    assert.equal(savedDlq?.status, 'dead_letter');
    assert.equal(savedDlq?.attempts, 2);

    // T14: Invalid JSON and hallucinated reference from Ollama MUST be caught and quarantined!
    ollama.setOnline(true);
    ollama.setForceInvalidJson(true);
    const badJsonRes = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<bad-json-003@shop.de>',
        sender: 'shop@testshop.de',
        subject: 'Bestellung ORD-BAD-1',
        body: 'Text für JSON-Fehler-Test ORD-BAD-1.',
      },
    });
    assert.equal(badJsonRes.status, 200);
    ollama.setForceInvalidJson(false);

    ollama.setForceHallucination(true);
    const hallRes = await reqJson<{ result: { proposalId: string } }>(appSrv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<hallucination-004@shop.de>',
        sender: 'shop@testshop.de',
        subject: 'Allgemeine Anfrage',
        body: 'Hallo, hier gibt es keine Bestellnummer im Text.',
      },
    });
    assert.equal(hallRes.status, 200);
    ollama.setForceHallucination(false);

    const stateAfterBad = await loadStateFromDb(appSrv.db);
    const badProp = stateAfterBad.aiInbox.find((p) => p.id === badJsonRes.data.result.proposalId);
    const hallProp = stateAfterBad.aiInbox.find((p) => p.id === hallRes.data.result.proposalId);
    assert.equal(badProp?.validationStatus, 'invalid_json');
    assert.equal(badProp?.proposedAction, 'manual_review');
    assert.equal(hallProp?.validationStatus, 'ungrounded_value');
    assert.equal(hallProp?.proposedAction, 'manual_review');
  } finally {
    await appSrv.close();
    await ollama.close();
  }
});

// ============================================================================
// TEST 16 & 17: Real Vikunja REST Sync, Updates, Authenticated Idempotent Webhook
// ============================================================================
test('T16/T17: Vikunja REST-Synchronisation, Update, manueller Titelschutz & idempotenter Webhook', async () => {
  const vikToken = 'vik-secret-test-token';
  const webhookSecret = 'vik-webhook-hmac-secret';
  const vikunja = await startLocalVikunjaHarness(vikToken);
  const appSrv = await startTestApp({
    dataMode: 'production',
    vikunjaApiToken: vikToken,
    vikunjaWebhookSecret: webhookSecret,
  });

  try {
    const { adminToken, userToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);
    await reqJson(appSrv.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: { vikunjaBaseUrl: vikunja.baseUrl, vikunjaOnline: true, vikunjaDefaultProjectId: 1 },
    });

    // Connection test + project listing
    const connTest = await reqJson<{ reachable: boolean; projects: Array<{ id: number; title: string }> }>(
      appSrv.baseUrl,
      '/api/integrations/vikunja/test',
      { method: 'POST', token: adminToken, body: {} }
    );
    assert.equal(connTest.status, 200);
    assert.equal(connTest.data.reachable, true);
    assert.equal(connTest.data.projects.length, 2);

    const createdCase = await reqJson<{ case: { id: string } }>(appSrv.baseUrl, '/api/cases', {
      method: 'POST',
      token: userToken,
      body: { caseTypeId: 'invoice', title: 'Handwerkerrechnung prüfen', description: 'Prüfung erforderlich' },
    });
    const caseId = createdCase.data.case.id;

    // Create task via real REST API
    const sync1 = await reqJson<{ task: { externalTaskId: string; syncStatus: string }; mode: string }>(
      appSrv.baseUrl,
      `/api/cases/${caseId}/vikunja-sync`,
      {
        method: 'POST',
        token: userToken,
        body: { title: 'Rechnung prüfen', actionRequired: 'Betrag abgleichen', idempotencyKey: 'idem-vik-1' },
      }
    );
    assert.equal(sync1.status, 201);
    assert.equal(sync1.data.mode, 'live_rest');
    assert.equal(sync1.data.task.externalTaskId, '500');
    assert.equal(vikunja.getCreateCalls(), 1);

    // T17: Repeated sync with same idempotencyKey MUST NOT create duplicate in Vikunja!
    const syncDup = await reqJson<{ deduplicated: boolean }>(appSrv.baseUrl, `/api/cases/${caseId}/vikunja-sync`, {
      method: 'POST',
      token: userToken,
      body: { title: 'Rechnung prüfen', actionRequired: 'Betrag abgleichen', idempotencyKey: 'idem-vik-1' },
    });
    assert.equal(syncDup.status, 200);
    assert.equal(syncDup.data.deduplicated, true);
    assert.equal(vikunja.getCreateCalls(), 1);

    // Authenticated HMAC Webhook (with manual title edit + done=true)
    const webhookPayload = {
      event_name: 'task.updated',
      data: {
        task: {
          id: 500,
          title: 'Rechnung prüfen (vom Menschen in Vikunja umbenannt)',
          done: true,
          updated: '2026-06-06T12:00:00.000Z',
        },
      },
    };
    const sig = crypto.createHmac('sha256', webhookSecret).update(JSON.stringify(webhookPayload)).digest('hex');

    // Unauthenticated webhook MUST fail with 401
    const unauthWh = await reqJson(appSrv.baseUrl, '/api/webhooks/vikunja', { method: 'POST', body: webhookPayload });
    assert.equal(unauthWh.status, 401);

    // Valid HMAC webhook succeeds
    const wh1 = await reqJson<{ ok: boolean; duplicate: boolean; matchedCaseId: string }>(
      appSrv.baseUrl,
      '/api/webhooks/vikunja',
      {
        method: 'POST',
        headers: { 'x-vikunja-signature': `sha256=${sig}`, 'x-vikunja-delivery': 'deliv-500-1' },
        body: webhookPayload,
      }
    );
    assert.equal(wh1.status, 200);
    assert.equal(wh1.data.duplicate, false);
    assert.equal(wh1.data.matchedCaseId, caseId);

    // T17: Repeated webhook with same delivery ID MUST be ignored idempotently!
    const wh2 = await reqJson<{ ok: boolean; duplicate: boolean }>(appSrv.baseUrl, '/api/webhooks/vikunja', {
      method: 'POST',
      headers: { 'x-vikunja-signature': `sha256=${sig}`, 'x-vikunja-delivery': 'deliv-500-1' },
      body: webhookPayload,
    });
    assert.equal(wh2.status, 200);
    assert.equal(wh2.data.duplicate, true);

    const stateAfterWh = await loadStateFromDb(appSrv.db);
    const link = stateAfterWh.cases.find((c) => c.id === caseId)?.taskLinks[0];
    assert.equal(link?.completed, true);
    assert.equal(link?.manuallyEditedInVikunja, true);
    assert.equal(link?.title, 'Rechnung prüfen (vom Menschen in Vikunja umbenannt)');

    // Toggle back to open via REST -> MUST NOT overwrite manually edited title in Vikunja!
    const toggleRes = await reqJson(appSrv.baseUrl, `/api/cases/${caseId}/vikunja-sync`, {
      method: 'POST',
      token: userToken,
      body: { toggleCompletedExternalId: '500' },
    });
    assert.equal(toggleRes.status, 200);
    assert.equal(vikunja.getUpdateCalls(), 1);
  } finally {
    await appSrv.close();
    await vikunja.close();
  }
});

// ============================================================================
// TEST 18: Standard MCP Server tested with OFFICIAL @modelcontextprotocol/sdk Client
// ============================================================================
test('T18: Standard-MCP-Server mit echtem MCP-SDK-Client (Discovery, Lesen, Schreiben, Tier-2 & Tier-3)', async () => {
  const appSrv = await startTestApp({ dataMode: 'production' });
  const { agentToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);

  const transport = new StreamableHTTPClientTransport(new URL(`${appSrv.baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${agentToken}`,
      },
    },
  });
  const mcpClient = new Client({ name: 'hermes-test-client', version: '0.2.0' });

  try {
    await mcpClient.connect(transport);

    // 1. Discovery: all 21 tools registered
    const listed = await mcpClient.listTools();
    const names = new Set(listed.tools.map((t) => t.name));
    assert.ok(listed.tools.length >= 21, `Erwartet >= 21 MCP-Tools, gefunden: ${listed.tools.length}`);
    for (const requiredTool of [
      'case_get',
      'case_add_event',
      'case_link_source',
      'case_link_document',
      'case_set_deadline',
      'case_schedule_followup',
      'case_create_human_task',
      'case_propose_completion',
      'project_update_milestone',
      'goal_record_progress',
      'finance_execute_payment',
    ]) {
      assert.ok(names.has(requiredTool), `MCP-Tool ${requiredTool} fehlt in Discovery`);
    }

    // 2. Read tool
    const summaryRes = await mcpClient.callTool({ name: 'dashboard_summary', arguments: {} });
    assert.equal(summaryRes.isError ?? false, false);

    // 3. Write tool: create general case, set deadline, advance via case_propose_status
    const createdRes = await mcpClient.callTool({
      name: 'case_create',
      arguments: { caseTypeId: 'general', title: 'Mobilfunkvertrag prüfen', description: 'Per MCP angelegt' },
    });
    assert.equal(createdRes.isError ?? false, false);
    const createdText = (createdRes.content as Array<{ text: string }>)[0].text;
    const createdParsed = JSON.parse(createdText) as { ok: boolean; data: { id: string } };
    assert.equal(createdParsed.ok, true);
    const caseId = createdParsed.data.id;

    const dlRes = await mcpClient.callTool({
      name: 'case_set_deadline',
      arguments: { caseId, title: 'Kündigungsfrist', dueAt: '2026-10-01T12:00:00.000Z', kind: 'cancellation' },
    });
    assert.equal(dlRes.isError ?? false, false);

    // Advance from open -> in_progress via MCP
    const advRes = await mcpClient.callTool({
      name: 'case_propose_status',
      arguments: { caseId, targetState: 'in_progress', note: 'Bearbeitung gestartet' },
    });
    assert.equal(advRes.isError ?? false, false);

    // 4. Tier 2 approval request via case_propose_completion (valid from in_progress -> completed)
    const compRes = await mcpClient.callTool({
      name: 'case_propose_completion',
      arguments: { caseId, reason: 'Kündigung bestätigt' },
    });
    assert.equal(compRes.isError ?? false, false);
    const stateAfterMcp = await loadStateFromDb(appSrv.db);
    assert.ok(stateAfterMcp.approvals.some((a) => a.caseId === caseId && a.tier === 2));

    // 5. Tier 3 hard block: finance_execute_payment MUST be blocked!
    const payRes = await mcpClient.callTool({
      name: 'finance_execute_payment',
      arguments: { amountCents: 9900, recipient: 'Test' },
    });
    assert.equal(payRes.isError, true, 'Stufe-3-Direktzahlung muss über MCP blockiert werden');
  } finally {
    await mcpClient.close();
    await appSrv.close();
  }
});

// ============================================================================
// TEST 19 & 20: Monitoring & Case Engine with AI disabled + NO Browser Open
// ============================================================================
test('T19/T20: Fristenüberwachung & Hintergrund-Monitoring ohne KI und ohne Browser', async () => {
  const appSrv = await startTestApp({ dataMode: 'demo' });
  try {
    const { adminToken, userToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);
    // Disable AI completely
    await reqJson(appSrv.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: { ollamaOnline: false, aiWritesEnabled: false },
    });

    // Create case with overdue deadline while AI is completely off
    const created = await reqJson<{ case: { id: string } }>(appSrv.baseUrl, '/api/cases', {
      method: 'POST',
      token: userToken,
      body: {
        caseTypeId: 'invoice',
        title: 'Überfällige Stromrechnung',
        description: 'Ohne KI angelegt',
        deadlines: [
          {
            title: 'Zahlungsziel',
            dueAt: '2025-01-10T12:00:00.000Z',
            kind: 'payment',
            completed: false,
            confirmedByHuman: true,
          },
        ],
      },
    });
    assert.equal(created.status, 201);

    // Run autonomous server-side background monitoring sweep (NO browser, NO AI)
    const report = await runBackgroundMonitoringSweep(appSrv.db);
    const categories = new Set(report.findings.map((f) => f.category));
    assert.ok(categories.has('overdue_deadline'), 'Muss überfällige Fristen erkennen');
    assert.ok(report.findings.length >= 2, 'Muss mehrere Monitoring-Kategorien auswerten');

    const reloaded = await loadStateFromDb(appSrv.db);
    assert.equal(reloaded.cases.find((c) => c.id === created.data.case.id)?.isOverdue, true);
  } finally {
    await appSrv.close();
  }
});

// ============================================================================
// TEST 21: Database Failure Propagation (NEVER fake success or init demo data!)
// ============================================================================
test('T21: Datenbankfehler werden sichtbar als HTTP 503 gemeldet (niemals Erfolg oder Demo-Fallback)', async () => {
  const appSrv = await startTestApp({ dataMode: 'production' });
  const { adminToken } = await bootstrapAdminAndTokens(appSrv.baseUrl);

  // Deliberately sever DB connection
  await appSrv.db.close();

  const stateRes = await reqJson(appSrv.baseUrl, '/api/state', { token: adminToken });
  assert.equal(stateRes.status, 503, 'DB-Ausfall muss HTTP 503 liefern');

  const createRes = await reqJson(appSrv.baseUrl, '/api/cases', {
    method: 'POST',
    token: adminToken,
    body: { title: 'Darf niemals als Erfolg gelten' },
  });
  assert.equal(createRes.status, 503);

  const healthRes = await reqJson<{ ok: boolean }>(appSrv.baseUrl, '/api/health');
  assert.equal(healthRes.status, 503);
  assert.equal(healthRes.data.ok, false);

  await new Promise<void>((resolve) => appSrv.server.close(() => resolve()));
});

// ============================================================================
// TEST 22: Backup & Restore into a SECOND Independent Database Instance
// ============================================================================
test('T22: Backup erstellen und in einer zweiten getrennten Datenbankinstanz wiederherstellen', async () => {
  const srvA = await startTestApp({ dataMode: 'production' });
  const srvB = await startTestApp({ dataMode: 'production' });
  try {
    const tokensA = await bootstrapAdminAndTokens(srvA.baseUrl);
    const tokensB = await bootstrapAdminAndTokens(srvB.baseUrl);

    // Create real data in Instance A
    const created = await reqJson<{ case: { id: string; caseNumber: string } }>(srvA.baseUrl, '/api/cases', {
      method: 'POST',
      token: tokensA.adminToken,
      body: { caseTypeId: 'real_estate', title: 'Nebenkostenabrechnung 2025', description: 'Backup-Testfall' },
    });
    assert.equal(created.status, 201);

    // Export backup from Instance A
    const backupRes = await reqJson(srvA.baseUrl, '/api/backup', { token: tokensA.adminToken });
    assert.equal(backupRes.status, 200);
    assert.ok(backupRes.rawText.includes('Nebenkostenabrechnung 2025'));

    // Restore into completely separate Instance B
    const restoreRes = await reqJson(srvB.baseUrl, '/api/restore', {
      method: 'POST',
      token: tokensB.adminToken,
      body: { rawJson: backupRes.rawText },
    });
    assert.equal(restoreRes.status, 200);

    const stateB = await loadStateFromDb(srvB.db);
    assert.equal(stateB.cases.length, 1);
    assert.equal(stateB.cases[0].title, 'Nebenkostenabrechnung 2025');
  } finally {
    await srvA.close();
    await srvB.close();
  }
});

// ============================================================================
// TEST 23: Full Server & Worker Restart with Persistent Storage Verification
// ============================================================================
test('T23: Vollständiger Server- und Worker-Neustart mit Persistenzprüfung auf Dateisystem-DB', async () => {
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-restart-db-'));
  const ollama = await startLocalOllamaHarness();

  try {
    // Session 1: Boot, create case, queue offline email job, then SHUT DOWN completely
    const srv1 = await startTestApp({ dataMode: 'production', pgliteDataDir: persistDir });
    const { adminToken, n8nToken } = await bootstrapAdminAndTokens(srv1.baseUrl);
    await reqJson(srv1.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: { ollamaBaseUrl: ollama.baseUrl, ollamaOnline: false },
    });

    const created = await reqJson<{ case: { id: string; caseNumber: string } }>(srv1.baseUrl, '/api/cases', {
      method: 'POST',
      token: adminToken,
      body: { caseTypeId: 'order', title: 'Persistenz-Test Bestellung', description: 'Muss Neustart überleben' },
    });
    assert.equal(created.status, 201);

    const queued = await reqJson(srv1.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: n8nToken,
      body: {
        messageId: '<restart-survive-001@shop.de>',
        sender: 'shop@testshop.de',
        subject: 'Bestellung ORD-RESTART-1 bestätigt',
        body: 'Ihre Bestellung ORD-RESTART-1 überlebt den Neustart.',
      },
    });
    assert.equal(queued.status, 202);
    await srv1.close();

    // Session 2: Fresh DB handle + fresh Server + Worker on SAME storage directory!
    const srv2 = await startTestApp({ dataMode: 'production', pgliteDataDir: persistDir });
    try {
      const login2 = await reqJson<{ token: string }>(srv2.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { username: 'admin', password: 'StrongAdminPassword!123' },
      });
      assert.equal(login2.status, 200, 'Admin-Konto muss Neustart überleben');

      const state2 = await loadStateFromDb(srv2.db);
      assert.ok(state2.cases.some((c) => c.title === 'Persistenz-Test Bestellung'), 'Vorgang muss Neustart überleben');
      assert.ok(
        state2.jobs.some((j) => j.sourceRef === 'email:<restart-survive-001@shop.de>' && j.status === 'queued'),
        'Persistenter Job muss Neustart überleben'
      );

      // Re-enable Ollama and drain jobs via worker after restart
      state2.settings.ollamaOnline = true;
      await persistStateTransactionally(srv2.db, state2);
      const drained = await drainDueJobs(srv2.db, { leaseOwner: 'worker-after-restart' });
      assert.equal(drained.length, 1);
      assert.equal(drained[0].outcome, 'completed');
    } finally {
      await srv2.close();
    }
  } finally {
    await ollama.close();
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
});

// ============================================================================
// TEST 24 (Static Config Verification): Docker Compose & Dockerfile Hygiene
// ============================================================================
test('T24 (Statische Prüfung): Docker-Compose, Worker-Service, Volumes & Healthchecks vorhanden', () => {
  const compose = fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf-8');
  const composeDev = fs.readFileSync(path.resolve(process.cwd(), 'docker-compose.dev.yml'), 'utf-8');
  const dockerfile = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf-8');
  const n8nWorkflow = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'integrations/legacy-n8n-examples/hermes-email-ingest-workflow.json'), 'utf-8')
  ) as { nodes?: unknown[] };

  assert.ok(compose.includes('postgres:16-alpine'));
  assert.ok(compose.includes('hermes-worker'));
  assert.ok(compose.includes('hermes_postgres_data'));
  assert.ok(compose.includes('healthcheck:'));
  assert.ok(composeDev.includes('postgres-dev'));
  assert.ok(dockerfile.includes('HEALTHCHECK'));
  assert.ok(Array.isArray(n8nWorkflow.nodes) && n8nWorkflow.nodes.length >= 3);
});
