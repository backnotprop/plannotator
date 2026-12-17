/** How often the timer looks again at an item that is due and still cannot go. */
export const WAKE_STUCK_LOOK_MS = 15_000;

/**
 * When an agent wake's retry timer fires next (the Codex, Vibe, Qwen, T3 and Antigravity wakes).
 *
 * Each wake keeps a time per item it may try again, and a timer that sweeps when the earliest comes due. A sweep sends
 * an item that is due, or moves its time on, or drops it. One it leaves due (in flight, its session ended or not
 * running, no program to send with) would bring the timer back 10 ms later for as long as the item waits. Such an
 * entry gets one more look at once, then one every `WAKE_STUCK_LOOK_MS`: rare enough to cost nothing, and an item whose
 * obstacle clears without an event goes soon after. The entry itself stays due, so a sweep anything else starts (a new
 * message, a session coming back) still sends it at once.
 */
export function createWakeRetryClock(now: () => number) {
  /** Entries a sweep left due: when the timer looks at each again. */
  const lookAt = new WeakMap<object, number>();
  /** The timer's delay for these entries (each with the time it is due), or null when none waits. */
  return (entries: Iterable<readonly [entry: object, at: number]>): number | null => {
    const at = now();
    let next = Infinity;
    for (const [entry, due] of entries) {
      if (due > at) {
        next = Math.min(next, due);
        continue;
      }
      let look = lookAt.get(entry);
      if (look === undefined) look = at;
      else if (look <= at) look = at + WAKE_STUCK_LOOK_MS;
      lookAt.set(entry, look);
      next = Math.min(next, look);
    }
    return next === Infinity ? null : Math.max(0, next - at) + 10;
  };
}
