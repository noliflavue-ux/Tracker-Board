import crypto from 'crypto';
import type { HermesDatabaseHandle } from '../../db/client';
import type {
  MailAccountSummary,
  MailFolderCursor,
  OutboundEmailRecord,
  RawEmailRecord,
} from '../../engine/types';
import { encryptMailSecret, resolveAccountPassword } from './crypto';

export interface InternalMailAccountRow extends MailAccountSummary {
  encryptedPassword?: string | null;
  passwordIv?: string | null;
  passwordAuthTag?: string | null;
}

export interface CreateMailAccountInput {
  id?: string;
  name: string;
  providerPreset: 'icloud' | 'standard_imap';
  emailAddress: string;
  username: string;
  imapHost: string;
  imapPort: number;
  imapTls: boolean;
  smtpEnabled?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpTls?: boolean;
  smtpFrom?: string;
  password?: string;
  secretEnvRef?: string;
  folders?: string[];
  syncIntervalMinutes?: number;
  idleEnabled?: boolean;
  initialSyncSince?: string;
  readOnlyMode?: boolean;
  enabled?: boolean;
}

export interface UpdateMailAccountInput {
  name?: string;
  providerPreset?: 'icloud' | 'standard_imap';
  emailAddress?: string;
  username?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  smtpEnabled?: boolean;
  smtpHost?: string | null;
  smtpPort?: number | null;
  smtpTls?: boolean;
  smtpFrom?: string | null;
  password?: string;
  secretEnvRef?: string | null;
  folders?: string[];
  syncIntervalMinutes?: number;
  idleEnabled?: boolean;
  initialSyncSince?: string | null;
  readOnlyMode?: boolean;
  enabled?: boolean;
}

function toIso(v: unknown): string {
  if (!v) return new Date().toISOString();
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}

function toOptIso(v: unknown): string | undefined {
  if (!v) return undefined;
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}

function parseJson<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  return v as T;
}

/**
 * Computes a deterministic, cross-account & cross-channel canonical deduplication key.
 * If RFC Message-ID is present, normalizes it (trimmed, lowercase, stripped angle brackets).
 * Otherwise hashes normalized sender + subject + minute-bucketed receivedAt + body prefix.
 */
export function computeCanonicalMessageKey(input: {
  messageId?: string;
  sender: string;
  subject: string;
  receivedAt: string;
  bodyText: string;
}): string {
  const cleanId = (input.messageId ?? '').trim().replace(/^<|>$/g, '').toLowerCase();
  if (cleanId.length >= 6 && !cleanId.startsWith('msg-fallback-')) {
    return `msgid:${cleanId}`;
  }
  const dateMinute = new Date(input.receivedAt).toISOString().slice(0, 16);
  const hash = crypto
    .createHash('sha256')
    .update(
      `${input.sender.trim().toLowerCase()}|${input.subject.trim().toLowerCase()}|${dateMinute}|${input.bodyText
        .trim()
        .slice(0, 240)}`
    )
    .digest('hex');
  return `hash:${hash}`;
}

export function stripMailAccountSecrets(row: InternalMailAccountRow): MailAccountSummary {
  const { encryptedPassword: _e, passwordIv: _i, passwordAuthTag: _t, ...safe } = row;
  return safe;
}

function mapCursorRow(r: Record<string, unknown>): MailFolderCursor {
  return {
    accountId: String(r.account_id),
    folderPath: String(r.folder_path),
    uidValidity: Number(r.uid_validity ?? 0),
    lastUid: Number(r.last_uid ?? 0),
    highestModseq: r.highest_modseq ? String(r.highest_modseq) : undefined,
    uidvalidityResetCount: Number(r.uidvalidity_reset_count ?? 0),
    lastSyncedAt: toOptIso(r.last_synced_at),
    lastError: r.last_error ? String(r.last_error) : undefined,
  };
}

