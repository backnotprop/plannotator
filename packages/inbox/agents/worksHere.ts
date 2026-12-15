/**
 * The threads whose own agent works in them now (threadRefs/state.ts `agentWorksHere`: the agents list says it works,
 * and of the list's threads this is the one it moved in last). Worked out once per list read or agents read, for the
 * whole list; each row asks only for its own thread (rowParts.tsx `CountWords`, the quiet "Working").
 */
import { useSyncExternalStore } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { useInboxQueryClient } from '../data/client';
import { heldList } from '../data/queries/list';
import { inboxAgentsFlat, inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
import { agentWorksHere } from '../threadRefs/state';
import { listRows } from '../threadRefs/useThreadRef';
import { slotSession } from '../components/rowParts';

let ids: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const watched = new WeakSet<QueryClient>();

function recompute(client: QueryClient): void {
  const list = heldList(client);
  const agents = inboxAgentsFlat(inboxAgentsNow());
  const next = new Set<string>();
  if (list && agents.some((agent) => agent.state === 'working')) {
    const rows = [...listRows(list).values()];
    for (const row of rows) if (agentWorksHere(row, rows, agents, slotSession)) next.add(row.thread_id);
  }
  if (next.size === ids.size && [...next].every((id) => ids.has(id))) return;
  ids = next;
  for (const listener of listeners) listener();
}

function watch(client: QueryClient): void {
  if (watched.has(client)) return;
  watched.add(client);
  onInboxAgentsSet(() => recompute(client));
  client.getQueryCache().subscribe((event) => {
    const key = event.query.queryKey;
    if ((event.type === 'updated' || event.type === 'removed') && key.length === 2 && key[0] === 'inbox' && key[1] === 'list') recompute(client);
  });
  recompute(client);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** Whether the thread's own agent works in it now. */
export function useAgentWorksHere(threadId: string): boolean {
  const client = useInboxQueryClient();
  watch(client);
  return useSyncExternalStore(subscribe, () => ids.has(threadId), () => false);
}
