import 'dotenv/config';
import { createHermesDatabase, runMigrations, verifyDatabaseConnection } from './src/db/client';
import { initializeDatabaseState } from './src/db/repository';
import { ImapIdleWatcherManager } from './src/server/mail/imapConnector';
import { listMailAccountsInternal } from './src/server/mail/mailRepository';
import { ensureBuiltInAutomations } from './src/server/scheduler';
import { startBackgroundWorkerLoop } from './src/server/worker';

async function startWorker() {
  const dataMode: 'production' | 'demo' =
    process.env.HERMES_DATA_MODE === 'demo' && process.env.NODE_ENV !== 'production' ? 'demo' : 'production';

  const db = await createHermesDatabase();
  const conn = await verifyDatabaseConnection(db);
  if (!conn.ok) {
    throw new Error(`Datenbankverbindung für Worker fehlgeschlagen: ${conn.error}`);
  }

  await runMigrations(db);
  await initializeDatabaseState(db, { dataMode });
  await ensureBuiltInAutomations(db);

  console.log(`[Hermes Worker] Eigenständig gestartet (ohne n8n) mit ${db.label} (${db.endpointDisplay}) im Modus ${dataMode}.`);

  // Start optional IMAP IDLE watchers for enabled accounts (periodic scheduler sync acts as reliable fallback)
  const idleManager = new ImapIdleWatcherManager();
  if (process.env.IMAP_IDLE_ENABLED !== 'false') {
    const accounts = await listMailAccountsInternal(db);
    for (const acc of accounts) {
      if (acc.enabled && acc.idleEnabled) {
        void idleManager.startForAccount(db, acc);
      }
    }
  }

  const loop = startBackgroundWorkerLoop(db, {
    leaseOwner: `worker-${process.pid}`,
    pollIntervalMs: Number(process.env.WORKER_POLL_INTERVAL_MS ?? 5000),
    monitorIntervalMs: Number(process.env.MONITOR_INTERVAL_MS ?? 60_000),
    schedulerIntervalMs: Number(process.env.SCHEDULER_INTERVAL_MS ?? 30_000),
  });

  // Run one initial cycle immediately after startup to recover queued/expired jobs & missed automations
  const initial = await loop.runOnce();
  console.log(
    `[Hermes Worker] Startzyklus abgeschlossen: ${initial.jobs.length} Auftrag/Aufträge, ${initial.automations.length} Automatisierung(en), ${initial.monitor.findings.length} Überwachungshinweise.`
  );

  const shutdown = async () => {
    console.log('[Hermes Worker] Beende Hintergrund-Worker, Scheduler & IMAP-IDLE sauber…');
    loop.stop();
    await idleManager.stopAll();
    await db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

startWorker().catch((err) => {
  console.error('[Hermes Worker] Kritischer Fehler:', err);
  process.exit(1);
});
