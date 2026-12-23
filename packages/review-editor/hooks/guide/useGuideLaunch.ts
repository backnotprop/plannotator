import type { AgentCapabilities } from '@plannotator/ui/types';
import type { AgentLaunchParams } from '@plannotator/ui/hooks/useAgentJobs';
import { useEffect } from 'react';
import { useAgentSettings } from '@plannotator/ui/hooks/useAgentSettings';
import { useEngineChoices } from '@plannotator/ui/hooks/useEngineChoices';
import { antigravityEffortChoices, markerModelChoices, markerModelInUse } from '@plannotator/ui/hooks/useLaunchConfig';
import { useModelCatalogs, type ModelCatalogs } from '@plannotator/ui/hooks/useModelCatalogs';
import type { ReviewEngine } from '@plannotator/ui/hooks/useAgentSettings';
import { REVIEW_ENGINE_LABEL } from '@plannotator/ui/components/AgentsTab';

export const GUIDE_ENGINES = Object.keys(REVIEW_ENGINE_LABEL) as ReviewEngine[];

// Marker-engine fallbacks until the server delivers the live catalogs on the
// capability entries (mirrors AgentsTab's fallbacks).
const CURSOR_FALLBACK = [{ value: 'auto', label: 'Auto' }];
const OPENCODE_FALLBACK = [{ value: '', label: 'Default' }];
const PI_FALLBACK = [{ value: '', label: 'Default' }];
const COPILOT_FALLBACK = [{ value: '', label: 'Default' }];

export type GuideModelOption = { value: string; label: string };

export interface GuideLaunchState {
  /** The persisted agent settings bundle (pickers read/write through this). */
  settings: ReturnType<typeof useAgentSettings>;
  /** Claude / Codex model catalogs (discovered from the installed CLIs). */
  catalogs: ModelCatalogs;
  guideAvailable: boolean;
  availableEngines: ReviewEngine[];
  /** Effective engine: the persisted choice, snapped to an available one. */
  engine: ReviewEngine;
  cursorOptions: GuideModelOption[];
  opencodeOptions: GuideModelOption[];
  piOptions: GuideModelOption[];
  copilotOptions: GuideModelOption[];
  antigravityOptions: GuideModelOption[];
  antigravityEffortOptions: GuideModelOption[];
  effectiveCursorModel: string;
  effectiveOpencodeModel: string;
  effectivePiModel: string;
  effectiveCopilotModel: string;
  effectiveAntigravityModel: string;
  effectiveAntigravityEffort: string;
  /** Whether a guide launch can be attempted at all on this machine. */
  canLaunch: boolean;
  /** Build the launch params for the current effective engine + models.
   *  `instructions` is the caller's LIVE textarea value (GuideEmptyState),
   *  sent so a just-typed preference can never race the server-side save;
   *  callers without an editor (GuideView Regenerate) pass nothing and the
   *  server applies its stored standing instructions. */
  buildParams: (instructions?: string) => AgentLaunchParams;
}

/**
 * Shared guide-launch defaults: resolves the persisted engine/model settings
 * against the live capability catalogs and builds the exact AgentLaunchParams
 * shape the server expects (one shape per engine, mirroring AgentsTab's
 * buildGuideLaunch). Used by GuideEmptyState's Generate button and by
 * GuideView's "Regenerate" hint on an outdated saved guide, so both launch
 * surfaces stay in lockstep.
 */
