/**
 * The list read in slices (inbox.ts `listModelSlices`): the rows are decorated a few milliseconds at a time, and a
 * request's build gives the loop back between slices, so a click, a session's poll or a timer waits one slice, not
 * the whole list (2,000 threads on a starved computer held the loop for 1.4 s). Nothing is kept between reads: every
 * read builds from the store as it is, and its cursor is the store's from before the first slice, so a write landing
 * between slices is news after that cursor and the window reads the list again.
 */

/** How long one slice may run before it yields. */
export const INBOX_LIST_SLICE_MS = 8;

/** Every slice at once: callers that need the list now (an agent's read of it). */
export function inboxListWhole<T>(slices: Generator<void, T>): T {
  for (;;) {
    const step = slices.next();
    if (step.done) return step.value;
  }
}

/** Slice by slice, the loop given back between them; `phase` names each slice's work (perfPhase "rows"). */
export async function inboxListSliced<T>(slices: Generator<void, T>, phase: (fn: () => IteratorResult<void, T>) => IteratorResult<void, T> = (fn) => fn()): Promise<T> {
  for (;;) {
    const step = phase(() => slices.next());
    if (step.done) return step.value;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
