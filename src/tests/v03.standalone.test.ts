import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHermesDatabase, runMigrations } from '../db/client';
import { initializeDatabaseState, loadStateFromDb } from '../db/repository';
import { createHermesApp } from '../server/createApp';
import { syncMailAccount } from '../server/mail/imapConnector';
import {
  createMailAccount,
  getMailAccountInternal,
  listMailAccountsSafe,
  listRawEmails,
  rotateMailAccountCredentials,
} from '../server/mail/mailRepository';
import { executeOutboundEmailSend } from '../server/mail/smtpConnector';
import { TelegramBotClient } from '../server/providers/telegramProvider';
import {
  computeNextRunAt,
  ensureBuiltInAutomations,
  listScheduledAutomations,
  runDueScheduledAutomations,
  triggerAutomationManually,
} from '../server/scheduler';
import {
  claimNextAgentWorkOrder,
  createAgentWorkOrder,
  listAgentWorkOrders,
} from '../server/workOrders';
import { processNextDueJob } from '../server/worker';
import { InProcessImapServer, InProcessSmtpServer } from './mailTestServers';

const TEST_MASTER_KEY_V1 = crypto.randomBytes(32).toString('hex');
const TEST_MASTER_KEY_V2 = crypto.randomBytes(32).toString('hex');

async function reqJson<T = Record<string, unknown>>(
  baseUrl: string,
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown; headers?: Record<string, string> } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers ?? {}),
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: unknown = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data: data as T };
}

