import type { HermesDatabaseHandle } from '../db/client';
import {
  claimNextDueJob,
  deferJobForServiceOutage,
  loadStateFromDb,
  markJobCompletedWithProof,
  markJobFailedWithBackoff,
  persistStateTransactionally,
  type PersistentJobRow,
} from '../db/repository';
import { ingestEmailIntoInbox } from '../engine/caseEngine';
import type { IncomingEmailPayload } from '../engine/emailPipeline';
import type { AutomationRunRecord } from '../engine/types';
import { syncMailAccount } from './mail/imapConnector';
import { updateRawEmailProcessingStatus } from './mail/mailRepository';
import { executeOutboundEmailSend } from './mail/smtpConnector';
import { runBackgroundMonitoringSweep, type MonitoringSweepReport } from './monitor';
import { checkOllamaHealth, extractEmailWithOllama } from './providers/ollamaProvider';
import { VikunjaRestClient } from './providers/vikunjaProvider';
import { runDueScheduledAutomations, type AutomationExecutionOptions } from './scheduler';

export interface WorkerExecutionResult {
  jobId: string;
  kind: PersistentJobRow['kind'];
  outcome: 'completed' | 'requeued' | 'waiting_for_service' | 'dead_letter';
  proof?: Record<string, unknown>;
  error?: string;
}

function isTransientNetworkError(message: string): boolean {
  return /ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENOTFOUND|ETIMEDOUT|AbortError|fetch failed|nicht erreichbar|offline|503|502|504/i.test(
    message
  );
}

