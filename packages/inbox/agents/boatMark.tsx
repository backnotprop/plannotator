import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { InboxAgentsGroup } from '@plannotator/core/inbox-types';
import { BoatPlaceMark } from '@plannotator/ui/components/inbox-thread/placeMarks';
import { PlaceBadge } from '@plannotator/ui/components/inbox-thread/PlaceBadge';
import { inboxAgentsNow, onInboxAgentsSet, withPastCap } from '../agentsList';
import { usePictureWorld } from '../pictureWorld';
import { agentCloudOf, agentSessions } from './model';

const empty: ReadonlySet<string> = new Set();
// A poll changes the list but usually none of these icons. Keep the provider value stable in that case.
let previous = empty;
const cache = new WeakMap<readonly InboxAgentsGroup[], ReadonlySet<string>>();

/** One index per list read, including the placeholder on messages written before the session started. */
function boatIds(groups: readonly InboxAgentsGroup[] | null) {
  if (!groups) return empty;
  const kept = cache.get(groups);
  if (kept) return kept;
  const ids = new Set<string>();
  for (const group of groups) {
    // Past the list's first 40: by id alone.
    for (const id of group.boats ?? []) {
      ids.add(id);
      if (id.startsWith('launch:')) ids.add(id.slice(7));
    }
    const sessions = new Set(group.agents.map((agent) => agent.session));
    for (const agent of group.agents) {
      if (agentCloudOf(agent) !== 'boat') continue;
      ids.add(agent.id);
      for (const session of agentSessions(agent, sessions)) ids.add(session);
      if (agent.launch) ids.add(`launch:${agent.launch.id}`);
    }
  }
  const same = ids.size === previous.size && [...ids].every((id) => previous.has(id));
  const out = same ? previous : ids.size ? ids : empty;
  previous = out;
  cache.set(groups, out);
  return out;
}

export const ListBoats = createContext<ReadonlySet<string> | null>(null);
const currentBoats = () => boatIds(withPastCap(inboxAgentsNow()));
const quiet = () => () => {};

/** A list shares one quiet subscription. Elsewhere only a change to this icon redraws it. */
export function ListBoatsScope({ children }: { children: ReactNode }) {
  return <ListBoats.Provider value={useBoatIds()}>{children}</ListBoats.Provider>;
}

export function useBoatIds() {
  const world = usePictureWorld();
  const live = useSyncExternalStore(onInboxAgentsSet, currentBoats, currentBoats);
  return world ? boatIds(world.agents) : live;
}

export function useOnBoat(id: string | null | undefined) {
  const list = useContext(ListBoats);
  const world = usePictureWorld();
  const read = () => !!id && (list ?? (world ? boatIds(world.agents) : currentBoats())).has(id);
  return useSyncExternalStore(list || world || !id ? quiet : onInboxAgentsSet, read, read);
}

export function BoatBadge({ children }: { children?: ReactNode }) {
  return <PlaceBadge place={<BoatPlaceMark />} label="On boat">{children}</PlaceBadge>;
}
