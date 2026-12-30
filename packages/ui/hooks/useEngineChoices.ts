import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentCapabilities } from '../types';

/**
 * Model and effort lists for an engine that reports them only from its own
 * session (Antigravity, over ACP): the server starts the agent to read them,
 * so nothing is asked until a person picks the engine in the Agents tab
 * (`POST /api/agents/engine-choices?engine=<id>`). The capabilities response
 * lists such an engine as available with no models; until the lists arrive
 * the picker offers only "Default". One request per engine per page; a failed
 * one is forgotten, so the next pick asks again.
 */
export interface EngineChoices {
  models: { id: string; label: string }[];
  efforts: { id: string; label: string }[];
}

/** Engines whose lists come only from this request. */
export const LAZY_CHOICE_ENGINES: ReadonlySet<string> = new Set(['antigravity']);

const loads = new Map<string, Promise<EngineChoices | null>>();

function isChoiceList(value: unknown): value is { id: string; label: string }[] {
  return Array.isArray(value) && value.every((v) => v && typeof v.id === 'string' && typeof v.label === 'string');
}

export function loadEngineChoices(engine: string): Promise<EngineChoices | null> {
  let load = loads.get(engine);
  if (!load) {
    const failed = (): null => {
      loads.delete(engine);
      return null;
    };
    load = fetch(`/api/agents/engine-choices?engine=${encodeURIComponent(engine)}`, { method: 'POST' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => (data && isChoiceList(data.models) && isChoiceList(data.efforts) ? { models: data.models, efforts: data.efforts } : failed()))
      .catch(failed);
    loads.set(engine, load);
  }
  return load;
}

/** Test seam: forget loaded lists. */
export function __resetEngineChoicesForTests(): void {
  loads.clear();
}

/**
 * The capabilities with the picked engine's lists filled in once they are
 * read. `picked` is the engine the Agents tab shows; only a lazy engine that
 * is available is asked for, and only while it is picked.
 */
export function useEngineChoices(capabilities: AgentCapabilities | null, picked: string): AgentCapabilities | null {
  const [loaded, setLoaded] = useState<Record<string, EngineChoices>>({});
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const available = capabilities?.providers.some((p) => p.id === picked && p.available) ?? false;
  const reported = (capabilities?.providers.find((p) => p.id === picked)?.models?.length ?? 0) > 0;
  useEffect(() => {
    if (!LAZY_CHOICE_ENGINES.has(picked) || !available || reported) return;
    void loadEngineChoices(picked).then((choices) => {
      if (choices && mounted.current) setLoaded((prev) => ({ ...prev, [picked]: choices }));
    });
  }, [picked, available, reported]);

  return useMemo(() => {
    if (!capabilities || Object.keys(loaded).length === 0) return capabilities;
    return {
      ...capabilities,
      providers: capabilities.providers.map((p) => {
        const choices = loaded[p.id];
        if (!choices || (p.models?.length ?? 0) > 0) return p;
        return { ...p, models: choices.models, ...(choices.efforts.length > 0 ? { efforts: choices.efforts } : {}) };
      }),
    };
  }, [capabilities, loaded]);
}
