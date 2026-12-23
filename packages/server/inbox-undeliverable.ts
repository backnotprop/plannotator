/**
 * A connection says the reply it is to deliver next keeps failing before it can be claimed, or one it handed over
 * has not landed (`INBOX_UNDELIVERABLE_POLL_FIELD`, sent by the Claude Code mod on every poll while it lasts). The Inbox writes one
 * line to its log when that starts or its reason changes, so an incident can be read afterwards. Ids and reasons only,
 * never a message's words. One reason reaches the window: `taken_no_turn` (Claude Code took the reply and started no
 * turn for it), which the thread says as "Not delivered" with Try again (`noTurn`, the sessions route's
 * `asker.no_turn`). Every other reason leaves the reply untouched: the window words it as any reply not taken yet.
 */
import { parseInboxUndeliverable } from "@plannotator/shared/inbox/connection";

/** The newest sessions remembered; an older one forgotten only logs its line again. */
const KEEP = 200;

export function inboxUndeliverableNotes(log: (line: string) => void = (line) => process.stderr.write(`${line}\n`)) {
  const said = new Map<string, { key: string; since: number }>();
  const note = (session: string, value: unknown): void => {
    const word = parseInboxUndeliverable(value);
    if (!word) {
      said.delete(session);
      return;
    }
    const key = `${word.id} ${word.reason}`;
    if (said.get(session)?.key === key) return;
    said.delete(session);
    said.set(session, { key, since: word.since });
    if (said.size > KEEP) said.delete(said.keys().next().value as string);
    log(`Inbox: session ${session} has not delivered ${word.id} since ${new Date(word.since).toISOString()} (${word.reason}).`);
  };
  /** Since when a session `is` accepts has not taken a message, as its connection last said; null: it says none. */
  const since = (is: (session: string) => boolean): number | null => {
    for (const [session, word] of said) if (is(session)) return word.since;
    return null;
  };
  /** Whether `session`'s connection last said Claude Code took `itemId` and started no turn for it. */
  const noTurn = (session: string, itemId: string): boolean => said.get(session)?.key === `${itemId} taken_no_turn`;
  /** Try again sent it to `session` once more: not said any more until its connection says it again. */
  const forget = (session: string): void => void said.delete(session);
  return { note, since, noTurn, forget };
}
