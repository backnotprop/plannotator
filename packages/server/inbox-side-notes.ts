/**
 * Claude Code's "You should know" notes, from a session's connection into the session's thread (issue #6574; guide:
 * docs/agent-guides/inbox-messages.md, "Side notes"). The connection tells each note as a `side_note` event; the note
 * is kept on the thread's root (`store.addSideNote`).
 *
 * Which thread, on evidence only: the one the session wrote in last since its current or just-ended turn began (a note
 * takes seconds to write, so its turn may be over), else the one whose message began that turn, else the session's only
 * open thread. None, or an archived one: the note stays in the terminal.
 */
import { inboxSideNoteTold, type InboxSideNote } from "@plannotator/core/inbox-folding";

export interface SideNoteDeps {
  /** The session's current or just-ended turn: when it began, and the message that began it. Null: not known. */
  turn(session: string): { since: number; item: string | null } | null;
  /** The message the session itself wrote last. */
  lastWrote(session: string): { thread_id: string; created_at: string } | null;
  /** The session's open threads (inbox-shared-session.ts). */
  open(session: string): readonly string[];
  /** Every thread the session is in, archived ones too: a note told again is found where it is. */
  threads(session: string): Iterable<string>;
  message(id: string): { thread_id: string; resolved_at: string | null; side_notes?: readonly InboxSideNote[] | null } | null | undefined;
  add(thread: string, note: Omit<InboxSideNote, "seq" | "at" | "after">): unknown;
}

export function sideNoteThread(deps: Pick<SideNoteDeps, "turn" | "lastWrote" | "open" | "message">, session: string): string | null {
  const turn = deps.turn(session);
  const wrote = turn ? deps.lastWrote(session) : null;
  const open = deps.open(session);
  const thread =
    (turn && wrote && Date.parse(wrote.created_at) >= turn.since ? wrote.thread_id : null) ??
    (turn?.item ? deps.message(turn.item)?.thread_id : null) ??
    (open.length === 1 ? open[0]! : null);
  return thread && deps.message(thread)?.resolved_at === null ? thread : null;
}

/** Takes a note a session's connection told. Where it is now: a thread, or null (it stays in the terminal). */
export function takeSideNote(deps: SideNoteDeps, author: { host: string; session: string; name?: string | null }, raw: unknown): string | null {
  const told = inboxSideNoteTold(raw);
  if (!told) return null;
  for (const thread of deps.threads(author.session)) if (deps.message(thread)?.side_notes?.some((note) => note.id === told.id)) return thread;
  const thread = sideNoteThread(deps, author.session);
  if (thread) deps.add(thread, { ...told, ...author });
  return thread;
}
