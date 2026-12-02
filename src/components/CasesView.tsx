import { useState } from 'react';
import {
  Building2,
  ChevronRight,
  Columns3,
  Cpu,
  FileSignature,
  Folder,
  GraduationCap,
  Home,
  LayoutGrid,
  List,
  Package,
  Receipt,
  RotateCcw,
  Table as TableIcon,
} from 'lucide-react';
import type { CaseRecord, CaseTypeId } from '../engine/types';
import {
  WORKFLOW_DEFINITIONS,
  formatBerlinDate,
  formatEuroCents,
  getWorkflowStateLabel,
} from '../engine/workflows';
import type { NavModuleId } from './navConfig';

interface CasesViewProps {
  mode: NavModuleId;
  cases: CaseRecord[];
  searchQuery: string;
  onOpenCase: (c: CaseRecord) => void;
  onOpenNewCase: (defaultType?: CaseTypeId) => void;
}

type ViewMode = 'table' | 'cards' | 'kanban' | 'compact';

const MODE_TITLES: Partial<Record<NavModuleId, { title: string; subtitle: string; defaultType?: CaseTypeId }>> = {
  my_actions: {
    title: 'Mein Handlungsbedarf',
    subtitle: 'Alle Vorgänge, bei denen eine Entscheidung, Prüfung oder Handlung durch dich aussteht.',
  },
  all_cases: {
    title: 'Alle Vorgänge',
    subtitle: 'Vollständige Vorgangsübersicht über sämtliche Lebensbereiche und Fachmodule.',
  },
  orders: {
    title: 'Bestellungen',
    subtitle: 'Bestellungen, Teillieferungen, Sendungsverfolgung und offene Reklamationen.',
    defaultType: 'order',
  },
  returns: {
    title: 'Retouren',
    subtitle: 'Rücksendungen mit strikter Trennung zwischen angekündigter und bestätigter Erstattung.',
    defaultType: 'return',
  },
  invoices: {
    title: 'Rechnungen & Zahlungen',
    subtitle: 'Rechnungseingang, sachliche Prüfung, Freigabe und Zahlungsfristen (keine automatischen Überweisungen).',
    defaultType: 'invoice',
  },
  family_school: {
    title: 'Familie & Schule',
    subtitle: 'Schulmails, Einverständniserklärungen, Termine, Material und Kosten nach Familienmitglied.',
    defaultType: 'family_school',
  },
  home_real_estate: {
    title: 'Haus, Energie & Immobilien',
    subtitle: 'Zählerstände, Wartungen, Handwerker und ImmoDock-referenzierte Objektvorgänge.',
    defaultType: 'home_energy',
  },
};

function getCaseTypeIcon(type: CaseTypeId) {
  switch (type) {
    case 'order':
      return Package;
    case 'return':
      return RotateCcw;
    case 'invoice':
      return Receipt;
    case 'family_school':
      return GraduationCap;
    case 'home_energy':
      return Home;
    case 'real_estate':
      return Building2;
    case 'contract':
      return FileSignature;
    case 'it_tech':
      return Cpu;
    default:
      return Folder;
  }
}