function mapAccountRow(r: Record<string, unknown>, cursors: MailFolderCursor[]): InternalMailAccountRow {
  const secretEnvRef = r.secret_env_ref ? String(r.secret_env_ref) : undefined;
  const hasEnvSecret = Boolean(secretEnvRef && process.env[secretEnvRef]?.trim());
  const hasDbSecret = Boolean(r.encrypted_password && r.password_iv && r.password_auth_tag);

  return {
    id: String(r.id),
    name: String(r.name),
    providerPreset: (String(r.provider_preset) as 'icloud' | 'standard_imap') || 'standard_imap',
    emailAddress: String(r.email_address),
    username: String(r.username),
    imapHost: String(r.imap_host),
    imapPort: Number(r.imap_port),
    imapTls: Boolean(r.imap_tls),
    smtpEnabled: Boolean(r.smtp_enabled),
    smtpHost: r.smtp_host ? String(r.smtp_host) : undefined,
    smtpPort: r.smtp_port != null ? Number(r.smtp_port) : undefined,
    smtpTls: Boolean(r.smtp_tls),
    smtpFrom: r.smtp_from ? String(r.smtp_from) : undefined,
    secretEnvRef,
    passwordConfigured: hasEnvSecret || hasDbSecret,
    credentialSource: hasEnvSecret ? 'env_secret' : hasDbSecret ? 'encrypted_db' : 'missing',
    credentialKeyVersion: Number(r.credential_key_version ?? 1),
    credentialRotatedAt: toOptIso(r.credential_rotated_at),
    folders: parseJson<string[]>(r.folders_json, ['INBOX']),
    syncIntervalMinutes: Number(r.sync_interval_minutes ?? 5),
    idleEnabled: Boolean(r.idle_enabled),
    initialSyncSince: toOptIso(r.initial_sync_since),
    readOnlyMode: Boolean(r.read_only_mode),
    enabled: Boolean(r.enabled),
    syncStatus: String(r.sync_status) as MailAccountSummary['syncStatus'],
    lastSyncAt: toOptIso(r.last_sync_at),
    lastError: r.last_error ? String(r.last_error) : undefined,
    pendingMessagesCount: Number(r.pending_messages_count ?? 0),
    cursors,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
    encryptedPassword: r.encrypted_password ? String(r.encrypted_password) : null,
    passwordIv: r.password_iv ? String(r.password_iv) : null,
    passwordAuthTag: r.password_auth_tag ? String(r.password_auth_tag) : null,
  };
}

export async function listMailAccountsInternal(db: HermesDatabaseHandle): Promise<InternalMailAccountRow[]> {
  const [accRes, curRes, pendingRes] = await Promise.all([
    db.sql.query<Record<string, unknown>>('SELECT * FROM mail_accounts ORDER BY created_at ASC'),
    db.sql.query<Record<string, unknown>>('SELECT * FROM mail_folder_cursors ORDER BY folder_path ASC'),
    db.sql.query<{ account_id: string; cnt: string }>(
      `SELECT account_id, COUNT(*)::text AS cnt
       FROM raw_emails
       WHERE account_id IS NOT NULL AND processing_status IN ('stored', 'queued')
       GROUP BY account_id`
    ),
  ]);

  const cursorsByAcc = new Map<string, MailFolderCursor[]>();
  for (const cr of curRes.rows) {
    const c = mapCursorRow(cr);
    const list = cursorsByAcc.get(c.accountId) ?? [];
    list.push(c);
    cursorsByAcc.set(c.accountId, list);
  }

  const pendingByAcc = new Map<string, number>();
  for (const pr of pendingRes.rows) {
    pendingByAcc.set(String(pr.account_id), Number(pr.cnt ?? 0));
  }

  return accRes.rows.map((r) => {
    const mapped = mapAccountRow(r, cursorsByAcc.get(String(r.id)) ?? []);
    mapped.pendingMessagesCount = pendingByAcc.get(mapped.id) ?? mapped.pendingMessagesCount;
    return mapped;
  });
}

