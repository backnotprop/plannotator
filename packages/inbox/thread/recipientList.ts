/** The reply pill's list (approval "inbox-reply-recipient"): who it offers, named and ordered by replyRecipients.ts. */
import { inboxCanRemove, inboxRemovedNow, type InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableModel } from '../api';
import type { AskingSession } from '../components/ReplyRoute';
import { canTakeAlone, latestBy, recipientRows, recipientState, sessionFolder, type RecipientPerson, type RecipientRow } from '../replyRecipients';
import { tookOverReply } from '../sendTargets';
import { activeHandoff } from '../tags';
import type { ReplyStart } from './replyStart';
import { threadRowNames, type GroupOf } from './threadNames';

/**
 * The thread's agents, the session a hand-off or takeover gave the thread, and, when the agent asked has ended, the
 * live sessions in its place and, last, the start row (`start`; also where a super thread's event has no agent). A renamed session is its given name (`givenNameOf`). `gone`: sessions a Send was refused for as not
 * live any more, ended in the list from then on. `rcptDefault`: the session the words go to unless aimed.
 */
export function replyRecipientList(input: {
  participants: readonly RecipientPerson[];
  /** More sessions to offer after the thread's agents: a swarm's members no message names. Never a Remove row. */
  also?: readonly RecipientPerson[];
  thread: InboxThread;
  askerEnded: boolean;
  asking: AskingSession | null;
  live: { sessions: readonly { host: string; session: string }[] } | null;
  taggable: TaggableModel | null;
  gone: ReadonlyMap<string, string | null>;
  rcptDefault: string | null;
  start: ReplyStart | null;
  /** The name the person gave a session (Rename… on its sidebar row), or null. */
  givenNameOf?: (session: string) => string | null;
  /** The thread's machine takes Remove (this Inbox's own thread, or a linked one with the `remove-agent` mark). */
  removeOn?: boolean;
  /** The thread's sessions as its header groups them (threadNames.ts): a continued conversation is one name. */
  groupOf?: GroupOf | null;
  /** "Add an agent": running sessions the `@` list offers that are not in the thread (thread/replyAddAgent.ts). Drawn after the thread's agents. */
  adds?: readonly RecipientPerson[];
}): RecipientRow[] {
  const { thread, askerEnded, asking, live, taggable, gone, rcptDefault } = input;
  const people: RecipientPerson[] = [...input.participants];
  // An agent the person removed is in no row until they write to it again (core inbox-removed.ts).
  const removed = inboxRemovedNow(thread.messages);
  const add = (host: string | null, session: string, name?: string | null) => {
    if (!removed.has(session) && !people.some((p) => p.session === session)) people.push({ host, session, ...(name ? { name } : {}) });
  };
  // A swarm thread's other members a reply can reach (swarm/useThreadSwarm.tsx `useSwarmParticipants`), after its agents.
  for (const p of input.also ?? []) add(p.host, p.session, p.name);
  /** Remove on a row (approval "inbox-remove-agent-from-thread"): one of the thread's agents, never the last one. */
  const removable = (session: string) =>
    !!input.removeOn && input.participants.length > 1 && input.participants.some((p) => p.session === session) && inboxCanRemove(thread.messages, session);
  const handed = activeHandoff(thread) ?? tookOverReply(thread);
  if (handed?.to) add(handed.to.host, handed.to.session);
  // The agent asked has ended: the live sessions take its place in the list (its project's, and writers from other folders).
  if (askerEnded) for (const s of live?.sessions ?? []) add(s.host, s.session);
  // One that ended as a Send went to it stays in the list, ended.
  for (const [session, host] of gone) add(host, session);
  const ended = new Set([...(askerEnded && asking ? [asking.session] : []), ...gone.keys()]);
  const { groupOf } = input;
  // A live session of the project's list that the `@` list has not read: the thread's folder (the list is its project's).
  const folderOf = (session: string) => sessionFolder(session, thread, taggable) ?? (gone.has(session) || live?.sessions.some((s) => s.session === session) ? thread.project.name : null);
  // One name per session for the thread's messages and this list (threadNames.ts); a group's given name is the group's.
  const givenNameOf = (session: string) => [session, ...(groupOf?.(session) ?? [])].reduce<string | null>((name, id) => name || (input.givenNameOf?.(id) ?? null), null);
  // "Add an agent": running sessions not in the thread (a removed one too: adding it brings it back, as an `@` tag does).
  const fresh = (input.adds ?? []).filter((p) => !people.some((own) => own.session === p.session));
  // The thread's own keep their names; each added one is named after them, with the next free number (threadNames.ts).
  const names = threadRowNames({ thread, added: [...people, ...fresh], folderOf: (session) => threadFolderOf(session, thread, taggable, live), addedFolderOf: folderOf, groupOf });
  const named = (list: readonly RecipientPerson[]) => recipientRows(list, folderOf, (session) => recipientState(session, taggable, ended), givenNameOf, names);
  const rows = named(people).map((row) => ({ ...row, alone: canTakeAlone(row.state, row.session === rcptDefault || latestBy(thread, row.session) !== undefined), ...(removable(row.session) ? { removable: true } : {}) }));
  // A pick of an added one rides the reply as an added agent ("Add instead"); a live one left alone takes it (`to`).
  const adds = named(fresh).map((row) => ({ ...row, alone: canTakeAlone(row.state, false), adds: true }));
  return input.start ? [...rows, ...adds, input.start.row] : [...rows, ...adds];
}

/** A thread session's folder as its name counts it: never from what comes and goes in the list (threadNames.ts). */
export function threadFolderOf(session: string, thread: InboxThread, taggable: TaggableModel | null, live: { sessions: readonly { session: string }[] } | null): string | null {
  // A thread session with no folder of its own counts as the thread's project, live or not: a session that was
  // tagged, never wrote and then ended must not change the folder count, and so the names, of the others.
  void live;
  return sessionFolder(session, thread, taggable) ?? thread.project.name;
}
