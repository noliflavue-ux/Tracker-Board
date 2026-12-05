import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { createHermesDatabase, runMigrations, verifyDatabaseConnection } from './src/db/client';
import { initializeDatabaseState } from './src/db/repository';
import { createHermesApp } from './src/server/createApp';
import { ensureBuiltInAutomations } from './src/server/scheduler';
import { startBackgroundWorkerLoop } from './src/server/worker';

async function startServer() {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';
  const PORT = isProd
    ? Number(process.env.HERMES_PORT ?? process.env.PORT ?? 3000)
    : Number(process.env.HERMES_PORT ?? 3000);

  // Explicit separation of demo vs. production data:
  // In production, ALWAYS default to clean empty production database.
  // In development/preview, default to 'demo' unless HERMES_DATA_MODE=production is set.
  const dataMode: 'production' | 'demo' = isProd
    ? 'production'
    : process.env.HERMES_DATA_MODE === 'production'
    ? 'production'
    : 'demo';

  const db = await createHermesDatabase({ nodeEnv });
  const conn = await verifyDatabaseConnection(db);
  if (!conn.ok) {
    throw new Error(`Datenbankverbindung fehlgeschlagen: ${conn.error}`);
  }

  const applied = await runMigrations(db);
  if (applied.length > 0) {
    console.log(`[Hermes DB] Migrationen ausgeführt: ${applied.join(', ')}`);
  }

  await initializeDatabaseState(db, { dataMode });
  await ensureBuiltInAutomations(db);
  console.log(`[Hermes DB] Bereit: ${db.label} (${db.endpointDisplay}) · Modus: ${dataMode}`);

  const { app } = createHermesApp(db, { nodeEnv, dataMode });
  const httpServer = http.createServer(app);

  // Embedded background worker & monitor (disable with EMBEDDED_WORKER=false when running dedicated worker container)
  const workerHandle =
    process.env.EMBEDDED_WORKER !== 'false'
      ? startBackgroundWorkerLoop(db, {
          leaseOwner: `embedded-${process.pid}`,
          pollIntervalMs: Number(process.env.WORKER_POLL_INTERVAL_MS ?? 10_000),
          monitorIntervalMs: Number(process.env.MONITOR_INTERVAL_MS ?? 60_000),
        })
      : null;

  // Vite middleware (dev) or static bundle (prod)
  if (!isProd) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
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
    console.log(`[Hermes Cockpit] V0.3 Standalone Server (ohne n8n) läuft auf http://0.0.0.0:${PORT} (${nodeEnv})`);
  });

  const shutdown = async () => {
    workerHandle?.stop();
    httpServer.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

startServer().catch((err) => {
  console.error('[Hermes Cockpit] Startfehler:', err);
  process.exit(1);
});
