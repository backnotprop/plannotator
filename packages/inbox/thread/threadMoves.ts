/**
 * The lines that say who a thread is with now, drawn in its run of messages (parts/ThreadMoveLine.tsx): "You handed
 * this thread to …" and "You added … to this thread" above the reply that did it (approval "inbox-tag-handoff"), and
 * "You removed … from this thread" where the person removed an agent (approval "inbox-remove-agent-from-thread"):
 * after the thread's last message at that time, so before the next one, or at the thread's end.
 */
import { isPersonAuthor } from '@plannotator/core/inbox-types';
import type { InboxAgentMove } from '@plannotator/core/inbox-cloud-accounts';
import type { InboxSideNote } from '@plannotator/core/inbox-folding';
import type { InboxLineBy, InboxRemoval, InboxThread } from '@plannotator/core/inbox-types';
import { isSwitchNote } from './switchNotes';
import { agentName, handoffName, messageTags, namesList } from '../tags';

export interface ThreadMove {
  /** `priority`: an agent added the thread to Priority by command. */
  kind: 'handoff' | 'added' | 'removed' | 'moved' | 'back' | 'priority';
  /** An agent did it by command, not the person: its name as the line says it ("Codex · Mini"). */
  by?: string;
  names: string;
  host: string | null;
  /** A removal's or a move's own time and session (a hand-off or an add takes its reply's time). */
  at?: string;
  session?: string;
  /** A move to boat (`moved`) or back: what went with it (core `InboxAgentMove`). */
  cloud?: Pick<InboxAgentMove, 'branch' | 'uncommitted' | 'commits' | 'aside' | 'computer'>;
}

/** What is drawn between messages: one of those lines, or Claude Code's "You should know" (parts/SideNoteLine.tsx). */
export type ThreadLine = ThreadMove | { kind: 'note'; note: InboxSideNote };

/**
 * `nameOf(session, fallback, kind)`: the name the thread shows a session by (the given name, the header's, …), else
 * `fallback`. Returns the lines above each message (by its id), in the order they happened, and those after the
 * thread's last message, which stand above the first of `sends` that stands at the end too, as they will once it is there
 * (one that failed can stand further up, above the reply that landed `before` it: thread/replyQueue.ts `replyFeed`).
 */
export function threadMovesOf(
  thread: InboxThread,
  nameOf: (session: string, fallback: string, kind: ThreadMove['kind']) => string,
  sends: readonly { message: { id: string }; before?: string }[] = [],
): { byMessage: Map<string, ThreadLine[]>; end: ThreadLine[] } {
  const byMessage = new Map<string, ThreadLine[]>();
  const put = (id: string, line: ThreadLine) => byMessage.set(id, [...(byMessage.get(id) ?? []), line]);
  // The removals first: one came before the message it is drawn above.
  const end: ThreadLine[] = [];
  const sending = sends.find((send) => !send.before)?.message.id;
  const atEnd = (line: ThreadLine) => (sending ? put(sending, line) : end.push(line));
  const root = thread.messages.find((m) => m.id === thread.thread_id) ?? thread.messages[0];
  const index = new Map(thread.messages.map((m, at) => [m.id, at]));
  /** After message `after` (gone from the read: by time), so above the next one or at the thread's end. */
  const placeAfter = (after: string, at: string, line: ThreadLine) => {
    const before = index.get(after);
    const next = before === undefined ? thread.messages.find((m) => m.created_at > at) : thread.messages[before + 1];
    if (next) put(next.id, line);
    else atEnd(line);
  };
  for (const removal of (root?.removed ?? []) as InboxRemoval[]) {
    const move: ThreadMove = { kind: 'removed', names: nameOf(removal.session, agentName(removal.host, removal.name), 'removed'), host: removal.host, at: removal.at, session: removal.session, ...(removal.by ? { by: byName(removal.by) } : {}) };
    placeAfter(removal.after, removal.at, move);
  }
  // Each move to boat and back (server inbox-cloud-move.ts), after the message that was last when it happened.
  for (const m of (root?.moves ?? []) as InboxAgentMove[]) {
    const kind = m.to === 'boat' ? 'moved' : 'back';
    const move: ThreadMove = { kind, names: nameOf(m.session, agentName(m.host, m.name), kind), host: m.host, at: m.at, session: m.session, cloud: { branch: m.branch, uncommitted: m.uncommitted, commits: m.commits, aside: m.aside, computer: m.computer } };
    placeAfter(m.after, m.at, move);
  }
  // Each side note, after the message that was last when it came.
  for (const note of root?.side_notes ?? []) placeAfter(note.after, note.at, { kind: 'note', note });
  // An agent's add to Priority (the window's read, `priority_by`): after the message that was last when it happened.
  if (thread.priority_by) {
    const { at, by } = thread.priority_by;
    const move: ThreadMove = { kind: 'priority', names: '', host: by.host ?? null, at, by: byName(by) };
    const next = thread.messages.find((m) => m.created_at > at);
    if (next) put(next.id, move);
    else atEnd(move);
  }
  const joined = new Set<string>();
  for (const m of thread.messages) {
    // A coordinator's chat given to another agent says so in its own line (parts/SwitchLine.tsx).
    if (!isPersonAuthor(m.author) || isSwitchNote(m)) continue;
    const handed = !!(m.handoff && !m.handoff.undone_at && m.to);
    if (handed) put(m.id, { kind: 'handoff', names: nameOf(m.to!.session, handoffName(m), 'handoff'), host: m.to!.host, session: m.to!.session });
    const added = messageTags(m).filter((t) => t.joined && !joined.has(t.session));
    for (const t of added) joined.add(t.session);
    // One line per reply: a hand-off's says it, an add's only when it handed nothing.
    if (added.length > 0 && !handed) put(m.id, { kind: 'added', names: namesList(added.map((t) => nameOf(t.session, t.label || agentName(t.host, t.name), 'added'))), host: added[0]!.host, session: added[0]!.session });
  }
  return { byMessage, end };
}

/**
 * The agent a command ran for, as a line names it: its own name (else its host's) and the computer it ran on. A shell
 * no one can be told from (`terminal`) is never named as the person: "From the command line · Studio: removed …".
 */
export function byName(by: InboxLineBy): string {
  if (by.terminal) return `From the command line${by.computer ? ` · ${by.computer}` : ''}:`;
  const who = by.name ?? agentName(by.host ?? null);
  return by.computer ? `${who} · ${by.computer}` : who;
}