export function useGuideLaunch(
  capabilities: AgentCapabilities | null,
  /** Fetch the guide engine's model catalog. Off where no launch is offered
   *  (viewing a guide that is not outdated), so merely reading a saved guide
   *  never spawns a CLI. */
  { loadModels = true }: { loadModels?: boolean } = {},
): GuideLaunchState {
  const catalogs = useModelCatalogs(capabilities);
  const settings = useAgentSettings(catalogs);
  const {
    guideEngine,
    guideClaudeModel,
    guideClaudeEffort,
    guideCodexModel,
    guideCodexReasoning,
    guideCursorModel,
    guideOpencodeModel,
    guidePiModel,
    guidePiThinking,
    guideCopilotModel,
    guideAntigravityModel,
    guideAntigravityEffort,
  } = settings;

  const providerAvailable = (id: string) =>
    capabilities?.providers.some((p) => p.id === id && p.available) ?? false;
  const guideAvailable = providerAvailable('guide');
  const availableEngines = GUIDE_ENGINES.filter(providerAvailable);
  // A persisted engine can be unavailable on this machine — fall back to the
  // first available one rather than a dead selection.
  const engine: ReviewEngine = providerAvailable(guideEngine) ? guideEngine : (availableEngines[0] ?? guideEngine);
  // An engine whose lists come from its own session (Antigravity) is asked only once picked here.
  const listed = useEngineChoices(capabilities, loadModels ? engine : '');
  const loadCatalog = catalogs.load;
  useEffect(() => {
    if (loadModels) loadCatalog(engine);
  }, [loadModels, loadCatalog, engine]);

  // Marker model catalogs are discovered server-side and delivered on the
  // capability entry; fall back to the engine-default option until then.
  // Mirrors AgentsTab's per-engine catalog semantics exactly: opencode/pi
  // PREPEND their engine-managed "Default" ('' value) to the discovered list —
  // the discovered catalogs are real models only, and dropping Default left a
  // saved-default user with a blank pill and no way back after picking a
  // concrete model. Cursor REPLACES: its discovered list natively includes
  // 'auto', so prepending would duplicate it.
  const markerModels = (id: 'cursor' | 'opencode' | 'pi' | 'copilot', fallback: GuideModelOption[]): GuideModelOption[] => {
    const models = listed?.providers.find((p) => p.id === id)?.models;
    if (!models || models.length === 0) return fallback;
    const discovered = models.map((m) => ({ value: m.id, label: m.label }));
    return id === 'cursor' ? discovered : [...fallback, ...discovered];
  };

  const cursorOptions = markerModels('cursor', CURSOR_FALLBACK);
  const opencodeOptions = markerModels('opencode', OPENCODE_FALLBACK);
  const piOptions = markerModels('pi', PI_FALLBACK);
  const copilotOptions = markerModels('copilot', COPILOT_FALLBACK);
  const antigravityOptions = markerModelChoices(listed, 'antigravity');
  const antigravityEffortOptions = antigravityEffortChoices(listed);

  // A stale saved model id is reconciled at read time: if it's not in the
  // current catalog, fall back to the catalog's first entry rather than
  // POSTing a dead model id to the server. ('' / Default is present in the
  // opencode/pi catalogs after the prepend above, so a saved '' stays valid.)
  const effectiveModel = (saved: string, options: GuideModelOption[]): string =>
    options.some((o) => o.value === saved) ? saved : (options[0]?.value ?? saved);

  const effectiveCursorModel = effectiveModel(guideCursorModel, cursorOptions);
  const effectiveOpencodeModel = effectiveModel(guideOpencodeModel, opencodeOptions);
  const effectivePiModel = effectiveModel(guidePiModel, piOptions);
  const effectiveCopilotModel = effectiveModel(guideCopilotModel, copilotOptions);
  const effectiveAntigravityModel = markerModelInUse(guideAntigravityModel, antigravityOptions);
  const effectiveAntigravityEffort = markerModelInUse(guideAntigravityEffort, antigravityEffortOptions);

  // Config shapes mirror AgentsTab's buildGuideLaunch exactly — one shape
  // per engine, so the server sees identical launches from every surface.
  // Extra instructions (#1265) are server-stored; only the launch page's
  // live editor value rides the body (explicit wins server-side), so a
  // surface without an editor omits the field and the server applies the
  // stored standing instructions itself.
  const buildParams = (instructions?: string): AgentLaunchParams => {
    const live = instructions?.trim();
    const params = buildEngineParams();
    return live ? { ...params, instructions: live } : params;
  };

  const buildEngineParams = (): AgentLaunchParams =>
    engine === 'cursor'
      ? {
          provider: 'guide',
          label: 'Guided Review',
          engine: 'cursor',
          ...(effectiveCursorModel && effectiveCursorModel.toLowerCase() !== 'auto' ? { model: effectiveCursorModel } : {}),
        }
      : engine === 'opencode'
        ? {
            provider: 'guide',
            label: 'Guided Review',
            engine: 'opencode',
            ...(effectiveOpencodeModel ? { model: effectiveOpencodeModel } : {}),
          }
        : engine === 'pi'
          ? {
              provider: 'guide',
              label: 'Guided Review',
              engine: 'pi',
              ...(effectivePiModel ? { model: effectivePiModel } : {}),
              thinking: guidePiThinking,
            }
          : engine === 'copilot'
            ? {
                provider: 'guide',
                label: 'Guided Review',
                engine: 'copilot',
                ...(effectiveCopilotModel ? { model: effectiveCopilotModel } : {}),
              }
            : engine === 'antigravity'
              ? {
                  provider: 'guide',
                  label: 'Guided Review',
                  engine: 'antigravity',
                  ...(effectiveAntigravityModel ? { model: effectiveAntigravityModel } : {}),
                  ...(antigravityEffortOptions.length > 0 && effectiveAntigravityEffort ? { thinking: effectiveAntigravityEffort } : {}),
                }
              : {
                provider: 'guide',
                label: 'Guided Review',
                engine,
                model: engine === 'claude' ? guideClaudeModel : guideCodexModel,
                ...(engine === 'claude'
                  ? { effort: guideClaudeEffort }
                  : { reasoningEffort: guideCodexReasoning }),
              };

  // Claude/Codex launches wait for their catalog to settle so a launch never
  // uses an unresolved pick (the catalog always settles; fallback on failure).
  const modelsReady = engine === 'claude' || engine === 'codex' ? catalogs[engine].settled : true;

  return {
    settings,
    catalogs,
    guideAvailable,
    availableEngines,
    engine,
    cursorOptions,
    opencodeOptions,
    piOptions,
    copilotOptions,
    antigravityOptions,
    antigravityEffortOptions,
    effectiveCursorModel,
    effectiveOpencodeModel,
    effectivePiModel,
    effectiveCopilotModel,
    effectiveAntigravityModel,
    effectiveAntigravityEffort,
    canLaunch: guideAvailable && availableEngines.length > 0 && modelsReady,
    buildParams,
  };
}
