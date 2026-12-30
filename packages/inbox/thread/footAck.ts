/** The rule every message's reactions keep (approval "inbox-reactions-every-message"): no plain emoji while a question waits. */
import type { InboxMessageWire } from '@plannotator/core/inbox-types';

/**
 * A question or action item of an agent's in the thread is open or picked: it waits on the person. An action item
 * counts like a question here (approval "inbox-next-actions"): the store refuses a 👍 while one waits.
 */
export function questionWaits(messages: readonly InboxMessageWire[]): boolean {
  return messages.some((m) => m.author.kind === 'agent' && [...(m.questions ?? []), ...(m.actions ?? [])].some((q) => q.state === 'open' || q.state === 'picked'));
}

/** The agent's newest message: a reaction on it is the thread's 👍 (Mark read, Quiet; its line under the message). */
export const newestAgentMessage = (messages: readonly InboxMessageWire[]): InboxMessageWire | null => messages.filter((m) => m.author.kind === 'agent').at(-1) ?? null;