export async function listMailAccountsSafe(db: HermesDatabaseHandle): Promise<MailAccountSummary[]> {
  const rows = await listMailAccountsInternal(db);
  return rows.map(stripMailAccountSecrets);
}

export async function getMailAccountInternal(
  db: HermesDatabaseHandle,
  accountId: string
): Promise<InternalMailAccountRow | null> {
  const rows = await listMailAccountsInternal(db);
  return rows.find((r) => r.id === accountId) ?? null;
}

export async function createMailAccount(
  db: HermesDatabaseHandle,
  input: CreateMailAccountInput,
  options: { credentialsKeyOverride?: string } = {}
): Promise<MailAccountSummary> {
  const id = input.id || `macc-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const now = new Date().toISOString();

  let encryptedPassword: string | null = null;
  let passwordIv: string | null = null;
  let passwordAuthTag: string | null = null;
  let keyVersion = 1;
  let rotatedAt: string | null = null;

  if (input.password && input.password.trim().length > 0) {
    const blob = encryptMailSecret(input.password, options.credentialsKeyOverride);
    encryptedPassword = blob.ciphertext;
    passwordIv = blob.iv;
    passwordAuthTag = blob.authTag;
    keyVersion = blob.keyVersion;
    rotatedAt = now;
  }

  const folders = Array.isArray(input.folders) && input.folders.length > 0 ? input.folders : ['INBOX'];

  await db.sql.query(
    `INSERT INTO mail_accounts (
      id, name, provider_preset, email_address, username,
      imap_host, imap_port, imap_tls,
      smtp_enabled, smtp_host, smtp_port, smtp_tls, smtp_from,
      secret_env_ref, encrypted_password, password_iv, password_auth_tag, credential_key_version, credential_rotated_at,
      folders_json, sync_interval_minutes, idle_enabled, initial_sync_since, read_only_mode, enabled, sync_status, created_at, updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,
      $6,$7,$8,
      $9,$10,$11,$12,$13,
      $14,$15,$16,$17,$18,$19,
      $20::jsonb,$21,$22,$23,$24,$25,$26,$27,$27
    )`,
    [
      id,
      input.name.trim(),
      input.providerPreset,
      input.emailAddress.trim(),
      input.username.trim(),
      input.imapHost.trim(),
      input.imapPort,
      input.imapTls,
      Boolean(input.smtpEnabled),
      input.smtpHost?.trim() || null,
      input.smtpPort ?? (input.smtpEnabled ? 587 : null),
      input.smtpTls ?? true,
      input.smtpFrom?.trim() || input.emailAddress.trim(),
      input.secretEnvRef?.trim() || null,
      encryptedPassword,
      passwordIv,
      passwordAuthTag,
      keyVersion,
      rotatedAt,
      JSON.stringify(folders),
      input.syncIntervalMinutes ?? 5,
      input.idleEnabled ?? true,
      input.initialSyncSince ?? null,
      input.readOnlyMode ?? true,
      input.enabled ?? true,
      input.enabled === false ? 'disabled' : 'idle',
      now,
    ]
  );

  const created = await getMailAccountInternal(db, id);
  if (!created) throw new Error('E-Mail-Konto konnte nach Anlage nicht geladen werden.');
  return stripMailAccountSecrets(created);
}

export async function updateMailAccount(
  db: HermesDatabaseHandle,
  accountId: string,
  patch: UpdateMailAccountInput,
  options: { credentialsKeyOverride?: string } = {}
): Promise<MailAccountSummary | null> {
  const existing = await getMailAccountInternal(db, accountId);
  if (!existing) return null;

  let encryptedPassword = existing.encryptedPassword ?? null;
  let passwordIv = existing.passwordIv ?? null;
  let passwordAuthTag = existing.passwordAuthTag ?? null;
  let keyVersion = existing.credentialKeyVersion;
  let rotatedAt = existing.credentialRotatedAt ?? null;

  if (patch.password && patch.password.trim().length > 0) {
    const blob = encryptMailSecret(patch.password, options.credentialsKeyOverride);
    encryptedPassword = blob.ciphertext;
    passwordIv = blob.iv;
    passwordAuthTag = blob.authTag;
    keyVersion = blob.keyVersion;
    rotatedAt = new Date().toISOString();
  }

  const nextEnabled = patch.enabled !== undefined ? patch.enabled : existing.enabled;
  const nextStatus = !nextEnabled
    ? 'disabled'
    : existing.syncStatus === 'disabled'
      ? 'idle'
      : existing.syncStatus;

  await db.sql.query(
    `UPDATE mail_accounts SET
      name = $2,
      provider_preset = $3,
      email_address = $4,
      username = $5,
      imap_host = $6,
      imap_port = $7,
      imap_tls = $8,
      smtp_enabled = $9,
      smtp_host = $10,
      smtp_port = $11,
      smtp_tls = $12,
      smtp_from = $13,
      secret_env_ref = $14,
      encrypted_password = $15,
      password_iv = $16,
      password_auth_tag = $17,
      credential_key_version = $18,
      credential_rotated_at = $19,
      folders_json = $20::jsonb,
      sync_interval_minutes = $21,
      idle_enabled = $22,
      initial_sync_since = $23,
      read_only_mode = $24,
      enabled = $25,
      sync_status = $26,
      updated_at = NOW()
     WHERE id = $1`,
    [
      accountId,
      patch.name?.trim() ?? existing.name,
      patch.providerPreset ?? existing.providerPreset,
      patch.emailAddress?.trim() ?? existing.emailAddress,
      patch.username?.trim() ?? existing.username,
      patch.imapHost?.trim() ?? existing.imapHost,
      patch.imapPort ?? existing.imapPort,
      patch.imapTls ?? existing.imapTls,
      patch.smtpEnabled ?? existing.smtpEnabled,
      patch.smtpHost === null ? null : (patch.smtpHost?.trim() ?? existing.smtpHost ?? null),
      patch.smtpPort === null ? null : (patch.smtpPort ?? existing.smtpPort ?? null),
      patch.smtpTls ?? existing.smtpTls,
      patch.smtpFrom === null ? null : (patch.smtpFrom?.trim() ?? existing.smtpFrom ?? null),
      patch.secretEnvRef === null ? null : (patch.secretEnvRef?.trim() ?? existing.secretEnvRef ?? null),
      encryptedPassword,
      passwordIv,
      passwordAuthTag,
      keyVersion,
      rotatedAt,
      JSON.stringify(patch.folders ?? existing.folders),
      patch.syncIntervalMinutes ?? existing.syncIntervalMinutes,
      patch.idleEnabled ?? existing.idleEnabled,
      patch.initialSyncSince === null ? null : (patch.initialSyncSince ?? existing.initialSyncSince ?? null),
      patch.readOnlyMode ?? existing.readOnlyMode,
      nextEnabled,
      nextStatus,
    ]
  );

  const updated = await getMailAccountInternal(db, accountId);
  return updated ? stripMailAccountSecrets(updated) : null;
}

export async function rotateMailAccountCredentials(
  db: HermesDatabaseHandle,
  accountId: string,
  newPassword?: string,
  options: { newKeyOverride?: string; previousKeyOverride?: string } = {}
): Promise<MailAccountSummary | null> {
  const existing = await getMailAccountInternal(db, accountId);
  if (!existing) return null;

  const plaintext =
    newPassword && newPassword.trim().length > 0
      ? newPassword
      : resolveAccountPassword(existing, {
          overrideKey: options.newKeyOverride,
          previousKey: options.previousKeyOverride,
        });

  if (!plaintext) {
    throw new Error('Keine vorhandenen oder neuen Zugangsdaten für die Rotation verfügbar.');
  }

  const blob = encryptMailSecret(plaintext, options.newKeyOverride);
  const nextVersion = Math.max(existing.credentialKeyVersion + 1, blob.keyVersion);

  await db.sql.query(
    `UPDATE mail_accounts
     SET encrypted_password = $2,
         password_iv = $3,
         password_auth_tag = $4,
         credential_key_version = $5,
         credential_rotated_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [accountId, blob.ciphertext, blob.iv, blob.authTag, nextVersion]
  );

  const updated = await getMailAccountInternal(db, accountId);
  return updated ? stripMailAccountSecrets(updated) : null;
}

