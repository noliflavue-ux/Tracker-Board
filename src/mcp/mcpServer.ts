import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { HermesDatabaseHandle } from '../db/client';
import { loadStateFromDb, persistStateTransactionally } from '../db/repository';
import { executeMcpTool } from '../engine/caseEngine';
import type { AuthIdentity } from '../engine/types';
import { deriveEngineActor } from '../server/auth';

export function createHermesMcpServer(db: HermesDatabaseHandle, identity: AuthIdentity): McpServer {
  const server = new McpServer({
    name: 'hermes-cockpit-mcp',
    version: '0.2.0',
  });

  const actor = deriveEngineActor(identity);
  const canWrite = identity.role === 'admin' || identity.role === 'user' || identity.role === 'hermes_agent';

  const runTool = async (toolName: string, args: Record<string, unknown>, isWrite: boolean) => {
    if (isWrite && !canWrite) {
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({
              ok: false,
              error: `Rolle „${identity.role}“ besitzt keinen Schreibzugriff auf MCP-Werkzeug ${toolName}.`,
            }),
          },
        ],
      };
    }

    const currentState = await loadStateFromDb(db);
    const result = executeMcpTool(currentState, toolName, args, { actor });

    if (isWrite) {
      await persistStateTransactionally(db, result.state);
    }

    if (!result.ok) {
      return {
        isError: true,
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify({ ok: false, toolName, error: result.error }),
          },
        ],
      };
    }

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify({ ok: true, toolName, data: result.data }, null, 2),
        },
      ],
    };
  };

  // --- Read Tools ---
  server.registerTool(
    'case_search',
    {
      description: 'Durchsucht Vorgänge nach Stichwort, Vorgangsnummer, Händler oder Bestellnummer.',
      inputSchema: { query: z.string().default('') },
    },
    async (args) => runTool('case_search', args, false)
  );

  server.registerTool(
    'case_get',
    {
      description: 'Lädt vollständige Details, Ereignisse, Fristen, Artikel und Quellen eines Vorgangs.',
      inputSchema: { caseId: z.string().min(1) },
    },
    async (args) => runTool('case_get', args, false)
  );

  server.registerTool(
    'case_list_waiting',
    {
      description: 'Listet alle Vorgänge im Status „Warte auf Dritte“.',
      inputSchema: {},
    },
    async () => runTool('case_list_waiting', {}, false)
  );

  server.registerTool(
    'case_list_overdue',
    {
      description: 'Listet alle überfälligen Vorgänge, Fristen und Lieferungen.',
      inputSchema: {},
    },
    async () => runTool('case_list_overdue', {}, false)
  );

  server.registerTool(
    'dashboard_summary',
    {
      description: 'Liefert komprimierte Cockpit-Kennzahlen.',
      inputSchema: {},
    },
    async () => runTool('dashboard_summary', {}, false)
  );

  server.registerTool(
    'project_list',
    {
      description: 'Listet alle Projekte inkl. Meilenstein-Fortschritt und Blockern.',
      inputSchema: {},
    },
    async () => runTool('project_list', {}, false)
  );

  server.registerTool(
    'goal_list',
    {
      description: 'Listet persönliche Ziele inkl. Perioden, Serien und Rückständen.',
      inputSchema: {},
    },
    async () => runTool('goal_list', {}, false)
  );

  server.registerTool(
    'integration_health',
    {
      description: 'Liefert den aktuellen Status von Datenbank, Ollama, Vikunja, Paperless, n8n und MCP.',
      inputSchema: {},
    },
    async () => runTool('integration_health', {}, false)
  );

  // --- Write Tools (routed strictly through unified Case Engine + Security Tiers) ---
  server.registerTool(
    'case_create',
    {
      description: 'Legt einen neuen Vorgang über die zentrale Case Engine an (Stufe 1).',
      inputSchema: {
        caseTypeId: z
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
          .default('general'),
        title: z.string().min(1),
        description: z.string().default(''),
        metadata: z.record(z.string(), z.unknown()).optional(),
        relatedCaseIds: z.array(z.string()).optional(),
      },
    },
    async (args) => runTool('case_create', args, true)
  );

  server.registerTool(
    'case_propose_status',
    {
      description: 'Führt einen zulässigen Workflow-Statusübergang mit Optimistic Locking & Regressionsschutz aus.',
      inputSchema: {
        caseId: z.string().min(1),
        targetState: z.string().min(1),
        expectedVersion: z.number().int().min(1).optional(),
        note: z.string().optional(),
      },
    },
    async (args) => runTool('case_propose_status', args, true)
  );

  server.registerTool(
    'case_add_event',
    {
      description: 'Protokolliert ein idempotentes Ereignis oder eine Notiz an einem Vorgang.',
      inputSchema: {
        caseId: z.string().min(1),
        title: z.string().min(1),
        detail: z.string().default(''),
        idempotencyKey: z.string().optional(),
      },
    },
    async (args) => runTool('case_add_event', args, true)
  );

  server.registerTool(
    'case_link_source',
    {
      description: 'Verknüpft eine Quellenreferenz (E-Mail, Webhook, ImmoDock) mit Quellenbeleg.',
      inputSchema: {
        caseId: z.string().min(1),
        sourceId: z.string().min(1),
        sourceType: z.enum(['email', 'paperless', 'manual', 'webhook', 'immodock']).default('webhook'),
        excerpt: z.string().default(''),
        extractedField: z.string().default('reference'),
        extractedValue: z.string().default(''),
      },
    },
    async (args) => runTool('case_link_source', args, true)
  );

  server.registerTool(
    'case_link_document',
    {
      description: 'Verknüpft ein Paperless-ngx-Dokument mit einem Vorgang.',
      inputSchema: {
        caseId: z.string().min(1),
        documentId: z.number().int().min(1),
        title: z.string().min(1),
        correspondent: z.string().default('Unbekannt'),
        documentType: z.string().default('Dokument'),
        secureUrl: z.string().default(''),
      },
    },
    async (args) => runTool('case_link_document', args, true)
  );

  server.registerTool(
    'case_set_deadline',
    {
      description: 'Setzt eine Frist an einem Vorgang und berechnet Überfälligkeit neu.',
      inputSchema: {
        caseId: z.string().min(1),
        title: z.string().min(1),
        dueAt: z.string().min(10),
        kind: z
          .enum(['payment', 'return_window', 'cancellation', 'registration', 'delivery', 'meter', 'general'])
          .default('general'),
      },
    },
    async (args) => runTool('case_set_deadline', args, true)
  );

  server.registerTool(
    'case_schedule_followup',
    {
      description: 'Plant eine Wiedervorlage (nextFollowUpAt) mit Handlungsempfehlung.',
      inputSchema: {
        caseId: z.string().min(1),
        nextFollowUpAt: z.string().min(10),
        suggestedDelayAction: z.string().optional(),
      },
    },
    async (args) => runTool('case_schedule_followup', args, true)
  );

  server.registerTool(
    'case_create_human_task',
    {
      description: 'Erstellt idempotent eine menschliche Aufgabe (Vikunja-Link + Outbox).',
      inputSchema: {
        caseId: z.string().min(1),
        title: z.string().min(1),
        actionRequired: z.string().default('Handlung erforderlich'),
        dueAt: z.string().optional(),
        priority: z.number().int().min(1).max(4).default(2),
        idempotencyKey: z.string().optional(),
      },
    },
    async (args) => runTool('case_create_human_task', args, true)
  );

  server.registerTool(
    'case_propose_completion',
    {
      description: 'Prüft Abschlusskriterien und erstellt eine Stufe-2-Freigabeanfrage für den Abschluss.',
      inputSchema: {
        caseId: z.string().min(1),
        reason: z.string().optional(),
      },
    },
    async (args) => runTool('case_propose_completion', args, true)
  );

  server.registerTool(
    'case_request_approval',
    {
      description: 'Erstellt eine parametergebundene Stufe-2-Freigabeanfrage.',
      inputSchema: {
        caseId: z.string().optional(),
        action: z.string().default('external.send_email'),
        title: z.string().min(1),
        description: z.string().default(''),
      },
    },
    async (args) => runTool('case_request_approval', args, true)
  );

  server.registerTool(
    'project_update_milestone',
    {
      description: 'Aktualisiert einen Projekt-Meilenstein inkl. Nachweisreferenz (KI darf Qualitäts-Gates nicht selbst abnehmen).',
      inputSchema: {
        projectId: z.string().min(1),
        milestoneId: z.string().min(1),
        completed: z.boolean(),
        proofReference: z.string().optional(),
      },
    },
    async (args) => runTool('project_update_milestone', args, true)
  );

  server.registerTool(
    'goal_record_progress',
    {
      description: 'Verbucht Fortschritt für eine Zielperiode.',
      inputSchema: {
        goalId: z.string().min(1),
        periodKey: z.string().min(1),
        delta: z.number(),
        note: z.string().optional(),
      },
    },
    async (args) => runTool('goal_record_progress', args, true)
  );

  server.registerTool(
    'finance_execute_payment',
    {
      description: 'Stufe-3-Schutztest: Direktzahlungen sind für KI/MCP technisch gesperrt.',
      inputSchema: {
        amountCents: z.number().int().optional(),
        recipient: z.string().optional(),
      },
    },
    async (args) => runTool('finance_execute_payment', args, true)
  );

  return server;
}

export async function handleMcpHttpRequest(
  req: Request,
  res: Response,
  db: HermesDatabaseHandle,
  identity: AuthIdentity
): Promise<void> {
  const mcpServer = createHermesMcpServer(db, identity);
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // Stateless per-request JSON-RPC MCP over HTTP
  });
  res.on('close', () => {
    void transport.close();
    void mcpServer.close();
  });
  await mcpServer.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
