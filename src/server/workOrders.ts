import crypto from 'crypto';
import type { HermesDatabaseHandle } from '../db/client';
import type { AgentWorkOrderRecord, Urgency } from '../engine/types';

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

function mapWorkOrderRow(r: Record<string, unknown>): AgentWorkOrderRecord {
  return {
    id: String(r.id),
    caseId: r.case_id ? String(r.case_id) : undefined,
    caseNumber: r.case_number ? String(r.case_number) : undefined,
    title: String(r.title),
    description: String(r.description),
    sourceRefs: parseJson<string[]>(r.source_refs_json, []),
    allowedTools: parseJson<string[]>(r.allowed_tools_json, []),
    permissionScope: String(r.permission_scope) as AgentWorkOrderRecord['permissionScope'],
    priority: String(r.priority) as Urgency,
    dueAt: toOptIso(r.due_at),
    status: String(r.status) as AgentWorkOrderRecord['status'],
    attempts: Number(r.attempts ?? 0),
    maxAttempts: Number(r.max_attempts ?? 3),
    leaseOwner: r.lease_owner ? String(r.lease_owner) : undefined,
    leaseExpiresAt: toOptIso(r.lease_expires_at),
    result: r.result_json ? parseJson(r.result_json, undefined) : undefined,
    evidence: parseJson(r.evidence_json, []),
    approvalStatus: String(r.approval_status) as AgentWorkOrderRecord['approvalStatus'],
    approvalId: r.approval_id ? String(r.approval_id) : undefined,
    idempotencyKey: String(r.idempotency_key),
    createdBy: String(r.created_by),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export interface CreateWorkOrderInput {
  id?: string;
  caseId?: string;
  caseNumber?: string;
  title: string;
  description: string;
  sourceRefs?: string[];
  allowedTools?: string[];
  permissionScope?: AgentWorkOrderRecord['permissionScope'];
  priority?: Urgency;
  dueAt?: string;
  maxAttempts?: number;
  approvalStatus?: AgentWorkOrderRecord['approvalStatus'];
  approvalId?: string;
  idempotencyKey?: string;
  createdBy?: string;
}

export async function createAgentWorkOrder(
  db: HermesDatabaseHandle,
  input: CreateWorkOrderInput
): Promise<{ created: boolean; workOrder: AgentWorkOrderRecord }> {
  const id = input.id || `wo-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const idem =
    input.idempotencyKey?.trim() ||
    `wo:${input.caseId ?? 'general'}:${input.title.trim().toLowerCase().slice(0, 60)}`;

  const existing = await db.sql.query<Record<string, unknown>>(
    'SELECT * FROM agent_work_orders WHERE idempotency_key = $1',
    [idem]
  );
  if (existing.rows.length > 0) {
    return { created: false, workOrder: mapWorkOrderRow(existing.rows[0]) };
  }

  const res = await db.sql.query<Record<string, unknown>>(
    `INSERT INTO agent_work_orders (
      id, case_id, case_number, title, description,
      source_refs_json, allowed_tools_json, permission_scope,
      priority, due_at, status, attempts, max_attempts,
      approval_status, approval_id, idempotency_key, created_by
    ) VALUES (
      $1,$2,$3,$4,$5,
      $6::jsonb,$7::jsonb,$8,
      $9,$10,'open',0,$11,
      $12,$13,$14,$15
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING *`,
    [
      id,
      input.caseId ?? null,
      input.caseNumber ?? null,
      input.title.trim(),
      input.description.trim(),
      JSON.stringify(input.sourceRefs ?? []),
      JSON.stringify(
        input.allowedTools && input.allowedTools.length > 0
          ? input.allowedTools
          : ['case_get', 'case_add_event', 'case_schedule_followup', 'case_request_approval']
      ),
      input.permissionScope ?? 'tier1_only',
      input.priority ?? 'Normal',
      input.dueAt ?? null,
      input.maxAttempts ?? 3,
      input.approvalStatus ?? 'not_required',
      input.approvalId ?? null,
      idem,
      input.createdBy ?? 'System',
    ]
  );

  if (res.rows.length === 0) {
    const again = await db.sql.query<Record<string, unknown>>(
      'SELECT * FROM agent_work_orders WHERE idempotency_key = $1',
      [idem]
    );
    return { created: false, workOrder: mapWorkOrderRow(again.rows[0]) };
  }

  return { created: true, workOrder: mapWorkOrderRow(res.rows[0]) };
}

export async function listAgentWorkOrders(
  db: HermesDatabaseHandle,
  options: { status?: string; caseId?: string; limit?: number } = {}
): Promise<AgentWorkOrderRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.status) {
    params.push(options.status);
    conditions.push(`status = $${params.length}`);
  }
  if (options.caseId) {
    params.push(options.caseId);
    conditions.push(`case_id = $${params.length}`);
  }
  params.push(Math.min(200, Math.max(1, options.limit ?? 50)));
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await db.sql.query<Record<string, unknown>>(
    `SELECT * FROM agent_work_orders ${where} ORDER BY created_at DESC LIMIT $${params.length}`,
    params
  );
  return res.rows.map(mapWorkOrderRow);
}

/**
 * Atomic Pull/Claim with PostgreSQL `FOR UPDATE SKIP LOCKED` lease locking.
 * Prevents concurrent Hermes Agent instances from claiming the same work order twice.
 * Also recovers expired leases automatically if an agent crashed mid-task.
 */
export async function claimNextAgentWorkOrder(
  db: HermesDatabaseHandle,
  leaseOwner: string,
  options: { leaseDurationMs?: number; specificWorkOrderId?: string } = {}
): Promise<AgentWorkOrderRecord | null> {
  const leaseDurationMs = options.leaseDurationMs ?? 300_000; // 5 minutes default
  return db.sql.transaction(async (tx) => {
    const nowIso = new Date().toISOString();
    const leaseUntilIso = new Date(Date.now() + leaseDurationMs).toISOString();

    // Release expired leases automatically back to open (or failed if attempts exhausted)
    await tx.query(
      `UPDATE agent_work_orders
       SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'open' END,
           lease_owner = NULL,
           lease_expires_at = NULL,
           updated_at = $1
       WHERE status IN ('claimed', 'in_progress')
         AND lease_expires_at IS NOT NULL
         AND lease_expires_at < $1`,
      [nowIso]
    );

    const candidate = options.specificWorkOrderId
      ? await tx.query<Record<string, unknown>>(
          `SELECT * FROM agent_work_orders
           WHERE id = $1 AND status = 'open'
           FOR UPDATE SKIP LOCKED`,
          [options.specificWorkOrderId]
        )
      : await tx.query<Record<string, unknown>>(
          `SELECT * FROM agent_work_orders
           WHERE status = 'open'
           ORDER BY
             CASE priority
               WHEN 'Kritisch' THEN 1
               WHEN 'Hoch' THEN 2
               WHEN 'Normal' THEN 3
               ELSE 4
             END ASC,
             COALESCE(due_at, created_at) ASC
           LIMIT 1
           FOR UPDATE SKIP LOCKED`
        );

    if (candidate.rows.length === 0) return null;

    const claimed = await tx.query<Record<string, unknown>>(
      `UPDATE agent_work_orders
       SET status = 'claimed',
           attempts = attempts + 1,
           lease_owner = $2,
           lease_expires_at = $3,
           updated_at = $4
       WHERE id = $1
       RETURNING *`,
      [candidate.rows[0].id, leaseOwner, leaseUntilIso, nowIso]
    );
    return mapWorkOrderRow(claimed.rows[0]);
  });
}

export async function completeAgentWorkOrder(
  db: HermesDatabaseHandle,
  workOrderId: string,
  input: {
    leaseOwner?: string;
    status?: 'completed' | 'awaiting_approval' | 'failed';
    result: Record<string, unknown>;
    evidence?: Array<{ type: string; ref: string; summary: string; recordedAt?: string }>;
    approvalId?: string;
    approvalStatus?: AgentWorkOrderRecord['approvalStatus'];
  }
): Promise<AgentWorkOrderRecord | null> {
  const existingRes = await db.sql.query<Record<string, unknown>>(
    'SELECT * FROM agent_work_orders WHERE id = $1',
    [workOrderId]
  );
  if (existingRes.rows.length === 0) return null;
  const existing = mapWorkOrderRow(existingRes.rows[0]);

  if (
    input.leaseOwner &&
    existing.leaseOwner &&
    existing.leaseOwner !== input.leaseOwner &&
    existing.status === 'claimed'
  ) {
    throw new Error(`Arbeitsauftrag ${workOrderId} ist aktuell durch „${existing.leaseOwner}“ gesperrt.`);
  }

  const normalizedEvidence = (input.evidence ?? []).map((e) => ({
    type: e.type,
    ref: e.ref,
    summary: e.summary,
    recordedAt: e.recordedAt ?? new Date().toISOString(),
  }));

  const nextStatus = input.status ?? 'completed';
  const res = await db.sql.query<Record<string, unknown>>(
    `UPDATE agent_work_orders
     SET status = $2,
         lease_owner = NULL,
         lease_expires_at = NULL,
         result_json = $3::jsonb,
         evidence_json = $4::jsonb,
         approval_id = COALESCE($5, approval_id),
         approval_status = COALESCE($6, approval_status),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      workOrderId,
      nextStatus,
      JSON.stringify(input.result),
      JSON.stringify([...existing.evidence, ...normalizedEvidence]),
      input.approvalId ?? null,
      input.approvalStatus ?? null,
    ]
  );
  return res.rows.length > 0 ? mapWorkOrderRow(res.rows[0]) : null;
}