export async function deleteMailAccount(db: HermesDatabaseHandle, accountId: string): Promise<boolean> {
  const res = await db.sql.query('DELETE FROM mail_accounts WHERE id = $1', [accountId]);
  return res.rowCount > 0;
}

export async function updateMailAccountSyncStatus(
  db: HermesDatabaseHandle,
  accountId: string,
  patch: {
    syncStatus: MailAccountSummary['syncStatus'];
    lastSyncAt?: string;
    lastError?: string | null;
    pendingMessagesCount?: number;
  }
): Promise<void> {
  await db.sql.query(
    `UPDATE mail_accounts
     SET sync_status = $2,
         last_sync_at = COALESCE($3, last_sync_at),
         last_error = $4,
         pending_messages_count = COALESCE($5, pending_messages_count),
         updated_at = NOW()
     WHERE id = $1`,
    [
      accountId,
      patch.syncStatus,
      patch.lastSyncAt ?? null,
      patch.lastError === undefined ? null : patch.lastError,
      patch.pendingMessagesCount ?? null,
    ]
  );
}

export async function getFolderCursor(
  db: HermesDatabaseHandle,
  accountId: string,
  folderPath: string
): Promise<MailFolderCursor | null> {
  const res = await db.sql.query<Record<string, unknown>>(
    'SELECT * FROM mail_folder_cursors WHERE account_id = $1 AND folder_path = $2',
    [accountId, folderPath]
  );
  return res.rows.length > 0 ? mapCursorRow(res.rows[0]) : null;
}

