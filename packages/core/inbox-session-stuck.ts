/**
 * "Delivered, but it hasn't answered": a safety classifier stopped the last turn of the session a person's reply was
 * delivered to, and it took no turn since, so it will not answer on its own. The Inbox that owns the session decides
 * it (packages/server/inbox-sessions.ts `sessionStuck`) from the `refused_at` its connection sends; the store puts it
 * on the thread's list row (`session_stuck`), which the window's thread, the list, the phone and an agent's
 * read_thread all read.
 */

/** Why the reply has no answer: `refused`, a safety check (the API's `stop_reason` "refusal") stopped the session's last turn. */
export type InboxSessionStuckKind = "refused";

export interface InboxSessionStuck {
  kind: InboxSessionStuckKind;
  /** The reply it is about (the thread's last real message, delivered to `session`). */
  message_id: string;
  host: string;
  session: string;
  /** When its last turn was stopped (ISO). */
  since: string;
}

/** Said this long after both the stop and the delivery: a delivery to a resting session starts a turn within seconds. */
export const INBOX_STUCK_REFUSED_MS = 30_000;

/** The words for it: `text` says what is going on, `hint` what to do, `label` the list's short mark. `name` is the agent's name. */
export function inboxStuckWords(name: string): { text: string; hint: string; label: string } {
  return {
    text: `Delivered, but ${name} hasn't answered: a safety check stopped its last turn.`,
    hint: "Open its terminal and tell it to go on, or send your reply to another session.",
    label: "Not answering",
  };
}
