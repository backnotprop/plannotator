/**
 * One numbering of a thread's agents, for its messages (thread/authorNames.tsx) and the reply's "to" list
 * (thread/recipientList.ts) alike, so the two always call a session the same thing (inbox-compose.md, "Names:").
 *
 * Each session holds its numbered name for the life of the thread: by first appearance in the thread's messages,
 * counted over every session that ever wrote or was addressed or tagged there (one the person removed too), never
 * reused. A rename shows the given name but keeps the slot, so it renumbers nothing; a removal frees nothing. A
 * conversation that went on under a new id (`groupOf`: the header's groups, `ThreadSession.sessions`) is one slot.
 *
 * The thread's sessions are named from the thread's sessions alone. Sessions the list adds (a swarm's members no
 * message names, the live sessions standing in for an ended asker, a session a Send was refused for) are named after
 * them, against every name, so an added row never changes a name a message carries.
 *
 * The thread's own machine keeps one name per agent on the root (`agent_names`, shared/inbox/agent-names.ts): those
 * are the names then, as its agents are told them. The numbering is for a machine whose Inbox is older.
 */
import type { InboxAgentName, InboxThread } from '@plannotator/core/inbox-types';
import { fallbackNames, type Named, type RecipientPerson, type RowName } from '../replyRecipients';
import { agentName, threadParticipants } from '../tags';
import { startsOf } from './startedWith';

/** The names the thread's machine keeps, by session; null from an older Inbox and in a thread with one agent. */
export function keptNames(thread: InboxThread): ReadonlyMap<string, InboxAgentName> | null {
  const list = thread.messages.find((m) => m.agent_names)?.agent_names;
  return list && list.length > 0 ? new Map(list.map((one) => [one.session, one])) : null;
}

/** "Claude Code (spaces) 2" is "spaces 2" in short. */
const rowName = (label: string): RowName => ({ label, short: label.replace(/^.+? \((.+)\)( \d+)?$/, '$1$2') });

/** A session's group in the thread, its first id first (a continued conversation), or null: a group of one. */
export type GroupOf = (session: string) => readonly string[] | null;

/** Every session of `thread` and of `added`, by session: its numbered name in full and short. */
export function threadRowNames(input: {
  thread: InboxThread;
  /** The list's rows: those not of the thread are named after the thread's own. */
  added: readonly RecipientPerson[];
  /** A thread session's folder; `addedFolderOf`: an added row's. */
  folderOf: (session: string) => string | null;
  addedFolderOf: (session: string) => string | null;
  groupOf?: GroupOf | null;
}): Map<string, RowName> {
  const keyOf = (session: string) => input.groupOf?.(session)?.[0] ?? session;
  const named = (p: RecipientPerson, folder: string | null, session = p.session): Named => ({ ...p, session, agent: agentName(p.host, p.name ?? null), folder, given: null });
  const ever = [...threadParticipants(input.thread, true), ...input.thread.messages.flatMap(startsOf).map(({ session, host }) => ({ session, host }))];
  const kept = keptNames(input.thread);
  const slots: Named[] = [];
  for (const p of ever) if (!slots.some((s) => s.session === keyOf(p.session))) slots.push(named(p, input.folderOf(p.session), keyOf(p.session)));
  const own = fallbackNames(slots);
  const out = new Map<string, RowName>();
  const keptOf = (session: string) => kept?.get(keyOf(session)) ?? kept?.get(session);
  for (const p of ever) {
    const name = keptOf(p.session);
    if (name || !kept) out.set(p.session, name ? rowName(name.name) : own.get(keyOf(p.session))!);
  }
  for (const p of input.added) {
    const name = keptOf(p.session);
    if (name) out.set(p.session, rowName(name.name));
  }
  const added = [...(kept ? ever : []), ...input.added].filter((p, i, list) => !out.has(p.session) && !out.has(keyOf(p.session)) && list.findIndex((o) => o.session === p.session) === i);
  if (added.length > 0) {
    const all = fallbackNames([...slots, ...added.map((p) => named(p, input.addedFolderOf(p.session)))]);
    // An added row never takes a name a thread session already carries (named over everything, a thread session may
    // read "Claude Code (harbor)" there and plain "Claude Code" on its messages): it takes the next free number.
    const taken = new Set([...(kept ? [...kept.values()].flatMap((one) => [one.name, ...(one.was ?? [])]) : [...own.values()].map((name) => name.label))]);
    for (const p of added) {
      let name = all.get(p.session)!;
      if (taken.has(name.label)) {
        const base = { label: name.label.replace(/ \d+$/, ''), short: name.short.replace(/ \d+$/, '') };
        let n = 2;
        while (taken.has(`${base.label} ${n}`)) n += 1;
        name = { label: `${base.label} ${n}`, short: `${base.short} ${n}` };
      }
      taken.add(name.label);
      out.set(p.session, name);
    }
  }
  // A later id of a group the thread knows by its first id only.
  for (const p of input.added) if (!out.has(p.session) && out.has(keyOf(p.session))) out.set(p.session, out.get(keyOf(p.session))!);
  return out;
}
