/**
 * The window's copy of each open space. The log on the computer that keeps it is the one truth: a read answers its
 * folded `state` and one page of events (`eventsPage`), and the copy holds that state and the newest page, with a count
 * of the earlier events it has not read (`loadEarlier` reads them a page at a time). Afterwards it asks only for what came
 * after its last event (`?since=`), page after page until nothing is left, on a nudge (`event: spaces`), a reconnect and
 * each time the space comes on screen. Only spaces on screen are read; one read at a time per space, plus at most one
 * more. Memory holds the spaces open lately (`KEEP`), each trimmed to its newest page once it leaves the screen.
 */
import type { PlanState, Recorded } from '@plannotator/shared/inbox/spaces/fold';
import type { SpaceRead } from './spacesApi';

export interface SpaceEntry {
  state: PlanState | null;
  /** The newest events held, in order, with no gap. */
  events: readonly Recorded[];
  /** How many events come before `events` and are not held. */
  earlier: number;
  origin: string | null;
  damaged: SpaceRead['damaged'] | null;
  /** The last read failed: `not_found`, or the failure's words. */
  error: string | null;
}

export type SpaceReader = (id: string, page?: { since?: number; limit?: number }) => Promise<SpaceRead>;

const KEEP = 8;
export const PAGE = 200;
const RETRY_MS = [1000, 3000, 10_000];
const EMPTY: SpaceEntry = { state: null, events: [], earlier: 0, origin: null, damaged: null, error: null };

const lastSeq = (entry: SpaceEntry | undefined): number | null => (entry?.state ? (entry.events.at(-1)?.seq ?? entry.state.seq) : null);

export function createSpaceStore(read: SpaceReader, later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms)) {
  const entries = new Map<string, SpaceEntry>();
  const watchers = new Map<string, Set<() => void>>();
  const busy = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const tries = new Map<string, number>();
  const watched = (id: string) => (watchers.get(id)?.size ?? 0) > 0;

  const set = (id: string, entry: SpaceEntry) => {
    entries.delete(id);
    entries.set(id, entry);
    for (const old of entries.keys()) {
      if (entries.size <= KEEP) break;
      if (!watched(old)) entries.delete(old);
    }
    for (const watcher of watchers.get(id) ?? []) watcher();
  };

  /** The newest page and the state it ends at, then on from there until the copy is exact. */
  const whole = async (id: string): Promise<SpaceEntry> => {
    const first = await read(id);
    const entry: SpaceEntry = { state: first.state, events: first.events, earlier: first.earlier_events ?? 0, origin: first.origin_thread_id, damaged: first.damaged ?? null, error: null };
    return first.state.seq > (first.events.at(-1)?.seq ?? 0) ? onFrom(id, entry) : entry;
  };

  /** Every event after the copy's last, page after page while the read says more are left (`later_events`). */
  const onFrom = async (id: string, held: SpaceEntry): Promise<SpaceEntry> => {
    let entry = held;
    for (;;) {
      const since = lastSeq(entry)!;
      const answer = await read(id, { since });
      // The log no longer reaches this copy's place (it was replaced): start over from its newest page.
      if (answer.state.seq < since) return whole(id);
      const fresh = answer.events.filter((recorded) => recorded.seq > since);
      const moved = fresh.length > 0 || answer.state.seq !== entry.state!.seq || answer.origin_thread_id !== entry.origin || (answer.damaged?.seq ?? null) !== (entry.damaged?.seq ?? null);
      if (moved || entry.error) entry = { ...entry, state: answer.state, events: fresh.length ? [...entry.events, ...fresh] : entry.events, origin: answer.origin_thread_id, damaged: answer.damaged ?? null, error: null };
      if (fresh.length === 0 || (!answer.later_events && answer.state.seq <= lastSeq(entry)!)) return entry;
    }
  };

  const pull = (id: string): Promise<void> => {
    const running = busy.get(id);
    if (running) {
      again.add(id);
      return running;
    }
    const run = (async () => {
      try {
        const held = entries.get(id);
        let next = held?.state ? await onFrom(id, held) : await whole(id);
        tries.delete(id);
        const now = entries.get(id);
        if (next === held || next === now) return;
        // Earlier pages read meanwhile stay in front.
        const start = next.events[0]?.seq;
        if (held?.state && now?.state && now !== held && start !== undefined && (now.events[0]?.seq ?? start) < start) {
          next = { ...next, events: [...now.events.filter((recorded) => recorded.seq < start), ...next.events], earlier: now.earlier };
        }
        set(id, next);
      } catch (cause) {
        const code = (cause as { code?: unknown }).code;
        const gone = code === 'not_found';
        const held = entries.get(id) ?? EMPTY;
        const error = gone ? 'not_found' : 'This space could not be read.';
        if (held.error !== error) set(id, { ...held, error });
        // A read that failed for a while (busy: after its Retry-After; a dropped line) is tried again while on screen.
        const tried = tries.get(id) ?? 0;
        if (!gone && watched(id) && tried < RETRY_MS.length) {
          tries.set(id, tried + 1);
          const after = (cause as { afterMs?: unknown }).afterMs;
          later(() => void (watched(id) && pull(id)), typeof after === 'number' ? after : RETRY_MS[tried]!);
        }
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
    /** On screen: the copy catches up now (a kept one may be old) and with every nudge after. */
    watch(id: string, watcher: () => void): () => void {
      const set = watchers.get(id) ?? new Set();
      watchers.set(id, set);
      set.add(watcher);
      tries.delete(id);
      void pull(id);
      return () => {
        set.delete(watcher);
        const entry = entries.get(id);
        if (set.size === 0 && entry && entry.events.length > PAGE) entries.set(id, { ...entry, events: entry.events.slice(-PAGE), earlier: entry.earlier + entry.events.length - PAGE });
      };
    },
    /** The stream heard `{ id, seq }`, or reconnected (`null`). Only spaces on screen are read. */
    heard(heard: { id: string; seq: number } | null): void {
      if (heard === null) {
        for (const id of watchers.keys()) if (watched(id)) void pull(id);
        return;
      }
      if (!watched(heard.id)) return;
      const seq = lastSeq(entries.get(heard.id));
      if (busy.has(heard.id) || seq === null || heard.seq > seq) void pull(heard.id);
    },
    /** Spaces on screen that `pick` names read on from their last event (a linked computer's, back in focus). */
    catchUp(pick: (id: string) => boolean): void {
      for (const id of watchers.keys()) if (watched(id) && pick(id)) void pull(id);
    },
    /** The list named more spaces' computers: one on screen that was not found reads again. */
    found(): void {
      for (const id of watchers.keys()) if (watched(id) && entries.get(id)?.error === 'not_found') void pull(id);
    },
    /** The page of events before the held ones (the thread's "earlier"). */
    async loadEarlier(id: string): Promise<void> {
      const entry = entries.get(id);
      const first = entry?.events[0]?.seq;
      if (!entry || first === undefined || entry.earlier === 0) return;
      const since = Math.max(0, first - 1 - PAGE);
      const answer = await read(id, { since, limit: Math.max(1, first - 1 - since) });
      const now = entries.get(id) ?? entry;
      const start = now.events[0]?.seq ?? first;
      const older = answer.events.filter((recorded) => recorded.seq < start);
      set(id, { ...now, events: [...older, ...now.events], earlier: older.length === 0 ? 0 : Math.max(0, now.earlier - older.length) });
    },
    pull,
  };
}
