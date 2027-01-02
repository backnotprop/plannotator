/**
 * Who wrote each message of a thread with more than one agent, named as the reply's "to" list names that session
 * (inbox-compose.md, "Names:"): "Claude Code", "Claude Code 2" by order in the thread, "Claude Code (folder)" for
 * sessions in different folders, a renamed or titled session its own name. One source: the list's own rows
 * (thread/recipientList.ts `replyRecipientList`, numbered once for the thread by thread/threadNames.ts) and names
 * (thread/recipientNames.ts), with the same labels and grouping the list gets (`labels`, `groupOf`). The rows the
 * list adds are named after the thread's, so they change none of these. A thread with one agent names nothing here.
 *
 * Each message head, folded line, reply quote, sent feedback heading, news line and toast reads the name from here
 * (`nameOf`, or the context for parts drawn outside the pane's render), and the open head's name opens the agent's
 * menu (`menuOf`, parts/AuthorNameMenu.tsx). Display only: nothing an agent reads or the store keeps changes.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { inboxAuthorShownName, inboxNoteAuthor, type InboxAgent, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';
import { renameOffers, type RecipientRename, type RecipientRow } from '@plannotator/ui/components/inbox-thread/reply';
import type { MachineView, TaggableModel } from '../api';
import type { ThreadSession } from '../agents/model';
import { useCoordinatorChatName, useCoordinatorChatSession } from '../coordinator/coordinatorStore';
import { agentTakesNewMessage } from '../agents/agentNewMessage';
import type { RecipientPerson } from '../replyRecipients';
import { sessionFolder } from '../replyRecipients';
import { isScriptPost, messageAuthorName } from '../scriptAuthor';
import { titledOnly, type SessionLabels } from '../sessionLabels';
import { threadParticipants } from '../tags';
import { AuthorNamesContextProvider, publishAuthorNames } from './authorNameContext';
import { createAuthorMenuStore, ThreadAuthorMenu, type AuthorMenuStore } from '../parts/AuthorNameMenu';
import { authorModelOn } from './authorModel';
import { replyRecipientList, threadFolderOf } from './recipientList';
import { recipientNames, type RecipientName } from './recipientNames';
import { keptNames, threadRowNames, type GroupOf } from './threadNames';
import { agentOfSession, recipientRename, type RecipientRenameHost } from './recipientRename';
import { threadSpeaker } from './speaker';
import { startsOf } from './startedWith';
import type { ThreadNames } from './useThreadSessions';

export interface AuthorName {
  /** The name the "to" list gives the session. */
  name: string;
  /** Its own name (a title or the person's), not its agent's numbered one: the head says the agent after it. */
  own: boolean;
  /** That own name whole (`RecipientName.title`), or null. */
  title: string | null;
}

/** What the open head's name offers for its session (AuthorNameMenu.tsx); one object per session while it holds. */
export interface AuthorMenu {
  session: string;
  row: RecipientRow;
  /** Its own name as the rename field starts with it (the "to" list's: its title, else its row's name). */
  fieldName: string;
  /** New message… with this agent in To (the sidebar agent row's rule, agentNewMessage.ts). */
  message: boolean;
  /** Rename… (the "to" list's rule, recipientRename.tsx). */
  rename: boolean;
}

/** The handlers the menu calls, the pane's newest (parts/messageActs.ts). */
export interface AuthorMenuActs {
  rename?: RecipientRename;
  message?: (session: string, opener: HTMLElement) => void;
  /** The thread's one menu: which head opened it, which is renaming (parts/AuthorNameMenu.tsx). */
  store: AuthorMenuStore;
}

const NO_GONE: ReadonlyMap<string, string | null> = new Map();

/**
 * The names by session (`names`: null for a thread with one agent, but for those a reply there started; `had`: the
 * names a new agent can't take; `kept`: what the `@` list and the swarm's panel call them). `sessions`: the thread's
 * sessions as its header groups them (agents/model.ts `threadSessions`): a conversation that went on under a new id is
 * one session, named as its first id.
 */