export async function upsertFolderCursor(
  db: HermesDatabaseHandle,
  cursor: {
    accountId: string;
    folderPath: string;
    uidValidity: number;
    lastUid: number;
    highestModseq?: string;
    uidvalidityResetCount?: number;
    lastError?: string | null;
  }
): Promise<void> {
  await db.sql.query(
    `INSERT INTO mail_folder_cursors
      (account_id, folder_path, uid_validity, last_uid, highest_modseq, uidvalidity_reset_count, last_synced_at, last_error)
     VALUES ($1,$2,$3,$4,$5,$6,NOW(),$7)
     ON CONFLICT (account_id, folder_path) DO UPDATE SET
      uid_validity = EXCLUDED.uid_validity,
      last_uid = EXCLUDED.last_uid,
      highest_modseq = COALESCE(EXCLUDED.highest_modseq, mail_folder_cursors.highest_modseq),
      uidvalidity_reset_count = EXCLUDED.uidvalidity_reset_count,
      last_synced_at = NOW(),
      last_error = EXCLUDED.last_error`,
    [
      cursor.accountId,
      cursor.folderPath,
      cursor.uidValidity,
      cursor.lastUid,
      cursor.highestModseq ?? null,
      cursor.uidvalidityResetCount ?? 0,
      cursor.lastError ?? null,
    ]
  );
}

// ============================================================================
// Durable Pre-AI Raw Email Store (Cross-Account & Cross-Channel Idempotency)
// ============================================================================

