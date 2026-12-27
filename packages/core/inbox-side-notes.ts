/**
 * Side notes: the short "You should know" and "Heads up" notes Claude Code shows the person beside a session's work
 * (its built-in plugin `cc-plugin-you-should-know`), kept in the session's thread (issue #6574; guide:
 * docs/agent-guides/inbox-messages.md, "Side notes").
 *
 * A note is an entry on the thread's root (`InboxMessage.side_notes`), like a move (`InboxAgentMove`), and never a
 * message: every reader of a thread's messages asks what the agent said or whom it waits on, and a note is neither.
 * So a reader that does not know notes is right without a change. Only the store's "new" mark, the window and a
 * reply's quote read them. The agent never does (`thread()` leaves them out), as in the terminal.
 */

export interface InboxSideNote {
  /** The session and the moment Claude Code showed it, so the same note told twice is one. */
  id: string;
  /** The event-log seq it was written at: the person's look and Mark read compare it as they do a message's. */
  seq: number;
  at: string;
  /** The thread's last message when it came: its line is drawn after that one. */
  after: string;
  host: string | null;
  session: string;
  name?: string | null;
  /** "You should know" or "Heads up", in Claude Code's words. */
  label: string;
  /** The headline: one or two sentences. */
  line: string;
  /** Markdown, usually under 140 words. */
  explanation: string;
}

/** What a session's connection tells of a note. */
export type InboxSideNoteTold = Pick<InboxSideNote, 'id' | 'label' | 'line' | 'explanation'>;

const ID = /^[A-Za-z0-9_.:-]{1,200}$/;
export const INBOX_SIDE_NOTE_LABEL_MAX = 40;
export const INBOX_SIDE_NOTE_LINE_MAX = 600;
export const INBOX_SIDE_NOTE_EXPLANATION_MAX = 6_000;

const cut = (text: string, max: number): string => {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text;
};
const oneLine = (value: unknown): string =>
  typeof value === 'string' ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim() : '';

/** A note as a connection told it, checked and cut; null when it is not one. */
export function inboxSideNoteTold(raw: unknown): InboxSideNoteTold | null {
  if (!raw || typeof raw !== 'object') return null;
  const { id, label, line, explanation } = raw as Record<string, unknown>;
  const told = {
    id,
    label: cut(oneLine(label).replaceAll('"', ''), INBOX_SIDE_NOTE_LABEL_MAX),
    line: cut(oneLine(line), INBOX_SIDE_NOTE_LINE_MAX),
    explanation: typeof explanation === 'string' ? cut(explanation.trim(), INBOX_SIDE_NOTE_EXPLANATION_MAX) : '',
  };
  return typeof told.id === 'string' && ID.test(told.id) && told.label && told.line ? (told as InboxSideNoteTold) : null;
}

type Noted = { side_notes?: readonly InboxSideNote[] | null };

const NO_NOTES: readonly InboxSideNote[] = [];

/** The notes of a thread the window read: they are on its root. */
export const inboxSideNotesOf = (messages: readonly (Noted & { id: string; thread_id: string })[]): readonly InboxSideNote[] =>
  messages.find((message) => message.id === message.thread_id)?.side_notes ?? NO_NOTES;

/** The newest seq of a root's notes, of those at or below `through`; 0 for none. */
export function inboxSideNoteSeq(root: Noted | null | undefined, through = Number.POSITIVE_INFINITY): number {
  let latest = 0;
  for (const note of root?.side_notes ?? []) if (note.seq <= through) latest = Math.max(latest, note.seq);
  return latest;
}

/** A root's notes after a look at `seen`, oldest first. */
export const inboxSideNotesAfter = (root: Noted, seen: number): InboxSideNote[] => (root.side_notes ?? []).filter((note) => note.seq > seen);
