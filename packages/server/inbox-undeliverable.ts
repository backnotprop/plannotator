/**
 * A connection says the reply it is to deliver next keeps failing before it can be claimed, or one it handed over
 * has not landed (`INBOX_UNDELIVERABLE_POLL_FIELD`, sent by the Claude Code mod on every poll while it lasts). The Inbox writes one
 * line to its log when that starts or its reason changes, so an incident can be read afterwards; the reply itself is
 * untouched and the window words it as any reply not taken yet. Ids and reasons only, never a message's words.
 */
import { parseInboxUndeliverable } from "@plannotator/shared/inbox/connection";

/** The newest sessions remembered; an older one forgotten only logs its line again. */
const KEEP = 200;

export function inboxUndeliverableNotes(log: (line: string) => void = (line) => process.stderr.write(`${line}\n`)) {
  const said = new Map<string, string>();
  return (session: string, value: unknown): void => {
    const note = parseInboxUndeliverable(value);
    if (!note) {
      said.delete(session);
      return;
    }
    const key = `${note.id} ${note.reason}`;
    if (said.get(session) === key) return;
    said.delete(session);
    said.set(session, key);
    if (said.size > KEEP) said.delete(said.keys().next().value as string);
    log(`Inbox: session ${session} has not delivered ${note.id} since ${new Date(note.since).toISOString()} (${note.reason}).`);
  };
}
