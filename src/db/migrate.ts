import 'dotenv/config';
import path from 'path';
import { createHermesDatabase, runMigrations } from './client';
import { importLegacyJsonFile, initializeDatabaseState } from './repository';

async function main() {
  const args = process.argv.slice(2);
  const importArg = args.find((a) => a.startsWith('--import-json='));
  const dataMode = (process.env.HERMES_DATA_MODE === 'demo' ? 'demo' : 'production') as 'production' | 'demo';

  const db = await createHermesDatabase();
  try {
    const applied = await runMigrations(db);
    console.log(`[Hermes DB] Treiber: ${db.label} (${db.endpointDisplay})`);
    console.log(
      applied.length > 0
        ? `[Hermes DB] Angewendete Migrationen: ${applied.join(', ')}`
        : '[Hermes DB] Alle Migrationen sind bereits aktuell.'
    );

    if (importArg) {
      const jsonPath = path.resolve(process.cwd(), importArg.split('=')[1]);
      const result = await importLegacyJsonFile(db, jsonPath);
      console.log(
        `[Hermes DB] Legacy-JSON importiert: ${result.importedCases} Vorgänge, ${result.importedProjects} Projekte, ${result.importedGoals} Ziele.`
      );
    } else {
      const state = await initializeDatabaseState(db, { dataMode });
      console.log(
        `[Hermes DB] Initialisiert im Modus "${state.dataMode}" (${state.cases.length} Vorgänge).`
      );
    }
  } finally {
    await db.close();
  }
}

main().catch((err) => {
  console.error('[Hermes DB] Migrationsfehler:', err);
  process.exit(1);
});