async function startStandaloneTestApp(options: {
  pgliteDataDir?: string;
  dataMode?: 'production' | 'demo';
  nodeEnv?: string;
  vikunjaApiTokenOverride?: string;
  telegramBotTokenOverride?: string;
  telegramChatIdOverride?: string;
  telegramApiBaseUrlOverride?: string;
  paperlessBaseUrlOverride?: string;
  paperlessApiTokenOverride?: string;
  githubApiBaseUrlOverride?: string;
  credentialsKeyOverride?: string;
} = {}) {
  const db = await createHermesDatabase({
    nodeEnv: 'development',
    pgliteDataDir: options.pgliteDataDir ?? 'memory://',
  });
  await runMigrations(db);
  await initializeDatabaseState(db, { dataMode: options.dataMode ?? 'production' });
  await ensureBuiltInAutomations(db);

  const { app, authService } = createHermesApp(db, {
    nodeEnv: options.nodeEnv ?? 'development',
    dataMode: options.dataMode ?? 'production',
    vikunjaApiTokenOverride: options.vikunjaApiTokenOverride,
    v03: {
      credentialsKeyOverride: options.credentialsKeyOverride ?? TEST_MASTER_KEY_V1,
      telegramBotTokenOverride: options.telegramBotTokenOverride,
      telegramChatIdOverride: options.telegramChatIdOverride,
      telegramApiBaseUrlOverride: options.telegramApiBaseUrlOverride,
      paperlessBaseUrlOverride: options.paperlessBaseUrlOverride,
      paperlessApiTokenOverride: options.paperlessApiTokenOverride,
      githubApiBaseUrlOverride: options.githubApiBaseUrlOverride,
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    db,
    authService,
    baseUrl,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await db.close();
    },
  };
}

async function bootstrapTokens(baseUrl: string) {
  const setup = await reqJson<{ token: string }>(baseUrl, '/api/auth/setup', {
    method: 'POST',
    body: { username: 'admin', displayName: 'Administrator', password: 'AdminStrongPassword!123' },
  });
  assert.equal(setup.status, 201);
  const adminToken = setup.data.token;

  const agentTok = await reqJson<{ token: string }>(baseUrl, '/api/auth/tokens', {
    method: 'POST',
    token: adminToken,
    body: { name: 'hermes-agent-v03', role: 'hermes_agent' },
  });
  assert.equal(agentTok.status, 201);

  return {
    adminToken,
    agentToken: agentTok.data.token,
  };
}

async function startLocalOllamaServer() {
  let online = true;
  let calls = 0;

  const server = http.createServer(async (req, res) => {
    if (!online) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Ollama offline' }));
      return;
    }
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct' }] }));
      return;
    }
    if (req.url === '/api/chat' && req.method === 'POST') {
      calls += 1;
      let raw = '';
      for await (const chunk of req) raw += chunk.toString();
      let userText = raw;
      try {
        const parsed = JSON.parse(raw) as { messages?: Array<{ role?: string; content?: string }> };
        const userMsgs = (parsed.messages ?? []).filter((m) => m.role === 'user').map((m) => m.content ?? '');
        if (userMsgs.length > 0) userText = userMsgs.join('\n');
      } catch {
        // fallback to raw
      }
      const lower = userText.toLowerCase();
      const orderMatch = userText.match(/ORD-[A-Z0-9-]+/i);
      const orderNumber = orderMatch ? orderMatch[0].toUpperCase() : 'ORD-IMAP-777';

      let targetWorkflowState = 'confirmed';
      let title = `Bestellbestätigung ${orderNumber}`;
      let trackingNumber: string | undefined;

      if (lower.includes('zugestellt')) {
        targetWorkflowState = 'delivered';
        title = `Zustellung ${orderNumber}`;
      } else if (lower.includes('versandt') || lower.includes('sendungsnummer')) {
        targetWorkflowState = 'shipped';
        title = `Versand ${orderNumber}`;
        trackingNumber = 'DHL-V03-991122';
      }

      const extraction = {
        case_type: 'order',
        merchant: 'NordShop GmbH',
        external_reference: orderNumber,
        tracking_number: trackingNumber ?? null,
        proposed_status: targetWorkflowState,
        detected_deadline: null,
        summary: `Extrahiert durch lokalen Ollama-Server (${targetWorkflowState}): ${title}`,
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          model: 'qwen2.5:7b-instruct',
          message: { role: 'assistant', content: JSON.stringify(extraction) },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    setOnline: (v: boolean) => {
      online = v;
    },
    getCalls: () => calls,
    close: async () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startLocalTelegramServer() {
  const sentMessages: Array<{ chat_id: string | number; text: string }> = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk.toString();

    if (req.url?.endsWith('/getMe')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { id: 42, username: 'hermes_cockpit_bot' } }));
      return;
    }
    if (req.url?.endsWith('/sendMessage')) {
      const body = JSON.parse(raw || '{}') as { chat_id: string | number; text: string };
      sentMessages.push(body);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 1000 + sentMessages.length } }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    sentMessages,
    close: async () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startLocalVikunjaServer() {
  let nextId = 500;
  const tasks: Array<{ id: number; project_id: number; title: string; done: boolean }> = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk.toString();
    if (req.url === '/api/v1/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '0.24.0-test' }));
      return;
    }
    if (req.url?.match(/^\/api\/v1\/projects\/\d+\/tasks$/) && req.method === 'PUT') {
      const projId = Number(req.url.split('/')[4]);
      const payload = JSON.parse(raw || '{}') as { title: string };
      const t = { id: ++nextId, project_id: projId, title: payload.title, done: false };
      tasks.push(t);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(t));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const port = (server.address() as AddressInfo).port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    tasks,
    close: async () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// ============================================================================
// T01: Startup & Betrieb vollständig ohne n8n
// ============================================================================
test('V0.3 T01: Systemstart und Betrieb vollständig ohne n8n (12 Automatisierungen, Health-Check)', async () => {
  const srv = await startStandaloneTestApp();
  try {
    const health = await reqJson<{ ok: boolean; version: string; standaloneWithoutN8n: boolean }>(
      srv.baseUrl,
      '/api/health'
    );
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.version, '0.3.0');
    assert.equal(health.data.standaloneWithoutN8n, true);

    const { adminToken } = await bootstrapTokens(srv.baseUrl);
    const autoRes = await reqJson<{ automations: Array<{ key: string }> }>(srv.baseUrl, '/api/automations', {
      token: adminToken,
    });
    assert.equal(autoRes.status, 200);
    assert.equal(autoRes.data.automations.length, 12, 'Alle 12 eingebauten Automatisierungen müssen aktiv seedbar sein');

    const stateRes = await reqJson<{ state: { integrations: Array<{ id: string }> } }>(srv.baseUrl, '/api/state', {
      token: adminToken,
    });
    assert.equal(stateRes.status, 200);
    assert.ok(!stateRes.data.state.integrations.some((i) => i.id === 'n8n'), 'n8n darf keine Pflichtintegration mehr sein');
  } finally {
    await srv.close();
  }
});

// ============================================================================
// T02, T03, T04, T05, T06: Direkter IMAP-Abruf, Multi-Postfach, Duplikatfreiheit,
// Verbindungsabbruch & Wiederaufbau, UIDVALIDITY-Änderung
// ============================================================================
test('V0.3 T02–T06: Direkter IMAP-Abruf, Multi-Postfach, 0 Duplikate, Disconnect-Recovery & UIDVALIDITY-Reset', async () => {
  const imap1 = new InProcessImapServer({ username: 'privat@icloud.test', password: 'app-pass-icloud-1' });
  const imap2 = new InProcessImapServer({ username: 'arbeit@imap.test', password: 'app-pass-imap-2' });
  await imap1.start();
  await imap2.start();
  const srv = await startStandaloneTestApp();

  try {
    imap1.addMessage('INBOX', {
      messageId: 'imap-msg-101@nordshop.de',
      from: 'bestellung@nordshop.de',
      to: 'privat@icloud.test',
      subject: 'Bestellbestätigung ORD-IMAP-101',
      body: 'Vielen Dank für Ihre Bestellung ORD-IMAP-101 über 1x Dock.',
      date: new Date('2026-06-01T10:00:00Z'),
    });
    imap1.addMessage('Bestellungen', {
      messageId: 'imap-msg-102@nordshop.de',
      from: 'bestellung@nordshop.de',
      to: 'privat@icloud.test',
      subject: 'Bestellbestätigung ORD-IMAP-102',
      body: 'Vielen Dank für Ihre Bestellung ORD-IMAP-102.',
      date: new Date('2026-06-01T11:00:00Z'),
    });
    imap2.addMessage('INBOX', {
      messageId: 'imap-msg-201@lieferant.de',
      from: 'rechnung@lieferant.de',
      to: 'arbeit@imap.test',
      subject: 'Rechnung RE-2026-201',
      body: 'Bitte begleichen Sie Rechnung RE-2026-201 über 299,00 EUR.',
      date: new Date('2026-06-01T12:00:00Z'),
    });

    const acc1 = await createMailAccount(
      srv.db,
      {
        name: 'iCloud Privat',
        providerPreset: 'icloud',
        emailAddress: 'privat@icloud.test',
        imapHost: imap1.host,
        imapPort: imap1.port,
        imapTls: false,
        username: 'privat@icloud.test',
        password: 'app-pass-icloud-1',
        folders: ['INBOX', 'Bestellungen'],
        syncIntervalMinutes: 3,
        idleEnabled: false,
        readOnlyMode: true,
        enabled: true,
      },
      { credentialsKeyOverride: TEST_MASTER_KEY_V1 }
    );

    const acc2 = await createMailAccount(
      srv.db,
      {
        name: 'Standard IMAP Konto 2',
        providerPreset: 'standard_imap',
        emailAddress: 'arbeit@imap.test',
        imapHost: imap2.host,
        imapPort: imap2.port,
        imapTls: false,
        username: 'arbeit@imap.test',
        password: 'app-pass-imap-2',
        folders: ['INBOX'],
        syncIntervalMinutes: 3,
        idleEnabled: false,
        readOnlyMode: true,
        enabled: true,
      },
      { credentialsKeyOverride: TEST_MASTER_KEY_V1 }
    );

    // T02 & T03: Parallel sync across 2 accounts & multiple folders
    const [rep1, rep2] = await Promise.all([
      syncMailAccount(srv.db, acc1.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 }),
      syncMailAccount(srv.db, acc2.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 }),
    ]);
    assert.equal(rep1.ok, true, `Konto 1 Sync fehlgeschlagen: ${JSON.stringify(rep1)}`);
    assert.equal(rep1.totalNewMessages, 2, 'Konto 1 muss INBOX + Bestellungen abrufen');
    assert.equal(rep2.ok, true, `Konto 2 Sync fehlgeschlagen: ${JSON.stringify(rep2)}`);
    assert.equal(rep2.totalNewMessages, 1, 'Konto 2 muss INBOX abrufen');

    const rawAll = await listRawEmails(srv.db, { limit: 20 });
    assert.equal(rawAll.length, 3, 'Alle 3 Raw-E-Mails müssen vor der KI dauerhaft gespeichert sein');

    // T04: Repeated sync -> 0 new, 0 duplicates
    const repRepeat = await syncMailAccount(srv.db, acc1.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(repRepeat.ok, true);
    assert.equal(repRepeat.totalNewMessages, 0);
    assert.equal((await listRawEmails(srv.db, { limit: 20 })).length, 3);

    // T05: Simulated TCP disconnect mid-fetch -> records error, then next sync recovers cleanly!
    imap1.addMessage('INBOX', {
      messageId: 'imap-msg-103@nordshop.de',
      from: 'versand@nordshop.de',
      to: 'privat@icloud.test',
      subject: 'Versandbestätigung ORD-IMAP-101',
      body: 'Ihre Bestellung ORD-IMAP-101 wurde versandt.',
      date: new Date('2026-06-02T09:00:00Z'),
    });
    imap1.failAfterFetchCount = 1;
    const failedRep = await syncMailAccount(srv.db, acc1.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(failedRep.ok, false, 'Verbindungsabbruch muss als Fehler erkannt werden');
    assert.ok(Boolean(failedRep.error || failedRep.folders.some((f) => Boolean(f.error))));

    // Reconnect & recover
    const recoveredRep = await syncMailAccount(srv.db, acc1.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(recoveredRep.ok, true, 'Folge-Sync nach Disconnect muss sich sauber erholen');
    assert.equal(recoveredRep.totalNewMessages, 1, 'Neue Nachricht 103 muss nach Recovery verlustfrei geholt werden');
    assert.equal((await listRawEmails(srv.db, { limit: 20 })).length, 4);

    // T06: UIDVALIDITY change -> cursor resets safely, re-scans folder without creating duplicates!
    imap1.bumpUidValidity('INBOX', 9999);
    imap1.addMessage('INBOX', {
      messageId: 'imap-msg-104@nordshop.de',
      from: 'zustellung@nordshop.de',
      to: 'privat@icloud.test',
      subject: 'Zustellung ORD-IMAP-101',
      body: 'Ihr Paket zu ORD-IMAP-101 wurde zugestellt.',
      date: new Date('2026-06-03T14:00:00Z'),
    });
    const uvRep = await syncMailAccount(srv.db, acc1.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(uvRep.ok, true);
    const inboxReport = uvRep.folders.find((f) => f.folderPath === 'INBOX');
    assert.equal(inboxReport?.uidValidityChanged, true, 'UIDVALIDITY-Wechsel muss erkannt werden');
    assert.equal(uvRep.totalNewMessages, 1, 'Nur die echt neue Nachricht 104 darf gespeichert werden');
    assert.ok((inboxReport?.duplicateCount ?? 0) >= 2, 'Bestehende Nachrichten nach UIDVALIDITY-Reset müssen dedupliziert werden');
    assert.equal((await listRawEmails(srv.db, { limit: 20 })).length, 5);
  } finally {
    await srv.close();
    await imap1.stop();
    await imap2.stop();
  }
});

// ============================================================================
// T07 & T19: Persistenter Neustart ohne Datenverlust + Docker-Konfigurationsprüfung
// ============================================================================
test('V0.3 T07 & T19: Vollständiger Neustart mit persistenter Datenbank ohne Datenverlust & 3-Container-Docker-Architektur', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hermes-v03-restart-'));
  const imap = new InProcessImapServer({ username: 'persist@icloud.test', password: 'persist-password' });
  await imap.start();

  try {
    // Phase 1: Boot, sync IMAP, create work order, then shut down completely
    const srv1 = await startStandaloneTestApp({ pgliteDataDir: tmpDir });
    imap.addMessage('INBOX', {
      messageId: 'persist-msg-1@shop.de',
      from: 'shop@shop.de',
      to: 'persist@icloud.test',
      subject: 'Bestellung ORD-PERSIST-1',
      body: 'Bestellung ORD-PERSIST-1 bestätigt.',
      date: new Date('2026-06-05T10:00:00Z'),
    });
    const acc = await createMailAccount(
      srv1.db,
      {
        name: 'Persistentes Postfach',
        providerPreset: 'icloud',
        emailAddress: 'persist@icloud.test',
        imapHost: imap.host,
        imapPort: imap.port,
        imapTls: false,
        username: 'persist@icloud.test',
        password: 'persist-password',
        folders: ['INBOX'],
        syncIntervalMinutes: 3,
        idleEnabled: false,
        readOnlyMode: true,
        enabled: true,
      },
      { credentialsKeyOverride: TEST_MASTER_KEY_V1 }
    );
    const rep1 = await syncMailAccount(srv1.db, acc.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(rep1.totalNewMessages, 1);

    await createAgentWorkOrder(srv1.db, {
      title: 'Neustart-Test Arbeitsauftrag',
      description: 'Muss den Neustart überleben.',
      permissionScope: 'tier1_only',
      createdBy: 'test',
    });
    await srv1.close();

    // Phase 2: Fresh boot against the SAME persistent DB directory
    const srv2 = await startStandaloneTestApp({ pgliteDataDir: tmpDir });
    try {
      const accounts = await listMailAccountsSafe(srv2.db);
      assert.equal(accounts.length, 1);
      assert.ok(accounts[0].cursors.length >= 1, 'Ordner-Cursor muss den Neustart überleben');

      const raws = await listRawEmails(srv2.db);
      assert.equal(raws.length, 1);
      assert.equal(raws[0].messageId.replace(/[<>]/g, ''), 'persist-msg-1@shop.de');

      // Re-sync after restart -> cursor survived restart -> 0 duplicates!
      const rep2 = await syncMailAccount(srv2.db, acc.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
      assert.equal(rep2.totalNewMessages, 0);

      const orders = await listAgentWorkOrders(srv2.db);
      assert.equal(orders.length, 1);
      assert.equal(orders[0].title, 'Neustart-Test Arbeitsauftrag');

      const { automations } = await listScheduledAutomations(srv2.db);
      assert.equal(automations.length, 12);
    } finally {
      await srv2.close();
    }

    // Verify Docker Compose declares minimal 3-container standalone stack without n8n
    const composeContent = await fs.readFile(path.resolve(process.cwd(), 'docker-compose.yml'), 'utf8');
    assert.ok(composeContent.includes('hermes-postgres:'), 'docker-compose.yml muss hermes-postgres enthalten');
    assert.ok(composeContent.includes('hermes-cockpit:'), 'docker-compose.yml muss hermes-cockpit enthalten');
    assert.ok(composeContent.includes('hermes-worker:'), 'docker-compose.yml muss hermes-worker enthalten');
    assert.ok(!composeContent.includes('n8nio/n8n'), 'docker-compose.yml darf kein verpflichtendes n8n-Image enthalten');
  } finally {
    await imap.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

// ============================================================================
// T08, T09, T10 & T20: Offline-KI (auch mehrtägig ohne DLQ), automatische
// Verarbeitung nach KI-Rückkehr & Bestelllebenszyklus Bestellt -> Versendet -> Zugestellt
// ============================================================================
test('V0.3 T08, T09, T10 & T20: Offline-KI, mehrtägiger KI-Ausfall ohne Dead-Letter, automatische Verarbeitung & Bestelllebenszyklus', async () => {
  const imap = new InProcessImapServer({ username: 'orders@icloud.test', password: 'orders-password' });
  await imap.start();
  const ollama = await startLocalOllamaServer();
  ollama.setOnline(false); // Start OFFLINE!

  const srv = await startStandaloneTestApp();
  try {
    const { adminToken } = await bootstrapTokens(srv.baseUrl);
    await reqJson(srv.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: {
        ollamaBaseUrl: ollama.baseUrl,
        ollamaOnline: true,
        aiOperatingMode: 'LOCAL_ONLY',
        shadowModeEnabled: false,
        autoApplyLowRiskUpdates: true,
      },
    });

    const acc = await createMailAccount(
      srv.db,
      {
        name: 'Bestell-Postfach',
        providerPreset: 'icloud',
        emailAddress: 'orders@icloud.test',
        imapHost: imap.host,
        imapPort: imap.port,
        imapTls: false,
        username: 'orders@icloud.test',
        password: 'orders-password',
        folders: ['INBOX'],
        syncIntervalMinutes: 1,
        idleEnabled: false,
        readOnlyMode: true,
        enabled: true,
      },
      { credentialsKeyOverride: TEST_MASTER_KEY_V1 }
    );

    // T08: New email arrives while Ollama is OFFLINE
    imap.addMessage('INBOX', {
      messageId: 'order-step1@nordshop.de',
      from: 'shop@nordshop.de',
      to: 'orders@icloud.test',
      subject: 'Bestellbestätigung ORD-CYCLE-900',
      body: 'Ihre Bestellung ORD-CYCLE-900 wurde bestätigt.',
      date: new Date('2026-06-10T08:00:00Z'),
    });
    const sync1 = await syncMailAccount(srv.db, acc.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(sync1.totalNewMessages, 1);
    assert.equal(sync1.totalQueuedJobs, 1);

    // T20: Multi-day Ollama outage simulation (12 consecutive worker ticks while offline) -> NEVER dead_letter!
    for (let tick = 0; tick < 12; tick++) {
      await srv.db.sql.query(`UPDATE jobs SET next_run_at = '2020-01-01T00:00:00.000Z'`);
      const res = await processNextDueJob(srv.db, 'worker-outage-test');
      assert.ok(res, `Tick ${tick + 1} muss Job beanspruchen`);
      assert.equal(res.outcome, 'waiting_for_service', `Tick ${tick + 1} muss auf waiting_for_service verschieben statt DLQ`);
    }

    const stateDuringOutage = await loadStateFromDb(srv.db);
    const waitingJob = stateDuringOutage.jobs[0];
    assert.equal(waitingJob.status, 'waiting_for_service');
    assert.equal(waitingJob.attempts, 0, 'Transiente Dienstausfälle dürfen permanente max_attempts nicht verbrauchen');
    assert.ok((waitingJob.deferredCount ?? 0) >= 12, 'deferredCount muss alle 12 Ausfall-Ticks sauber protokollieren');

    // T09: Ollama comes back ONLINE -> worker processes queued job automatically!
    ollama.setOnline(true);
    await srv.db.sql.query(`UPDATE jobs SET next_run_at = '2020-01-01T00:00:00.000Z'`);
    const recovered = await processNextDueJob(srv.db, 'worker-recovery');
    assert.ok(recovered);
    assert.equal(recovered.outcome, 'completed');
    assert.ok(ollama.getCalls() >= 1);

    // Accept initial order creation proposal (new cases go through AI Inbox, updates auto-apply when shadowMode=false)
    let st = await loadStateFromDb(srv.db);
    assert.equal(st.aiInbox.length, 1);
    const acceptNewOrder = await reqJson(srv.baseUrl, `/api/ai-inbox/${st.aiInbox[0].id}/decide`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'accepted' },
    });
    assert.equal(acceptNewOrder.status, 200);

    st = await loadStateFromDb(srv.db);
    const createdOrder = st.cases.find((c) => c.metadata.orderNumber === 'ORD-CYCLE-900');
    assert.ok(createdOrder, 'Vorgang ORD-CYCLE-900 muss angelegt sein');
    assert.equal(createdOrder.workflowState, 'confirmed');

    // T10: Complete order lifecycle via IMAP -> Shipped -> Delivered (fully without n8n!)
    imap.addMessage('INBOX', {
      messageId: 'order-step2@nordshop.de',
      from: 'versand@nordshop.de',
      to: 'orders@icloud.test',
      subject: 'Versandbestätigung ORD-CYCLE-900',
      body: 'Ihre Bestellung ORD-CYCLE-900 wurde versandt. Sendungsnummer DHL-V03-991122.',
      date: new Date('2026-06-11T10:00:00Z'),
    });
    await syncMailAccount(srv.db, acc.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    await srv.db.sql.query(`UPDATE jobs SET next_run_at = '2020-01-01T00:00:00.000Z' WHERE status IN ('queued','waiting_for_service')`);
    const shipJob = await processNextDueJob(srv.db, 'worker-lifecycle');
    assert.ok(shipJob);
    assert.equal(shipJob.outcome, 'completed');

    st = await loadStateFromDb(srv.db);
    assert.equal(
      st.cases.find((c) => c.id === createdOrder.id)?.workflowState,
      'shipped',
      'Bestellung muss nach Versandmail automatisch auf shipped stehen'
    );

    imap.addMessage('INBOX', {
      messageId: 'order-step3@nordshop.de',
      from: 'zustellung@nordshop.de',
      to: 'orders@icloud.test',
      subject: 'Zugestellt ORD-CYCLE-900',
      body: 'Ihr Paket zu Bestellung ORD-CYCLE-900 wurde erfolgreich zugestellt.',
      date: new Date('2026-06-12T15:00:00Z'),
    });
    await syncMailAccount(srv.db, acc.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    await srv.db.sql.query(`UPDATE jobs SET next_run_at = '2020-01-01T00:00:00.000Z' WHERE status IN ('queued','waiting_for_service')`);
    const delivJob = await processNextDueJob(srv.db, 'worker-lifecycle');
    assert.ok(delivJob);
    assert.equal(delivJob.outcome, 'completed');

    st = await loadStateFromDb(srv.db);
    assert.equal(
      st.cases.find((c) => c.id === createdOrder.id)?.workflowState,
      'delivered',
      'Bestellung muss nach Zustellmail automatisch auf delivered stehen'
    );
  } finally {
    await srv.close();
    await ollama.close();
    await imap.stop();
  }
});

// ============================================================================
// T11, T12, T13, T14, T15: Vikunja direkt, Fälliges Nachfassen ohne Browser,
// Hermes-Arbeitsauftrag (Lease Lock), Telegram-Benachrichtigung & 19:00-Briefing
// ============================================================================
test('V0.3 T11–T15: Direkter Vikunja-Sync, Hintergrund-Nachfassen, Hermes-Arbeitsaufträge & Telegram 19:00-Briefing ohne n8n', async () => {
  const vik = await startLocalVikunjaServer();
  const tg = await startLocalTelegramServer();
  const srv = await startStandaloneTestApp({
    vikunjaApiTokenOverride: 'vik-test-token',
    telegramBotTokenOverride: 'tg-test-bot-token',
    telegramChatIdOverride: '987654321',
    telegramApiBaseUrlOverride: tg.baseUrl,
  });

  try {
    const { adminToken, agentToken } = await bootstrapTokens(srv.baseUrl);
    await reqJson(srv.baseUrl, '/api/settings', {
      method: 'PATCH',
      token: adminToken,
      body: {
        vikunjaBaseUrl: vik.baseUrl,
        vikunjaOnline: true,
        vikunjaDefaultProjectId: 7,
        telegramChatId: '987654321',
      },
    });

    // T11: Direct Vikunja task creation without n8n + idempotency
    const createdCase = await reqJson<{ case: { id: string } }>(srv.baseUrl, '/api/cases', {
      method: 'POST',
      token: adminToken,
      body: {
        caseTypeId: 'invoice',
        title: 'Handwerkerrechnung prüfen',
        description: 'Rechnung über 420 EUR prüfen.',
        urgency: 'Hoch',
        deadlines: [
          {
            title: 'Zahlungsfrist',
            dueAt: '2025-01-15T12:00:00.000Z',
            kind: 'payment',
            completed: false,
            confirmedByHuman: true,
          },
        ],
      },
    });
    assert.equal(createdCase.status, 201);
    const caseId = createdCase.data.case.id;

    const vikSync1 = await reqJson<{ mode: string }>(srv.baseUrl, `/api/cases/${caseId}/vikunja-sync`, {
      method: 'POST',
      token: adminToken,
      body: {
        title: 'Rechnung prüfen & überweisen',
        actionRequired: 'Betrag gegen Angebot prüfen',
        idempotencyKey: 'v03-vik-idem-1',
      },
    });
    assert.equal(vikSync1.status, 201);
    assert.equal(vikSync1.data.mode, 'live_rest');
    assert.equal(vik.tasks.length, 1);

    const vikSync2 = await reqJson<{ deduplicated: boolean }>(srv.baseUrl, `/api/cases/${caseId}/vikunja-sync`, {
      method: 'POST',
      token: adminToken,
      body: {
        title: 'Rechnung prüfen & überweisen',
        idempotencyKey: 'v03-vik-idem-1',
      },
    });
    assert.equal(vikSync2.status, 200);
    assert.equal(vikSync2.data.deduplicated, true);
    assert.equal(vik.tasks.length, 1);

    // T12: Due followup executed purely by built-in PostgreSQL scheduler (no open browser!)
    const followupRun = await triggerAutomationManually(srv.db, 'followups_due', 'scheduler-test');
    assert.equal(followupRun.status, 'success');
    const ordersAfterFollowup = await listAgentWorkOrders(srv.db);
    assert.ok(
      ordersAfterFollowup.some((o) => o.caseId === caseId),
      'Scheduler muss bei überfälliger Frist ohne Browser einen autonomen Arbeitsauftrag anlegen'
    );

    // T13: Hermes Agent Work Order creation, atomic claim with lease lock (no double-claim), and completion
    const manualWo = await reqJson<{ workOrder: { id: string } }>(srv.baseUrl, '/api/agent-work-orders', {
      method: 'POST',
      token: adminToken,
      body: {
        caseId,
        title: 'Angebotsabgleich durchführen',
        description: 'Prüfe Rechnung gegen ursprüngliches Angebot.',
        permissionScope: 'tier1_only',
        priority: 'Hoch',
      },
    });
    assert.equal(manualWo.status, 201);

    const [claimA, claimB] = await Promise.all([
      claimNextAgentWorkOrder(srv.db, 'hermes-agent-1', { specificWorkOrderId: manualWo.data.workOrder.id }),
      claimNextAgentWorkOrder(srv.db, 'hermes-agent-2', { specificWorkOrderId: manualWo.data.workOrder.id }),
    ]);
    const claimedCount = [claimA, claimB].filter(Boolean).length;
    assert.equal(claimedCount, 1, 'Atomarer Lease-Lock muss Doppel-Beanspruchung verhindern');
    const winner = (claimA ?? claimB)!;

    const completedWo = await reqJson<{ workOrder: { status: string; result: Record<string, unknown> } }>(
      srv.baseUrl,
      `/api/agent-work-orders/${winner.id}/complete`,
      {
        method: 'POST',
        token: agentToken,
        body: {
          status: 'completed',
          result: { summary: 'Rechnung entspricht Angebot bis auf 12 EUR Materialzuschlag.', differenceCents: 1200 },
          leaseOwner: winner.leaseOwner,
        },
      }
    );
    assert.equal(completedWo.status, 200);
    assert.equal(completedWo.data.workOrder.status, 'completed');

    // T14: Direct Telegram Notification without n8n
    const notifyRes = await reqJson<{ ok: boolean; messageId: number }>(
      srv.baseUrl,
      '/api/integrations/telegram/notify',
      {
        method: 'POST',
        token: adminToken,
        body: { text: 'Testbenachrichtigung direkt aus Hermes Cockpit V0.3' },
      }
    );
    assert.equal(notifyRes.status, 200);
    assert.equal(notifyRes.data.ok, true);
    assert.equal(tg.sentMessages.length, 1);

    // T15: 19:00 Europe/Berlin Evening Briefing directly via built-in Scheduler (no n8n)
    const next1900 = computeNextRunAt(
      { scheduleKind: 'daily_berlin', timeOfDayBerlin: '19:00', timezone: 'Europe/Berlin' },
      new Date('2026-06-15T10:00:00Z') // Summer CEST (UTC+2) -> 19:00 Berlin = 17:00 UTC!
    );
    assert.equal(next1900.toISOString(), '2026-06-15T17:00:00.000Z', '19:00 Europe/Berlin im Sommer (MESZ) muss exakt 17:00 UTC sein');

    const tgClient = new TelegramBotClient({
      botToken: 'tg-test-bot-token',
      chatId: '987654321',
      apiBaseUrl: tg.baseUrl,
    });
    const briefingRun = await triggerAutomationManually(srv.db, 'telegram_evening_briefing', 'scheduler-1900', {
      telegramClient: tgClient,
    });
    assert.equal(briefingRun.status, 'success');
    assert.equal(tg.sentMessages.length, 2);
    assert.ok(tg.sentMessages[1].text.includes('Hermes Cockpit – Abendbriefing'));
  } finally {
    await srv.close();
    await vik.close();
    await tg.close();
  }
});

// ============================================================================
// T16 & T17: SMTP-Versand mit gültiger Freigabe vs. Blockierter Versand ohne Freigabe
// ============================================================================
test('V0.3 T16 & T17: Freigegebener SMTP-Versand über realen TCP-SMTP-Server & strikte Blockade ohne Freigabe', async () => {
  const smtp = new InProcessSmtpServer({ username: 'sender@icloud.test', password: 'smtp-app-password' });
  await smtp.start();
  const srv = await startStandaloneTestApp();

  try {
    const { adminToken, agentToken } = await bootstrapTokens(srv.baseUrl);
    const acc = await createMailAccount(
      srv.db,
      {
        name: 'SMTP Versandkonto',
        providerPreset: 'icloud',
        emailAddress: 'sender@icloud.test',
        imapHost: '127.0.0.1',
        imapPort: 1993,
        imapTls: false,
        smtpHost: smtp.host,
        smtpPort: smtp.port,
        smtpTls: false,
        smtpEnabled: true,
        username: 'sender@icloud.test',
        password: 'smtp-app-password',
        folders: ['INBOX'],
        syncIntervalMinutes: 3,
        idleEnabled: false,
        readOnlyMode: true,
        enabled: true,
      },
      { credentialsKeyOverride: TEST_MASTER_KEY_V1 }
    );

    // Draft outbound email as Hermes Agent -> creates pending Stufe-2 Approval!
    const drafted = await reqJson<{ outbound: { id: string; approvalStatus: string }; approvalId: string }>(
      srv.baseUrl,
      '/api/mail/outbound/draft',
      {
        method: 'POST',
        token: agentToken,
        body: {
          accountId: acc.id,
          toAddresses: ['support@haendler.de'],
          subject: 'Nachfrage zur Rückerstattung RET-2026-09',
          bodyText: 'Sehr geehrte Damen und Herren, bitte prüfen Sie den Status unserer Rückerstattung.',
        },
      }
    );
    assert.equal(drafted.status, 201);
    assert.equal(drafted.data.outbound.approvalStatus, 'pending');
    assert.ok(drafted.data.approvalId);

    // T17: Attempt to send BEFORE human approval -> MUST BE BLOCKED (403) and 0 emails sent!
    const blockedSend = await reqJson<{ ok: boolean; record: { sendStatus: string } }>(
      srv.baseUrl,
      `/api/mail/outbound/${drafted.data.outbound.id}/send`,
      { method: 'POST', token: agentToken }
    );
    assert.equal(blockedSend.status, 403);
    assert.equal(blockedSend.data.ok, false);
    assert.equal(blockedSend.data.record.sendStatus, 'blocked');
    assert.equal(smtp.receivedMessages.length, 0, 'Ohne menschliche Freigabe darf niemals eine E-Mail per SMTP rausgehen');

    // Agent CANNOT approve its own approval (403)!
    const selfApprove = await reqJson(srv.baseUrl, `/api/approvals/${drafted.data.approvalId}/decide`, {
      method: 'POST',
      token: agentToken,
      body: { decision: 'approved' },
    });
    assert.equal(selfApprove.status, 403);

    // Human Admin approves Stufe-2 Approval!
    const humanApprove = await reqJson(srv.baseUrl, `/api/approvals/${drafted.data.approvalId}/decide`, {
      method: 'POST',
      token: adminToken,
      body: { decision: 'approved', note: 'Text geprüft und freigegeben.' },
    });
    assert.equal(humanApprove.status, 200);

    // T16: Send AFTER valid human approval -> real SMTP delivery succeeds!
    const approvedSend = await reqJson<{ ok: boolean; record: { sendStatus: string; smtpMessageId: string } }>(
      srv.baseUrl,
      `/api/mail/outbound/${drafted.data.outbound.id}/send`,
      { method: 'POST', token: adminToken }
    );
    assert.equal(approvedSend.status, 200);
    assert.equal(approvedSend.data.ok, true);
    assert.equal(approvedSend.data.record.sendStatus, 'sent');
    assert.equal(smtp.receivedMessages.length, 1);
    assert.deepEqual(smtp.receivedMessages[0].rcptTo, ['support@haendler.de']);
    assert.ok(smtp.receivedMessages[0].rawData.includes('Sehr geehrte Damen und Herren'));

    // Re-sending an already sent outbound email is idempotent (0 duplicate SMTP sends!)
    const resend = await executeOutboundEmailSend(srv.db, drafted.data.outbound.id, {
      credentialsKeyOverride: TEST_MASTER_KEY_V1,
    });
    assert.equal(resend.ok, true);
    assert.equal(smtp.receivedMessages.length, 1);
  } finally {
    await srv.close();
    await smtp.stop();
  }
});

// ============================================================================
// T18: Keine Duplikate zwischen Hermes Agent / REST-Ingest und IMAP-Connector
// ============================================================================
test('V0.3 T18: Kanonische Deduplizierung zwischen Hermes Agent und IMAP-Connector (0 Duplikate)', async () => {
  const imap = new InProcessImapServer({ username: 'dedup@icloud.test', password: 'dedup-password' });
  await imap.start();
  const srv = await startStandaloneTestApp();

  try {
    const { agentToken } = await bootstrapTokens(srv.baseUrl);
    const sharedMessageId = 'shared-cross-channel-555@nordshop.de';

    // 1. Hermes Agent hands off the email first via REST /api/ingest/email
    const agentIngest = await reqJson<{ result: { deduplicated: boolean } }>(srv.baseUrl, '/api/ingest/email', {
      method: 'POST',
      token: agentToken,
      body: {
        messageId: `<${sharedMessageId}>`,
        sender: 'shop@nordshop.de',
        subject: 'Bestellbestätigung ORD-CROSS-555',
        body: 'Ihre Bestellung ORD-CROSS-555 wurde aufgenommen.',
        receivedAt: '2026-06-20T10:00:00.000Z',
        sourceChannel: 'api',
      },
    });
    assert.equal(agentIngest.status, 202);
    assert.equal(agentIngest.data.result.deduplicated, false);

    // 2. Later, the IMAP Connector fetches the EXACT same email from iCloud Mail!
    imap.addMessage('INBOX', {
      messageId: sharedMessageId,
      from: 'shop@nordshop.de',
      to: 'dedup@icloud.test',
      subject: 'Bestellbestätigung ORD-CROSS-555',
      body: 'Ihre Bestellung ORD-CROSS-555 wurde aufgenommen.',
      date: new Date('2026-06-20T10:00:00.000Z'),
    });
    const acc = await createMailAccount(
      srv.db,
      {
        name: 'Dedup Postfach',
        providerPreset: 'icloud',
        emailAddress: 'dedup@icloud.test',
        imapHost: imap.host,
        imapPort: imap.port,
        imapTls: false,
        username: 'dedup@icloud.test',
        password: 'dedup-password',
        folders: ['INBOX'],
        syncIntervalMinutes: 3,
        idleEnabled: false,
        readOnlyMode: true,
        enabled: true,
      },
      { credentialsKeyOverride: TEST_MASTER_KEY_V1 }
    );
    const imapSync = await syncMailAccount(srv.db, acc.id, { credentialsKeyOverride: TEST_MASTER_KEY_V1 });
    assert.equal(imapSync.ok, true);
    assert.equal(imapSync.totalNewMessages, 0, 'IMAP-Connector darf bereits von Hermes übergebene Mail nicht doppelt anlegen');
    assert.equal(imapSync.folders[0]?.duplicateCount, 1);

    const raws = await listRawEmails(srv.db);
    assert.equal(raws.length, 1, 'Kanonische raw_emails-Tabelle darf exakt 1 Eintrag enthalten');
  } finally {
    await srv.close();
    await imap.stop();
  }
});

// ============================================================================
// T21: Verschlüsselte E-Mail-Zugangsdaten (AES-256-GCM) & Rotation-Nachweis
// ============================================================================
test('V0.3 T21: AES-256-GCM-Verschlüsselung mit separatem Master-Key, keine Klartext-Leaks & Schlüsselrotation', async () => {
  const srv = await startStandaloneTestApp({ credentialsKeyOverride: TEST_MASTER_KEY_V1 });
  try {
    const { adminToken } = await bootstrapTokens(srv.baseUrl);
    const secretPlain = 'icloud-super-secret-app-pw-9876';

    const createRes = await reqJson<{ account: Record<string, unknown> }>(srv.baseUrl, '/api/mail-accounts', {
      method: 'POST',
      token: adminToken,
      body: {
        name: 'Krypto-Test Postfach',
        providerPreset: 'icloud',
        emailAddress: 'crypto@icloud.test',
        imapHost: 'imap.mail.me.com',
        imapPort: 993,
        imapTls: true,
        username: 'crypto@icloud.test',
        password: secretPlain,
        folders: ['INBOX'],
        syncIntervalMinutes: 5,
        idleEnabled: true,
        readOnlyMode: true,
        enabled: true,
      },
    });
    assert.equal(createRes.status, 201);
    const accId = String(createRes.data.account.id);

    // 1. API response MUST NEVER contain the plaintext password or ciphertext!
    const serializedApi = JSON.stringify(createRes.data);
    assert.ok(!serializedApi.includes(secretPlain), 'API darf Klartext-Passwort niemals zurückgeben');
    assert.equal(createRes.data.account.passwordConfigured, true);
    assert.equal(createRes.data.account.credentialKeyVersion, 1);

    // 2. Raw database row MUST store encrypted AES-256-GCM blob, NEVER plaintext!
    const rawDb = await srv.db.sql.query<{ encrypted_password: string }>(
      `SELECT encrypted_password FROM mail_accounts WHERE id = $1`,
      [accId]
    );
    const cipherV1 = rawDb.rows[0].encrypted_password;
    assert.ok(cipherV1.length > 16, 'Ciphertext muss verschlüsselt gespeichert sein');
    assert.ok(!cipherV1.includes(secretPlain), 'Datenbank darf Klartext-Passwort niemals enthalten');

    // 3. Rotate master key from V1 -> V2 without losing password readability!
    const rotated = await rotateMailAccountCredentials(srv.db, accId, undefined, {
      newKeyOverride: TEST_MASTER_KEY_V2,
      previousKeyOverride: TEST_MASTER_KEY_V1,
    });
    assert.ok(rotated);
    assert.equal(rotated.credentialKeyVersion, 2);

    const internalAfter = await getMailAccountInternal(srv.db, accId);
    assert.notEqual(internalAfter?.encryptedPassword, cipherV1);
  } finally {
    await srv.close();
  }
});

// ============================================================================
// T22: Parallele Scheduler-Instanzen (Keine Doppelausführung via atomarem Lock)
// ============================================================================
test('V0.3 T22: Parallele Scheduler-Instanzen verhindern Doppelausführung atomar', async () => {
  const srv = await startStandaloneTestApp();
  try {
    await srv.db.sql.query(`UPDATE scheduled_automations SET next_run_at = '2099-01-01T00:00:00.000Z'`);
    await srv.db.sql.query(
      `UPDATE scheduled_automations SET next_run_at = '2020-01-01T00:00:00.000Z', lease_owner = NULL, lease_expires_at = NULL WHERE key = 'backup_monitor'`
    );

    const [runsWorker1, runsWorker2] = await Promise.all([
      runDueScheduledAutomations(srv.db, 'scheduler-node-A', { maxPerTick: 5 }),
      runDueScheduledAutomations(srv.db, 'scheduler-node-B', { maxPerTick: 5 }),
    ]);

    const totalExecuted = runsWorker1.length + runsWorker2.length;
    assert.equal(
      totalExecuted,
      1,
      `Exakt 1 Scheduler-Instanz darf backup_monitor ausführen (Worker A: ${runsWorker1.length}, Worker B: ${runsWorker2.length})`
    );

    const runRows = await srv.db.sql.query<{ cnt: string | number }>(
      `SELECT COUNT(*) AS cnt FROM automation_runs WHERE automation_key = 'backup_monitor'`
    );
    assert.equal(Number(runRows.rows[0]?.cnt ?? 0), 1, 'automation_runs darf genau 1 Lauf enthalten');
  } finally {
    await srv.close();
  }
});
