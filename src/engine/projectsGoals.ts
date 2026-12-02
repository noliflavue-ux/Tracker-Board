import type { GoalRecord, ProjectMilestone, ProjectRecord } from './types';

export const BOOK_PROJECT_TEMPLATE_STEPS: Array<{ title: string; requiresProof: boolean }> = [
  { title: 'Buchidee und Themenfindung', requiresProof: false },
  { title: 'Markt- und Zielgruppenanalyse', requiresProof: false },
  { title: 'Konzept und Gliederung', requiresProof: false },
  { title: 'Manuskripterstellung', requiresProof: true },
  { title: 'Inhaltliche Überarbeitung', requiresProof: false },
  { title: 'Wissenschaftliche bzw. fachliche Prüfung', requiresProof: true },
  { title: 'Grafiken und Illustrationen', requiresProof: false },
  { title: 'Layout und Buchsatz', requiresProof: true },
  { title: 'Cover', requiresProof: true },
  { title: 'Qualitätskontrolle', requiresProof: true },
  { title: 'KDP-Upload', requiresProof: true },
  { title: 'Veröffentlichung', requiresProof: true },
  { title: 'Marketing', requiresProof: false },
  { title: 'Nachbetreuung', requiresProof: false },
];

export const PROJECT_TEMPLATES: Record<
  ProjectRecord['templateType'],
  { label: string; steps: Array<{ title: string; requiresProof: boolean }> }
> = {
  book: {
    label: 'Buchprojekt (14 Schritte)',
    steps: BOOK_PROJECT_TEMPLATE_STEPS,
  },
  software: {
    label: 'Softwareentwicklung',
    steps: [
      { title: 'Architektur & Spezifikation', requiresProof: false },
      { title: 'Datenmodell & API', requiresProof: false },
      { title: 'Kernimplementierung', requiresProof: true },
      { title: 'Automatisierte Tests & Security-Review', requiresProof: true },
      { title: 'Deployment & Betriebsdoku', requiresProof: true },
    ],
  },
  website: {
    label: 'Website-Erstellung',
    steps: [
      { title: 'Struktur & Inhalte', requiresProof: false },
      { title: 'Designsystem & Prototyping', requiresProof: false },
      { title: 'Umsetzung & Responsiveness', requiresProof: true },
      { title: 'SEO, Barrierefreiheit & Launch', requiresProof: true },
    ],
  },
  youtube: {
    label: 'YouTube-Kanal',
    steps: [
      { title: 'Themenrecherche & Skript', requiresProof: false },
      { title: 'Aufnahme & Schnitt', requiresProof: true },
      { title: 'Thumbnail & Beschreibung', requiresProof: false },
      { title: 'Veröffentlichung & Auswertung', requiresProof: true },
    ],
  },
  real_estate: {
    label: 'Immobilienprojekt',
    steps: [
      { title: 'Bestandsaufnahme & ImmoDock-Abgleich', requiresProof: true },
      { title: 'Angebote einholen & prüfen', requiresProof: true },
      { title: 'Beauftragung & Durchführung', requiresProof: false },
      { title: 'Abnahme & Dokumentation in Paperless', requiresProof: true },
    ],
  },
  renovation: {
    label: 'Renovierung',
    steps: [
      { title: 'Planung & Materialbedarf', requiresProof: false },
      { title: 'Handwerker & Termine', requiresProof: false },
      { title: 'Durchführung', requiresProof: false },
      { title: 'Endabnahme & Mängelfreiheit', requiresProof: true },
    ],
  },
  personal: {
    label: 'Persönliches Vorhaben',
    steps: [
      { title: 'Zieldefinition', requiresProof: false },
      { title: 'Vorbereitung', requiresProof: false },
      { title: 'Umsetzung', requiresProof: false },
      { title: 'Abschlussprüfung', requiresProof: true },
    ],
  },
};

export function createMilestonesFromTemplate(templateType: ProjectRecord['templateType']): ProjectMilestone[] {
  const tpl = PROJECT_TEMPLATES[templateType] ?? PROJECT_TEMPLATES.personal;
  return tpl.steps.map((step, idx) => ({
    id: `ms-${idx + 1}`,
    order: idx + 1,
    title: step.title,
    completed: false,
    requiresProof: step.requiresProof,
  }));
}

export interface ProjectProgressSummary {
  completedCount: number;
  totalCount: number;
  ratioPercent: number;
  missingProofMilestones: ProjectMilestone[];
  canCompleteProject: boolean;
  blockReason?: string;
}

/**
 * Computes transparent milestone-based progress (no arbitrary percentage guesses)
 * and enforces acceptance criteria before a project (especially book projects) can be marked completed.
 */
