import type { InboxMessage } from "@plannotator/core/inbox-types";

/** The longest a reply waits, from when it was sent, for earlier ones of its thread; also how long one that keeps failing holds them. */
export const WAKE_HOLD_MS = 15 * 60_000;

export interface WakeRetry {
  at: number;
  wait: number;
  /** Its first failure in a row; null: it waits behind another one and has not failed itself. */
  since: number | null;
}

/** The wait doubles only when a retry came due, never when a new reply had it tried early. */
export function nextWakeRetry(before: WakeRetry | undefined, now: number, firstMs: number, maxMs: number): WakeRetry {
  const wait = !before || before.since === null ? firstMs : before.at > now ? before.wait : Math.min(Math.max(before.wait * 2, firstMs), maxMs);
  return { at: now + wait, wait, since: before?.since ?? now };
}

/**
 * Send one session's items, oldest first; `send` answers whether the item is done with.
 *
 *  - One that is not holds the later ones of its thread, which then wait for the same retry.
 *  - A new item, or one whose retry came due, has those still in their backoff before it tried first, at once. So a new
 *    reply never waits for a timer, and when it was the connection that failed, the order holds.
 *  - An item sent `WAKE_HOLD_MS` ago waits for no earlier one, however many fail before it. Nor does any item wait for
 *    one that has failed that long. Both are still tried.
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
    keyOf: (item: InboxMessage) => string;
    now: () => number;
    send: (item: InboxMessage) => Promise<boolean>;
    stopped: () => boolean;
    early?: (item: InboxMessage) => boolean;
    session?: boolean;
    held?: ReadonlySet<string>;
  },
): Promise<void> {
  const { retries, keyOf, now } = options;
  /** Threads held (the session as "" with `session`), each by its item's key. */
  const held = new Map<string, string | null>([...(options.held ?? [])].map((thread) => [thread, null]));
  const laneOf = (item: InboxMessage) => (options.session ? "" : item.thread_id);
  const waiting = new Map<string, InboxMessage[]>();
  const goesAt = (item: InboxMessage) => Date.parse(item.created_at) + WAKE_HOLD_MS;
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
    // The same entry while its time stands: the retry clock knows an entry it has looked at by its object.
    const at = first ? Math.min(first.at, goesAt(item)) : 0;
    if (first && own?.at !== at) retries.set(keyOf(item), { at, wait: own?.wait ?? first.wait, since: own?.since ?? null });
  };
  for (const item of items) {
    const thread = laneOf(item);
    if (waits(item)) {
      wait(item);
      continue;
    }
    const retry = retries.get(keyOf(item));
    // One that only waited behind another, now gone, is due.
    const behindNone = retry?.since === null && !waiting.has(thread);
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
      if (!(await options.send(one))) hold(one);
    }
    waiting.delete(thread);
  }
}
