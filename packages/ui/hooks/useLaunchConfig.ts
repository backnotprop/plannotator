import { useCallback, useEffect, useMemo, useState } from 'react';
import { GUIDE_ENGINE_LABEL } from '@plannotator/core/guide';
import {
  EFFORT_LABELS,
  effortSelectOptions,
  modelFallbackNotice,
  modelLabel,
  modelSelectOptions,
  PI_THINKING_LEVELS,
} from '@plannotator/core/model-catalog';
import type { AgentCapabilities } from '../types';
import { useAgentSettings, type ReviewEngine } from './useAgentSettings';
import { useModelCatalogs, type ModelCatalogs } from './useModelCatalogs';
import { useEngineChoices } from './useEngineChoices';
import type { AgentLaunchParams } from './useAgentJobs';

export type LaunchKind = 'review' | 'guide';
export type LaunchChoice = { value: string; label: string };

const PI_THINKING_SHORT_LABELS: Record<string, string> = { minimal: 'Min', medium: 'Med' };
export const PI_THINKING: LaunchChoice[] = PI_THINKING_LEVELS
  .filter((level) => level !== 'max')
  .map((level) => ({ value: level, label: PI_THINKING_SHORT_LABELS[level] ?? EFFORT_LABELS[level] ?? level }));

export const ENGINE_ORDER: ReviewEngine[] = ['claude', 'codex', 'cursor', 'opencode', 'pi', 'copilot', 'antigravity'];

/** Engines that run code reviews but never a Guided Review. */
const REVIEW_ONLY_ENGINES: ReadonlySet<ReviewEngine> = new Set(['antigravity']);

type MarkerEngine = 'cursor' | 'opencode' | 'pi' | 'copilot' | 'antigravity';
const MARKER_FALLBACK: Record<MarkerEngine, LaunchChoice[]> = {
  cursor: [{ value: 'auto', label: 'Auto' }],
  opencode: [{ value: '', label: 'Default' }],
  pi: [{ value: '', label: 'Default' }],
  copilot: [{ value: '', label: 'Default' }],
  antigravity: [{ value: '', label: 'Default' }],
};

/** Antigravity's efforts as its own session reports them, after its default; none reported: no effort choice. */
export function antigravityEffortChoices(capabilities: AgentCapabilities | null): LaunchChoice[] {
  const reported = (capabilities?.providers.find((p) => p.id === 'antigravity')?.efforts ?? []).map((e) => ({ value: e.id, label: e.label }));
  return reported.length > 0 ? [{ value: '', label: 'Default' }, ...reported] : [];
}

export function markerModelChoices(capabilities: AgentCapabilities | null, engine: MarkerEngine): LaunchChoice[] {
  const discovered = (capabilities?.providers.find((p) => p.id === engine)?.models ?? []).map((m) => ({ value: m.id, label: m.label }));
  if (discovered.length === 0) return MARKER_FALLBACK[engine];
  return engine === 'cursor' ? discovered : [...MARKER_FALLBACK[engine], ...discovered];
}

export function markerModelInUse(saved: string, choices: LaunchChoice[]): string {
  return choices.some((c) => c.value === saved) ? saved : (choices[0]?.value ?? saved);
}

/**
 * One review the dropdown offers (the server's ReviewProfileEntry): the built-in
 * default, or a skill (the person's own or the repository's) with the tag `from`
 * that says where it comes from.
 */
export type LaunchProfile = {
  id: string;
  label: string;
  default?: boolean;
} & ({ source: 'builtin' } | { source: 'user' | 'repo'; from: string });

export interface LaunchSide {
  kind: LaunchKind;
  available: boolean;
  engines: ReviewEngine[];
  engine: ReviewEngine;
  setEngine: (engine: ReviewEngine) => void;
  models: LaunchChoice[] | null;
  model: string;
  setModel: (model: string) => void;
  effortName: string;
  efforts: LaunchChoice[];
  effort: string;
  setEffort: (effort: string) => void;
  fast: { value: boolean; set: (value: boolean) => void } | null;
  notice: string | null;
  catalogEngine: 'claude' | 'codex' | null;
  experimental: boolean;
  ready: boolean;
  summary: string;
  buildParams: (extra?: { instructions?: string }) => AgentLaunchParams;
}

export interface LaunchConfig {
  review: LaunchSide;
  guide: LaunchSide;
  /** The capabilities with lists read on pick filled in (useEngineChoices). */
  capabilities: AgentCapabilities | null;
  catalogs: ModelCatalogs;
  profiles: LaunchProfile[];
  profileId: string;
  setProfileId: (id: string) => void;
  refreshProfiles: () => void;
  addProfile: (profile: LaunchProfile) => void;
}

