/** What a message's folded line in the thread says about it (components/Thread.tsx). */
import type { InboxMessage } from '@plannotator/core/inbox-types';
import { placeSuffix, type AgentPlaces } from '../agents/places';

/** A question of this message counts as picked: the window's own pick first, before its save lands, else the saved one. */
export const pickedIn =
  (messageId: string, pending: ReadonlyMap<string, unknown>) =>
  (q: { key: string; state: string }): boolean => {
    const id = `${messageId}/${q.key}`;
    return pending.has(id) ? pending.get(id) !== null : q.state === 'picked';
  };

/** The folded button names the place shown on its author's icon. */
export const placeSaid = (message: InboxMessage, places: AgentPlaces): string =>
  message.author.kind === 'agent' && message.author.session ? placeSuffix(places.get(message.author.session)) : '';
