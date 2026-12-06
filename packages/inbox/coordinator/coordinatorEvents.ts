/**
 * `event: coordinators` from this Inbox (packages/server/inbox.ts): the `coordinator` switch's record changed, so the
 * window reads it again (coordinatorStore.ts). A `capabilities` frame (a switch turned on or off) does the same. No
 * imports: the event stream (eventFrames.ts) and the store use it without importing each other.
 */
const listeners = new Set<() => void>();

export const coordinatorEvents = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  emit(): void {
    for (const listener of listeners) listener();
  },
};