export function CasesView({ mode, cases, searchQuery, onOpenCase, onOpenNewCase }: CasesViewProps) {
  const [viewMode, setViewMode] = useState<ViewMode>('table');
  const [statusFilter, setStatusFilter] = useState<'offen' | 'alle' | 'ueberfaellig'>('offen');
  const [typeFilter, setTypeFilter] = useState<CaseTypeId | 'alle'>('alle');

  const meta = MODE_TITLES[mode] ?? { title: 'Vorgänge', subtitle: '' };

  const scopedCases = cases.filter((c) => {
    if (mode === 'my_actions') {
      if (c.processingStatus !== 'Aktion durch mich erforderlich' && c.processingStatus !== 'Prüfung erforderlich') {
        return false;
      }
    } else if (mode === 'orders' && c.caseTypeId !== 'order') return false;
    else if (mode === 'returns' && c.caseTypeId !== 'return') return false;
    else if (mode === 'invoices' && c.caseTypeId !== 'invoice') return false;
    else if (mode === 'family_school' && c.caseTypeId !== 'family_school') return false;
    else if (mode === 'home_real_estate' && c.caseTypeId !== 'home_energy' && c.caseTypeId !== 'real_estate') return false;

    if (mode === 'all_cases' && typeFilter !== 'alle' && c.caseTypeId !== typeFilter) return false;

    if (statusFilter === 'offen' && (c.processingStatus === 'Abgeschlossen' || c.processingStatus === 'Archiviert')) {
      return false;
    }
    if (statusFilter === 'ueberfaellig' && !c.isOverdue) {
      return false;
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const hay = `${c.caseNumber} ${c.title} ${c.description} ${c.metadata.merchant ?? ''} ${
        c.metadata.orderNumber ?? ''
      } ${c.metadata.invoiceIssuer ?? ''} ${c.metadata.familyMember ?? ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }

    return true;
  });

  const kanbanColumns: Array<{ key: string; label: string; filter: (c: CaseRecord) => boolean }> = [
    {
      key: 'mine',
      label: 'Aktion durch mich / Prüfung',
      filter: (c) =>
        c.processingStatus === 'Aktion durch mich erforderlich' || c.processingStatus === 'Prüfung erforderlich',
    },
    {
      key: 'waiting',
      label: 'Warte auf Dritte',
      filter: (c) => c.processingStatus === 'Warte auf Dritte',
    },
    {
      key: 'planned',
      label: 'Geplant / Hermes',
      filter: (c) =>
        c.processingStatus === 'Geplant' ||
        c.processingStatus === 'Neu' ||
        c.processingStatus === 'In Bearbeitung' ||
        c.processingStatus === 'Aktion durch Hermes erforderlich',
    },
    {
      key: 'done',
      label: 'Abgeschlossen',
      filter: (c) => c.processingStatus === 'Abgeschlossen',
    },
  ];

  const getAmountDisplay = (c: CaseRecord) => {
    if (c.caseTypeId === 'return') return formatEuroCents(c.metadata.expectedRefundCents);
    if (c.metadata.totalCents !== undefined) return formatEuroCents(c.metadata.totalCents);
    if (c.metadata.costCents !== undefined) return formatEuroCents(c.metadata.costCents);
    return '—';
  };

  const cardClass =
    'bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-2xl shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden';

  return (
    <div className="space-y-5 lg:space-y-6">
      <div className="flex flex-col gap-3.5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[28px] lg:text-[26px] font-display font-bold tracking-[-0.028em] text-[#1D1D1F] dark:text-[#F5F5F7] leading-tight">
            {meta.title}
          </h1>
          <p className="mt-1 text-[14px] text-[#6E6E73] dark:text-[#98989D]">{meta.subtitle}</p>
        </div>

        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5 -mx-4 px-4 sm:mx-0 sm:px-0 shrink-0">
          {/* Status Filter */}
          <div className="inline-flex items-center p-[3px] rounded-[11px] bg-black/[0.06] dark:bg-white/[0.1] shrink-0">
            {(
              [
                ['offen', 'Offen'],
                ['ueberfaellig', 'Überfällig'],
                ['alle', 'Alle'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setStatusFilter(val)}
                className={`min-h-[34px] lg:min-h-[30px] px-3 py-1 text-[12px] font-medium rounded-[8px] transition-all whitespace-nowrap ${
                  statusFilter === val
                    ? 'bg-white dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
                    : 'text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#1D1D1F] dark:hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Type Filter for All Cases */}
          {mode === 'all_cases' && (
            <select
              aria-label="Vorgangstyp filtern"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as CaseTypeId | 'alle')}
              className="min-h-[40px] lg:min-h-[36px] px-3 py-1.5 text-[13px] lg:text-[12px] rounded-[11px] border border-black/[0.08] dark:border-white/[0.1] bg-white dark:bg-[#1C1C1E] text-[#1D1D1F] dark:text-[#F5F5F7] shrink-0"
            >
              <option value="alle">Alle Module</option>
              {Object.values(WORKFLOW_DEFINITIONS).map((wf) => (
                <option key={wf.id} value={wf.id}>
                  {wf.name}
                </option>
              ))}
            </select>
          )}

          {/* Desktop View Switcher */}
          <div
            role="group"
            aria-label="Ansichtsform wechseln"
            className="hidden md:inline-flex items-center p-[3px] rounded-[11px] bg-black/[0.06] dark:bg-white/[0.1] shrink-0"
          >
            {(
              [
                ['table', 'Tabelle', TableIcon],
                ['cards', 'Karten', LayoutGrid],
                ['kanban', 'Kanban', Columns3],
                ['compact', 'Kompakt', List],
              ] as const
            ).map(([vm, label, Icon]) => (
              <button
                key={vm}
                type="button"
                onClick={() => setViewMode(vm)}
                aria-label={`${label}ansicht`}
                title={`${label}ansicht`}
                className={`p-1.5 rounded-[8px] transition-all ${
                  viewMode === vm
                    ? 'bg-white dark:bg-[#2C2C2E] text-[#1D1D1F] dark:text-[#F5F5F7] shadow-[0_1px_3px_rgba(0,0,0,0.08)]'
                    : 'text-[#6E6E73] dark:text-[#AEAEB2] hover:text-[#1D1D1F] dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Empty State */}
      {scopedCases.length === 0 ? (
        <div className={`${cardClass} p-10 text-center space-y-3`}>
          <div className="text-[15px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
            Keine Vorgänge für diese Ansicht gefunden
          </div>
          <p className="text-[13px] text-[#6E6E73] dark:text-[#98989D] max-w-md mx-auto">
            Passe den Filter an oder lege direkt einen neuen Vorgang über die Case Engine an.
          </p>
          <button
            type="button"
            onClick={() => onOpenNewCase(meta.defaultType)}
            className="min-h-[44px] px-5 py-2.5 text-[14px] font-medium rounded-xl bg-[#007AFF] dark:bg-[#0A84FF] text-white hover:opacity-90 active:scale-[0.98] transition-all"
          >
            Neuen Vorgang anlegen
          </button>
        </div>
      ) : (
        <>
          {/* Mobile-First Apple Grouped List (Always used on iPhone < md for zero horizontal scrolling) */}
          <div className={`md:hidden ${cardClass}`}>
            <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              {scopedCases.map((c) => {
                const TypeIcon = getCaseTypeIcon(c.caseTypeId);
                const amount = getAmountDisplay(c);
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onOpenCase(c)}
                      className="w-full min-h-[68px] px-4 py-3.5 text-left active:bg-black/[0.04] dark:active:bg-white/[0.07] transition-colors flex items-center gap-3"
                    >
                      <div className="w-9 h-9 rounded-xl bg-[#F2F2F7] dark:bg-[#2C2C2E] text-[#007AFF] dark:text-[#0A84FF] flex items-center justify-center shrink-0">
                        <TypeIcon className="w-[18px] h-[18px]" strokeWidth={1.9} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-[15px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">
                          {c.title}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[12px] text-[#6E6E73] dark:text-[#98989D]">
                          <span className="font-mono tabular-nums">{c.caseNumber}</span>
                          <span aria-hidden="true">·</span>
                          <span>{getWorkflowStateLabel(c.caseTypeId, c.workflowState)}</span>
                          {c.isOverdue && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium">Überfällig</span>
                            </>
                          )}
                        </div>
                        <div className="mt-0.5 text-[12px] text-[#8E8E93] truncate">{c.nextStep}</div>
                      </div>
                      <div className="flex flex-col items-end gap-0.5 shrink-0">
                        {amount !== '—' && (
                          <span className="text-[13px] font-mono tabular-nums font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">
                            {amount}
                          </span>
                        )}
                        <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Desktop Views (md+) */}
          <div className="hidden md:block">
            {viewMode === 'table' ? (
              <div className={`${cardClass} overflow-x-auto`}>
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-black/[0.06] dark:border-white/[0.08] text-[12px] font-medium text-[#6E6E73] dark:text-[#98989D]">
                      <th className="py-3 px-4 whitespace-nowrap">Vorgang</th>
                      <th className="py-3 px-4 whitespace-nowrap">Titel & Nächster Schritt</th>
                      <th className="py-3 px-4 whitespace-nowrap">Prozessphase</th>
                      <th className="py-3 px-4 whitespace-nowrap">Verantwortlich</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Betrag</th>
                      <th className="py-3 px-4 whitespace-nowrap text-right">Frist / Update</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-black/[0.05] dark:divide-white/[0.07] text-sm">
                    {scopedCases.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => onOpenCase(c)}
                        className="hover:bg-black/[0.025] dark:hover:bg-white/[0.04] cursor-pointer transition-colors"
                      >
                        <td className="py-3.5 px-4 whitespace-nowrap align-top">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenCase(c);
                            }}
                            className="font-mono text-xs tabular-nums font-medium text-[#007AFF] dark:text-[#409CFF] hover:underline"
                          >
                            {c.caseNumber}
                          </button>
                          <div className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                            {WORKFLOW_DEFINITIONS[c.caseTypeId].shortName}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 align-top max-w-md">
                          <div className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7]">{c.title}</div>
                          <div className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5 truncate">
                            {c.nextStep}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap align-top">
                          <div className="text-xs font-medium text-[#1D1D1F] dark:text-[#E5E5EA]">
                            {getWorkflowStateLabel(c.caseTypeId, c.workflowState)}
                          </div>
                          <div className="text-xs text-[#6E6E73] dark:text-[#98989D] mt-0.5">
                            {c.isOverdue ? (
                              <span className="text-[#FF3B30] dark:text-[#FF453A] font-medium">Überfällig</span>
                            ) : (
                              c.processingStatus
                            )}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap align-top text-xs text-[#3A3A3C] dark:text-[#D1D1D6]">
                          <div>{c.responsibility}</div>
                          {c.waitingOnParty && (
                            <div className="text-[#8E8E93] truncate max-w-[140px]">
                              {c.waitingOnParty}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap align-top text-right font-mono text-xs tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                          {getAmountDisplay(c)}
                        </td>
                        <td className="py-3.5 px-4 whitespace-nowrap align-top text-right font-mono text-xs tabular-nums text-[#6E6E73] dark:text-[#98989D]">
                          {c.deadlines[0] ? formatBerlinDate(c.deadlines[0].dueAt) : formatBerlinDate(c.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : viewMode === 'cards' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {scopedCases.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => onOpenCase(c)}
                    className={`${cardClass} p-5 text-left hover:border-black/[0.14] dark:hover:border-white/[0.18] transition-all space-y-3`}
                  >
                    <div className="flex items-center justify-between text-xs text-[#6E6E73] dark:text-[#98989D]">
                      <span className="font-mono tabular-nums text-[#007AFF] dark:text-[#409CFF] font-medium">
                        {c.caseNumber}
                      </span>
                      <span>{WORKFLOW_DEFINITIONS[c.caseTypeId].shortName}</span>
                    </div>
                    <div className="text-[15px] font-semibold text-[#1D1D1F] dark:text-[#F5F5F7] leading-snug">
                      {c.title}
                    </div>
                    <p className="text-xs text-[#6E6E73] dark:text-[#98989D] line-clamp-2">{c.nextStep}</p>
                    <div className="pt-2.5 border-t border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between text-xs">
                      <span
                        className={
                          c.isOverdue
                            ? 'text-[#FF3B30] dark:text-[#FF453A] font-medium'
                            : 'text-[#3A3A3C] dark:text-[#D1D1D6]'
                        }
                      >
                        {getWorkflowStateLabel(c.caseTypeId, c.workflowState)}
                        {c.isOverdue ? ' · Überfällig' : ''}
                      </span>
                      <span className="font-mono tabular-nums text-[#1D1D1F] dark:text-[#F5F5F7]">
                        {getAmountDisplay(c)}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            ) : viewMode === 'kanban' ? (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 items-start">
                {kanbanColumns.map((col) => {
                  const colCases = scopedCases.filter(col.filter);
                  return (
                    <div
                      key={col.key}
                      className="bg-black/[0.04] dark:bg-white/[0.05] border border-black/[0.05] dark:border-white/[0.07] rounded-2xl p-3 space-y-2.5"
                    >
                      <div className="flex items-center justify-between px-1.5">
                        <span className="text-xs font-semibold text-[#3A3A3C] dark:text-[#E5E5EA]">{col.label}</span>
                        <span className="text-xs font-mono tabular-nums text-[#8E8E93]">{colCases.length}</span>
                      </div>
                      <div className="space-y-2">
                        {colCases.map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => onOpenCase(c)}
                            className="w-full bg-white dark:bg-[#1C1C1E] border border-black/[0.06] dark:border-white/[0.09] rounded-xl p-3.5 text-left hover:border-[#007AFF]/50 dark:hover:border-[#0A84FF]/60 transition-colors space-y-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]"
                          >
                            <div className="text-xs font-mono text-[#6E6E73] dark:text-[#98989D] flex items-center justify-between">
                              <span>{c.caseNumber}</span>
                              {c.isOverdue && (
                                <span className="text-[#FF3B30] dark:text-[#FF453A] font-sans font-medium">
                                  Überfällig
                                </span>
                              )}
                            </div>
                            <div className="text-[13px] font-medium text-[#1D1D1F] dark:text-[#F5F5F7] leading-snug">
                              {c.title}
                            </div>
                            <div className="text-[11px] text-[#6E6E73] dark:text-[#98989D]">
                              {getWorkflowStateLabel(c.caseTypeId, c.workflowState)}
                            </div>
                          </button>
                        ))}
                        {colCases.length === 0 && (
                          <div className="py-6 text-center text-xs text-[#8E8E93]">Leer</div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <ul className={`${cardClass} divide-y divide-black/[0.06] dark:divide-white/[0.08]`}>
                {scopedCases.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => onOpenCase(c)}
                      className="w-full px-5 py-3 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.04] flex items-center justify-between gap-4 text-sm"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-mono text-xs tabular-nums text-[#007AFF] dark:text-[#409CFF] shrink-0">
                          {c.caseNumber}
                        </span>
                        <span className="font-medium text-[#1D1D1F] dark:text-[#F5F5F7] truncate">{c.title}</span>
                      </div>
                      <div className="flex items-center gap-3 text-xs text-[#6E6E73] dark:text-[#98989D] shrink-0">
                        <span>{getWorkflowStateLabel(c.caseTypeId, c.workflowState)}</span>
                        <span className="font-mono tabular-nums">{getAmountDisplay(c)}</span>
                        <ChevronRight className="w-4 h-4 text-[#C7C7CC] dark:text-[#48484A]" />
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
