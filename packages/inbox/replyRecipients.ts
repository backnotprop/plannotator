/**
 * Who gets the reply (approval "inbox-reply-recipient", option E): the rules
 * behind the chip at the start of the reply's words (approval
 * "inbox-reply-target-chip") in a thread with more than one agent.
 * Pure, for the tests; the chip and its list are ReplyRecipient.tsx.
 *
 * Names: two sessions of one agent in different folders read "Claude Code
 * (plannotator)", "Claude Code (billing-api)"; a second one in the same
 * folder "Claude Code 2", numbered by who came first. A narrow box (a phone)
 * shows the folder alone beside the tile ("plannotator"). Live agents come first, ended last.
 *
 * A row's type and the pure rules a host's box needs too (`canTakeAlone`, `RECIPIENTS_MAX`, `toggleRecipient`,
 * `aimable`, `canAddRecipient`) are in ui with the recipient chip (inbox-thread/reply/types.ts, recipients/
 * recipientRules.ts); the rules that read the window's live list and threads stay here.
 */
import { isAgentAuthor } from '@plannotator/core/inbox-types';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import type { RecipientRow, RecipientState } from '@plannotator/ui/components/inbox-thread/reply';
import type { TaggableModel } from './api';
import { agentName, messageTags } from './tags';

export type { RecipientRow, RecipientState } from '@plannotator/ui/components/inbox-thread/reply';
export { aimable, canAddRecipient, canTakeAlone, RECIPIENTS_MAX, toggleRecipient } from '@plannotator/ui/components/inbox-thread/reply';

/** A session the pill may name: one that wrote in the thread or was tagged in it, or a live one of its project. */
export interface RecipientPerson {
  host: string | null;
  session: string;
  name?: string | null;
}

/** The latest message `session` wrote in the thread. */
export function latestBy(thread: InboxThread, session: string): InboxMessageWire | undefined {
  return thread.messages.filter((m) => m.author.kind === 'agent' && m.author.session === session).at(-1);
}

/**
 * The folder (its project's name) a session works in, as the window knows it: from the live list while it is
 * live, else from what it wrote (its own project, kept on the message, or the thread's) or the tag that asked it
 * (another computer's session), else unknown.
 */
export function sessionFolder(session: string, thread: InboxThread, model: TaggableModel | null): string | null {
  const found = model?.sessions.find((s) => s.session === session);
  if (found?.project) {
    const here = (found.project.id !== null && found.project.id === thread.project.id) || (found.project.root !== null && found.project.root === thread.project.root);
    return here ? thread.project.name : found.project.name;
  }
  const wrote = latestBy(thread, session);
  const author = wrote && isAgentAuthor(wrote.author) ? wrote.author : null;
  const there = author?.machine_project ?? thread.messages.flatMap(messageTags).findLast((tag) => tag.session === session)?.machine_project;
  if (there) return there;
  if (wrote) return wrote.from_project?.name ?? thread.project.name;
  return null;
}

/**
 * The folder a message head names after "in": the agent's own project when it is not the thread's (kept on the
 * message, or, for a message from before that was kept, read from the live list), else the thread's.
 */
export function headFolder(message: InboxMessageWire, thread: InboxThread, model: TaggableModel | null): string {
  if (!isAgentAuthor(message.author)) return thread.project.name;
  // A session tagged in from another computer: its computer after the folder, as the list names another machine's project.
  const author = message.author;
  if (author.machine) {
    const found = author.session ? (model?.sessions.find((s) => s.session === author.session) ?? null) : null;
    const folder = found?.project?.name ?? author.machine_project ?? null;
    const computer = author.machine_name ?? null;
    if (computer) return folder ? `${folder} · ${computer}` : computer;
  }
  if (message.from_project?.name) return message.from_project.name;
  const session = message.author.session;
  const found = session ? model?.sessions.find((s) => s.session === session) : undefined;
  const project = found?.project;
  if (!project) return thread.project.name;
  const here = (project.id !== null && project.id === thread.project.id) || (project.root !== null && project.root === thread.project.root);
  return here ? thread.project.name : project.name;
}

