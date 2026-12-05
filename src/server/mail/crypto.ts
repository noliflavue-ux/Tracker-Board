import crypto from 'crypto';

/**
 * Authenticated AES-256-GCM encryption for mail account credentials.
 *
 * SECURITY INVARIANT:
 * - The encryption master key (`HERMES_CREDENTIALS_KEY`) lives ONLY in server-side
 *   process.env (Docker secret / .env on the Tower) and is NEVER persisted in PostgreSQL
 *   alongside the encrypted credentials.
 * - In production (`NODE_ENV=production`), refusing to encrypt/decrypt if no explicit
 *   `HERMES_CREDENTIALS_KEY` (>= 16 chars) is configured.
 * - Supports key rotation via `HERMES_CREDENTIALS_KEY_PREVIOUS` and `credential_key_version`.
 */

const ALGORITHM = 'aes-256-gcm';
const KEY_SALT = 'hermes-cockpit-v03-mail-credentials-kdf';
let ephemeralDevMasterSecret: string | null = null;

export interface EncryptedSecretBlob {
  ciphertext: string; // base64
  iv: string; // base64 (12 bytes)
  authTag: string; // base64 (16 bytes)
  keyVersion: number;
}

export function isCredentialsMasterKeyConfigured(overrideKey?: string): boolean {
  const key = (overrideKey ?? process.env.HERMES_CREDENTIALS_KEY ?? '').trim();
  return key.length >= 16 && !key.includes('CHANGE_ME');
}

function getCurrentKeyVersion(): number {
  const raw = Number(process.env.HERMES_CREDENTIALS_KEY_VERSION ?? 1);
  return Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 1;
}

function deriveAesKey(rawSecret: string): Buffer {
  return crypto.scryptSync(rawSecret, KEY_SALT, 32);
}

function resolveMasterSecret(overrideKey?: string): { secret: string; version: number } {
  const envKey = (overrideKey ?? process.env.HERMES_CREDENTIALS_KEY ?? '').trim();
  if (envKey.length >= 16 && !envKey.includes('CHANGE_ME')) {
    return { secret: envKey, version: getCurrentKeyVersion() };
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'HERMES_CREDENTIALS_KEY fehlt oder ist zu kurz (mind. 16 Zeichen). Im Produktivbetrieb werden Zugangsdaten niemals ohne separaten Masterschlüssel gespeichert.'
    );
  }

  // Strictly in-memory dev fallback — never written to disk or DB
  if (!ephemeralDevMasterSecret) {
    ephemeralDevMasterSecret = crypto.randomBytes(32).toString('hex');
  }
  return { secret: ephemeralDevMasterSecret, version: getCurrentKeyVersion() };
}

export function encryptMailSecret(plaintext: string, overrideKey?: string): EncryptedSecretBlob {
  if (!plaintext) {
    throw new Error('Passwort darf nicht leer sein.');
  }
  const { secret, version } = resolveMasterSecret(overrideKey);
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    keyVersion: version,
  };
}

export function decryptMailSecret(
  blob: { ciphertext: string; iv: string; authTag: string },
  options: { overrideKey?: string; previousKey?: string } = {}
): string {
  const candidates: string[] = [];
  const primary = resolveMasterSecret(options.overrideKey).secret;
  candidates.push(primary);

  const prev = (options.previousKey ?? process.env.HERMES_CREDENTIALS_KEY_PREVIOUS ?? '').trim();
  if (prev.length >= 16) {
    candidates.push(prev);
  }

  let lastErr: unknown = null;
  for (const rawSecret of candidates) {
    try {
      const key = deriveAesKey(rawSecret);
      const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(blob.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(blob.authTag, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(blob.ciphertext, 'base64')),
        decipher.final(),
      ]);
      return decrypted.toString('utf8');
    } catch (err) {
      lastErr = err;
    }
  }

  throw new Error(
    `Entschlüsselung der Mail-Zugangsdaten fehlgeschlagen (prüfe HERMES_CREDENTIALS_KEY): ${
      lastErr instanceof Error ? lastErr.message : 'Auth-Tag ungültig'
    }`
  );
}

/**
 * Resolves a mail account's password either from a named server-side .env secret
 * (`secretEnvRef`, e.g. `MAIL_SECRET_ICLOUD`) or from its AES-256-GCM encrypted DB blob.
 * Only validates env variable names matching /^[A-Z][A-Z0-9_]{2,63}$/.
 */
export function resolveAccountPassword(
  account: {
    secretEnvRef?: string | null;
    encryptedPassword?: string | null;
    passwordIv?: string | null;
    passwordAuthTag?: string | null;
  },
  options: { overrideKey?: string; previousKey?: string } = {}
): string | null {
  if (account.secretEnvRef && /^[A-Z][A-Z0-9_]{2,63}$/.test(account.secretEnvRef)) {
    const fromEnv = process.env[account.secretEnvRef];
    if (fromEnv && fromEnv.trim().length > 0) {
      return fromEnv.trim();
    }
  }
  if (account.encryptedPassword && account.passwordIv && account.passwordAuthTag) {
    return decryptMailSecret(
      {
        ciphertext: account.encryptedPassword,
        iv: account.passwordIv,
        authTag: account.passwordAuthTag,
      },
      options
    );
  }
  return null;
}
