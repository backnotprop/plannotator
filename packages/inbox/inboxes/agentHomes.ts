/** The Inboxes each agent is in, as the lists say it with the ticks just made here over them. */
import { useMemo, useSyncExternalStore } from 'react';
import { INBOX_FIRST_ID, type InboxBoxId } from '../../shared/inbox/inbox-set';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';
import { madeOrHeld } from '../outboxReceipt';

type Entry = { session: string; inboxes?: readonly string[] };
/** `over`: what a list may still say while it does not know the ticks yet. */
type Ticks = { readonly in: readonly string[]; readonly over: readonly string[] };
interface State {
  readonly ticks: ReadonlyMap<string, Ticks>;
  /** The agent whose Inboxes are open keeps its row, so its menu stays. */
  readonly open: string | null;
}

let state: State = { ticks: new Map(), open: null };
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
};
const now = () => state;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const listed = (entry: Entry): readonly string[] => (entry.inboxes?.length ? entry.inboxes : [INBOX_FIRST_ID]);
const key = (inboxes: readonly string[]) => [...inboxes].sort().join();

function homesOf(entry: Entry, ticks: State['ticks']): readonly string[] {
  const own = ticks.get(entry.session);
  return own?.over.includes(key(listed(entry))) ? own.in : listed(entry);
}

/** Whether an agent or a session is in the Inbox. */
export function useAgentIn(): (entry: Entry, inbox: string) => boolean {
  const { ticks, open } = useSyncExternalStore(subscribe, now, now);
  return useMemo(() => (entry, inbox) => entry.session === open || homesOf(entry, ticks).includes(inbox), [ticks, open]);
}
export const useAgentHomes = (entry: Entry): readonly string[] => homesOf(entry, useSyncExternalStore(subscribe, now, now).ticks);
export const openAgentHomes = (session: string | null) => set({ open: session });

/** Its last Inbox is never taken: an agent is always in one. Throws what the server refused. */
export async function tickAgentHome(entry: Entry, machine: string | null, inbox: InboxBoxId, on: boolean): Promise<void> {
  const { session } = entry;
  const before = homesOf(entry, state.ticks);
  const next = on ? [...new Set([...before, inbox])] : before.filter((one) => one !== inbox);
  if (next.length === 0 || key(next) === key(before)) return;
  const over = [...new Set([...(state.ticks.get(session)?.over ?? []), key(listed(entry)), key(before)])].filter((one) => one !== key(next));
  set({ ticks: new Map(state.ticks).set(session, { in: next, over }) });
  try {
    await madeOrHeld(post(inboxUrl('/agents/inboxes', undefined, machine), { session, inbox, in: on }));
  } catch (cause) {
    const ticks = new Map(state.ticks);
    ticks.delete(session);
    set({ ticks });
    throw cause;
  }
}
