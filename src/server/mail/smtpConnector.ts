import nodemailer from 'nodemailer';
import type { HermesDatabaseHandle } from '../../db/client';
import { loadStateFromDb, persistStateTransactionally } from '../../db/repository';
import type { OutboundEmailRecord } from '../../engine/types';
import { resolveAccountPassword } from './crypto';
import {
  computeOutboundParameterHash,
  createOutboundEmailDraft,
  getMailAccountInternal,
  getOutboundEmail,
  updateOutboundSendState,
} from './mailRepository';

export interface SmtpConnectionTestResult {
  reachable: boolean;
  host: string;
  port: number;
  tls: boolean;
  latencyMs: number;
  error?: string;
}

export interface SmtpSendOutcome {
  ok: boolean;
  record: OutboundEmailRecord;
  error?: string;
}

function createTransport(config: {
  host: string;
  port: number;
  tls: boolean;
  username?: string;
  password?: string;
}) {
  const isImplicitTls = config.tls && config.port === 465;
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: isImplicitTls,
    ignoreTLS: !config.tls,
    auth:
      config.username && config.password
        ? {
            user: config.username,
            pass: config.password,
          }
        : undefined,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
    tls: config.tls ? { rejectUnauthorized: process.env.SMTP_ALLOW_SELF_SIGNED !== 'true' } : undefined,
  });
}

export async function testSmtpConnection(config: {
  host: string;
  port: number;
  tls: boolean;
  username?: string;
  password?: string;
}): Promise<SmtpConnectionTestResult> {
  const started = Date.now();
  const transporter = createTransport(config);
  try {
    await transporter.verify();
    transporter.close();
    return {
      reachable: true,
      host: config.host,
      port: config.port,
      tls: config.tls,
      latencyMs: Date.now() - started,
    };
  } catch (err) {
    transporter.close();
    return {
      reachable: false,
      host: config.host,
      port: config.port,
      tls: config.tls,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : 'SMTP-Verbindung fehlgeschlagen',
    };
  }
}

/**
 * Creates a persistent outbound email draft AND a parameter-bound Tier-2 ApprovalRequest.
 * Sending is strictly blocked until a human approves the matching parameter hash
 * (unless an explicit narrow autoSendRuleId is authorized).
 */
