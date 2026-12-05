/**
 * Oh My Pi's mark on an icon of one agent. Its sessions poll as host `pi` (they run Plannotator's Pi extension), so an
 * icon handed only a host and a session would draw Pi's mark; the agents list says `runtime: "oh-my-pi"` on each, and
 * the icon of such a session draws Oh My Pi's own (`inboxMarkHost`). Heard quietly, as the faces are
 * (agentsList.ts `onInboxAgentsSet`): an icon draws again only when its own answer changes.
 */
import { useEffect, useState } from 'react';
import { INBOX_OH_MY_PI_RUNTIME, type InboxAgentsGroup } from '@plannotator/core/inbox-types';
import { inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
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
  const isOmp = () => !!agent && ohMyPiSessionsOf(world ? world.agents : inboxAgentsNow()).has(agent);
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
