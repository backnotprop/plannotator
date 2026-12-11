import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Origin } from '@plannotator/core/agents';
import {
  findSessionBridge,
  getAIProviderSettings,
  resolveAIProviderSelection,
  resolveAIModelForProvider,
  saveAIProviderSelection,
  savePreferredModel,
  type AIProviderOption,
} from '../utils/aiProvider';

/**
 * Shared AI provider/model/reasoning-effort selection state for the plan and
 * code-review apps. Previously each App.tsx kept its own copy of this logic,
 * which drifted (e.g. a per-model effort fix landed in one app but not the
 * other). This owns the config logic in one place:
 *
 * - initial selection from saved settings,
 * - auto-resolving provider/model once capabilities load,
 * - per-model reasoning effort (a level set on one model never leaks to another),
 * - persistence of the provider/model choice.
 *
 * It deliberately does NOT reset the AI session: `useAIChat` needs `aiConfig`,
 * and its `resetSession` in turn would depend on this hook — a cycle. So the
 * caller composes the reset (`applyConfigChange(c); resetSession()`), keeping
 * session lifecycle with the app and config logic here.
 */
export interface AIProviderConfig {
  providerId: string | null;
  model: string | null;
  reasoningEffort: string | null;
}

interface UseAIProviderConfigOptions {
  providers: AIProviderOption[];
  defaultProvider: string | null;
  available: boolean;
  origin: Origin | null | undefined;
  /**
   * Tab storage key for the page-only provider pick (`persist: false`), so a
   * reload of the same review keeps it (the restored chat's AI session belongs
   * to that provider). Null until known, or absent: kept in memory only.
   */
  pagePickKey?: string | null;
}

