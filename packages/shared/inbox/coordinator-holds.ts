import type { InboxCoordinator, InboxCoordinatorThread } from "./coordinator-types";

/**
 * The threads live coordinators hold, and the questions those pass up to the person in the worker's own card. What the
 * all-thread queue leaves out turns on nothing else of a coordinator: the server's `personDecisions` and the window's
 * reason to read the queue again are both made of it.
 */
export function coordinatorHolds(coordinators: readonly InboxCoordinator[]): { held: Set<string>; passed: Set<string> } {
  const held = new Map<string, InboxCoordinatorThread>();
  for (const c of coordinators) {
    if (c.ended_at) continue;
    for (const entry of c.managed) {
      // A worker stays in the coordinator's panel until released. A newer adoption wins over an old Done.
      if (!entry.released_at && (!entry.done_at || !held.has(entry.thread_id))) held.set(entry.thread_id, entry);
    }
  }
  const passed = new Set<string>();
  for (const entry of held.values()) {
    if (Array.isArray(entry.passed_up)) for (const item of entry.passed_up) if (item?.kind === "question" && !item.as) passed.add(item.id);
  }
  return { held: new Set(held.keys()), passed };
}