export async function draftOutboundEmailWithApproval(
  db: HermesDatabaseHandle,
  input: {
    accountId: string;
    caseId?: string;
    toAddresses: string[];
    ccAddresses?: string[];
    subject: string;
    bodyText: string;
    inReplyTo?: string;
    references?: string[];
    draftedBy: string;
    autoSendRuleId?: string;
  }
): Promise<{ outbound: OutboundEmailRecord; approvalId?: string }> {
  const state = await loadStateFromDb(db);
  const linkedCase = input.caseId ? state.cases.find((c) => c.id === input.caseId) : undefined;
  const paramHash = computeOutboundParameterHash({
    accountId: input.accountId,
    toAddresses: input.toAddresses,
    subject: input.subject,
    bodyText: input.bodyText,
  });

  let approvalId: string | undefined;
  if (!input.autoSendRuleId) {
    const now = new Date();
    const expires = new Date(now.getTime() + 48 * 3600_000);
    approvalId = `apr-smtp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    state.approvals.unshift({
      id: approvalId,
      caseId: linkedCase?.id,
      caseNumber: linkedCase?.caseNumber,
      actionType: 'external.send_email',
      tier: 2,
      title: `E-Mail-Versand freigeben: ${input.subject}`,
      description: `Empfänger: ${input.toAddresses.join(', ')}\nEntwurf von: ${input.draftedBy}\n\n${input.bodyText.slice(0, 320)}`,
      parameters: {
        accountId: input.accountId,
        to: input.toAddresses.join(', '),
        subject: input.subject,
        parameterHash: paramHash,
      },
      parameterHash: paramHash,
      requestedBy: input.draftedBy === 'System' ? 'System' : 'Hermes',
      assignedTo: 'Mensch',
      status: 'pending',
      expiresAt: expires.toISOString(),
      createdAt: now.toISOString(),
    });
    await persistStateTransactionally(db, state);
  }

  const outbound = await createOutboundEmailDraft(db, {
    ...input,
    approvalId,
    approvalStatus: input.autoSendRuleId ? 'not_requested' : 'pending',
  });

  return { outbound, approvalId };
}

/**
 * Sends a queued outbound email via SMTP strictly after verifying valid human approval
 * (and parameter hash integrity) or an explicitly authorized narrow rule.
 *
 * SAFETY INVARIANTS:
 * - Refuses to send if approval is missing, pending, rejected, expired, or hash mismatches.
 * - Refuses to blindly re-send if status is already `sent` or `uncertain_manual_check`.
 * - If socket/protocol fails after transfer starts (ambiguous delivery), marks `uncertain_manual_check`
 *   so the system NEVER double-sends an email blindly!
 */
export async function executeOutboundEmailSend(
  db: HermesDatabaseHandle,
  outboundId: string,
  options: { credentialsKeyOverride?: string } = {}
): Promise<SmtpSendOutcome> {
  const existing = await getOutboundEmail(db, outboundId);
  if (!existing) {
    throw new Error(`Versandauftrag ${outboundId} nicht gefunden.`);
  }

  if (existing.sendStatus === 'sent') {
    return { ok: true, record: existing };
  }

  if (existing.sendStatus === 'uncertain_manual_check') {
    return {
      ok: false,
      record: existing,
      error:
        'Versandstatus unklar (uncertain_manual_check) – automatischer Neuversand aus Sicherheitsgründen blockiert. Bitte Postausgang prüfen.',
    };
  }

  // Verify strict human approval gate unless explicit narrow autoSendRuleId is set
  if (!existing.autoSendRuleId) {
    const state = await loadStateFromDb(db);
    const approval = existing.approvalId
      ? state.approvals.find((a) => a.id === existing.approvalId)
      : undefined;

    const currentHash = computeOutboundParameterHash({
      accountId: existing.accountId,
      toAddresses: existing.toAddresses,
      subject: existing.subject,
      bodyText: existing.bodyText,
    });

    const approvalValid =
      Boolean(approval) &&
      approval!.status === 'approved' &&
      approval!.parameterHash === currentHash &&
      existing.approvalStatus === 'approved';

    if (!approvalValid) {
      const blocked =
        (await updateOutboundSendState(db, existing.id, {
          sendStatus: 'blocked',
          lastError: 'Versand blockiert: Gültige menschliche Stufe-2-Freigabe (mit passendem Parameter-Hash) fehlt.',
        })) ?? existing;
      return {
        ok: false,
        record: blocked,
        error: blocked.lastError,
      };
    }
  }

  if (!existing.accountId) {
    const failed =
      (await updateOutboundSendState(db, existing.id, {
        sendStatus: 'failed',
        incrementAttempts: true,
        lastError: 'Kein SMTP-Absenderkonto zugewiesen.',
      })) ?? existing;
    return { ok: false, record: failed, error: failed.lastError };
  }

  const account = await getMailAccountInternal(db, existing.accountId);
  if (!account || !account.smtpEnabled || !account.smtpHost) {
    const failed =
      (await updateOutboundSendState(db, existing.id, {
        sendStatus: 'failed',
        incrementAttempts: true,
        lastError: 'Zugewiesenes Mail-Konto hat keinen aktivierten SMTP-Server.',
      })) ?? existing;
    return { ok: false, record: failed, error: failed.lastError };
  }

  const password = resolveAccountPassword(account, { overrideKey: options.credentialsKeyOverride });

  await updateOutboundSendState(db, existing.id, {
    sendStatus: 'sending',
    incrementAttempts: true,
    lastError: null,
  });

  const transporter = createTransport({
    host: account.smtpHost,
    port: account.smtpPort ?? 587,
    tls: account.smtpTls,
    username: account.username,
    password: password ?? undefined,
  });

  try {
    const info = await transporter.sendMail({
      from: account.smtpFrom || account.emailAddress,
      to: existing.toAddresses.join(', '),
      cc: existing.ccAddresses.length > 0 ? existing.ccAddresses.join(', ') : undefined,
      subject: existing.subject,
      text: existing.bodyText,
      inReplyTo: existing.inReplyTo,
      references: existing.references.length > 0 ? existing.references : undefined,
    });
    transporter.close();

    const sentRecord =
      (await updateOutboundSendState(db, existing.id, {
        sendStatus: 'sent',
        smtpMessageId: info.messageId,
        sentAt: new Date().toISOString(),
        lastError: null,
      })) ?? existing;

    return { ok: true, record: sentRecord };
  } catch (err) {
    transporter.close();
    const errMsg = err instanceof Error ? err.message : 'SMTP-Fehler';
    const isAmbiguousPostTransferError =
      /ECONNRESET|ETIMEDOUT|socket closed|unexpected close/i.test(errMsg);
    const nextStatus = isAmbiguousPostTransferError ? 'uncertain_manual_check' : 'failed';

    const updated =
      (await updateOutboundSendState(db, existing.id, {
        sendStatus: nextStatus,
        lastError: isAmbiguousPostTransferError
          ? `Unklarer Versandstatus nach Verbindungsabbruch (${errMsg}) – kein blinder Neuversand.`
          : errMsg,
      })) ?? existing;

    return { ok: false, record: updated, error: updated.lastError };
  }
}
