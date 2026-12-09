/**
 * Who wrote each message of a thread with more than one agent, named as the reply's "to" list names that session
 * (inbox-compose.md, "Names:"): "Claude Code", "Claude Code 2" by order in the thread, "Claude Code (folder)" for
 * sessions in different folders, a renamed or titled session its own name. One source: the list's own rows
 * (thread/recipientList.ts `replyRecipientList`, replyRecipients.ts `recipientRows`) and names
 * (thread/recipientNames.ts), read over the thread's agents only. So a session's name never changes as messages
 * arrive or as another session ends (the list adds the project's live sessions once the asker ended; the names here
 * never count them). A thread with one agent names nothing here: it reads exactly as before.
 *
 * Each message head, folded line, reply quote, sent feedback heading, news line and toast reads the name from here
 * (`nameOf`, or the context for parts drawn outside the pane's render), and the open head's name opens the agent's
 * menu (`menuOf`, parts/AuthorNameMenu.tsx). Display only: nothing an agent reads or the store keeps changes.
 */
import { useCallback, useMemo } from 'react';
import type { InboxAgent, InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { renameOffers, type RecipientRename, type RecipientRow } from '@plannotator/ui/components/inbox-thread/reply';
import type { MachineView, TaggableModel } from '../api';
import type { ThreadSession } from '../agents/model';
import { agentTakesNewMessage } from '../agents/agentNewMessage';
import type { RecipientPerson } from '../replyRecipients';
import { sessionFolder } from '../replyRecipients';
import { isScriptPost, messageAuthorName } from '../scriptAuthor';
import type { SessionLabels } from '../sessionLabels';
import { authorModelOn } from './authorModel';
import { replyRecipientList } from './recipientList';
import { recipientNames } from './recipientNames';
import { agentOfSession, recipientRename, type RecipientRenameHost } from './recipientRename';
import { threadSpeaker } from './speaker';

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
}

const NO_GONE: ReadonlyMap<string, string | null> = new Map();

/**
 * The names by session, or null for a thread with one agent. `sessions`: the thread's sessions as its header groups
 * them (agents/model.ts `threadSessions`): a conversation that went on under a new id is one session, named as its
 * first id.
 */
export function threadAuthorNames(input: {
  participants: readonly RecipientPerson[];
  thread: InboxThread;
  live: { sessions: readonly { host: string; session: string }[] } | null;
  taggable: TaggableModel | null;
  labels: SessionLabels;
  givenNameOf?: (session: string) => string | null;
  sessions: readonly ThreadSession[];
}): { names: ReadonlyMap<string, AuthorName>; rows: readonly RecipientRow[] } | null {
  const { thread, taggable, sessions } = input;
  if (input.participants.length < 2 || sessions.length < 2) return null;
  // The list's own rows, as it builds them with nothing that comes and goes: no live sessions standing in for an
  // ended asker, no session refused as ended, no swarm member no message names.
  const rows = replyRecipientList({ participants: input.participants, thread, askerEnded: false, asking: null, live: input.live, taggable, gone: NO_GONE, rcptDefault: null, start: null, givenNameOf: input.givenNameOf });
  // The labels, with each session's own name the agents' list gives it where the labels have none (a title its
  // connection sent that the list's labels do not carry), so a message is never numbered where the header names it.
  const labels: Record<string, string> = Object.assign(Object.create(null), input.labels);
  for (const s of sessions) for (const id of s.sessions) if (s.own && !Object.hasOwn(labels, id)) labels[id] = s.own;
  const named = recipientNames(rows, labels, (session) => sessionFolder(session, thread, taggable) ?? thread.project.name);
  const names = new Map<string, AuthorName>();
  for (const [session, n] of named) names.set(session, { name: n.name, own: n.title !== null, title: n.title });
  for (const s of sessions) {
    const first = names.get(s.session);
    if (first) for (const id of s.sessions) names.set(id, first);
  }
  return { names, rows };
}

/** The pane's `sharedName` for the parts it draws through other components (authorNameContext.ts). */
export { AuthorNamesProvider } from './authorNameContext';

