/**
 * The lines that say who a thread is with now, drawn in its run of messages (parts/ThreadMoveLine.tsx): "You handed
 * this thread to …" and "You added … to this thread" above the reply that did it (approval "inbox-tag-handoff"), and
 * "You removed … from this thread" where the person removed an agent (approval "inbox-remove-agent-from-thread"):
 * after the thread's last message at that time, so before the next one, or at the thread's end.
 */
import type { InboxAgentMove } from '@plannotator/core/inbox-cloud-accounts';
import type { InboxLineBy, InboxRemoval, InboxThread } from '@plannotator/core/inbox-types';
import { isSwitchNote } from './switchNotes';
import { agentName, handoffName, messageTags, namesList } from '../tags';
import { unstartedJoin } from './joinedStart';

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

/**
 * `nameOf(session, fallback, kind)`: the name the thread shows a session by (the given name, the header's, …), else
 * `fallback`. Returns the lines above each message (by its id), in the order they happened, and the removals after
 * the thread's last message.
 */
export function threadMovesOf(
  thread: InboxThread,
  nameOf: (session: string, fallback: string, kind: ThreadMove['kind']) => string,
): { byMessage: Map<string, ThreadMove[]>; end: ThreadMove[] } {
  const byMessage = new Map<string, ThreadMove[]>();
  const put = (id: string, move: ThreadMove) => byMessage.set(id, [...(byMessage.get(id) ?? []), move]);
  // The removals first: one came before the message it is drawn above.
  const end: ThreadMove[] = [];
  const root = thread.messages.find((m) => m.id === thread.thread_id) ?? thread.messages[0];
  const index = new Map(thread.messages.map((m, at) => [m.id, at]));
  for (const removal of (root?.removed ?? []) as InboxRemoval[]) {
    const move: ThreadMove = { kind: 'removed', names: nameOf(removal.session, agentName(removal.host, removal.name), 'removed'), host: removal.host, at: removal.at, session: removal.session, ...(removal.by ? { by: byName(removal.by) } : {}) };
    const after = index.get(removal.after);
    const next = after === undefined ? thread.messages.find((m) => m.created_at > removal.at) : thread.messages[after + 1];
    if (next) put(next.id, move);
    else end.push(move);
  }
  // Each move to boat and back (server inbox-cloud-move.ts), after the message that was last when it happened.
  for (const m of (root?.moves ?? []) as InboxAgentMove[]) {
    const kind = m.to === 'boat' ? 'moved' : 'back';
    const move: ThreadMove = { kind, names: nameOf(m.session, agentName(m.host, m.name), kind), host: m.host, at: m.at, session: m.session, cloud: { branch: m.branch, uncommitted: m.uncommitted, commits: m.commits, aside: m.aside, computer: m.computer } };
    const after = index.get(m.after);
    const next = after === undefined ? thread.messages.find((x) => x.created_at > m.at) : thread.messages[after + 1];
    if (next) put(next.id, move);
    else end.push(move);
  }
  // An agent's add to Priority (the window's read, `priority_by`): after the message that was last when it happened.
  if (thread.priority_by) {
    const { at, by } = thread.priority_by;
    const move: ThreadMove = { kind: 'priority', names: '', host: by.host ?? null, at, by: byName(by) };
    const next = thread.messages.find((m) => m.created_at > at);
    if (next) put(next.id, move);
    else end.push(move);
  }
  const joined = new Set<string>();
  for (const m of thread.messages) {
    // A coordinator's chat given to another agent says so in its own line (parts/SwitchLine.tsx).
    if (m.author.kind !== 'person' || isSwitchNote(m)) continue;
    const handed = !!(m.handoff && !m.handoff.undone_at && m.to);
    if (handed) put(m.id, { kind: 'handoff', names: nameOf(m.to!.session, handoffName(m), 'handoff'), host: m.to!.host, session: m.to!.session });
    // A session "Start a new one" has not connected yet (starting, or it failed) is added to nothing yet (joinedStart.ts).
    const added = messageTags(m).filter((t) => t.joined && !unstartedJoin(t, m, thread) && !joined.has(t.session));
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
