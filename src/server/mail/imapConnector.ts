import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail } from 'mailparser';
import type { HermesDatabaseHandle } from '../../db/client';
import { enqueuePersistentJob, loadStateFromDb, persistStateTransactionally } from '../../db/repository';
import { ingestEmailIntoInbox } from '../../engine/caseEngine';
import { resolveAccountPassword } from './crypto';
import {
  getFolderCursor,
  getMailAccountInternal,
  listMailAccountsInternal,
  storeRawEmailIdempotently,
  updateMailAccountSyncStatus,
  updateRawEmailProcessingStatus,
  upsertFolderCursor,
  type InternalMailAccountRow,
} from './mailRepository';

export interface ImapConnectionTestResult {
  reachable: boolean;
  host: string;
  port: number;
  tls: boolean;
  folders: string[];
  latencyMs: number;
  error?: string;
}

export interface ImapFolderSyncReport {
  folderPath: string;
  uidValidity: number;
  uidValidityChanged: boolean;
  lastUid: number;
  fetchedCount: number;
  storedNewCount: number;
  duplicateCount: number;
  queuedJobsCount: number;
  error?: string;
}

export interface ImapAccountSyncReport {
  accountId: string;
  accountName: string;
  ok: boolean;
  folders: ImapFolderSyncReport[];
  totalNewMessages: number;
  totalQueuedJobs: number;
  error?: string;
}

function extractQuotedExcerpt(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  const quoted = lines.filter((l) => l.trim().startsWith('>') || /^Am .+ schrieb .+:/i.test(l.trim()));
  if (quoted.length === 0) return undefined;
  return quoted.slice(0, 6).join('\n').slice(0, 500);
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAddressList(field: ParsedMail['to']): string[] {
  if (!field) return [];
  const items = Array.isArray(field) ? field : [field];
  const out: string[] = [];
  for (const item of items) {
    for (const addr of item.value ?? []) {
      if (addr.address) out.push(addr.address);
    }
  }
  return out;
}

function createImapClient(config: {
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
  socketTimeoutMs?: number;
}): ImapFlow {
  return new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.tls,
    auth: {
      user: config.username,
      pass: config.password,
    },
    logger: false,
    connectionTimeout: config.socketTimeoutMs ?? 15_000,
    greetingTimeout: config.socketTimeoutMs ?? 15_000,
    socketTimeout: config.socketTimeoutMs ?? 30_000,
    // Allow explicit plain TCP for isolated localhost test servers when imapTls=false
    tls: config.tls ? { rejectUnauthorized: process.env.IMAP_ALLOW_SELF_SIGNED !== 'true' } : undefined,
  });
}