export function threadAuthorNames(input: {
  participants: readonly RecipientPerson[];
  thread: InboxThread;
  live: { sessions: readonly { host: string; session: string }[] } | null;
  taggable: TaggableModel | null;
  labels: SessionLabels;
  givenNameOf?: (session: string) => string | null;
  sessions: readonly ThreadSession[];
}): { several: boolean; names: ReadonlyMap<string, AuthorName> | null; had: ReadonlySet<string>; kept: ThreadNames; rows: readonly RecipientRow[] } {
  const { thread, taggable, sessions, labels } = input;
  const several = input.participants.length >= 2 && sessions.length >= 2;
  const groupOf = sessionGroups(sessions);
  // The list's own rows for the thread's sessions: named from the thread's sessions alone (threadNames.ts), so the
  // rows it adds (live sessions standing in for an ended asker, a session refused as ended, a swarm's members no
  // message names) change none of them.
  const rows = !several ? [] : replyRecipientList({ participants: input.participants, thread, askerEnded: false, asking: null, live: input.live, taggable, gone: NO_GONE, rcptDefault: null, start: null, givenNameOf: input.givenNameOf, groupOf });
  const folderOf = (session: string) => sessionFolder(session, thread, taggable) ?? thread.project.name;
  const names = new Map<string, AuthorName>();
  const keep = (named: ReadonlyMap<string, RecipientName>) => {
    for (const [session, n] of named) names.set(session, { name: n.name, own: n.title !== null, title: n.title });
  };
  keep(recipientNames(rows, labels, folderOf));
  // One a reply started, one the person removed and a swarm's member that never wrote: the name given, else its slot.
  const slots = threadRowNames({ thread, added: [], folderOf: (session) => threadFolderOf(session, thread, taggable, input.live), addedFolderOf: () => null, groupOf });
  const started = thread.messages.flatMap(startsOf);
  const members = thread.swarm?.members ?? [];
  const slotOf = (session: string) => slots.get(session) ?? { label: members.find((m) => m.session === session)?.name ?? '', short: '' };
  const rest = [...threadParticipants(thread, true), ...started, ...members].filter((p, i, list) => !names.has(p.session) && list.findIndex((o) => o.session === p.session) === i);
  keep(recipientNames(rest.map((p) => ({ session: p.session, host: p.host, label: input.givenNameOf?.(p.session) || slotOf(p.session).label, short: slotOf(p.session).short, fallback: slotOf(p.session).label, state: 'ended' as const })), labels, folderOf));
  const all = new Map([...names].map(([session, { name }]) => [session, { name, label: slots.get(session)?.label ?? name }]));
  // What the `@` list and the swarm's panel call them: the kept names, or from an older Inbox only one the person gave.
  const stored = keptNames(thread);
  const inThread = stored ? all : new Map([...all].filter(([session]) => !!input.givenNameOf?.(session)).map(([session, { name }]) => [session, { name }]));
  const had = new Set([...[...all.values()].flatMap((one) => [one.name, one.label]), ...[...(stored?.values() ?? [])].flatMap((one) => one.was ?? [])]);
  if (several) return { several, names, had, kept: inThread, rows };
  const own = new Map(started.map((s) => [s.session, names.get(s.session)!]));
  return { several, names: own.size > 0 ? own : null, had, kept: inThread, rows };
}

/** Each session id's group (`ThreadSession.sessions`, first id first). */
function sessionGroups(sessions: readonly ThreadSession[]): GroupOf {
  const byId = new Map(sessions.flatMap((s) => s.sessions.map((id) => [id, s.sessions] as const)));
  return (session) => byId.get(session) ?? null;
}

/**
 * The labels both the messages and the "to" list read: each session's own name the agents' list gives it where the
 * labels have none (a title its connection sent that the labels do not carry), for every id of its group.
 */
export function threadLabels(labels: SessionLabels, sessions: readonly ThreadSession[]): SessionLabels {
  if (!sessions.some((s) => s.own && s.sessions.some((id) => !Object.hasOwn(labels, id)))) return labels;
  const out: Record<string, string> = Object.assign(Object.create(null), labels);
  for (const s of sessions) for (const id of s.sessions) if (s.own && !Object.hasOwn(out, id)) out[id] = s.own;
  return out;
}

/**
 * The pane's `sharedName` for the parts it draws through other components (authorNameContext.ts), and the thread's
 * one name menu (`menu`: `useThreadAuthors().acts`), drawn once for every head.
 */
export function AuthorNamesProvider({ value, menu, children }: { value: (message: InboxMessageWire) => string | null; menu: AuthorMenuActs; children: ReactNode }) {
  return (
    <AuthorNamesContextProvider value={value}>
      {children}
      <ThreadAuthorMenu acts={menu} />
    </AuthorNamesContextProvider>
  );
}