const BUILTIN_PROFILE = 'builtin:default';

function effortWord(value: string): string {
  return EFFORT_LABELS[value] ?? value;
}

export function launchSummary(parts: Array<string | null | undefined | false>): string {
  return parts.filter((p): p is string => !!p).join(' · ');
}

export function useLaunchConfig(
  capabilities: AgentCapabilities | null,
  { guideLaunchable = true }: { guideLaunchable?: boolean } = {},
): LaunchConfig {
  const catalogs = useModelCatalogs(capabilities);
  const s = useAgentSettings(catalogs);
  const providerOn = useCallback(
    (id: string) => capabilities?.providers.some((p) => p.id === id && p.available) ?? false,
    [capabilities],
  );
  const engines = useMemo(() => ENGINE_ORDER.filter(providerOn), [providerOn]);
  const guideEngines = useMemo(() => engines.filter((e) => !REVIEW_ONLY_ENGINES.has(e)), [engines]);
  const pick = (saved: ReviewEngine, from: ReviewEngine[]) => (from.includes(saved) ? saved : (from[0] ?? saved));
  const reviewEngine = pick(s.reviewEngine, engines);
  const guideEngine = pick(s.guideEngine, guideEngines);

  // An engine whose lists come from its own session (Antigravity) is asked only once picked here.
  const listed = useEngineChoices(capabilities, reviewEngine);

  const loadCatalog = catalogs.load;
  useEffect(() => loadCatalog(reviewEngine), [loadCatalog, reviewEngine]);
  useEffect(() => loadCatalog(guideEngine), [loadCatalog, guideEngine]);

  const [profiles, setProfiles] = useState<LaunchProfile[]>([{ id: BUILTIN_PROFILE, label: 'Default', source: 'builtin', default: true }]);
  const [profilesLoaded, setProfilesLoaded] = useState(false);
  const refreshProfiles = useCallback(() => {
    fetch('/api/agents/review-profiles')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.profiles) && d.profiles.length > 0) setProfiles(d.profiles);
      })
      .catch(() => {})
      .finally(() => setProfilesLoaded(true));
  }, []);
  useEffect(() => {
    if (capabilities?.available) refreshProfiles();
  }, [capabilities?.available, refreshProfiles]);
  const addProfile = useCallback((profile: LaunchProfile) => {
    setProfiles((prev) => (prev.some((p) => p.id === profile.id) ? prev : [...prev, profile]));
  }, []);
  const profileId = profiles.some((p) => p.id === s.reviewProfileId) ? s.reviewProfileId : BUILTIN_PROFILE;
  const profileReady = profilesLoaded || s.reviewProfileId === BUILTIN_PROFILE;

  const side = (kind: LaunchKind): LaunchSide => {
    const guide = kind === 'guide';
    const engine = guide ? guideEngine : reviewEngine;
    const engineName = GUIDE_ENGINE_LABEL[engine] ?? engine;
    const setEngine = guide ? s.setGuideEngine : s.setReviewEngine;
    const sideEngines = guide ? guideEngines : engines;
    const available = sideEngines.length > 0 && (!guide || (providerOn('guide') && guideLaunchable));
    const base = { kind, available, engines: sideEngines, engine, setEngine };

    if (engine === 'claude' || engine === 'codex') {
      const catalog = catalogs[engine];
      const savedModel = guide
        ? (engine === 'claude' ? s.savedModels.guideClaude : s.savedModels.guideCodex)
        : (engine === 'claude' ? s.savedModels.claude : s.savedModels.codex);
      const model = engine === 'claude' ? (guide ? s.guideClaudeModel : s.claudeModel) : (guide ? s.guideCodexModel : s.codexModel);
      const setModel = engine === 'claude' ? (guide ? s.setGuideClaudeModel : s.setClaudeModel) : (guide ? s.setGuideCodexModel : s.setCodexModel);
      const effort = engine === 'claude' ? (guide ? s.guideClaudeEffort : s.claudeEffort) : (guide ? s.guideCodexReasoning : s.codexReasoning);
      const setEffort = engine === 'claude' ? (guide ? s.setGuideClaudeEffort : s.setClaudeEffort) : (guide ? s.setGuideCodexReasoning : s.setCodexReasoning);
      const efforts = catalog.settled ? effortSelectOptions(catalog.models, model) : [];
      const fastOffered = !guide && engine === 'codex' && catalog.models.find((m) => m.id === model)?.fastMode === true;
      const fastOn = fastOffered && s.codexFast;
      const label = model ? modelLabel(catalog.models, model).replace(/ \(latest\)$/, '') : 'Default';
      const effortField = engine === 'claude' ? 'effort' : 'reasoningEffort';
      return {
        ...base,
        models: catalog.settled ? modelSelectOptions(catalog.models, model) : null,
        model,
        setModel,
        effortName: engine === 'claude' ? 'Effort' : 'Reasoning',
        efforts,
        effort,
        setEffort,
        fast: fastOffered ? { value: s.codexFast, set: s.setCodexFast } : null,
        notice: catalog.settled ? modelFallbackNotice(savedModel, catalog.models, model, engineName) : null,
        catalogEngine: engine,
        experimental: false,
        ready: available && catalog.settled && (guide || profileReady),
        summary: launchSummary([engineName, label, efforts.length > 0 && effort ? effortWord(effort) : null, fastOn && 'Fast']),
        buildParams: (extra) => ({
          provider: guide ? 'guide' : engine,
          label: guide ? 'Guided Review' : 'Code Review',
          ...(guide ? { engine } : {}),
          model,
          ...(efforts.length > 0 || !catalog.settled ? { [effortField]: effort } : {}),
          ...(fastOn ? { fastMode: true } : {}),
          ...(!guide && profileId !== BUILTIN_PROFILE ? { reviewProfileId: profileId } : {}),
          ...(guide && extra?.instructions?.trim() ? { instructions: extra.instructions.trim() } : {}),
        }),
      };
    }

    const marker = engine as MarkerEngine;
    const choices = markerModelChoices(listed, marker);
    const savedKey = `${guide ? 'guide' : ''}${guide ? marker.charAt(0).toUpperCase() + marker.slice(1) : marker}` as keyof typeof s.savedModels;
    const saved = s.savedModels[savedKey];
    const model = markerModelInUse(saved, choices);
    const setModel = {
      cursor: guide ? s.setGuideCursorModel : s.setCursorModel,
      opencode: guide ? s.setGuideOpencodeModel : s.setOpencodeModel,
      pi: guide ? s.setGuidePiModel : s.setPiModel,
      copilot: guide ? s.setGuideCopilotModel : s.setCopilotModel,
      antigravity: s.setAntigravityModel,
    }[marker];
    const agy = marker === 'antigravity';
    const agyEfforts = agy ? antigravityEffortChoices(listed) : [];
    const agyEffort = markerModelInUse(s.antigravityEffort, agyEfforts);
    const thinking = agy ? agyEffort : guide ? s.guidePiThinking : s.piThinking;
    const setThinking = agy ? s.setAntigravityEffort : guide ? s.setGuidePiThinking : s.setPiThinking;
    const discovered = (listed?.providers.find((p) => p.id === marker)?.models ?? []).length > 0;
    const label = choices.find((c) => c.value === model)?.label ?? (model || 'Default');
    const sendModel = model && !(marker === 'cursor' && model.toLowerCase() === 'auto');
    const efforts = marker === 'pi' ? PI_THINKING : agyEfforts;
    const effortLabel = agy ? agyEfforts.find((e) => e.value === agyEffort && e.value)?.label : marker === 'pi' && thinking ? effortWord(thinking) : null;
    return {
      ...base,
      models: choices,
      model,
      setModel,
      effortName: agy ? 'Effort' : 'Thinking',
      efforts,
      effort: efforts.length > 0 ? thinking : '',
      setEffort: efforts.length > 0 ? setThinking : () => {},
      fast: null,
      notice: discovered
        ? modelFallbackNotice(saved, choices.map((c) => ({ id: c.value, label: c.label })), model, engineName)
        : null,
      catalogEngine: null,
      experimental: true,
      ready: available && (guide || profileReady),
      summary: launchSummary([engineName, label, effortLabel]),
      buildParams: (extra) => ({
        provider: guide ? 'guide' : marker,
        label: guide ? 'Guided Review' : 'Code Review',
        ...(guide ? { engine: marker } : {}),
        ...(sendModel ? { model } : {}),
        ...(marker === 'pi' || (agy && agyEfforts.length > 0 && agyEffort) ? { thinking } : {}),
        ...(!guide && profileId !== BUILTIN_PROFILE ? { reviewProfileId: profileId } : {}),
        ...(guide && extra?.instructions?.trim() ? { instructions: extra.instructions.trim() } : {}),
      }),
    };
  };

  return {
    review: side('review'),
    guide: side('guide'),
    capabilities: listed,
    catalogs,
    profiles,
    profileId,
    setProfileId: s.setReviewProfileId,
    refreshProfiles,
    addProfile,
  };
}
