import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import type { HermesDatabaseHandle } from '../db/client';
import type { AuthIdentity, AuthRole } from '../engine/types';

export interface AuthenticatedRequest extends Request {
  auth?: AuthIdentity;
}

export function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')): {
  hash: string;
  salt: string;
} {
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPassword(password: string, storedHash: string, storedSalt: string): boolean {
  try {
    const derived = crypto.scryptSync(password, storedSalt, 64);
    const expected = Buffer.from(storedHash, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateOpaqueToken(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(24).toString('hex')}`;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Derives the Case Engine actor STRICTLY from the authenticated server identity.
 * NEVER trusts caller-supplied actor fields!
 */
export function deriveEngineActor(identity: AuthIdentity): 'Mensch' | 'Hermes' | 'MCP' {
  switch (identity.role) {
    case 'admin':
    case 'user':
      return 'Mensch';
    case 'hermes_agent':
      return 'Hermes';
    case 'n8n_service':
      return 'Hermes';
    case 'readonly_integration':
      return 'MCP';
  }
}

export class HermesAuthService {
  constructor(private readonly db: HermesDatabaseHandle) {}

  async getSetupStatus(): Promise<{
    needsInitialAdminSetup: boolean;
    envAdminConfigured: boolean;
    hasUsers: boolean;
  }> {
    const envAdminConfigured = Boolean(process.env.HERMES_ADMIN_PASSWORD?.trim());
    const countRes = await this.db.sql.query<{ cnt: string | number }>(
      "SELECT COUNT(*) AS cnt FROM auth_users WHERE role = 'admin' AND active = TRUE"
    );
    const adminCount = Number(countRes.rows[0]?.cnt ?? 0);
    return {
      needsInitialAdminSetup: !envAdminConfigured && adminCount === 0,
      envAdminConfigured,
      hasUsers: adminCount > 0 || envAdminConfigured,
    };
  }

  /**
   * One-time atomic first-run admin bootstrap when HERMES_ADMIN_PASSWORD is unset.
   * Locks itself immediately once an admin user exists or env admin passcode is set.
   */
  async claimInitialAdmin(input: {
    username: string;
    displayName?: string;
    password: string;
  }): Promise<{ user: { id: string; username: string; displayName: string; role: AuthRole }; token: string; expiresAt: string }> {
    const status = await this.getSetupStatus();
    if (!status.needsInitialAdminSetup) {
      throw new Error('Ersteinrichtung ist bereits abgeschlossen oder über HERMES_ADMIN_PASSWORD konfiguriert.');
    }
    const cleanUser = input.username.trim().toLowerCase();
    const { hash, salt } = hashPassword(input.password);
    const id = `usr-admin-${Date.now()}`;

    await this.db.sql.transaction(async (tx) => {
      const check = await tx.query<{ cnt: string | number }>(
        "SELECT COUNT(*) AS cnt FROM auth_users WHERE role = 'admin' AND active = TRUE"
      );
      if (Number(check.rows[0]?.cnt ?? 0) > 0) {
        throw new Error('Administrator wurde bereits eingerichtet.');
      }
      await tx.query(
        `INSERT INTO auth_users (id, username, display_name, role, password_hash, password_salt, active)
         VALUES ($1, $2, $3, 'admin', $4, $5, TRUE)`,
        [id, cleanUser, (input.displayName || cleanUser).trim(), hash, salt]
      );
    });

    const session = await this.createSessionForUser(id);
    return {
      user: { id, username: cleanUser, displayName: (input.displayName || cleanUser).trim(), role: 'admin' },
      ...session,
    };
  }

  async createUser(input: {
    username: string;
    displayName: string;
    role: AuthRole;
    password: string;
  }): Promise<{ id: string; username: string; displayName: string; role: AuthRole }> {
    const cleanUser = input.username.trim().toLowerCase();
    const { hash, salt } = hashPassword(input.password);
    const id = `usr-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    await this.db.sql.query(
      `INSERT INTO auth_users (id, username, display_name, role, password_hash, password_salt, active)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)`,
      [id, cleanUser, input.displayName.trim(), input.role, hash, salt]
    );
    return { id, username: cleanUser, displayName: input.displayName.trim(), role: input.role };
  }

  async loginWithPassword(
    username: string,
    password: string
  ): Promise<{ identity: AuthIdentity; token: string; expiresAt: string } | null> {
    const cleanUser = username.trim().toLowerCase();

    // Configured HERMES_ADMIN_PASSWORD always takes precedence for the admin account
    const envAdminPass = process.env.HERMES_ADMIN_PASSWORD?.trim();
    const envAdminUser = (process.env.HERMES_ADMIN_USERNAME || 'admin').trim().toLowerCase();
    if (envAdminPass && cleanUser === envAdminUser && timingSafeStringEqual(password, envAdminPass)) {
      const existing = await this.db.sql.query<{ id: string; display_name: string }>(
        'SELECT id, display_name FROM auth_users WHERE username = $1',
        [envAdminUser]
      );
      let userId: string;
      let displayName = 'Administrator';
      if (existing.rows.length > 0) {
        userId = existing.rows[0].id;
        displayName = existing.rows[0].display_name;
      } else {
        userId = 'usr-env-admin';
        const { hash, salt } = hashPassword(envAdminPass);
        await this.db.sql.query(
          `INSERT INTO auth_users (id, username, display_name, role, password_hash, password_salt, active)
           VALUES ($1, $2, $3, 'admin', $4, $5, TRUE)
           ON CONFLICT (username) DO NOTHING`,
          [userId, envAdminUser, displayName, hash, salt]
        );
      }
      const session = await this.createSessionForUser(userId);
      return {
        identity: {
          subject: userId,
          username: envAdminUser,
          displayName,
          role: 'admin',
          authMethod: 'session',
        },
        ...session,
      };
    }

    const res = await this.db.sql.query<{
      id: string;
      username: string;
      display_name: string;
      role: AuthRole;
      password_hash: string;
      password_salt: string;
      active: boolean;
    }>('SELECT * FROM auth_users WHERE username = $1 AND active = TRUE', [cleanUser]);

    if (res.rows.length === 0) return null;
    const row = res.rows[0];
    if (!verifyPassword(password, row.password_hash, row.password_salt)) {
      return null;
    }

    const session = await this.createSessionForUser(row.id);
    return {
      identity: {
        subject: row.id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        authMethod: 'session',
      },
      ...session,
    };
  }

  async createSessionForUser(userId: string): Promise<{ token: string; expiresAt: string }> {
    const token = generateOpaqueToken('hsess');
    const tokenHash = hashToken(token);
    const ttlHours = Number(process.env.HERMES_SESSION_TTL_HOURS ?? 24);
    const expiresAt = new Date(Date.now() + ttlHours * 3600_000).toISOString();

    await this.db.sql.query(
      `INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
      [tokenHash, userId, expiresAt]
    );
    return { token, expiresAt };
  }

  async revokeSession(rawToken: string): Promise<void> {
    await this.db.sql.query('DELETE FROM auth_sessions WHERE token_hash = $1', [hashToken(rawToken)]);
  }

  async createServiceToken(input: {
    name: string;
    role: AuthRole;
  }): Promise<{ id: string; name: string; role: AuthRole; token: string; tokenPrefix: string }> {
    const token = generateOpaqueToken(`htok_${input.role}`);
    const tokenHash = hashToken(token);
    const tokenPrefix = token.slice(0, 16);
    const id = `stok-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    await this.db.sql.query(
      `INSERT INTO service_tokens (id, name, role, token_hash, token_prefix, active)
       VALUES ($1, $2, $3, $4, $5, TRUE)`,
      [id, input.name.trim(), input.role, tokenHash, tokenPrefix]
    );
    return { id, name: input.name.trim(), role: input.role, token, tokenPrefix };
  }

  async listUsersAndTokens(): Promise<{
    users: Array<{ id: string; username: string; displayName: string; role: AuthRole; active: boolean }>;
    tokens: Array<{ id: string; name: string; role: AuthRole; tokenPrefix: string; active: boolean; lastUsedAt?: string }>;
  }> {
    const [uRes, tRes] = await Promise.all([
      this.db.sql.query<Record<string, unknown>>('SELECT id, username, display_name, role, active FROM auth_users ORDER BY created_at ASC'),
      this.db.sql.query<Record<string, unknown>>('SELECT id, name, role, token_prefix, active, last_used_at FROM service_tokens ORDER BY created_at DESC'),
    ]);
    return {
      users: uRes.rows.map((r) => ({
        id: String(r.id),
        username: String(r.username),
        displayName: String(r.display_name),
        role: String(r.role) as AuthRole,
        active: Boolean(r.active),
      })),
      tokens: tRes.rows.map((r) => ({
        id: String(r.id),
        name: String(r.name),
        role: String(r.role) as AuthRole,
        tokenPrefix: String(r.token_prefix),
        active: Boolean(r.active),
        lastUsedAt: r.last_used_at ? new Date(String(r.last_used_at)).toISOString() : undefined,
      })),
    };
  }

  async revokeServiceToken(id: string): Promise<boolean> {
    const res = await this.db.sql.query('UPDATE service_tokens SET active = FALSE WHERE id = $1', [id]);
    return res.rowCount > 0;
  }

  async verifyBearerToken(rawToken: string): Promise<AuthIdentity | null> {
    const trimmed = rawToken.trim();
    if (!trimmed) return null;

    // 1. Check statically configured environment service tokens (server-side process.env)
    const envTokens: Array<{ envKey: string; role: AuthRole; username: string; displayName: string }> = [
      { envKey: 'HERMES_ADMIN_TOKEN', role: 'admin', username: 'env-admin', displayName: 'Env Administrator' },
      { envKey: 'HERMES_AGENT_TOKEN', role: 'hermes_agent', username: 'hermes-agent', displayName: 'Hermes Agent' },
      { envKey: 'N8N_SERVICE_TOKEN', role: 'n8n_service', username: 'n8n-service', displayName: 'n8n Servicekonto' },
      {
        envKey: 'READONLY_INTEGRATION_TOKEN',
        role: 'readonly_integration',
        username: 'readonly-integration',
        displayName: 'Lesende Integration',
      },
    ];
    for (const candidate of envTokens) {
      const secret = process.env[candidate.envKey]?.trim();
      if (secret && timingSafeStringEqual(trimmed, secret)) {
        return {
          subject: `env:${candidate.envKey}`,
          username: candidate.username,
          displayName: candidate.displayName,
          role: candidate.role,
          authMethod: 'env_token',
        };
      }
    }

    const tokenHash = hashToken(trimmed);

    // 2. Check interactive user session
    const sessRes = await this.db.sql.query<{
      user_id: string;
      expires_at: string | Date;
      username: string;
      display_name: string;
      role: AuthRole;
      active: boolean;
    }>(
      `SELECT s.user_id, s.expires_at, u.username, u.display_name, u.role, u.active
       FROM auth_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.token_hash = $1`,
      [tokenHash]
    );
    if (sessRes.rows.length > 0) {
      const row = sessRes.rows[0];
      if (!row.active || new Date(row.expires_at).getTime() < Date.now()) {
        await this.db.sql.query('DELETE FROM auth_sessions WHERE token_hash = $1', [tokenHash]);
        return null;
      }
      await this.db.sql.query('UPDATE auth_sessions SET last_used_at = NOW() WHERE token_hash = $1', [tokenHash]);
      return {
        subject: row.user_id,
        username: row.username,
        displayName: row.display_name,
        role: row.role,
        authMethod: 'session',
      };
    }

    // 3. Check DB-managed service tokens
    const tokRes = await this.db.sql.query<{
      id: string;
      name: string;
      role: AuthRole;
      active: boolean;
    }>('SELECT id, name, role, active FROM service_tokens WHERE token_hash = $1', [tokenHash]);
    if (tokRes.rows.length > 0 && tokRes.rows[0].active) {
      const row = tokRes.rows[0];
      await this.db.sql.query('UPDATE service_tokens SET last_used_at = NOW() WHERE id = $1', [row.id]);
      return {
        subject: row.id,
        username: row.name,
        displayName: row.name,
        role: row.role,
        authMethod: 'service_token',
      };
    }

    return null;
  }

  requireAuth(allowedRoles?: AuthRole[]) {
    return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
      const authHeader = req.headers.authorization;
      const apiKeyHeader = req.headers['x-hermes-token'];
      let rawToken = '';
      if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        rawToken = authHeader.slice(7).trim();
      } else if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim()) {
        rawToken = apiKeyHeader.trim();
      }

      if (!rawToken) {
        res.status(401).json({
          error: 'Authentifizierung erforderlich (Authorization: Bearer <token>).',
        });
        return;
      }

      try {
        const identity = await this.verifyBearerToken(rawToken);
        if (!identity) {
          res.status(401).json({ error: 'Ungültiges oder abgelaufenes Zugangs-Token.' });
          return;
        }
        if (allowedRoles && !allowedRoles.includes(identity.role)) {
          res.status(403).json({
            error: `Zugriff verweigert: Rolle „${identity.role}“ ist für diese Aktion nicht autorisiert.`,
          });
          return;
        }
        req.auth = identity;
        next();
      } catch (err) {
        console.error('[Hermes Auth] Fehler bei Token-Prüfung:', err);
        res.status(503).json({ error: 'Authentifizierungsdienst vorübergehend nicht verfügbar.' });
      }
    };
  }
}