function mapRawEmailRow(r: Record<string, unknown>): RawEmailRecord {
  return {
    id: String(r.id),
    canonicalMessageKey: String(r.canonical_message_key),
    messageId: String(r.message_id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    folderPath: r.folder_path ? String(r.folder_path) : undefined,
    uid: r.uid != null ? Number(r.uid) : undefined,
    uidValidity: r.uid_validity != null ? Number(r.uid_validity) : undefined,
    threadId: r.thread_id ? String(r.thread_id) : undefined,
    inReplyTo: r.in_reply_to ? String(r.in_reply_to) : undefined,
    references: parseJson<string[]>(r.references_json, []),
    sender: String(r.sender),
    recipients: parseJson<string[]>(r.recipients_json, []),
    subject: String(r.subject),
    bodyText: String(r.body_text ?? ''),
    bodyHtml: r.body_html ? String(r.body_html) : undefined,
    quotedExcerpt: r.quoted_excerpt ? String(r.quoted_excerpt) : undefined,
    attachments: parseJson(r.attachments_json, []),
    receivedAt: toIso(r.received_at),
    sourceOrigin: String(r.source_origin) as RawEmailRecord['sourceOrigin'],
    processingStatus: String(r.processing_status) as RawEmailRecord['processingStatus'],
    linkedCaseId: r.linked_case_id ? String(r.linked_case_id) : undefined,
    proposalId: r.proposal_id ? String(r.proposal_id) : undefined,
    jobId: r.job_id ? String(r.job_id) : undefined,
    lastError: r.last_error ? String(r.last_error) : undefined,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export async function storeRawEmailIdempotently(
  db: HermesDatabaseHandle,
  input: {
    messageId: string;
    accountId?: string;
    folderPath?: string;
    uid?: number;
    uidValidity?: number;
    threadId?: string;
    inReplyTo?: string;
    references?: string[];
    sender: string;
    recipients?: string[];
    subject: string;
    bodyText: string;
    bodyHtml?: string;
    quotedExcerpt?: string;
    attachments?: Array<{ filename: string; contentType: string; sizeBytes: number }>;
    receivedAt: string;
    sourceOrigin: 'imap_connector' | 'hermes_agent' | 'rest_api';
  }
): Promise<{ inserted: boolean; record: RawEmailRecord }> {
  const canonicalKey = computeCanonicalMessageKey({
    messageId: input.messageId,
    sender: input.sender,
    subject: input.subject,
    receivedAt: input.receivedAt,
    bodyText: input.bodyText,
  });

  const existing = await db.sql.query<Record<string, unknown>>(
    'SELECT * FROM raw_emails WHERE canonical_message_key = $1',
    [canonicalKey]
  );
  if (existing.rows.length > 0) {
    return { inserted: false, record: mapRawEmailRow(existing.rows[0]) };
  }

  const id = `raw-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const res = await db.sql.query<Record<string, unknown>>(
    `INSERT INTO raw_emails (
      id, canonical_message_key, message_id, account_id, folder_path, uid, uid_validity,
      thread_id, in_reply_to, references_json, sender, recipients_json, subject,
      body_text, body_html, quoted_excerpt, attachments_json, received_at, source_origin, processing_status
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,
      $8,$9,$10::jsonb,$11,$12::jsonb,$13,
      $14,$15,$16,$17::jsonb,$18,$19,'stored'
    )
    ON CONFLICT (canonical_message_key) DO NOTHING
    RETURNING *`,
    [
      id,
      canonicalKey,
      input.messageId,
      input.accountId ?? null,
      input.folderPath ?? null,
      input.uid ?? null,
      input.uidValidity ?? null,
      input.threadId ?? null,
      input.inReplyTo ?? null,
      JSON.stringify(input.references ?? []),
      input.sender,
      JSON.stringify(input.recipients ?? []),
      input.subject,
      input.bodyText,
      input.bodyHtml ?? null,
      input.quotedExcerpt ?? null,
      JSON.stringify(input.attachments ?? []),
      input.receivedAt,
      input.sourceOrigin,
    ]
  );

  if (res.rows.length === 0) {
    const retryExisting = await db.sql.query<Record<string, unknown>>(
      'SELECT * FROM raw_emails WHERE canonical_message_key = $1',
      [canonicalKey]
    );
    return { inserted: false, record: mapRawEmailRow(retryExisting.rows[0]) };
  }

  return { inserted: true, record: mapRawEmailRow(res.rows[0]) };
}

export async function updateRawEmailProcessingStatus(
  db: HermesDatabaseHandle,
  rawEmailId: string,
  patch: {
    processingStatus: RawEmailRecord['processingStatus'];
    linkedCaseId?: string;
    proposalId?: string;
    jobId?: string;
    lastError?: string | null;
  }
): Promise<void> {
  await db.sql.query(
    `UPDATE raw_emails
     SET processing_status = $2,
         linked_case_id = COALESCE($3, linked_case_id),
         proposal_id = COALESCE($4, proposal_id),
         job_id = COALESCE($5, job_id),
         last_error = $6,
         updated_at = NOW()
     WHERE id = $1`,
    [
      rawEmailId,
      patch.processingStatus,
      patch.linkedCaseId ?? null,
      patch.proposalId ?? null,
      patch.jobId ?? null,
      patch.lastError === undefined ? null : patch.lastError,
    ]
  );
}

export async function listRawEmails(
  db: HermesDatabaseHandle,
  options: { limit?: number; accountId?: string; status?: string } = {}
): Promise<RawEmailRecord[]> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (options.accountId) {
    params.push(options.accountId);
    conditions.push(`account_id = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`processing_status = $${params.length}`);
  }
  params.push(limit);

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await db.sql.query<Record<string, unknown>>(
    `SELECT * FROM raw_emails ${where} ORDER BY received_at DESC, created_at DESC LIMIT $${params.length}`,
    params
  );
  return res.rows.map(mapRawEmailRow);
}

// ============================================================================
// Persistent SMTP Outbound Queue
// ============================================================================

function mapOutboundRow(r: Record<string, unknown>): OutboundEmailRecord {
  return {
    id: String(r.id),
    accountId: r.account_id ? String(r.account_id) : undefined,
    caseId: r.case_id ? String(r.case_id) : undefined,
    toAddresses: parseJson<string[]>(r.to_addresses_json, []),
    ccAddresses: parseJson<string[]>(r.cc_addresses_json, []),
    subject: String(r.subject),
    bodyText: String(r.body_text),
    inReplyTo: r.in_reply_to ? String(r.in_reply_to) : undefined,
    references: parseJson<string[]>(r.references_json, []),
    draftedBy: String(r.drafted_by),
    approvalId: r.approval_id ? String(r.approval_id) : undefined,
    approvalStatus: String(r.approval_status) as OutboundEmailRecord['approvalStatus'],
    autoSendRuleId: r.auto_send_rule_id ? String(r.auto_send_rule_id) : undefined,
    parameterHash: String(r.parameter_hash),
    sendStatus: String(r.send_status) as OutboundEmailRecord['sendStatus'],
    smtpMessageId: r.smtp_message_id ? String(r.smtp_message_id) : undefined,
    attempts: Number(r.attempts ?? 0),
    lastError: r.last_error ? String(r.last_error) : undefined,
    sentAt: toOptIso(r.sent_at),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function computeOutboundParameterHash(input: {
  accountId?: string;
  toAddresses: string[];
  subject: string;
  bodyText: string;
}): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        accountId: input.accountId ?? '',
        to: input.toAddresses.map((x) => x.trim().toLowerCase()).sort(),
        subject: input.subject.trim(),
        body: input.bodyText.trim(),
      })
    )
    .digest('hex');
}