export async function testImapConnection(config: {
  host: string;
  port: number;
  tls: boolean;
  username: string;
  password: string;
}): Promise<ImapConnectionTestResult> {
  const started = Date.now();
  const client = createImapClient({ ...config, socketTimeoutMs: 10_000 });
  try {
    await client.connect();
    const list = await client.list();
    const folders = list.map((m) => m.path).sort();
    await client.logout().catch(() => client.close());
    return {
      reachable: true,
      host: config.host,
      port: config.port,
      tls: config.tls,
      folders,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    try {
      client.close();
    } catch {
      // ignore close errors
    }
    return {
      reachable: false,
      host: config.host,
      port: config.port,
      tls: config.tls,
      folders: [],
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'IMAP-Verbindung fehlgeschlagen',
    };
  }
}

/**
 * Synchronizes one mail account incrementally across all configured folders.
 *
 * Guarantees:
 * 1. Read-only mailbox access by default (no deletes, no moves, no \Seen flag mutation).
 * 2. Durable UID + UIDVALIDITY cursor per account & folder.
 * 3. UIDVALIDITY change resets lastUid cleanly without creating duplicate cases (canonical dedup).
 * 4. Every new email is persisted to `raw_emails` BEFORE any AI processing or case mutation!
 * 5. Enqueues a persistent `ollama_extract` job (or runs deterministic pre-check) so
 *    mail capture NEVER fails when the local Ollama server is offline.
 */
export async function syncMailAccount(
  db: HermesDatabaseHandle,
  accountId: string,
  options: { credentialsKeyOverride?: string; maxMessagesPerFolder?: number } = {}
): Promise<ImapAccountSyncReport> {
  const account = await getMailAccountInternal(db, accountId);
  if (!account) {
    throw new Error(`E-Mail-Konto ${accountId} nicht gefunden.`);
  }
  if (!account.enabled) {
    return {
      accountId: account.id,
      accountName: account.name,
      ok: true,
      folders: [],
      totalNewMessages: 0,
      totalQueuedJobs: 0,
      error: 'Konto ist deaktiviert.',
    };
  }

  const password = resolveAccountPassword(account, { overrideKey: options.credentialsKeyOverride });
  if (!password) {
    const errMsg = 'Keine gültigen Zugangsdaten konfiguriert (Passwort oder .env-Secret fehlt).';
    await updateMailAccountSyncStatus(db, account.id, { syncStatus: 'error', lastError: errMsg });
    return {
      accountId: account.id,
      accountName: account.name,
      ok: false,
      folders: [],
      totalNewMessages: 0,
      totalQueuedJobs: 0,
      error: errMsg,
    };
  }

  await updateMailAccountSyncStatus(db, account.id, { syncStatus: 'syncing', lastError: null });

  const client = createImapClient({
    host: account.imapHost,
    port: account.imapPort,
    tls: account.imapTls,
    username: account.username,
    password,
  });

  const folderReports: ImapFolderSyncReport[] = [];
  let totalNewMessages = 0;
  let totalQueuedJobs = 0;

  try {
    await client.connect();

    const foldersToSync = account.folders.length > 0 ? account.folders : ['INBOX'];
    const maxPerFolder = options.maxMessagesPerFolder ?? 100;

    for (const folderPath of foldersToSync) {
      let lock: Awaited<ReturnType<ImapFlow['getMailboxLock']>> | null = null;
      const report: ImapFolderSyncReport = {
        folderPath,
        uidValidity: 0,
        uidValidityChanged: false,
        lastUid: 0,
        fetchedCount: 0,
        storedNewCount: 0,
        duplicateCount: 0,
        queuedJobsCount: 0,
      };

      try {
        lock = await client.getMailboxLock(folderPath, { readOnly: account.readOnlyMode });
        const mailbox = client.mailbox;
        const currentUidValidity = Number(mailbox && typeof mailbox === 'object' ? mailbox.uidValidity ?? 0 : 0);
        const existingCursor = await getFolderCursor(db, account.id, folderPath);

        let effectiveLastUid = existingCursor?.lastUid ?? 0;
        let resetCount = existingCursor?.uidvalidityResetCount ?? 0;

        if (existingCursor && existingCursor.uidValidity > 0 && currentUidValidity > 0 && existingCursor.uidValidity !== currentUidValidity) {
          // UIDVALIDITY changed on the IMAP server -> reset lastUid to 0 and resync safely with canonical dedup!
          report.uidValidityChanged = true;
          effectiveLastUid = 0;
          resetCount += 1;
        }

        report.uidValidity = currentUidValidity;
        report.lastUid = effectiveLastUid;

        // Determine UIDs to fetch incrementally (or filtered by initialSyncSince on initial import)
        let targetUids: number[] = [];
        if (effectiveLastUid > 0) {
          const searchResult = await client.search({ uid: `${effectiveLastUid + 1}:*` }, { uid: true });
          targetUids = (Array.isArray(searchResult) ? searchResult : []).filter((u) => u > effectiveLastUid).sort((a, b) => a - b);
        } else if (account.initialSyncSince) {
          const sinceDate = new Date(account.initialSyncSince);
          const searchResult = await client.search({ since: sinceDate }, { uid: true });
          targetUids = (Array.isArray(searchResult) ? searchResult : []).sort((a, b) => a - b);
        } else {
          const searchResult = await client.search({ all: true }, { uid: true });
          targetUids = (Array.isArray(searchResult) ? searchResult : []).sort((a, b) => a - b);
        }

        if (targetUids.length > maxPerFolder) {
          targetUids = targetUids.slice(0, maxPerFolder);
        }

        let highestProcessedUid = effectiveLastUid;

        if (targetUids.length > 0) {
          const uidSeq = targetUids.join(',');
          for await (const msg of client.fetch(uidSeq, { uid: true, source: true, internalDate: true }, { uid: true })) {
            report.fetchedCount += 1;
            const rawBuffer = msg.source;
            if (!rawBuffer) continue;

            const parsed = await simpleParser(rawBuffer);
            const messageId =
              (parsed.messageId || '').trim() ||
              `imap-${account.id}-${folderPath}-${currentUidValidity}-${msg.uid}`;
            const sender = parsed.from?.text || parsed.from?.value?.[0]?.address || 'unbekannt@invalid';
            const recipients = parseAddressList(parsed.to);
            const subject = (parsed.subject || '(Kein Betreff)').trim();
            const bodyHtml = typeof parsed.html === 'string' ? parsed.html : undefined;
            const bodyText =
              (parsed.text || '').trim() ||
              (bodyHtml ? stripHtmlToPlainText(bodyHtml) : '') ||
              subject;
            const quotedExcerpt = extractQuotedExcerpt(bodyText);
            const receivedAt = (
              parsed.date ??
              (msg.internalDate instanceof Date ? msg.internalDate : new Date())
            ).toISOString();

            const rawRefs = parsed.references;
            const references = Array.isArray(rawRefs) ? rawRefs : rawRefs ? [rawRefs] : [];
            const inReplyTo = parsed.inReplyTo || undefined;
            const threadId = references[0] || inReplyTo || messageId;

            const attachments = (parsed.attachments ?? []).map((att) => ({
              filename: att.filename || 'anhang',
              contentType: att.contentType || 'application/octet-stream',
              sizeBytes: att.size ?? att.content?.length ?? 0,
            }));

            // STEP 1: Persist durably to raw_emails BEFORE any AI or Case Engine call!
            const stored = await storeRawEmailIdempotently(db, {
              messageId,
              accountId: account.id,
              folderPath,
              uid: msg.uid,
              uidValidity: currentUidValidity,
              threadId,
              inReplyTo,
              references,
              sender,
              recipients,
              subject,
              bodyText,
              bodyHtml,
              quotedExcerpt,
              attachments,
              receivedAt,
              sourceOrigin: 'imap_connector',
            });

            if (!stored.inserted) {
              report.duplicateCount += 1;
            } else {
              report.storedNewCount += 1;
              totalNewMessages += 1;

              // STEP 2: Enqueue durable processing job (independent of Ollama availability!)
              const jobId = `job-mail-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              const enq = await enqueuePersistentJob(db, {
                id: jobId,
                kind: 'ollama_extract',
                idempotencyKey: `mail-pipeline:${stored.record.canonicalMessageKey}`,
                payloadSummary: `IMAP (${account.name}): ${subject}`,
                payloadJson: {
                  rawEmailId: stored.record.id,
                  messageId: stored.record.messageId,
                  threadId: stored.record.threadId,
                  inReplyTo: stored.record.inReplyTo,
                  references: stored.record.references,
                  sender: stored.record.sender,
                  subject: stored.record.subject,
                  body: stored.record.bodyText,
                  receivedAt: stored.record.receivedAt,
                  sourceChannel: 'imap_connector',
                  accountId: account.id,
                  folderPath,
                },
                sourceRef: `email:${stored.record.messageId}`,
                maxAttempts: 5,
              });

              await updateRawEmailProcessingStatus(db, stored.record.id, {
                processingStatus: 'queued',
                jobId: enq.jobId,
              });
              if (enq.inserted) {
                report.queuedJobsCount += 1;
                totalQueuedJobs += 1;
              }
            }

            if (msg.uid > highestProcessedUid) {
              highestProcessedUid = msg.uid;
            }
          }
        }

        report.lastUid = highestProcessedUid;
        await upsertFolderCursor(db, {
          accountId: account.id,
          folderPath,
          uidValidity: currentUidValidity,
          lastUid: highestProcessedUid,
          uidvalidityResetCount: resetCount,
          lastError: null,
        });
      } catch (folderErr) {
        report.error = folderErr instanceof Error ? folderErr.message : 'Ordner-Synchronisation fehlgeschlagen';
        await upsertFolderCursor(db, {
          accountId: account.id,
          folderPath,
          uidValidity: report.uidValidity,
          lastUid: report.lastUid,
          lastError: report.error,
        }).catch(() => {});
      } finally {
        lock?.release();
      }

      folderReports.push(report);
    }

    await client.logout().catch(() => client.close());

    const hadFolderErrors = folderReports.some((f) => Boolean(f.error));
    const pendingRes = await db.sql.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM raw_emails WHERE account_id = $1 AND processing_status IN ('stored', 'queued')`,
      [account.id]
    );
    const pendingCount = Number(pendingRes.rows[0]?.cnt ?? 0);

    await updateMailAccountSyncStatus(db, account.id, {
      syncStatus: hadFolderErrors ? 'error' : 'ok',
      lastSyncAt: new Date().toISOString(),
      lastError: hadFolderErrors ? folderReports.find((f) => f.error)?.error ?? 'Ordnerfehler' : null,
      pendingMessagesCount: pendingCount,
    });

    return {
      accountId: account.id,
      accountName: account.name,
      ok: !hadFolderErrors,
      folders: folderReports,
      totalNewMessages,
      totalQueuedJobs,
      error: hadFolderErrors ? folderReports.find((f) => f.error)?.error : undefined,
    };
  } catch (err) {
    try {
      client.close();
    } catch {
      // ignore
    }
    const errMsg = err instanceof Error ? err.message : 'IMAP-Verbindungsabbruch';
    await updateMailAccountSyncStatus(db, account.id, {
      syncStatus: 'error',
      lastError: errMsg,
    });
    return {
      accountId: account.id,
      accountName: account.name,
      ok: false,
      folders: folderReports,
      totalNewMessages,
      totalQueuedJobs,
      error: errMsg,
    };
  }
}

export async function syncAllEnabledMailAccounts(
  db: HermesDatabaseHandle,
  options: { credentialsKeyOverride?: string } = {}
): Promise<ImapAccountSyncReport[]> {
  const accounts = await listMailAccountsInternal(db);
  const enabled = accounts.filter((a) => a.enabled);
  const results = await Promise.all(
    enabled.map((acc) => syncMailAccount(db, acc.id, options))
  );
  return results;
}

/**
 * Helper for unified cross-channel ingestion (used by Hermes Agent / REST API):
 * Persists into `raw_emails` first using `canonical_message_key` so that submitting
 * the same message via BOTH IMAP Connector and Hermes Agent NEVER creates duplicate cases.
 */
export async function ingestEmailWithCanonicalDedup(
  db: HermesDatabaseHandle,
  input: {
    messageId: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string[];
    sender: string;
    subject: string;
    body: string;
    receivedAt?: string;
    sourceOrigin: 'imap_connector' | 'hermes_agent' | 'rest_api';
    rawLlmJsonOverride?: string;
  }
): Promise<{
  deduplicated: boolean;
  rawEmailId: string;
  proposalId?: string;
  reason: string;
}> {
  const receivedAt = input.receivedAt || new Date().toISOString();
  const stored = await storeRawEmailIdempotently(db, {
    messageId: input.messageId,
    threadId: input.threadId,
    inReplyTo: input.inReplyTo,
    references: input.references,
    sender: input.sender,
    subject: input.subject,
    bodyText: input.body,
    receivedAt,
    sourceOrigin: input.sourceOrigin,
  });

  if (!stored.inserted) {
    return {
      deduplicated: true,
      rawEmailId: stored.record.id,
      proposalId: stored.record.proposalId,
      reason: `Nachricht bereits über ${stored.record.sourceOrigin} erfasst (${stored.record.canonicalMessageKey}) – doppelte Verarbeitung verhindert.`,
    };
  }

  const channel: 'imap' | 'api' = input.sourceOrigin === 'imap_connector' ? 'imap' : 'api';
  const state = await loadStateFromDb(db);
  const ingested = ingestEmailIntoInbox(state, {
    messageId: stored.record.messageId,
    threadId: stored.record.threadId,
    inReplyTo: stored.record.inReplyTo,
    references: stored.record.references,
    sender: stored.record.sender,
    subject: stored.record.subject,
    body: stored.record.bodyText,
    receivedAt: stored.record.receivedAt,
    sourceChannel: channel,
    rawLlmJsonOverride: input.rawLlmJsonOverride,
  });

  if (ingested.ok) {
    await persistStateTransactionally(db, ingested.state, {
      processedMessageMeta: {
        messageId: stored.record.messageId,
        threadId: stored.record.threadId,
        inReplyTo: stored.record.inReplyTo,
        sender: stored.record.sender,
        subject: stored.record.subject,
        sourceChannel: channel,
        receivedAt: stored.record.receivedAt,
      },
    });
    await updateRawEmailProcessingStatus(db, stored.record.id, {
      processingStatus: ingested.data?.queuedOffline ? 'queued' : 'processed',
      proposalId: ingested.data?.proposalId,
    });
  }

  return {
    deduplicated: Boolean(ingested.data?.deduplicated),
    rawEmailId: stored.record.id,
    proposalId: ingested.data?.proposalId,
    reason: ingested.data?.reason ?? ingested.error ?? 'Verarbeitet',
  };
}

/**
 * Optional IMAP IDLE watcher manager for long-running hermes-worker container.
 * Automatically reconnects on drop and triggers incremental sync on EXISTS events.
 */
export class ImapIdleWatcherManager {
  private readonly activeClients = new Map<string, { client: ImapFlow; stopped: boolean }>();

  async startForAccount(db: HermesDatabaseHandle, account: InternalMailAccountRow): Promise<void> {
    if (!account.enabled || !account.idleEnabled) return;
    if (this.activeClients.has(account.id)) return;

    const password = resolveAccountPassword(account);
    if (!password) return;

    const client = createImapClient({
      host: account.imapHost,
      port: account.imapPort,
      tls: account.imapTls,
      username: account.username,
      password,
    });
    const entry = { client, stopped: false };
    this.activeClients.set(account.id, entry);

    client.on('exists', () => {
      if (!entry.stopped) {
        void syncMailAccount(db, account.id);
      }
    });

    client.on('close', () => {
      this.activeClients.delete(account.id);
      if (!entry.stopped) {
        setTimeout(() => {
          void getMailAccountInternal(db, account.id).then((fresh) => {
            if (fresh && fresh.enabled && fresh.idleEnabled) {
              void this.startForAccount(db, fresh);
            }
          });
        }, 15_000).unref();
      }
    });

    try {
      await client.connect();
      await client.mailboxOpen('INBOX', { readOnly: account.readOnlyMode });
      await updateMailAccountSyncStatus(db, account.id, { syncStatus: 'connected_idle', lastError: null });
    } catch (err) {
      this.activeClients.delete(account.id);
      await updateMailAccountSyncStatus(db, account.id, {
        syncStatus: 'error',
        lastError: err instanceof Error ? err.message : 'IMAP IDLE fehlgeschlagen (Periodischer Abruf aktiv)',
      }).catch(() => {});
    }
  }

  async stopAll(): Promise<void> {
    for (const [id, entry] of this.activeClients.entries()) {
      entry.stopped = true;
      try {
        await entry.client.logout();
      } catch {
        entry.client.close();
      }
      this.activeClients.delete(id);
    }
  }
}
