/**
 * The side chat of a thread on another of the person's linked computers (mark `side-chat`; "Side chat on a linked
 * computer's thread" in docs/agent-guides/inbox-machines.md). The chat lives with the thread, on that computer: its
 * reads, a question, Stop and what was seen go there through this Inbox (api.ts `threadUrl`), and so does Ask AI's
 * session, whose answer streams back the same way (`askTransport`). A computer without the mark (older), or one whose
 * thread this window has not placed yet (a cold link before the list names it), is asked nothing: no side chat there.
 */
import { useSyncExternalStore } from 'react';
import { INBOX_SIDE_CHAT_MARK } from '@plannotator/core/inbox-types';
import type { AITransport } from '@plannotator/ui/hooks/useAIChat';
import { inboxApi, type InboxAskChat } from '../api';
import { hasMachineMark, inboxUrl, isKnownLocal, linkedMachinesRev, linkedMachinesWith, machineOf, onLinkedMachines } from '../inboxUrl';

/** The thread whose side chat this window shows: this Inbox's own, or a linked computer's that takes the mark. */
export function askThreadOf(id: string | null): string | null {
  if (!id) return null;
  if (isKnownLocal(id)) return id;
  const machine = machineOf(id);
  return machine && hasMachineMark(machine, INBOX_SIDE_CHAT_MARK) ? id : null;
}

/** `askThreadOf`, again when the linked computers' marks arrive. */
export function useAskThread(id: string | null): string | null {
  useSyncExternalStore(onLinkedMachines, linkedMachinesRev, () => 0);
  return askThreadOf(id);
}

/** Ask AI's session routes on the computer that owns the thread (null: this Inbox's own, the default wire). */
export function askTransport(machine: string | null): AITransport | null {
  if (!machine) return null;
  const to = (op: string, body: unknown, signal?: AbortSignal) =>
    fetch(inboxUrl(`/ask/ai/${op}`, undefined, machine), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  return {
    session: (body, signal) => to('session', body, signal),
    query: (body, signal) => to('query', body, signal),
    abort: (body) => to('abort', body).catch(() => {}),
    // Ask's bridge sessions ask no permission: nothing to send there.
    permission: () => {},
  };
}

/** The chat list: this Inbox's chats and each linked computer's that takes the mark (one away is left out), newest first. */
export async function readAskChats(): Promise<InboxAskChat[]> {
  const far = linkedMachinesWith(INBOX_SIDE_CHAT_MARK).map((machine) => inboxApi.askChats(machine).then((read) => read.chats, () => []));
  const [here, ...there] = await Promise.all([inboxApi.askChats().then((read) => read.chats), ...far]);
  return [...here, ...there.flat()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