export async function createOutboundEmailDraft(
  db: HermesDatabaseHandle,
  input: {
    id?: string;
    accountId?: string;
    caseId?: string;
    toAddresses: string[];
    ccAddresses?: string[];
    subject: string;
    bodyText: string;
    inReplyTo?: string;
    references?: string[];
    draftedBy: string;
    approvalId?: string;
    approvalStatus?: OutboundEmailRecord['approvalStatus'];
    autoSendRuleId?: string;
  }
): Promise<OutboundEmailRecord> {
  const id = input.id || `outmail-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const parameterHash = computeOutboundParameterHash(input);
  const approvalStatus = input.approvalStatus ?? (input.autoSendRuleId ? 'not_requested' : 'pending');
  const sendStatus =
    approvalStatus === 'approved' || input.autoSendRuleId ? 'queued' : 'awaiting_approval';

  const res = await db.sql.query<Record<string, unknown>>(
    `INSERT INTO outbound_emails (
      id, account_id, case_id, to_addresses_json, cc_addresses_json, subject, body_text,
      in_reply_to, references_json, drafted_by, approval_id, approval_status, auto_send_rule_id,
      parameter_hash, send_status
    ) VALUES (
      $1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15
    ) RETURNING *`,
    [
      id,
      input.accountId ?? null,
      input.caseId ?? null,
      JSON.stringify(input.toAddresses),
      JSON.stringify(input.ccAddresses ?? []),
      input.subject,
      input.bodyText,
      input.inReplyTo ?? null,
      JSON.stringify(input.references ?? []),
      input.draftedBy,
      input.approvalId ?? null,
      approvalStatus,
      input.autoSendRuleId ?? null,
      parameterHash,
      sendStatus,
    ]
  );
  return mapOutboundRow(res.rows[0]);
}

export async function getOutboundEmail(
  db: HermesDatabaseHandle,
  id: string
): Promise<OutboundEmailRecord | null> {
  const res = await db.sql.query<Record<string, unknown>>('SELECT * FROM outbound_emails WHERE id = $1', [id]);
  return res.rows.length > 0 ? mapOutboundRow(res.rows[0]) : null;
}

export async function listOutboundEmails(
  db: HermesDatabaseHandle,
  limit = 50
): Promise<OutboundEmailRecord[]> {
  const res = await db.sql.query<Record<string, unknown>>(
    'SELECT * FROM outbound_emails ORDER BY created_at DESC LIMIT $1',
    [limit]
  );
  return res.rows.map(mapOutboundRow);
}

export async function syncOutboundApprovalStatus(
  db: HermesDatabaseHandle,
  approvalId: string,
  decision: 'approved' | 'rejected'
): Promise<OutboundEmailRecord | null> {
  const nextSendStatus = decision === 'approved' ? 'queued' : 'blocked';
  const res = await db.sql.query<Record<string, unknown>>(
    `UPDATE outbound_emails
     SET approval_status = $2,
         send_status = CASE WHEN send_status IN ('draft', 'awaiting_approval') THEN $3 ELSE send_status END,
         updated_at = NOW()
     WHERE approval_id = $1
     RETURNING *`,
    [approvalId, decision, nextSendStatus]
  );
  return res.rows.length > 0 ? mapOutboundRow(res.rows[0]) : null;
}

export async function updateOutboundSendState(
  db: HermesDatabaseHandle,
  id: string,
  patch: {
    sendStatus: OutboundEmailRecord['sendStatus'];
    smtpMessageId?: string;
    incrementAttempts?: boolean;
    lastError?: string | null;
    sentAt?: string;
  }
): Promise<OutboundEmailRecord | null> {
  const res = await db.sql.query<Record<string, unknown>>(
    `UPDATE outbound_emails
     SET send_status = $2,
         smtp_message_id = COALESCE($3, smtp_message_id),
         attempts = CASE WHEN $4 THEN attempts + 1 ELSE attempts END,
         last_error = $5,
         sent_at = COALESCE($6, sent_at),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      id,
      patch.sendStatus,
      patch.smtpMessageId ?? null,
      Boolean(patch.incrementAttempts),
      patch.lastError === undefined ? null : patch.lastError,
      patch.sentAt ?? null,
    ]
  );
  return res.rows.length > 0 ? mapOutboundRow(res.rows[0]) : null;
}
