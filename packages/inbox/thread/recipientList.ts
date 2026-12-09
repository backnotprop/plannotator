/** The reply pill's list (approval "inbox-reply-recipient"): who it offers, named and ordered by replyRecipients.ts. */
import { inboxCanRemove, inboxRemovedNow, type InboxThread } from '@plannotator/core/inbox-types';
import type { TaggableModel } from '../api';
import type { AskingSession } from '../components/ReplyRoute';
import { canTakeAlone, latestBy, recipientRows, recipientState, sessionFolder, type RecipientPerson, type RecipientRow } from '../replyRecipients';
import { tookOverReply } from '../sendTargets';
import { activeHandoff } from '../tags';
import type { ReplyStart } from './replyStart';

/**
 * The thread's agents, the session a hand-off or takeover gave the thread, and, when the agent asked has ended, the
 * live sessions in its place and, last, the start row (`start`). A renamed session is its given name (`givenNameOf`). `gone`: sessions a Send was refused for as not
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
  const named = (list: readonly RecipientPerson[]) =>
    recipientRows(
      list,
      // A live session of the project's list that the `@` list has not read: the thread's folder (the list is its project's).
      (session) => sessionFolder(session, thread, taggable) ?? (gone.has(session) || live?.sessions.some((s) => s.session === session) ? thread.project.name : null),
      (session) => recipientState(session, taggable, ended),
      input.givenNameOf,
    );
  const rows = named(people).map((row) => ({ ...row, alone: canTakeAlone(row.state, row.session === rcptDefault || latestBy(thread, row.session) !== undefined), ...(removable(row.session) ? { removable: true } : {}) }));
  // "Add an agent": running sessions not in the thread (a removed one too: adding it brings it back, as an `@` tag does).
  // The thread's own keep their names; each added one is named beside them ("Claude Code (fern-api)"). It never leads
  // the reply: it rides it as an added agent, as the `@` tag's "Add instead" does.
  const fresh = (input.adds ?? []).filter((p) => !people.some((own) => own.session === p.session));
  const adds = fresh.length === 0 ? [] : named([...people, ...fresh]).filter((row) => fresh.some((p) => p.session === row.session)).map((row) => ({ ...row, alone: false, adds: true }));
  return askerEnded && input.start ? [...rows, ...adds, input.start.row] : [...rows, ...adds];
}
