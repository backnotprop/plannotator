/**
 * The window's copy of each open local space: the Inbox's log is the one truth; here is its fold, kept by the
 * contract's `apply`. The first read takes the state and every event; after that the stream's `event: spaces` says a
 * newer seq exists, and the page asks only for what came after its own (`?since=`), as it does after a reconnect. A
 * burst of frames makes one read at a time, plus at most one more. Memory holds the spaces open lately (`KEEP`); one
 * dropped is read again when opened.
 */
import { apply, type PlanState, type Recorded } from '@plannotator/shared/inbox/spaces/fold';
import type { SpaceRead } from './spacesApi';

export interface SpaceEntry {
  state: PlanState | null;
  events: readonly Recorded[];
  origin: string | null;
  damaged: SpaceRead['damaged'] | null;
  /** The last read failed: `not_found`, or the failure's words. */
  error: string | null;
}

const KEEP = 8;
const EMPTY: SpaceEntry = { state: null, events: [], origin: null, damaged: null, error: null };

export function createSpaceStore(read: (id: string, since: number) => Promise<SpaceRead>) {
  const entries = new Map<string, SpaceEntry>();
  const watchers = new Map<string, Set<() => void>>();
  const busy = new Map<string, Promise<void>>();
  const again = new Set<string>();

  const set = (id: string, entry: SpaceEntry) => {
    entries.delete(id);
    entries.set(id, entry);
    for (const old of entries.keys()) {
      if (entries.size <= KEEP) break;
      if (!watchers.get(old)?.size) entries.delete(old);
    }
    for (const watcher of watchers.get(id) ?? []) watcher();
  };

  const fold = (entry: SpaceEntry, answer: SpaceRead): SpaceEntry | null => {
    let state = entry.state;
    const events = [...entry.events];
    for (const recorded of answer.events) {
      if (state && recorded.seq <= state.seq) continue;
      const next = apply(state ?? undefined, recorded);
      if (!next.ok) return null;
      state = next.state;
      events.push(recorded);
    }
    return { state, events, origin: answer.origin_thread_id, damaged: answer.damaged ?? null, error: null };
  };

  const pull = (id: string): Promise<void> => {
    const running = busy.get(id);
    if (running) {
      again.add(id);
      return running;
    }
    const run = (async () => {
      try {
        const entry = entries.get(id) ?? EMPTY;
        const since = entry.state?.seq ?? 0;
        const answer = await read(id, since);
        // A gap or a log that no longer folds onto this copy: read it whole once.
        const next = since > 0 ? (fold(entry, answer) ?? fold(EMPTY, await read(id, 0))) : fold(EMPTY, answer);
        set(id, next ?? { ...EMPTY, error: 'This space could not be read.' });
      } catch (cause) {
        const code = (cause as { code?: unknown }).code;
        set(id, { ...(entries.get(id) ?? EMPTY), error: code === 'not_found' ? 'not_found' : 'This space could not be read.' });
      } finally {
        busy.delete(id);
        if (again.delete(id)) void pull(id);
      }
    })();
    busy.set(id, run);
    return run;
  };

  return {
    get: (id: string): SpaceEntry | undefined => entries.get(id),
    watch(id: string, watcher: () => void): () => void {
      const set = watchers.get(id) ?? new Set();
      watchers.set(id, set);
      set.add(watcher);
      if (!entries.has(id)) void pull(id);
      return () => void set.delete(watcher);
    },
    /** The stream heard `{ id, seq }`, or reconnected (`null`: every watched space catches up). */
    heard(heard: { id: string; seq: number } | null): void {
      if (heard === null) {
        for (const [id, set] of watchers) if (set.size > 0 && entries.has(id)) void pull(id);
        return;
      }
      const seq = entries.get(heard.id)?.state?.seq;
      if (seq !== undefined && heard.seq > seq) void pull(heard.id);
    },
    pull,
  };
}