/** The pane's names (`threadAuthorNames`), the model each message shows (authorModel.ts) and the name's menu. */
export function useThreadAuthors(input: Parameters<typeof threadAuthorNames>[0] & {
  machine: MachineView | null;
  /** The "to" list's Rename… host (recipientRename.tsx): the same field and save. */
  renameHost: RecipientRenameHost;
  /** New message… to an agent; `linked`: To lists linked machines' agents. Absent: not offered. */
  newMessage?: { open: (session: string, opener: HTMLElement) => void; linked: boolean } | null;
  agentOf?: (session: string) => InboxAgent | null;
}) {
  const { participants, thread, live, taggable, labels, givenNameOf, sessions, machine, newMessage } = input;
  const rename = recipientRename(input.renameHost);
  const agentOf = input.agentOf ?? agentOfSession;
  const linked = newMessage?.linked ?? null;
  const read = useMemo(
    () => threadAuthorNames({ participants, thread, live, taggable, labels, givenNameOf, sessions }),
    // `givenNameOf` is made per render: the labels carry every given name (sessionLabels.ts), so they key it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [participants, thread, live, taggable, labels, sessions],
  );
  const names = read?.names ?? null;
  const sharedName = useCallback(
    (message: InboxMessageWire): string | null => (message.author.kind === 'agent' && !isScriptPost(message) ? (names?.get(message.author.session ?? '')?.name ?? null) : null),
    [names],
  );
  const nameOf = useCallback((message: InboxMessageWire) => sharedName(message) ?? (message.author.kind === 'agent' ? messageAuthorName(message) : 'You'), [sharedName]);
  const models = useMemo(() => new Map(names ? sessions.flatMap((s) => s.sessions.map((id) => [id, s.model ?? null] as const)) : []), [names, sessions]);
  const menus = useMemo(() => {
    const out = new Map<string, AuthorMenu>();
    for (const row of read?.rows ?? []) {
      if (!names?.has(row.session)) continue;
      const agent = agentOf(row.session);
      const message = !!newMessage && linked !== null && !!agent && agentTakesNewMessage(agent, machine, linked);
      const renames = renameOffers(rename, row);
      if (message || renames) out.set(row.session, { session: row.session, row, fieldName: names?.get(row.session)?.title ?? row.label, message, rename: renames });
    }
    return out;
    // `newMessage` and `rename` are made per render; what they decide is `linked`, the machine and its marks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, names, linked, machine, !!rename, !!newMessage]);
  /** The model a message shows after its author's name, or null (authorModel.ts). */
  const modelOf = (message: InboxMessageWire) => (message.author.kind === 'agent' && !isScriptPost(message) ? authorModelOn(message.author.session ?? '', models.get(message.author.session ?? '') ?? null, message.created_at) : null);
  return {
    names,
    sharedName,
    nameOf,
    modelOf,
    /** The session's name (thread moves), or null. */
    sessionName: (session: string) => names?.get(session)?.name ?? null,
    /** Who wrote a message as its heads say it (speaker.ts): a coordinator's own name (`coordinator`) first. */
    speakerOf: (message: InboxMessageWire, coordinator: ReadonlyMap<string, string> | null, label: string | null) => {
      const session = message.author.kind === 'agent' ? (message.author.session ?? '') : '';
      const shared = message.author.kind === 'agent' && !isScriptPost(message) ? names?.get(session) : undefined;
      return threadSpeaker(message, coordinator?.get(session) ?? (shared?.own ? shared.name : null), label, { counted: shared && !shared.own ? shared.name : null, model: modelOf(message) });
    },
    /** The open head's name menu for a message, or null (the person's, a script's, a session nothing can be done for). */
    menuOf: (message: InboxMessageWire) => (message.author.kind === 'agent' && !isScriptPost(message) ? (menus.get(message.author.session ?? '') ?? null) : null),
    acts: { rename, message: newMessage?.open } satisfies AuthorMenuActs,
  };
}