export function evaluateProjectProgress(project: ProjectRecord): ProjectProgressSummary {
  const totalCount = project.milestones.length;
  const completedCount = project.milestones.filter((m) => m.completed).length;
  const ratioPercent = totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100);

  const missingProofMilestones = project.milestones.filter(
    (m) => m.requiresProof && (!m.completed || !m.proofReference || !m.verifiedByHuman)
  );

  const incompleteMilestones = project.milestones.filter((m) => !m.completed);

  if (project.templateType === 'book') {
    const requiredQualitySteps = project.milestones.filter(
      (m) =>
        m.title.includes('Qualitätskontrolle') ||
        m.title.includes('fachliche Prüfung') ||
        m.title.includes('Manuskripterstellung')
    );
    const failedQuality = requiredQualitySteps.filter(
      (m) => !m.completed || !m.proofReference || !m.verifiedByHuman
    );
    if (failedQuality.length > 0) {
      return {
        completedCount,
        totalCount,
        ratioPercent,
        missingProofMilestones,
        canCompleteProject: false,
        blockReason: `Abnahmekriterien nicht nachweislich erfüllt: ${failedQuality.map((m) => m.title).join(', ')} benötigen geprüften Fortschrittsnachweis.`,
      };
    }
  }

  if (incompleteMilestones.length > 0 || missingProofMilestones.length > 0) {
    return {
      completedCount,
      totalCount,
      ratioPercent,
      missingProofMilestones,
      canCompleteProject: false,
      blockReason:
        missingProofMilestones.length > 0
          ? `Fehlende Prüf-Nachweise für: ${missingProofMilestones.map((m) => m.title).join(', ')}.`
          : `${incompleteMilestones.length} Meilenstein(e) noch offen.`,
    };
  }

  return {
    completedCount,
    totalCount,
    ratioPercent,
    missingProofMilestones: [],
    canCompleteProject: true,
  };
}

export interface GoalStats {
  totalActual: number;
  totalExpectedSoFar: number;
  achievementRatePercent: number;
  currentStreak: number;
  deficit: number;
  periodsMet: number;
  periodsTotal: number;
  projectedYearEnd: number;
  statusLabel: 'Auf Kurs' | 'Leichter Rückstand' | 'Handlungsbedarf' | 'Erreicht';
}

export function evaluateGoal(goal: GoalRecord): GoalStats {
  const periods = goal.periods;
  const periodsTotal = periods.length;
  const totalActual = periods.reduce((acc, p) => acc + p.actualValue, 0);
  const totalExpectedSoFar = periods.reduce((acc, p) => acc + p.targetValue, 0);

  let periodsMet = 0;
  let currentStreak = 0;

  if (goal.calculationMode === 'per_period') {
    for (const p of periods) {
      if (p.actualValue >= p.targetValue) {
        periodsMet++;
        currentStreak++;
      } else {
        currentStreak = 0;
      }
    }
  } else if (goal.calculationMode === 'catch_up') {
    let runningActual = 0;
    let runningTarget = 0;
    for (const p of periods) {
      runningActual += p.actualValue;
      runningTarget += p.targetValue;
      if (runningActual >= runningTarget) {
        periodsMet++;
        currentStreak++;
      } else {
        currentStreak = 0;
      }
    }
  } else {
    // cumulative or milestone
    periodsMet = periods.filter((p) => p.actualValue > 0).length;
    for (const p of periods) {
      if (p.actualValue > 0) currentStreak++;
      else currentStreak = 0;
    }
  }

  const deficit = Math.max(0, totalExpectedSoFar - totalActual);
  const denominator =
    goal.calculationMode === 'cumulative' || goal.calculationMode === 'milestone'
      ? Math.max(1, goal.totalTarget)
      : Math.max(1, totalExpectedSoFar);

  const achievementRatePercent = Math.min(100, Math.round((totalActual / denominator) * 100));

  const avgPerPeriod = periodsTotal > 0 ? totalActual / periodsTotal : 0;
  const periodsPerYear =
    goal.cadence === 'weekly' ? 52 : goal.cadence === 'monthly' ? 12 : goal.cadence === 'quarterly' ? 4 : 1;
  const projectedYearEnd = Math.round(avgPerPeriod * periodsPerYear);

  let statusLabel: GoalStats['statusLabel'] = 'Auf Kurs';
  if (totalActual >= goal.totalTarget) {
    statusLabel = 'Erreicht';
  } else if (deficit === 0) {
    statusLabel = 'Auf Kurs';
  } else if (deficit <= goal.targetPerPeriod) {
    statusLabel = 'Leichter Rückstand';
  } else {
    statusLabel = 'Handlungsbedarf';
  }

  return {
    totalActual,
    totalExpectedSoFar,
    achievementRatePercent,
    currentStreak,
    deficit,
    periodsMet,
    periodsTotal,
    projectedYearEnd,
    statusLabel,
  };
}
