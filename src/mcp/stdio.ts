import 'dotenv/config';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createHermesDatabase, runMigrations } from '../db/client';
import { initializeDatabaseState } from '../db/repository';
import { HermesAuthService } from '../server/auth';
import { createHermesMcpServer } from './mcpServer';

async function main() {
  const db = await createHermesDatabase();
  await runMigrations(db);
  const dataMode = (process.env.HERMES_DATA_MODE === 'demo' ? 'demo' : 'production') as 'production' | 'demo';
  await initializeDatabaseState(db, { dataMode });

  const authService = new HermesAuthService(db);
  const configuredToken = process.env.HERMES_MCP_TOKEN || process.env.HERMES_AGENT_TOKEN || '';
  const identity = configuredToken
    ? await authService.verifyBearerToken(configuredToken)
    : {
        subject: 'stdio:hermes-agent',
        username: 'hermes-agent-stdio',
        displayName: 'Hermes Agent (stdio)',
        role: 'hermes_agent' as const,
        authMethod: 'env_token' as const,
      };

  if (!identity) {
    console.error('[Hermes MCP stdio] Ungültiges HERMES_MCP_TOKEN / HERMES_AGENT_TOKEN.');
    process.exit(1);
  }

  const server = createHermesMcpServer(db, identity);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[Hermes MCP stdio] Startfehler:', err);
  process.exit(1);
});
