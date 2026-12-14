/**
 * Oh My Pi's mark on an icon of one agent. Its sessions poll as host `pi` (they run Plannotator's Pi extension), so an
 * icon handed only a host and a session would draw Pi's mark; the agents list says `runtime: "oh-my-pi"` on each, and
 * the icon of such a session draws Oh My Pi's own (`inboxMarkHost`). Heard quietly, as the faces are
 * (agentsList.ts `onInboxAgentsSet`): an icon draws again only when its own answer changes.
 */
import { createContext, createElement, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { INBOX_OH_MY_PI_RUNTIME, type InboxAgentsGroup } from '@plannotator/core/inbox-types';
import { inboxAgentsNow, onInboxAgentsSet, withPastCap } from '../agentsList';
import { usePictureWorld } from '../pictureWorld';

const NONE: ReadonlySet<string> = new Set();
const cache = new WeakMap<readonly InboxAgentsGroup[], ReadonlySet<string>>();

/** Every id an Oh My Pi agent in these groups is known by: its id, its session and the sessions it continues. */
export function ohMyPiSessionsOf(groups: readonly InboxAgentsGroup[] | null): ReadonlySet<string> {
  if (!groups) return NONE;
  const kept = cache.get(groups);
  if (kept) return kept;
  const ids = new Set<string>();
  for (const group of groups)
    for (const agent of group.agents) {
      if (agent.host !== 'pi' || agent.runtime !== INBOX_OH_MY_PI_RUNTIME) continue;
      ids.add(agent.id);
      ids.add(agent.session);
      for (const id of agent.continues ?? []) ids.add(id);
    }
  const out = ids.size > 0 ? ids : NONE;
  cache.set(groups, out);
  return out;
}

/** The host an icon of `agent` draws the mark of: `oh-my-pi` for a `pi` session the agents list says runs in Oh My Pi. */
export function useMarkHost(host: string | null | undefined, agent: string | null | undefined): string | null | undefined {
  const world = usePictureWorld();
  const asks = host === 'pi' && !!agent;
  const isOmp = () => !!agent && ohMyPiSessionsOf(world ? world.agents : withPastCap(inboxAgentsNow())).has(agent);
  const [omp, setOmp] = useState(() => asks && isOmp());
  useEffect(() => {
    if (!asks) return;
    const read = () => setOmp(isOmp());
    read();
    if (world) return;
    return onInboxAgentsSet(read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asks, agent, world]);
  return asks && omp ? INBOX_OH_MY_PI_RUNTIME : host;
}

const ListOhMyPi = createContext<ReadonlySet<string> | null>(null);
const ompNow = () => ohMyPiSessionsOf(withPastCap(inboxAgentsNow()));

/**
 * Around a list's rows (rowParts.tsx `ListRows`): the Oh My Pi sessions heard once for every row's icon, as the faces
 * and Rex marks are (a list mounts about 2,200 rows; `useMarkHost` in each was a state, an effect and a listener per row).
 */
export function ListOhMyPiScope({ children }: { children: ReactNode }) {
  const world = usePictureWorld();
  const live = useSyncExternalStore(onInboxAgentsSet, ompNow, ompNow);
  return createElement(ListOhMyPi.Provider, { value: world ? ohMyPiSessionsOf(world.agents) : live }, children);
}

/** The list's Oh My Pi sessions (`ListOhMyPiScope`); null outside a list's rows, where an icon reads its own (`useMarkHost`). */
export function useListOhMyPi(): ReadonlySet<string> | null {
  return useContext(ListOhMyPi);
}

/** An icon's host from the list's Oh My Pi sessions: what `useMarkHost(host, agent)` reads. */
export function listedMarkHost(omp: ReadonlySet<string>, host: string | null | undefined, agent: string | null | undefined): string | null | undefined {
  return host === 'pi' && !!agent && omp.has(agent) ? INBOX_OH_MY_PI_RUNTIME : host;
}
