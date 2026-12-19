/**
 * What the thread's sessions route says of the person's last item on the session that owes it (`asker`): `stuck`
 * (its connection took it and will never deliver it: it may move) and `noTurn` (Claude Code took it and started no
 * turn for it: Try again sends it again, #5897). Both only while it is not delivered.
 */
import type { LiveSessionsModel } from '../api';

export function askerMarks(live: LiveSessionsModel | null | undefined, session: string | null, last: { id: string; delivery?: unknown }): { stuck: boolean; noTurn: boolean } {
  const asker = !!session && !last.delivery && live?.asker?.session === session ? live.asker : null;
  return { stuck: asker?.stuck?.includes(last.id) === true, noTurn: asker?.no_turn?.includes(last.id) === true };
}
