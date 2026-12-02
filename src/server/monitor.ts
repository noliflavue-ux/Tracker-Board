import type { HermesDatabaseHandle } from '../db/client';
import { loadStateFromDb, persistStateTransactionally } from '../db/repository';
import { recomputeOverdueFlags } from '../engine/caseEngine';
import { evaluateGoal } from '../engine/projectsGoals';
import type { HermesDatabaseState } from '../engine/types';
import { WORKFLOW_DEFINITIONS } from '../engine/workflows';

export interface MonitoringFinding {
  category:
    | 'overdue_deadline'
    | 'due_followup'
    | 'delivery_delay'
    | 'pending_refund'
    | 'waiting_escalation'
    | 'project_blocker'
    | 'goal_deficit';
  entityId: string;
  entityRef: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
}

export interface MonitoringSweepReport {
  executedAt: string;
  changedCaseCount: number;
  findings: MonitoringFinding[];
}

/**
 * Pure deterministic background monitoring evaluation.
 * Works completely WITHOUT browser sessions and WITHOUT Ollama/LLM availability.
 */
export function evaluateMonitoringState(
  state: HermesDatabaseState,
  nowIso = new Date().toISOString()
): { nextState: HermesDatabaseState; report: MonitoringSweepReport } {
  const nowMs = new Date(nowIso).getTime();
  const nextState = recomputeOverdueFlags(state, nowIso);
  const findings: MonitoringFinding[] = [];
  let changedCaseCount = 0;

  for (let idx = 0; idx < nextState.cases.length; idx++) {
    const c = nextState.cases[idx];
    const prev = state.cases.find((p) => p.id === c.id);
    if (prev && prev.isOverdue !== c.isOverdue) {
      changedCaseCount += 1;
    }

    if (c.processingStatus === 'Abgeschlossen' || c.processingStatus === 'Storniert' || c.processingStatus === 'Archiviert') {
      continue;
    }

    // 1. Overdue deadlines
    for (const dl of c.deadlines) {
      if (!dl.completed && new Date(dl.dueAt).getTime() < nowMs) {
        findings.push({
          category: 'overdue_deadline',
          entityId: c.id,
          entityRef: c.caseNumber,
          severity: 'critical',
          message: `Überfällige Frist „${dl.title}“ bei ${c.caseNumber} (${c.title}).`,
        });
      }
    }

    // 2. Due follow-ups (Wiedervorlagen)
    if (c.nextFollowUpAt && new Date(c.nextFollowUpAt).getTime() <= nowMs) {
      findings.push({
        category: 'due_followup',
        entityId: c.id,
        entityRef: c.caseNumber,
        severity: 'warning',
        message: `Wiedervorlage fällig für ${c.caseNumber}: ${c.nextStep}`,
      });
    }

    // 3. Delivery delays
    if (
      c.caseTypeId === 'order' &&
      c.workflowState !== 'delivered' &&
      c.workflowState !== 'completed' &&
      c.metadata.expectedDeliveryAt &&
      new Date(c.metadata.expectedDeliveryAt).getTime() < nowMs
    ) {
      findings.push({
        category: 'delivery_delay',
        entityId: c.id,
        entityRef: c.caseNumber,
        severity: 'warning',
        message: `Lieferverzögerung bei ${c.caseNumber} (${c.metadata.merchant ?? 'Händler'}).`,
      });
    }

    // 4. Pending refunds (Erstattung angekündigt, aber noch nicht eingegangen)
    if (c.caseTypeId === 'return' && c.workflowState === 'refund_announced') {
      const waitingMs = c.waitingSince ? nowMs - new Date(c.waitingSince).getTime() : 0;
      const days = Math.floor(waitingMs / 86400_000);
      if (days >= 5) {
        findings.push({
          category: 'pending_refund',
          entityId: c.id,
          entityRef: c.caseNumber,
          severity: days >= 10 ? 'critical' : 'warning',
          message: `Ausstehende Erstattung seit ${days} Tagen bei ${c.caseNumber}.`,
        });
      }
    }

    // 5. Open third-party responses past workflow escalation threshold
    if (c.processingStatus === 'Warte auf Dritte' && c.waitingSince) {
      const def = WORKFLOW_DEFINITIONS[c.caseTypeId];
      const waitDays = (nowMs - new Date(c.waitingSince).getTime()) / 86400_000;
      if (def && waitDays >= def.escalationDays) {
        findings.push({
          category: 'waiting_escalation',
          entityId: c.id,
          entityRef: c.caseNumber,
          severity: 'warning',
          message: `Offene Rückmeldung von ${c.waitingOnParty ?? 'Dritte'} seit ${Math.floor(waitDays)} Tagen (${c.caseNumber}).`,
        });
      }
    }
  }

  // 6. Project blockers
  for (const p of nextState.projects) {
    if (p.status === 'Blockiert' || (p.status === 'Aktiv' && p.blockerNote && p.blockerNote.trim().length > 0)) {
      findings.push({
        category: 'project_blocker',
        entityId: p.id,
        entityRef: p.title,
        severity: p.status === 'Blockiert' ? 'critical' : 'warning',
        message: `Projektblocker in „${p.title}“: ${p.blockerNote || 'Status Blockiert'}`,
      });
    }
  }

  // 7. Recurring goals behind schedule
  for (const g of nextState.goals) {
    const stats = evaluateGoal(g);
    if (stats.deficit > 0) {
      findings.push({
        category: 'goal_deficit',
        entityId: g.id,
        entityRef: g.title,
        severity: 'info',
        message: `Ziel „${g.title}“ hat einen Rückstand von ${stats.deficit} ${g.unit} (${stats.statusLabel}).`,
      });
    }
  }

  return {
    nextState,
    report: {
      executedAt: nowIso,
      changedCaseCount,
      findings,
    },
  };
}

export async function runBackgroundMonitoringSweep(
  db: HermesDatabaseHandle,
  nowIso = new Date().toISOString()
): Promise<MonitoringSweepReport> {
  const state = await loadStateFromDb(db);
  const { nextState, report } = evaluateMonitoringState(state, nowIso);

  if (report.changedCaseCount > 0) {
    nextState.auditLog.unshift({
      id: `aud-monitor-${Date.now()}`,
      timestamp: nowIso,
      actor: 'System',
      actorRole: 'system',
      actorSubject: 'background-worker',
      action: 'monitor.overdue_detected',
      targetType: 'case',
      targetId: 'monitor-sweep',
      summary: `Hintergrundüberwachung: ${report.changedCaseCount} Vorgang/Vorgänge neu als überfällig markiert (${report.findings.length} Hinweise).`,
      tier: 1,
      outcome: 'allowed',
    });
    await persistStateTransactionally(db, nextState);
  }

  return report;
}
