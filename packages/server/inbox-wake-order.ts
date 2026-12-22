import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** The longest a reply waits for earlier ones of its thread that fail; also how long one that keeps failing holds the later ones. */
export const WAKE_HOLD_MS = 15 * 60_000;

export interface WakeRetry {
  at: number;
  wait: number;
  /** Its first failure in a row while its agent could be reached; null: none yet. */
  since: number | null;
  /** It waits behind another one and has not been tried. */
  behind?: true;
}

/** When each reply first waited behind one that failed: kept on disk, so a restart never starts its wait again. */
export interface WakeWaits {
  get(key: string): number | undefined;
  start(key: string, at: number): void;
  /** Forget all but these (an item done with, or no longer this session's). */
  keep(keys: ReadonlySet<string>): void;
}

export function createWakeWaits(file: string): WakeWaits {
  const waits = new Map<string, number>();
  try {
    for (const [key, at] of Object.entries(JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>)) if (typeof at === "number") waits.set(key, at);
  } catch {
    // None yet, or cut short by a crash: the waits start again.
  }
  const save = () => {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(waits)), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      // Kept in memory.
    }
  };
  return {
    get: (key) => waits.get(key),
    start(key, at) {
      waits.set(key, at);
      save();
    },
    keep(keys) {
      const gone = [...waits.keys()].filter((key) => !keys.has(key));
      for (const key of gone) waits.delete(key);
      if (gone.length > 0) save();
    },
  };
}

/**
 * The wait doubles only when a retry came due, never when a new reply had it tried early. `reached` false: nothing there
 * took the send (the agent is closed or away), so no time counts against the order.
 */
export function nextWakeRetry(before: WakeRetry | undefined, now: number, firstMs: number, maxMs: number, reached = true): WakeRetry {
  const wait = !before || before.behind ? firstMs : before.at > now ? before.wait : Math.min(Math.max(before.wait * 2, firstMs), maxMs);
  return { at: now + wait, wait, since: reached ? (before?.since ?? now) : null };
}

/** The computer's clock was set back: a start in the future counts as now, and its retry comes one wait from now. */
export function startNoLater(keys: Iterable<string>, retries: Map<string, WakeRetry>, waits: WakeWaits, now: number): void {
  for (const key of keys) {
    const waited = (waits.get(key) ?? 0) > now;
    if (waited) waits.start(key, now);
    const retry = retries.get(key);
    if (!retry || !(waited || (retry.since ?? 0) > now)) continue;
    retries.set(key, { ...retry, at: Math.min(retry.at, now + retry.wait), since: retry.since === null ? null : Math.min(retry.since, now) });
  }
}

/**
 * Send one session's items, oldest first; `send` answers whether the item is done with.
 *
 *  - One that is not holds the later ones of its thread, which then wait for the same retry.
 *  - A new item, or one whose retry came due, has those still in their backoff before it tried first, at once. So a new
 *    reply never waits for a timer, and when it was the connection that failed, the order holds.
 *  - An item that has waited `WAKE_HOLD_MS` since it first waited behind a failed one (`waits`) waits for no earlier one,
 *    however many fail before it. Nor does any item wait for one that has failed that long. Both are still tried.
 *
 * `session` true: an item holds all of the session's later ones, not its thread's alone (one place takes them all, so
 * one that fails there would only fail again for the next thread).
 * `early` false: this item is never tried before its time (it may have gone, and is read back then).
 * `held`: threads whose later items wait whatever their age (an answer is due any moment).
 */
export async function sendInOrder(
  items: readonly InboxMessage[],
  options: {
    retries: Map<string, WakeRetry>;
    waits: WakeWaits;
    keyOf: (item: InboxMessage) => string;
    now: () => number;
    send: (item: InboxMessage) => Promise<boolean>;
    /** Whether the item still waits: asked once an earlier send took time, when it may have been read or taken back. */
    owed: (item: InboxMessage) => boolean;
    stopped: () => boolean;
    early?: (item: InboxMessage) => boolean;
    session?: boolean;
    held?: ReadonlySet<string>;
  },
): Promise<void> {
  const { retries, keyOf, now } = options;
  startNoLater(items.map(keyOf), retries, options.waits, now());
  /** Threads held (the session as "" with `session`), each by its item's key. */
  const held = new Map<string, string | null>([...(options.held ?? [])].map((thread) => [thread, null]));
  const laneOf = (item: InboxMessage) => (options.session ? "" : item.thread_id);
  const waiting = new Map<string, InboxMessage[]>();
  const goesAt = (item: InboxMessage) => (options.waits.get(keyOf(item)) ?? Infinity) + WAKE_HOLD_MS;
  const waits = (item: InboxMessage) => {
    const by = held.get(laneOf(item));
    return by !== undefined && (by === null || now() < goesAt(item));
  };
  const hold = (item: InboxMessage) => {
    const since = retries.get(keyOf(item))?.since;
    if (since == null || now() - since < WAKE_HOLD_MS) held.set(laneOf(item), keyOf(item));
  };
  const wait = (item: InboxMessage) => {
    const first = retries.get(held.get(laneOf(item)) ?? "");
    const own = retries.get(keyOf(item));
    if (first && first.since !== null && options.waits.get(keyOf(item)) === undefined) options.waits.start(keyOf(item), now());
    // The same entry while its time stands: the retry clock knows an entry it has looked at by its object.
    const at = first ? Math.min(first.at, goesAt(item)) : 0;
    if (first && own?.at !== at) retries.set(keyOf(item), { at, wait: own?.wait ?? first.wait, since: own?.since ?? null, ...(!own || own.behind ? { behind: true as const } : {}) });
  };
  let sending = false;
  for (const item of items) {
    const thread = laneOf(item);
    if (waits(item)) {
      wait(item);
      continue;
    }
    const retry = retries.get(keyOf(item));
    // One that only waited behind another, now gone, is due.
    const behindNone = retry?.behind === true && !waiting.has(thread);
    if (retry && retry.at > now() && !behindNone) {
      if (options.early?.(item) === false) hold(item);
      else waiting.set(thread, [...(waiting.get(thread) ?? []), item]);
      continue;
    }
    for (const one of [...(waiting.get(thread) ?? []), item]) {
      if (options.stopped()) return;
      if (waits(one)) {
        wait(one);
        continue;
      }
      if (sending && !options.owed(one)) continue;
      sending = true;
      if (!(await options.send(one))) hold(one);
    }
    waiting.delete(thread);
  }
}

/** `owed` for `sendInOrder`: read afresh from the store, the thread's own or a linked computer's (inbox-far-host-wakes.ts). */
export const stillOwed = (store: Pick<InboxStore, "pendingRepliesFor">, session: string) => (item: InboxMessage) =>
  store.pendingRepliesFor(new Set([session]), { tags: true }).get(session)?.some((one) => one.id === item.id) === true;
