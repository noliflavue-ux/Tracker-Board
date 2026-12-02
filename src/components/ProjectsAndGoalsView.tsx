import { useState } from 'react';
import { AlertCircle, CheckCircle2, FolderPlus, GitBranch, Minus, Plus, ShieldCheck } from 'lucide-react';
import {
  PROJECT_TEMPLATES,
  evaluateGoal,
  evaluateProjectProgress,
} from '../engine/projectsGoals';
import type { GoalRecord, ProjectRecord } from '../engine/types';

interface ProjectsViewProps {
  projects: ProjectRecord[];
  onCreateProject: (payload: {
    title: string;
    templateType: ProjectRecord['templateType'];
    description: string;
    githubRepo?: string;
  }) => Promise<void>;
  onUpdateMilestone: (
    projectId: string,
    milestoneId: string,
    payload: { completed: boolean; proofReference?: string; verifiedByHuman?: boolean }
  ) => Promise<void>;
  onCompleteProject: (projectId: string) => Promise<void>;
}

const CARD_CLASS =
  'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

const INPUT_CLASS =
  'w-full h-11 sm:h-9 px-3.5 sm:px-3 text-[15px] sm:text-xs rounded-xl border border-black/[0.1] dark:border-white/[0.12] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] placeholder:text-[#8E8E93] focus:outline-none focus:bg-white dark:focus:bg-[#3A3A3C] focus:ring-2 focus:ring-[#007AFF]/40';

