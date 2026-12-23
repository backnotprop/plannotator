/**
 * `event: coordinators` from this Inbox (packages/server/inbox.ts): the `coordinator` switch's record changed, so the
 * window reads it again (coordinatorStore.ts). A `capabilities` frame (a switch turned on or off) does the same.
 * `event: rules`: the person's rules changed, so a coordinator's page reads the ones it saved again (CoordinatorRules.tsx).
 * No imports: the event stream (eventFrames.ts) and the readers use them without importing each other.
 */
function told() {
  const listeners = new Set<() => void>();
  return {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(): void {
      for (const listener of listeners) listener();
    },
  };
}

export const coordinatorEvents = told();
export const rulesEvents = told();
