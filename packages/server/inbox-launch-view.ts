/**
 * The store as the launch engine (inbox-launch.ts) reads it: every launched message it is handed is `inboxLaunchView`'s,
 * so a reply's "Start a new one" (`launch.joins`: the session it starts rides the reply as a joined tag) reads as any
 * launch does, its `to` and `delivery` the added session's, never the reply's own recipient's. Every other message is
 * the store's own object, unchanged.
 */
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxLaunchView } from "@plannotator/core/inbox-run-line";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** The store's reads that hand the engine launched messages. */
const READS = new Set<PropertyKey>(["message", "launchedRoots", "scheduledRunLaunches", "scheduledRunOf", "settleLaunch"]);

const viewOf = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map((m) => viewOf(m));
  return value && typeof value === "object" && "launch" in value ? inboxLaunchView(value as InboxMessage) : value;
};

export function launchStoreView(store: InboxStore): InboxStore {
  return new Proxy(store, {
    get(target, prop) {
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      if (!READS.has(prop)) return value.bind(target);
      return (...args: unknown[]) => viewOf(value.apply(target, args));
    },
  });
}