function readPagePick(key: string | null | undefined): string | null {
  if (!key) return null;
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePagePick(key: string | null | undefined, providerId: string | null): void {
  if (!key) return;
  try {
    if (providerId) window.sessionStorage.setItem(key, providerId);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Blocked or full storage: the pick still holds for this page.
  }
}

export function useAIProviderConfig({
  providers,
  defaultProvider,
  available,
  origin,
  pagePickKey,
}: UseAIProviderConfigOptions) {
  const [aiConfig, setAiConfig] = useState(() => {
    const saved = getAIProviderSettings();
    const pid = saved.providerId;
    return {
      providerId: pid,
      model: pid ? (saved.preferredModels[pid] ?? null) : null,
      reasoningEffort: null as string | null,
      // Reasoning effort is tracked per model so switching models can't carry a
      // stale (possibly unsupported) level across to a different model.
      reasoningEffortByModel: {} as Record<string, string>,
    };
  });

  // A provider picked for this page only (`applyConfigChange(..., { persist:
  // false })`): never written to the cookie, but kept across capability
  // refreshes so the resolver does not flip back.
  const sessionPickRef = useRef<string | null>(null);
  const loadedPickKeyRef = useRef<string | null>(null);
  const pagePickKeyRef = useRef(pagePickKey);
  pagePickKeyRef.current = pagePickKey;
  // Whether the resolver below has run on a provider list yet. Until it has,
  // the selection is still the saved one from the cookie.
  const [resolved, setResolved] = useState(false);

  // Auto-resolve provider/model once capabilities are known.
  useEffect(() => {
    if (pagePickKey && loadedPickKeyRef.current !== pagePickKey) {
      loadedPickKeyRef.current = pagePickKey;
      sessionPickRef.current ??= readPagePick(pagePickKey);
    }
    if (!available || providers.length === 0) return;
    const saved = getAIProviderSettings();
    const sessionPick = sessionPickRef.current
      ? providers.find(p => p.id === sessionPickRef.current) ?? null
      : null;
    const selection = sessionPick
      ? { providerId: sessionPick.id, model: resolveAIModelForProvider(sessionPick, saved.preferredModels) }
      : resolveAIProviderSelection({
          providers,
          origin,
          settings: saved,
          serverDefaultProvider: defaultProvider,
        });

    setAiConfig(prev => {
      if (prev.providerId === selection.providerId && prev.model === selection.model) return prev;
      return {
        ...prev,
        providerId: selection.providerId,
        model: selection.model,
        reasoningEffort: selection.model ? (prev.reasoningEffortByModel[selection.model] ?? null) : null,
      };
    });
    setResolved(true);
  }, [available, providers, defaultProvider, origin, pagePickKey]);

  // Update the selection (provider/model/effort). Does NOT reset the session —
  // the caller composes that (see the cycle note above).
  const applyConfigChange = useCallback(
    (
      config: { providerId?: string | null; model?: string | null; reasoningEffort?: string | null },
      options?: { persist?: boolean },
    ) => {
      const persist = options?.persist !== false;
      if (!persist && config.providerId) {
        sessionPickRef.current = config.providerId;
        writePagePick(pagePickKeyRef.current, config.providerId);
      } else if (persist && config.providerId !== undefined) {
        sessionPickRef.current = null;
        writePagePick(pagePickKeyRef.current, null);
      }
      // A model or effort change on a provider picked for this page only:
      // remember the model for that provider, as any model pick is, but never
      // make the provider itself the saved default.
      const pagePick = persist && config.providerId === undefined ? sessionPickRef.current : null;
      setAiConfig(prev => {
        const saved = getAIProviderSettings();
        const providerId = config.providerId !== undefined ? config.providerId : prev.providerId;
        const providerChanged = config.providerId !== undefined && config.providerId !== prev.providerId;
        const provider = providers.find(p => p.id === providerId) ?? null;
        const model = providerChanged
          ? (config.model !== undefined ? config.model : resolveAIModelForProvider(provider, saved.preferredModels))
          : (config.model !== undefined ? config.model : prev.model);
        // Per-model reasoning effort: record an explicit change against the
        // current model, then derive the effective level from the (possibly new)
        // model — so a provider/model switch never carries a stale level across.
        const reasoningEffortByModel = { ...prev.reasoningEffortByModel };
        if (config.reasoningEffort !== undefined && prev.model) {
          if (config.reasoningEffort === null) delete reasoningEffortByModel[prev.model];
          else reasoningEffortByModel[prev.model] = config.reasoningEffort;
        }
        const reasoningEffort = model ? (reasoningEffortByModel[model] ?? null) : null;
        const next = { ...prev, providerId, model, reasoningEffort, reasoningEffortByModel };
        // Only an explicit model pick is persisted. A resolver-derived model
        // (e.g. the static fallback a lazily-discovered provider advertises
        // before activation) must never overwrite the user's saved preference
        // — the session request may fall back, the cookie may not.
        if (persist && pagePick && pagePick === next.providerId) {
          if (config.model !== undefined && next.providerId && next.model) savePreferredModel(next.providerId, next.model);
        } else if (persist) {
          saveAIProviderSelection({
            providerId: next.providerId,
            model: config.model !== undefined ? next.model : null,
            origin,
            settings: saved,
          });
        }
        return next;
      });
    },
    [providers, origin],
  );

  // With "Ask this session" offered, the session is what shows (and what a
  // question would go to) until the resolver has run: the saved provider must
  // not paint for a frame before the selection settles on the session.
  const sessionBridge = findSessionBridge(providers);
  const shownConfig = useMemo(
    () => !resolved && sessionBridge && aiConfig.providerId !== sessionBridge.id
      ? { ...aiConfig, providerId: sessionBridge.id, model: null, reasoningEffort: null }
      : aiConfig,
    [resolved, sessionBridge, aiConfig],
  );

  // The selection is the person's own pick for this page (made here, or
  // restored after a reload of the same review), not the resolver's default.
  const providerPicked = !!shownConfig.providerId && shownConfig.providerId === sessionPickRef.current;

  return { aiConfig: shownConfig, applyConfigChange, providerPicked };
}
