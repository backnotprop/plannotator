import type { InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/**
 * The sessions launches started, by a named pick (not deleted). Asked for every list row and poll (`askerLive`), so
 * each set is built once and read again only after `launchesVersion` moved: any line that touches a launched message.
 */
export function createLaunchedSessions(store: Pick<InboxStore, "launchesVersion" | "launchedRoots" | "scheduledRunLaunches">) {
  let read = { at: -1, sets: new Map<string, ReadonlySet<string>>() };
  const sessions = (key: string, pick: (m: InboxMessage) => boolean): ReadonlySet<string> => {
    if (read.at !== store.launchesVersion()) read = { at: store.launchesVersion(), sets: new Map() };
    const kept = read.sets.get(key);
    if (kept) return kept;
    const set = new Set([...store.launchedRoots(), ...store.scheduledRunLaunches()].filter((m) => !m.launch?.deleted_at && pick(m)).map((m) => m.to!.session));
    read.sets.set(key, set);
    return set;
  };
  return { sessions, to: (host: string) => sessions(host, (m) => m.launch?.agent === host && m.to?.host === host) };
}