/** The pane's names (`threadAuthorNames`), the model each message shows (authorModel.ts) and the name's menu. */
export function useThreadAuthors(input: Parameters<typeof threadAuthorNames>[0] & {
  machine: MachineView | null;
  /** The "to" list's Rename… host (recipientRename.tsx): the same field and save. */
  renameHost: RecipientRenameHost;
  /** New message… to an agent. Absent: not offered. */
  newMessage?: { open: (session: string, opener: HTMLElement) => void } | null;
  agentOf?: (session: string) => InboxAgent | null;
}) {
  const { participants, thread, live, taggable, labels, givenNameOf, sessions, machine, newMessage } = input;
  const rename = recipientRename(input.renameHost);
  const [store] = useState(createAuthorMenuStore);
  const agentOf = input.agentOf ?? agentOfSession;
  // One set of labels and one grouping for the messages and the "to" list (Thread.tsx passes both to the list).
  const shown = useMemo(() => threadLabels(labels, sessions), [labels, sessions]);
  const groupOf = useMemo(() => sessionGroups(sessions), [sessions]);
  const read = useMemo(
    () => threadAuthorNames({ participants, thread, live, taggable, labels: shown, givenNameOf, sessions }),
    // `givenNameOf` is made per render: the labels carry every given name (sessionLabels.ts), so they key it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [participants, thread, live, taggable, shown, sessions],
  );
  const { names, several } = read;
  // A coordinator's chat: its agent goes by the coordinator's name, as in the header and the reply box.
  const leadSession = useCoordinatorChatSession(thread.thread_id);
  const leadName = useCoordinatorChatName(thread);
  const sessionName = useCallback(
    (session: string): string | null => (leadName !== null && session === leadSession ? leadName : (names?.get(session)?.name ?? null)),
    [names, leadSession, leadName],
  );
  const sharedName = useCallback(
    (message: InboxMessageWire | undefined): string | null => (message?.author.kind === 'agent' && !isScriptPost(message) ? sessionName(message.author.session ?? '') : null),
    [sessionName],
  );
  // Parts drawn outside the pane (the review screen, the swarm's ghost thread) read the same names (authorNameContext.ts).
  useEffect(() => publishAuthorNames(thread.thread_id, sharedName), [thread.thread_id, sharedName]);
  const nameOf = useCallback((message: InboxMessageWire) => sharedName(message) ?? (message.author.kind === 'agent' ? messageAuthorName(message) : (inboxNoteAuthor(message)?.name ?? inboxAuthorShownName(message.author))), [sharedName]);
  const models = useMemo(() => new Map(several ? sessions.flatMap((s) => s.sessions.map((id) => [id, s.model ?? null] as const)) : []), [several, sessions]);
  const menus = useMemo(() => {
    const out = new Map<string, AuthorMenu>();
    for (const row of read.rows) {
      if (!names?.has(row.session)) continue;
      const agent = agentOf(row.session);
      const message = !!newMessage && !!agent && agentTakesNewMessage(agent, machine);
      const renames = renameOffers(rename, row);
      if (message || renames) out.set(row.session, { session: row.session, row, fieldName: names?.get(row.session)?.title ?? row.label, message, rename: renames });
    }
    return out;
    // `newMessage` and `rename` are made per render; what they decide is the machine and its marks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, names, machine, !!rename, !!newMessage]);
  /** The model a message shows after its author's name, or null (authorModel.ts). */
  const modelOf = (message: InboxMessageWire) => (message.author.kind === 'agent' && !isScriptPost(message) ? authorModelOn(message.author.session ?? '', models.get(message.author.session ?? '') ?? null, message.created_at) : null);
  return {
    names,
    /** Every name the thread's agents have or had, its only one's too: a new agent takes none of them. */
    had: read.had,
    /** For the `@` list and the swarm's panel. */
    kept: read.kept,
    /** The labels the "to" list reads, the same the messages read. */
    labels: shown,
    /** The thread's sessions as the header groups them, for the "to" list (`replyRecipientList`). */
    groupOf,
    sharedName,
    nameOf,
    modelOf,
    /** The session's name (thread moves), or null. */
    sessionName,
    /** Who wrote a message as its heads say it (speaker.ts): a coordinator's own name (`coordinator`) first. Alone in its thread, a title its host made up is no name. */
    speakerOf: (message: InboxMessageWire, coordinator: ReadonlyMap<string, string> | null, label: string | null) => {
      const session = message.author.kind === 'agent' ? (message.author.session ?? '') : '';
      const shared = message.author.kind === 'agent' && !isScriptPost(message) ? names?.get(session) : undefined;
      return threadSpeaker(message, coordinator?.get(session) ?? (shared?.own ? shared.name : null), !shared && titledOnly(session) ? null : label, { counted: shared && !shared.own ? shared.name : null, model: modelOf(message), said: [thread.thread_name ?? '', thread.subject ?? '', thread.project.name], alone: coordinator?.has(session) === true });
    },
    /** The open head's name menu for a message, or null (the person's, a script's, a session nothing can be done for). */
    menuOf: (message: InboxMessageWire) => (message.author.kind === 'agent' && !isScriptPost(message) ? (menus.get(message.author.session ?? '') ?? null) : null),
    acts: { rename, message: newMessage?.open, store } satisfies AuthorMenuActs,
  };
}
