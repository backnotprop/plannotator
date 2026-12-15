/** What a message's folded line in the thread says about it (components/Thread.tsx). */
import type { InboxMessage } from '@plannotator/core/inbox-types';

/** A question of this message counts as picked: the window's own pick first, before its save lands, else the saved one. */
export const pickedIn =
  (messageId: string, pending: ReadonlyMap<string, unknown>) =>
  (q: { key: string; state: string }): boolean => {
    const id = `${messageId}/${q.key}`;
    return pending.has(id) ? pending.get(id) !== null : q.state === 'picked';
  };

/** Its author runs on boat, said after the name, as boat's icon shows it. */
export const boatSaid = (message: InboxMessage, boats: ReadonlySet<string>): string =>
  message.author.kind === 'agent' && message.author.session && boats.has(message.author.session) ? ', On boat' : '';