export function ProjectsView({
  projects,
  onCreateProject,
  onUpdateMilestone,
  onCompleteProject,
}: ProjectsViewProps) {
  const [selectedId, setSelectedId] = useState<string>(projects[0]?.id ?? '');
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newTemplate, setNewTemplate] = useState<ProjectRecord['templateType']>('book');
  const [newDesc, setNewDesc] = useState('');
  const [newRepo, setNewRepo] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'error' | 'ok'; text: string } | null>(null);

  const selectedProject = projects.find((p) => p.id === selectedId) ?? projects[0];
  const progress = selectedProject ? evaluateProjectProgress(selectedProject) : null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    await onCreateProject({
      title: newTitle.trim(),
      templateType: newTemplate,
      description: newDesc.trim(),
      githubRepo: newRepo.trim() || undefined,
    });
    setNewTitle('');
    setNewDesc('');
    setNewRepo('');
    setShowNewForm(false);
  };

  const handleCompleteAttempt = async (projectId: string) => {
    setFeedback(null);
    try {
      await onCompleteProject(projectId);
      setFeedback({ type: 'ok', text: 'Projekt erfolgreich geprüft und als abgeschlossen markiert.' });
    } catch (err) {
      setFeedback({
        type: 'error',
        text: err instanceof Error ? err.message : 'Abschluss nicht möglich.',
      });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3.5">
        <div>
          <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
            Projektmanagement
          </h1>
          <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
            Meilensteinbasierter Fortschritt, Vorlagen (inkl. 14-Schritt-Buchvorlage) und verbindliche Abnahme.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowNewForm((v) => !v)}
          className="inline-flex items-center justify-center gap-1.5 min-h-[42px] sm:min-h-[38px] px-4 py-2 text-[13px] sm:text-xs font-medium rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] transition-all whitespace-nowrap self-start sm:self-auto"
        >
          <FolderPlus className="w-4 h-4" />
          Neues Projekt aus Vorlage
        </button>
      </div>

      {showNewForm && (
        <form onSubmit={handleCreate} className={`${CARD_CLASS} p-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-xs`}>
          <div>
            <label htmlFor="proj-title" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              Projekttitel
            </label>
            <input
              id="proj-title"
              type="text"
              required
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="z. B. Buch: Automatisierung mit n8n"
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label htmlFor="proj-template" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              Projektvorlage
            </label>
            <select
              id="proj-template"
              value={newTemplate}
              onChange={(e) => setNewTemplate(e.target.value as ProjectRecord['templateType'])}
              className={INPUT_CLASS}
            >
              {Object.entries(PROJECT_TEMPLATES).map(([k, v]) => (
                <option key={k} value={k}>
                  {v.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="proj-desc" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              Kurzbeschreibung
            </label>
            <input
              id="proj-desc"
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="Ziel, Umfang oder Abnahmekriterien"
              className={INPUT_CLASS}
            />
          </div>
          <div>
            <label htmlFor="proj-repo" className="block text-[#6E6E73] dark:text-[#98989D] mb-1.5 font-medium">
              GitHub-Repository (optional)
            </label>
            <input
              id="proj-repo"
              type="text"
              value={newRepo}
              onChange={(e) => setNewRepo(e.target.value)}
              placeholder="github.com/benutzer/projekt"
              className={INPUT_CLASS}
            />
          </div>
          <div className="md:col-span-2 flex items-center gap-2">
            <button
              type="submit"
              className="min-h-[42px] sm:min-h-[36px] px-4 py-2 rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white font-medium hover:opacity-90"
            >
              Projekt anlegen
            </button>
            <button
              type="button"
              onClick={() => setShowNewForm(false)}
              className="min-h-[42px] sm:min-h-[36px] px-4 py-2 rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7]"
            >
              Abbrechen
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Project List */}
        <div className="lg:col-span-4 space-y-2.5">
          {projects.map((p) => {
            const pr = evaluateProjectProgress(p);
            const active = selectedProject?.id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelectedId(p.id);
                  setFeedback(null);
                }}
                className={`w-full text-left p-4 rounded-2xl border transition-all space-y-2 shadow-[0_1px_2px_rgba(0,0,0,0.03)] ${
                  active
                    ? 'bg-white dark:bg-[#1C1C1E] border-[#007AFF] dark:border-[#0A84FF] ring-1 ring-[#007AFF]/20'
                    : 'bg-white dark:bg-[#1C1C1E] border-black/[0.06] dark:border-white/[0.09] hover:border-black/[0.14] dark:hover:border-white/[0.18]'
                }`}
              >
                <div className="flex items-center justify-between text-xs text-[#6E6E73] dark:text-[#98989D]">
                  <span>{PROJECT_TEMPLATES[p.templateType].label}</span>
                  <span
                    className={
                      p.status === 'Blockiert'
                        ? 'text-[#D97706] dark:text-[#FF9F0A] font-medium'
                        : p.status === 'Abgeschlossen'
                        ? 'text-[#248A3D] dark:text-[#30D158] font-medium'
                        : 'text-[#3A3A3C] dark:text-[#D1D1D6]'
                    }
                  >
                    {p.status}
                  </span>
                </div>
                <div className="text-[15px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">{p.title}</div>
                <div className="flex items-center justify-between text-xs font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                  <span>
                    {pr.completedCount}/{pr.totalCount} Meilensteine
                  </span>
                  <span>{p.productionVersion}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Project Detail & Milestone Proof Checklist */}
        {selectedProject && progress && (
          <div className={`lg:col-span-8 ${CARD_CLASS} p-5 sm:p-6 space-y-5`}>
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 pb-5 border-b border-black/[0.06] dark:border-white/[0.08]">
              <div className="space-y-1">
                <div className="text-xs text-[#6E6E73] dark:text-[#98989D] flex flex-wrap items-center gap-x-2">
                  <span>{PROJECT_TEMPLATES[selectedProject.templateType].label}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">Produktion: {selectedProject.productionVersion}</span>
                  {selectedProject.verifiedVersion && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[#248A3D] dark:text-[#30D158]">
                        Geprüft: {selectedProject.verifiedVersion}
                      </span>
                    </>
                  )}
                </div>
                <h2 className="text-[18px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  {selectedProject.title}
                </h2>
                <p className="text-xs text-[#6E6E73] dark:text-[#AEAEB2] leading-relaxed">
                  {selectedProject.description}
                </p>
                {selectedProject.githubRepo && (
                  <div className="text-xs font-mono text-[#6E6E73] dark:text-[#98989D] inline-flex items-center gap-1.5 pt-1">
                    <GitBranch className="w-3.5 h-3.5" />
                    {selectedProject.githubRepo}
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={selectedProject.status === 'Abgeschlossen'}
                onClick={() => handleCompleteAttempt(selectedProject.id)}
                className="min-h-[42px] sm:min-h-[36px] px-4 py-2 text-[13px] sm:text-xs font-medium rounded-xl bg-black/[0.05] dark:bg-white/[0.1] text-[#007AFF] dark:text-[#409CFF] hover:bg-black/[0.08] dark:hover:bg-white/[0.15] disabled:opacity-50 whitespace-nowrap shrink-0 self-start"
              >
                {selectedProject.status === 'Abgeschlossen' ? 'Abgenommen' : 'Abschluss prüfen'}
              </button>
            </div>

            {feedback && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-start gap-2 ${
                  feedback.type === 'error'
                    ? 'bg-[#FF9500]/[0.08] border-[#FF9500]/30 text-[#B25000] dark:text-[#FF9F0A]'
                    : 'bg-[#34C759]/[0.1] border-[#34C759]/30 text-[#248A3D] dark:text-[#30D158]'
                }`}
              >
                {feedback.type === 'error' ? (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Meilensteine ({progress.completedCount} von {progress.totalCount})
                </span>
                <span className="font-mono tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                  {progress.ratioPercent} % erledigt
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-black/[0.07] dark:bg-white/[0.12] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#007AFF] dark:bg-[#0A84FF] transition-all"
                  style={{ width: `${progress.ratioPercent}%` }}
                />
              </div>
            </div>

            <ol className="divide-y divide-black/[0.06] dark:divide-white/[0.08] border border-black/[0.06] dark:border-white/[0.08] rounded-2xl overflow-hidden">
              {selectedProject.milestones.map((ms) => (
                <li
                  key={ms.id}
                  className="px-4 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
                >
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={ms.completed}
                      onChange={() =>
                        onUpdateMilestone(selectedProject.id, ms.id, {
                          completed: !ms.completed,
                          proofReference:
                            !ms.completed && ms.requiresProof && !ms.proofReference
                              ? `pruefbericht://${selectedProject.id}/${ms.id}`
                              : ms.proofReference,
                          verifiedByHuman: !ms.completed && ms.requiresProof ? true : ms.verifiedByHuman,
                        })
                      }
                      className="mt-0.5 w-4 h-4 rounded accent-[#007AFF] dark:accent-[#0A84FF]"
                    />
                    <span className="text-[13px]">
                      <span className="font-mono text-[#8E8E93] mr-1.5 tabular-nums">
                        {String(ms.order).padStart(2, '0')}.
                      </span>
                      <span
                        className={
                          ms.completed
                            ? 'text-[#8E8E93] line-through'
                            : 'font-medium text-[#1D1D1F] dark:text-[#F5F5F7]'
                        }
                      >
                        {ms.title}
                      </span>
                    </span>
                  </label>

                  <div className="flex items-center gap-2 pl-7 sm:pl-0 shrink-0">
                    {ms.requiresProof && (
                      <span
                        className={`inline-flex items-center gap-1 font-medium ${
                          ms.verifiedByHuman && ms.proofReference
                            ? 'text-[#248A3D] dark:text-[#30D158]'
                            : 'text-[#D97706] dark:text-[#FF9F0A]'
                        }`}
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        {ms.verifiedByHuman && ms.proofReference ? 'Nachweis geprüft' : 'Nachweis erforderlich'}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}

interface GoalsViewProps {
  goals: GoalRecord[];
  onRecordProgress: (goalId: string, periodKey: string, delta: number) => Promise<void>;
}

export function GoalsView({ goals, onRecordProgress }: GoalsViewProps) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
          Persönliches Zielmanagement
        </h1>
        <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">
          Klare Erfolgskriterien, Soll/Ist-Auswertung, Serien, Rückstände und Jahresprognosen.
        </p>
      </div>

      <div className="space-y-5">
        {goals.map((goal) => {
          const stats = evaluateGoal(goal);
          const modeLabel =
            goal.calculationMode === 'per_period'
              ? 'Jede Periode einzeln erfüllen'
              : goal.calculationMode === 'catch_up'
              ? 'Rückstände aufholbar'
              : goal.calculationMode === 'cumulative'
              ? 'Kumulatives Mengenziel'
              : 'Einmaliger Meilenstein';

          return (
            <section key={goal.id} className={`${CARD_CLASS} p-5 sm:p-6 space-y-5`}>
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs text-[#6E6E73] dark:text-[#98989D] flex flex-wrap items-center gap-x-2">
                    <span>{modeLabel}</span>
                    <span aria-hidden="true">·</span>
                    <span>Erfolgskriterium: {goal.successCriterion}</span>
                  </div>
                  <h2 className="text-[18px] font-display font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {goal.title}
                  </h2>
                  <p className="text-xs text-[#6E6E73] dark:text-[#AEAEB2]">{goal.description}</p>
                </div>

                <span
                  className={`text-xs font-semibold shrink-0 ${
                    stats.statusLabel === 'Auf Kurs' || stats.statusLabel === 'Erreicht'
                      ? 'text-[#248A3D] dark:text-[#30D158]'
                      : 'text-[#D97706] dark:text-[#FF9F0A]'
                  }`}
                >
                  {stats.statusLabel}
                </span>
              </div>

              {/* KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3.5 p-4 rounded-2xl bg-[#F2F2F7]/85 dark:bg-[#2C2C2E]/75 text-xs">
                <div>
                  <div className="text-[#6E6E73] dark:text-[#98989D]">Ist / Soll</div>
                  <div className="mt-1 text-[18px] font-display font-bold font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {stats.totalActual} / {stats.totalExpectedSoFar}
                  </div>
                </div>
                <div>
                  <div className="text-[#6E6E73] dark:text-[#98989D]">Quote</div>
                  <div className="mt-1 text-[18px] font-display font-bold font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {stats.achievementRatePercent} %
                  </div>
                </div>
                <div>
                  <div className="text-[#6E6E73] dark:text-[#98989D]">Aktuelle Serie</div>
                  <div className="mt-1 text-[18px] font-display font-bold font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {stats.currentStreak}
                  </div>
                </div>
                <div>
                  <div className="text-[#6E6E73] dark:text-[#98989D]">Rückstand</div>
                  <div className="mt-1 text-[18px] font-display font-bold font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {stats.deficit} {goal.unit}
                  </div>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <div className="text-[#6E6E73] dark:text-[#98989D]">Jahresprognose</div>
                  <div className="mt-1 text-[18px] font-display font-bold font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                    {stats.projectedYearEnd} / {goal.totalTarget}
                  </div>
                </div>
              </div>

              {/* Period Breakdown */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-[#1D1D1F] dark:text-[#F5F5F7]">
                  Periodenverlauf (direkt buchbar)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
                  {goal.periods.map((p) => {
                    const met = p.actualValue >= p.targetValue;
                    return (
                      <div
                        key={p.periodKey}
                        className={`p-3 rounded-xl border text-xs space-y-2.5 ${
                          met
                            ? 'border-[#34C759]/30 dark:border-[#30D158]/30 bg-[#34C759]/[0.08] dark:bg-[#30D158]/[0.12]'
                            : 'border-black/[0.06] dark:border-white/[0.08] bg-[#F2F2F7]/65 dark:bg-[#2C2C2E]/65'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{p.label}</span>
                          <span className="font-mono tabular-nums text-[#6E6E73] dark:text-[#AEAEB2]">
                            {p.actualValue}/{p.targetValue}
                          </span>
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            aria-label={`${goal.title} ${p.label} verringern`}
                            onClick={() => onRecordProgress(goal.id, p.periodKey, -1)}
                            className="min-h-[34px] sm:min-h-[28px] rounded-lg bg-white dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.1] text-[#1D1D1F] dark:text-[#F5F5F7] flex items-center justify-center active:scale-95"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label={`${goal.title} ${p.label} erhöhen`}
                            onClick={() => onRecordProgress(goal.id, p.periodKey, 1)}
                            className="min-h-[34px] sm:min-h-[28px] rounded-lg bg-[#007AFF] dark:bg-[#0A84FF] text-white flex items-center justify-center active:scale-95"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {goal.hermesSuggestion && (
                <div className="p-3.5 rounded-xl bg-[#007AFF]/[0.07] dark:bg-[#0A84FF]/[0.14] text-xs text-[#1D1D1F] dark:text-[#F5F5F7]">
                  <span className="font-semibold text-[#007AFF] dark:text-[#409CFF]">Hermes-Einschätzung: </span>
                  {goal.hermesSuggestion}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}
