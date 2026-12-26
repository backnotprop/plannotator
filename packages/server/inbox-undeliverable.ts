/**
 * A connection says the reply it is to deliver next keeps failing before it can be claimed, or one it handed over
 * has not landed (`INBOX_UNDELIVERABLE_POLL_FIELD`, sent by the Claude Code mod on every poll while it lasts). The Inbox writes one
 * line to its log when that starts or its reason changes, so an incident can be read afterwards. Ids and reasons only,
 * never a message's words. The window reads a reply Claude Code never ran from its claim, not from here (inbox-stuck-delivery.ts).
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
  return { note, since };
}
