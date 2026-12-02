import 'dotenv/config';
import { createHermesDatabase, runMigrations, verifyDatabaseConnection } from './src/db/client';
import { initializeDatabaseState } from './src/db/repository';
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

  console.log(`[Hermes Worker] Gestartet mit ${db.label} (${db.endpointDisplay}) im Modus ${dataMode}.`);

  const loop = startBackgroundWorkerLoop(db, {
    leaseOwner: `worker-${process.pid}`,
    pollIntervalMs: Number(process.env.WORKER_POLL_INTERVAL_MS ?? 5000),
    monitorIntervalMs: Number(process.env.MONITOR_INTERVAL_MS ?? 60_000),
  });

  // Run one initial cycle immediately after startup to recover queued/expired jobs
  const initial = await loop.runOnce();
  console.log(
    `[Hermes Worker] Startzyklus abgeschlossen: ${initial.jobs.length} Auftrag/Aufträge verarbeitet, ${initial.monitor.findings.length} Überwachungshinweise.`
  );

  const shutdown = async () => {
    console.log('[Hermes Worker] Beende Hintergrund-Worker sauber…');
    loop.stop();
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
