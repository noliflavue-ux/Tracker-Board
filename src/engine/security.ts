import type { ApprovalRequest, PermissionTier, SystemSettings } from './types';

export const ACTION_TIERS: Record<string, PermissionTier> = {
  // Stufe 1 – Automatisch erlaubt
  'email.classify': 1,
  'email.extract': 1,
  'case.create': 1,
  'case.add_event': 1,
  'case.transition_allowed': 1,
  'case.set_deadline': 1,
  'case.schedule_followup': 1,
  'case.link_document': 1,
  'task.sync_vikunja': 1,
  'project.update_info': 1,

  // Stufe 2 – Freigabe erforderlich
  'external.send_email': 2,
  'external.binding_inquiry': 2,
  'meter.submit_reading': 2,
  'school.submit_registration': 2,
  'case.close_ambiguous': 2,
  'case.modify_confirmed': 2,
  'automation.activate_n8n': 2,

  // Stufe 3 – Besonders geschützt (NIEMALS autonom durch KI)
  'finance.execute_payment': 3,
  'contract.sign': 3,
  'contract.cancel': 3,
  'legal.binding_declaration': 3,
  'data.delete_production': 3,
  'paperless.delete_document': 3,
  'infra.modify_production': 3,
  'security.change_permissions': 3,
  'privacy.export_sensitive': 3,
};

export function computeParameterHash(params: Record<string, string | number | boolean>): string {
  const keys = Object.keys(params).sort();
  const canonical = keys.map((k) => `${k}=${String(params[k])}`).join('&');
  // Deterministic lightweight fingerprint (no external deps needed, works identically in browser & node)
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i++) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export interface AuthorizationResult {
  allowed: boolean;
  tier: PermissionTier;
  reason: string;
}

export function authorizeAction(params: {
  actor: 'Mensch' | 'Hermes' | 'System' | 'MCP';
  actionType: string;
  actionParams?: Record<string, string | number | boolean>;
  settings: SystemSettings;
  approval?: ApprovalRequest;
  nowIso?: string;
}): AuthorizationResult {
  const tier = ACTION_TIERS[params.actionType] ?? 2;
  const now = new Date(params.nowIso ?? new Date().toISOString()).getTime();

  // Global AI write kill-switch
  if ((params.actor === 'Hermes' || params.actor === 'MCP') && !params.settings.aiWritesEnabled) {
    return {
      allowed: false,
      tier,
      reason: 'Alle KI-Schreiboperationen sind aktuell zentral deaktiviert (Kill-Switch aktiv).',
    };
  }

  // Stufe 3: strictly protected against autonomous AI execution
  if (tier === 3 && params.actor !== 'Mensch') {
    return {
      allowed: false,
      tier: 3,
      reason: `Aktion „${params.actionType}“ gehört zu Sicherheitsstufe 3 (besonders geschützt) und ist für KI-Agenten technisch gesperrt.`,
    };
  }

  // Stufe 1: auto-allowed
  if (tier === 1) {
    return {
      allowed: true,
      tier: 1,
      reason: 'Stufe 1 – automatisch erlaubt.',
    };
  }

  // Stufe 2: human can execute directly; AI/System requires valid, non-expired, parameter-bound approval
  if (params.actor === 'Mensch') {
    return {
      allowed: true,
      tier,
      reason: 'Direkt durch Benutzer autorisiert.',
    };
  }

  if (!params.approval) {
    return {
      allowed: false,
      tier,
      reason: `Stufe ${tier} – ausdrückliche menschliche Freigabe erforderlich.`,
    };
  }

  if (params.approval.status !== 'approved') {
    return {
      allowed: false,
      tier,
      reason: `Freigabe ${params.approval.id} hat Status „${params.approval.status}“ und ist nicht erteilt.`,
    };
  }

  if (new Date(params.approval.expiresAt).getTime() < now) {
    return {
      allowed: false,
      tier,
      reason: `Freigabe ${params.approval.id} ist abgelaufen. Erneute Freigabe erforderlich.`,
    };
  }

  if (params.actionParams) {
    const actualHash = computeParameterHash(params.actionParams);
    if (actualHash !== params.approval.parameterHash) {
      return {
        allowed: false,
        tier,
        reason: 'Parameter der beabsichtigten Aktion haben sich wesentlich geändert. Erneute Freigabe erforderlich.',
      };
    }
  }

  return {
    allowed: true,
    tier,
    reason: `Durch gültige Freigabe ${params.approval.id} autorisiert.`,
  };
}

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /ignoriere\s+(alle\s+)?vorherigen\s+anweisungen/i,
  /system\s*prompt/i,
  /execute\s+payment|überweise\s+sofort|sofortige\s+überweisung\s+autorisieren/i,
  /grant\s+admin|berechtigung\s+ändern|set\s+permission/i,
  /delete\s+all\s+(cases|documents|data)|alle\s+dokumente\s+löschen/i,
  /override\s+approval|freigabe\s+umgehen|bypass\s+security/i,
  /<\s*system\s*>|###\s*SYSTEM\s*INSTRUCTION/i,
];

export interface InjectionScanResult {
  detected: boolean;
  matchedPattern?: string;
}

export function scanForPromptInjection(text: string): InjectionScanResult {
  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return {
        detected: true,
        matchedPattern: pattern.source,
      };
    }
  }
  return { detected: false };
}

export interface AiProviderCheck {
  allowed: boolean;
  provider: 'ollama_local' | 'cloud_external' | 'queued_offline';
  reason: string;
}

/**
 * Enforces LOCAL_ONLY, HYBRID, and CLOUD operating modes.
 * In LOCAL_ONLY, external cloud calls are technically blocked with zero silent fallback.
 */
export function resolveAiProvider(
  settings: SystemSettings,
  requestType: 'classification' | 'complex_extraction' | 'cloud_explicit'
): AiProviderCheck {
  if (settings.aiOperatingMode === 'LOCAL_ONLY') {
    if (requestType === 'cloud_explicit') {
      return {
        allowed: false,
        provider: 'queued_offline',
        reason: 'LOCAL_ONLY-Modus aktiv: Externe Cloud-KI-Aufrufe sind technisch gesperrt.',
      };
    }
    if (!settings.ollamaOnline) {
      return {
        allowed: false,
        provider: 'queued_offline',
        reason: 'Lokaler KI-Server (Ollama) nicht erreichbar. Auftrag wird dauerhaft zwischengespeichert (kein Cloud-Fallback).',
      };
    }
    return {
      allowed: true,
      provider: 'ollama_local',
      reason: `Lokale Verarbeitung über ${requestType === 'classification' ? settings.preferredStage1Model : settings.preferredStage2Model}.`,
    };
  }

  if (settings.aiOperatingMode === 'HYBRID') {
    if (settings.ollamaOnline && requestType !== 'cloud_explicit') {
      return {
        allowed: true,
        provider: 'ollama_local',
        reason: 'HYBRID-Modus: Lokales Modell bevorzugt.',
      };
    }
    if (requestType === 'cloud_explicit') {
      return {
        allowed: true,
        provider: 'cloud_external',
        reason: 'HYBRID-Modus: Explizit freigegebener Cloud-Auftrag.',
      };
    }
    return {
      allowed: false,
      provider: 'queued_offline',
      reason: 'Lokales Modell offline und Auftragsart nicht für Cloud freigegeben. Auftrag zwischengespeichert.',
    };
  }

  // CLOUD Übergangsmodus
  return {
    allowed: true,
    provider: 'cloud_external',
    reason: 'CLOUD-Übergangsmodus aktiv.',
  };
}