/** Whether a session can be woken now, as the `@` list's model says (no model yet: taken as live). */
export function recipientState(session: string, model: TaggableModel | null, ended: ReadonlySet<string>): RecipientState {
  if (ended.has(session)) return 'ended';
  if (!model) return 'live';
  const found = model.sessions.find((s) => s.session === session);
  if (!found) return 'ended';
  if (found.kind === 'mcp') return 'reader';
  return found.taggable ? 'live' : 'old';
}

export interface Named extends RecipientPerson {
  agent: string;
  folder: string | null;
  given: string | null;
}

/** A row's name in full and short ("Claude Code (harbor) 2", "harbor 2"). */
export interface RowName {
  label: string;
  short: string;
}

/**
 * The fallback names of `list`, by session: the agent's name, with the folder when its sessions are in more than one,
 * numbered by order in the same folder ("Claude Code 2"). `taken`: names a number skips (names given to other rows).
 */
export function fallbackNames(list: readonly Named[], taken: ReadonlySet<string> = new Set()): Map<string, RowName> {
  const used = new Map<string, number>();
  const out = new Map<string, { label: string; short: string }>();
  for (const p of list) {
    // The folder only when this agent's sessions are in more than one.
    const folders = new Set(list.filter((o) => o.agent === p.agent).map((o) => o.folder));
    const folder = folders.size > 1 ? p.folder : null;
    const base = folder ? `${p.agent} (${folder})` : p.agent;
    let n = used.get(base) ?? 0;
    let label: string;
    do {
      n += 1;
      label = n > 1 ? `${base} ${n}` : base;
    } while (taken.has(label));
    used.set(base, n);
    out.set(p.session, { label, short: folder ? (n > 1 ? `${folder} ${n}` : folder) : label });
  }
  return out;
}

/**
 * The pill's rows, named as the approval says, live first and ended last (each group in the order given). A session
 * the person renamed in the Inbox (`givenNameOf`, agents/agentNames.ts) is that name alone, in full and short: no
 * folder, no number. The others are named among themselves, so the numbering counts only them, and skips a name
 * given to another row. Every row keeps its `fallback`, named over all rows as if none were renamed, which tells two
 * rows apart when their names collide (thread/recipientNames.ts). `names`: every row's numbered name, fixed by the
 * caller (a thread's, thread/threadNames.ts): a rename then renumbers nothing, and the row keeps it as its `fallback`.
 */
export function recipientRows(
  people: readonly RecipientPerson[],
  folderOf: (session: string) => string | null,
  stateOf: (session: string) => RecipientState,
  givenNameOf: (session: string) => string | null = () => null,
  names?: ReadonlyMap<string, RowName>,
): RecipientRow[] {
  const named: Named[] = people.map((p) => ({ ...p, agent: agentName(p.host, p.name ?? null), folder: folderOf(p.session), given: givenNameOf(p.session) || null }));
  const fallbacks = names ?? fallbackNames(named);
  const givenNames = new Set(named.flatMap((p) => (p.given ? [p.given] : [])));
  const own = names ?? fallbackNames(named.filter((p) => !p.given), givenNames);
  const rows = named.map((p): RecipientRow => {
    const fallback = fallbacks.get(p.session)!.label;
    const name = p.given ? { label: p.given, short: p.given } : own.get(p.session)!;
    return { session: p.session, host: p.host, label: name.label, short: name.short, fallback, state: stateOf(p.session) };
  });
  return [...rows.filter((r) => r.state !== 'ended'), ...rows.filter((r) => r.state === 'ended')];
}

/** A restored choice without the sessions this window does not know (a draft naming one it never listed): null when none is left. */
export function knownRecipients(pick: readonly string[] | null, known: (session: string) => boolean): readonly string[] | null {
  if (pick === null) return null;
  const kept = pick.filter(known);
  if (kept.length === pick.length) return pick;
  return kept.length > 0 ? kept : null;
}
