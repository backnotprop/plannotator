/**
 * When an agent wake's retry timer fires next (the Codex, Vibe, Qwen, T3 and Antigravity wakes).
 *
 * Each wake keeps a time per item it may try again, and a timer that sweeps when the earliest comes due. A sweep sends
 * an item that is due, or moves its time on, or drops it. One it leaves due (in flight, its session ended or not
 * running, no program to send with) would bring the timer back 10 ms later for as long as the item waits. Such an
 * entry gets one more look at once; after that the timer waits for it from `firstMs`, doubling to `maxMs`. The entry
 * itself stays due, so a sweep anything else starts (a new message, a session coming back) still sends it at once.
 */
export function createWakeRetryClock(now: () => number, firstMs: number, maxMs: number) {
  /** Entries a sweep left due: when the timer looks at each again, and its last wait. */
  const stuck = new WeakMap<object, { at: number; wait: number }>();
  /** The timer's delay for these entries (each with the time it is due), or null when none waits. */
  return (entries: Iterable<readonly [entry: object, at: number]>): number | null => {
    const at = now();
    let next = Infinity;
    for (const [entry, due] of entries) {
      if (due > at) {
        next = Math.min(next, due);
        continue;
      }
      let look = stuck.get(entry);
      if (!look) look = { at, wait: 0 };
      else if (look.at <= at) {
        const wait = look.wait === 0 ? firstMs : Math.min(look.wait * 2, maxMs);
        look = { at: at + wait, wait };
      }
      stuck.set(entry, look);
      next = Math.min(next, look.at);
    }
    return next === Infinity ? null : Math.max(0, next - at) + 10;
  };
}