export async function executeClaimedJob(
  db: HermesDatabaseHandle,
  job: PersistentJobRow,
  options: {
    baseBackoffMs?: number;
    serviceOutageDeferMs?: number;
    /** When true (e.g. strict DLQ unit tests), treats service unreachable as normal failure toward maxAttempts */
    countServiceOutageAsFailure?: boolean;
    credentialsKeyOverride?: string;
  } = {}
): Promise<WorkerExecutionResult> {
  const backoff = options.baseBackoffMs ?? 5_000;
  const outageDeferMs = options.serviceOutageDeferMs ?? 60_000;

  try {
    if (job.kind === 'ollama_extract') {
      const state = await loadStateFromDb(db);
      const payload = job.payloadJson as unknown as IncomingEmailPayload & { rawEmailId?: string };
      if (!payload || !payload.messageId || !payload.sender || !payload.subject || !payload.body) {
        const res = await markJobFailedWithBackoff(
          db,
          job.id,
          'Auftragspayload unvollständig (messageId/sender/subject/body fehlt).',
          backoff
        );
        if (payload?.rawEmailId) {
          await updateRawEmailProcessingStatus(db, payload.rawEmailId, {
            processingStatus: 'failed',
            lastError: 'Auftragspayload unvollständig',
          }).catch(() => {});
        }
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
          error: 'Unvollständige Payload',
        };
      }

      // Check real Ollama availability first (LOCAL_ONLY never falls back to cloud)
      const health = await checkOllamaHealth(state.settings.ollamaBaseUrl);
      if (!health.reachable || !state.settings.ollamaOnline) {
        const errMsg = `Lokaler Ollama-Server (${state.settings.ollamaBaseUrl}) vorübergehend nicht erreichbar: ${health.error ?? 'offline'}.`;
        if (options.countServiceOutageAsFailure) {
          const res = await markJobFailedWithBackoff(db, job.id, errMsg, backoff);
          return {
            jobId: job.id,
            kind: job.kind,
            outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
            error: errMsg,
          };
        }
        // Multi-day AI outage resilience: defer WITHOUT burning permanent error attempts or dropping to DLQ!
        await deferJobForServiceOutage(db, job.id, errMsg, outageDeferMs);
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: 'waiting_for_service',
          error: errMsg,
        };
      }

      const extractionRes = await extractEmailWithOllama({
        baseUrl: state.settings.ollamaBaseUrl,
        model: state.settings.preferredStage1Model,
        stage: 'local_llm_stage1',
        email: payload,
        maxRetries: 1,
      });

      if (!extractionRes.ok) {
        if (!options.countServiceOutageAsFailure && isTransientNetworkError(extractionRes.error)) {
          await deferJobForServiceOutage(db, job.id, extractionRes.error, outageDeferMs);
          return {
            jobId: job.id,
            kind: job.kind,
            outcome: 'waiting_for_service',
            error: extractionRes.error,
          };
        }
        const res = await markJobFailedWithBackoff(db, job.id, extractionRes.error, backoff);
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
          error: extractionRes.error,
        };
      }

      // Feed REAL verified LLM extraction into the unified email pipeline & persist atomically!
      const ingested = ingestEmailIntoInbox(state, {
        ...payload,
        llmExtraction: extractionRes.extraction,
      });
      if (!ingested.ok) {
        const res = await markJobFailedWithBackoff(db, job.id, ingested.error ?? 'Pipeline-Fehler', backoff);
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
          error: ingested.error,
        };
      }

      await persistStateTransactionally(db, ingested.state, {
        processedMessageMeta: {
          messageId: payload.messageId,
          threadId: payload.threadId,
          inReplyTo: payload.inReplyTo,
          sender: payload.sender,
          subject: payload.subject,
          sourceChannel: payload.sourceChannel ?? 'worker',
          receivedAt: payload.receivedAt,
        },
      });

      if (payload.rawEmailId) {
        const createdProposal = ingested.data?.proposalId
          ? ingested.state.aiInbox.find((p) => p.id === ingested.data!.proposalId)
          : undefined;
        await updateRawEmailProcessingStatus(db, payload.rawEmailId, {
          processingStatus: ingested.data?.deduplicated ? 'duplicate' : 'processed',
          proposalId: ingested.data?.proposalId,
          linkedCaseId: createdProposal?.targetCaseId,
          lastError: null,
        }).catch(() => {});
      }

      const proof = {
        processedBy: 'hermes-worker',
        messageId: payload.messageId,
        rawEmailId: payload.rawEmailId ?? null,
        modelName: extractionRes.extraction.modelName,
        latencyMs: extractionRes.extraction.latencyMs,
        proposalId: ingested.data?.proposalId ?? null,
        deduplicated: ingested.data?.deduplicated ?? false,
      };
      await markJobCompletedWithProof(db, job.id, proof);
      return { jobId: job.id, kind: job.kind, outcome: 'completed', proof };
    }

    if (job.kind === 'vikunja_sync') {
      const state = await loadStateFromDb(db);
      const p = job.payloadJson as {
        caseId?: string;
        taskLinkId?: string;
        idempotencyKey?: string;
        title?: string;
        actionRequired?: string;
        dueAt?: string;
        priority?: number;
        projectId?: number;
      };

      const client = new VikunjaRestClient({
        baseUrl: state.settings.vikunjaBaseUrl || process.env.VIKUNJA_BASE_URL,
      });

      if (!client.isConfigured() || !state.settings.vikunjaOnline) {
        const errMsg = 'Vikunja nicht konfiguriert oder offline – Aufgabe bleibt in der Outbox.';
        const res = await markJobFailedWithBackoff(db, job.id, errMsg, backoff);
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
          error: errMsg,
        };
      }

      const targetCase = state.cases.find((c) => c.id === p.caseId);
      const link = targetCase?.taskLinks.find(
        (l) => (p.idempotencyKey && l.idempotencyKey === p.idempotencyKey) || (p.taskLinkId && l.id === p.taskLinkId)
      );
      if (!targetCase || !link) {
        const res = await markJobFailedWithBackoff(
          db,
          job.id,
          'Verknüpfter Vorgang/Vikunja-Link nicht gefunden.',
          backoff
        );
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
        };
      }

      const projectId = p.projectId ?? link.externalProjectId ?? state.settings.vikunjaDefaultProjectId ?? 1;
      const isExistingRemote =
        !link.externalTaskId.startsWith('PENDING-') && !link.externalTaskId.startsWith('VIK-MOCK-');
      const remoteTask = isExistingRemote
        ? await client.updateTask(link.externalTaskId, {
            title: link.manuallyEditedInVikunja ? undefined : link.title,
            description: link.actionRequired,
            dueAt: link.dueAt,
            priority: link.priority,
            done: link.completed,
          })
        : await client.createTask(projectId, {
            title: link.title,
            description: `${link.actionRequired}\n\nHermes-Vorgang: ${targetCase.caseNumber}`,
            dueAt: link.dueAt,
            priority: link.priority,
          });

      link.externalTaskId = String(remoteTask.id);
      link.externalProjectId = remoteTask.project_id ?? projectId;
      link.syncStatus = 'synced';
      link.lastSyncedAt = new Date().toISOString();

      await persistStateTransactionally(db, state);
      const proof = {
        processedBy: 'hermes-worker',
        vikunjaTaskId: remoteTask.id,
        vikunjaProjectId: remoteTask.project_id ?? projectId,
        caseNumber: targetCase.caseNumber,
      };
      await markJobCompletedWithProof(db, job.id, proof);
      return { jobId: job.id, kind: job.kind, outcome: 'completed', proof };
    }

    if (job.kind === 'imap_sync') {
      const p = job.payloadJson as { accountId?: string };
      if (!p.accountId) {
        const res = await markJobFailedWithBackoff(db, job.id, 'accountId fehlt für imap_sync.', backoff);
        return { jobId: job.id, kind: job.kind, outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued' };
      }
      const report = await syncMailAccount(db, p.accountId, {
        credentialsKeyOverride: options.credentialsKeyOverride,
      });
      if (!report.ok) {
        await deferJobForServiceOutage(db, job.id, report.error ?? 'IMAP nicht erreichbar', outageDeferMs);
        return { jobId: job.id, kind: job.kind, outcome: 'waiting_for_service', error: report.error };
      }
      const proof = {
        processedBy: 'hermes-worker',
        accountId: report.accountId,
        totalNewMessages: report.totalNewMessages,
        totalQueuedJobs: report.totalQueuedJobs,
      };
      await markJobCompletedWithProof(db, job.id, proof);
      return { jobId: job.id, kind: job.kind, outcome: 'completed', proof };
    }

    if (job.kind === 'smtp_send') {
      const p = job.payloadJson as { outboundId?: string };
      if (!p.outboundId) {
        const res = await markJobFailedWithBackoff(db, job.id, 'outboundId fehlt für smtp_send.', backoff);
        return { jobId: job.id, kind: job.kind, outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued' };
      }
      const outcome = await executeOutboundEmailSend(db, p.outboundId, {
        credentialsKeyOverride: options.credentialsKeyOverride,
      });
      if (!outcome.ok) {
        // NEVER retry blocked or uncertain_manual_check outbound mails automatically!
        if (outcome.record.sendStatus === 'blocked' || outcome.record.sendStatus === 'uncertain_manual_check') {
          await markJobCompletedWithProof(db, job.id, {
            processedBy: 'hermes-worker',
            outboundId: p.outboundId,
            haltedStatus: outcome.record.sendStatus,
            reason: outcome.error,
          });
          return { jobId: job.id, kind: job.kind, outcome: 'completed', error: outcome.error };
        }
        const res = await markJobFailedWithBackoff(db, job.id, outcome.error ?? 'SMTP-Fehler', backoff);
        return {
          jobId: job.id,
          kind: job.kind,
          outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
          error: outcome.error,
        };
      }
      const proof = {
        processedBy: 'hermes-worker',
        outboundId: p.outboundId,
        smtpMessageId: outcome.record.smtpMessageId ?? null,
      };
      await markJobCompletedWithProof(db, job.id, proof);
      return { jobId: job.id, kind: job.kind, outcome: 'completed', proof };
    }

    // Unsupported or unhandled job kind fails cleanly instead of faking completion
    const errMsg = `Unbekannter Auftragstyp: ${job.kind}`;
    const res = await markJobFailedWithBackoff(db, job.id, errMsg, backoff);
    return {
      jobId: job.id,
      kind: job.kind,
      outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
      error: errMsg,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Unbekannter Worker-Fehler';
    const res = await markJobFailedWithBackoff(db, job.id, errMsg, backoff);
    return {
      jobId: job.id,
      kind: job.kind,
      outcome: res.status === 'dead_letter' ? 'dead_letter' : 'requeued',
      error: errMsg,
    };
  }
}

export async function processNextDueJob(
  db: HermesDatabaseHandle,
  leaseOwner = `worker-${process.pid}`,
  options: {
    leaseDurationMs?: number;
    baseBackoffMs?: number;
    serviceOutageDeferMs?: number;
    countServiceOutageAsFailure?: boolean;
    credentialsKeyOverride?: string;
  } = {}
): Promise<WorkerExecutionResult | null> {
  const claimed = await claimNextDueJob(db, leaseOwner, options.leaseDurationMs ?? 60_000);
  if (!claimed) return null;
  return executeClaimedJob(db, claimed, {
    baseBackoffMs: options.baseBackoffMs,
    serviceOutageDeferMs: options.serviceOutageDeferMs,
    countServiceOutageAsFailure: options.countServiceOutageAsFailure,
    credentialsKeyOverride: options.credentialsKeyOverride,
  });
}

export async function drainDueJobs(
  db: HermesDatabaseHandle,
  options: {
    leaseOwner?: string;
    maxJobs?: number;
    baseBackoffMs?: number;
    serviceOutageDeferMs?: number;
    countServiceOutageAsFailure?: boolean;
    credentialsKeyOverride?: string;
  } = {}
): Promise<WorkerExecutionResult[]> {
  const results: WorkerExecutionResult[] = [];
  const limit = options.maxJobs ?? 20;
  for (let i = 0; i < limit; i++) {
    const res = await processNextDueJob(db, options.leaseOwner ?? `worker-${process.pid}`, {
      baseBackoffMs: options.baseBackoffMs,
      serviceOutageDeferMs: options.serviceOutageDeferMs,
      countServiceOutageAsFailure: options.countServiceOutageAsFailure,
      credentialsKeyOverride: options.credentialsKeyOverride,
    });
    if (!res) break;
    results.push(res);
  }
  return results;
}

export function startBackgroundWorkerLoop(
  db: HermesDatabaseHandle,
  options: {
    pollIntervalMs?: number;
    monitorIntervalMs?: number;
    schedulerIntervalMs?: number;
    leaseOwner?: string;
    automationOptions?: AutomationExecutionOptions;
  } = {}
): {
  stop: () => void;
  runOnce: () => Promise<{
    jobs: WorkerExecutionResult[];
    monitor: MonitoringSweepReport;
    automations: AutomationRunRecord[];
  }>;
} {
  const pollIntervalMs = options.pollIntervalMs ?? Number(process.env.WORKER_POLL_INTERVAL_MS ?? 10_000);
  const monitorIntervalMs = options.monitorIntervalMs ?? Number(process.env.MONITOR_INTERVAL_MS ?? 60_000);
  const schedulerIntervalMs = options.schedulerIntervalMs ?? Number(process.env.SCHEDULER_INTERVAL_MS ?? 30_000);
  const leaseOwner = options.leaseOwner ?? `hermes-worker-${process.pid}`;
  let running = false;
  let lastMonitorAt = 0;
  let lastSchedulerAt = 0;

  const tick = async () => {
    if (running) {
      return {
        jobs: [],
        monitor: { executedAt: new Date().toISOString(), changedCaseCount: 0, findings: [] },
        automations: [],
      };
    }
    running = true;
    try {
      const jobs = await drainDueJobs(db, { leaseOwner, maxJobs: 10 });

      let automations: AutomationRunRecord[] = [];
      if (Date.now() - lastSchedulerAt >= schedulerIntervalMs) {
        automations = await runDueScheduledAutomations(db, leaseOwner, options.automationOptions);
        lastSchedulerAt = Date.now();
      }

      let monitor: MonitoringSweepReport = {
        executedAt: new Date().toISOString(),
        changedCaseCount: 0,
        findings: [],
      };
      if (Date.now() - lastMonitorAt >= monitorIntervalMs) {
        monitor = await runBackgroundMonitoringSweep(db);
        lastMonitorAt = Date.now();
      }

      return { jobs, monitor, automations };
    } catch (err) {
      console.error('[Hermes Worker] Fehler im Hintergrundzyklus:', err instanceof Error ? err.message : err);
      return {
        jobs: [],
        monitor: { executedAt: new Date().toISOString(), changedCaseCount: 0, findings: [] },
        automations: [],
      };
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => {
    void tick();
  }, pollIntervalMs);
  timer.unref();

  return {
    stop: () => clearInterval(timer),
    runOnce: async () => {
      lastMonitorAt = 0;
      lastSchedulerAt = 0;
      return tick();
    },
  };
}
