/**
 * "Delivered, but it hasn't answered": the session a person's reply was delivered to has not answered in the thread,
 * and by what its connection says it is not going to on its own. The Inbox that owns the session decides it
 * (packages/server/inbox-sessions.ts `sessionStuck`) from what the session's connection already says on its polls
 * (busy or idle and since when, a prompt up in its terminal, how its last turn ended, whether it still polls); the
 * store puts it on the thread's list row (`session_stuck`), which the window's thread, the list, the phone and an
 * agent's read_thread all read. A session that is working normally is never stuck: a long turn only reads "working
 * for N min" once it ran INBOX_STUCK_BUSY_MS.
 */

/**
 * Why the reply has no answer:
 *  - `refused`: a safety check (the API's `stop_reason` "refusal") stopped the session's last turn, and no turn ran since.
 *  - `no_turn`: the session rests and has not started a turn since the reply was delivered.
 *  - `stopped`: the turn that took the reply was interrupted before it answered.
 *  - `permission` / `question`: a prompt waits in the session's terminal.
 *  - `busy`: it has been working for INBOX_STUCK_BUSY_MS since the reply went in (not stuck, said quietly).
 *  - `ended`: the session stopped polling: it ended, or its process is gone.
 */
export type InboxSessionStuckKind = "refused" | "no_turn" | "stopped" | "permission" | "question" | "busy" | "ended";

export interface InboxSessionStuck {
  kind: InboxSessionStuckKind;
  /** The reply it is about (the thread's last real message, delivered to `session`). */
  message_id: string;
  host: string;
  session: string;
  /** Since when it reads so (ISO): the delivery, the prompt, the turn's start or end, or the last poll. */
  since: string;
}

/** A delivered reply on a resting session that started no turn: said after this long (a delivery starts a turn in seconds). */
export const INBOX_STUCK_NO_TURN_MS = 2 * 60_000;
/** A prompt up in the session's terminal since the reply went in: said after this long. */
export const INBOX_STUCK_PROMPT_MS = 2 * 60_000;
/** A turn ended early (refused, interrupted) after the reply went in: said after this long. */
export const INBOX_STUCK_TURN_END_MS = 30_000;
/** Working since the reply went in: "working for N min" after this long. */
export const INBOX_STUCK_BUSY_MS = 30 * 60_000;

/** Whether the kind says the session will not answer by itself (the list marks it); `busy` is only said on the thread. */
export function inboxStuckNeedsYou(kind: InboxSessionStuckKind): boolean {
  return kind !== "busy";
}

function minutes(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * The words for it: `text` says what is going on, `hint` what to do (null when nothing is needed), `label` the list's
 * short mark (null: none on the list). `name` is the agent's name ("Claude Code").
 */
export function inboxStuckWords(stuck: Pick<InboxSessionStuck, "kind" | "since">, name: string, now: number): { text: string; hint: string | null; label: string | null } {
  switch (stuck.kind) {
    case "refused":
      return { text: `Delivered, but ${name} hasn't answered: a safety check stopped its last turn.`, hint: "Open its terminal and tell it to go on, or send your reply to another session.", label: "Not answering" };
    case "no_turn":
      return { text: `Delivered, but ${name} hasn't started on it.`, hint: "It may be waiting on something in its terminal: open it and look.", label: "Not answering" };
    case "stopped":
      return { text: `Delivered, but ${name}'s turn was stopped before it answered.`, hint: "Open its terminal and tell it to go on.", label: "Not answering" };
    case "permission":
      return { text: `Delivered, but ${name} is waiting on a permission prompt in its terminal.`, hint: "Answer it there.", label: "Waiting in terminal" };
    case "question":
      return { text: `Delivered, but ${name} is waiting on a question in its terminal.`, hint: "Answer it there.", label: "Waiting in terminal" };
    case "busy":
      return { text: `${name} has been working for ${minutes(now - Date.parse(stuck.since))} and hasn't answered yet.`, hint: null, label: null };
    case "ended":
      return { text: `Delivered, but the session ended before ${name} answered.`, hint: "Resume it, or send your reply to another session.", label: "Session ended" };
  }
}
